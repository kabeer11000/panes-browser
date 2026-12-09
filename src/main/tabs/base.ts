import {
  app,
  BrowserWindow,
  Notification,
  WebContentsView,
  type View,
  type MenuItemConstructorOptions,
  type Session,
  type WebContents
} from 'electron'
import { type TabGroup } from '@shared/tabgroups'
import { onScreen } from '@shared/geometry'
import { pageSlot } from '@shared/viewOrder'
import { siteKey, siteThemeCss } from '@shared/sitetheme'
import { inCall, isCapturing } from '@shared/capture'
import { pageSilenced } from '@shared/mute'
import { TabsPatcher } from '@shared/tabPatch'
import { spaceAttention, tabAttention, windowAttention, type TabAttention } from '@shared/attention'
import { TaskbarAttention } from '../attention'
import { type TabDump } from '@shared/dumps'
import { keepDone, NOT_KEEPING, type Keeping } from '@shared/typeAhead'
import type { DumpStore } from '../dumps'
import type { TorManager } from '../tor'
import { ZAP_PREFIX, ZAP_SCRIPT } from '@shared/zap'
import {
  nextPlaying,
  NO_PLAYING,
  shownPlaying,
  type PlayingFacts,
  type PlayingList
} from '@shared/nowPlaying'
import { FullscreenNotice } from '../fullscreenNotice'
import { PdfViewerHelper } from '../pdf'
import { SavedPages } from '../savedPages'
import { join } from 'path'
import { TabPics } from '../tabPics'
import { leaves, type LayoutNode } from '@shared/layout'
import type { InitialData, Rect, TabInfo, TabsState, PlayingTab, UiCommand } from '@shared/types'
import { displayHost } from '@shared/url'
import { isWelcome, kindOf, type TabKind } from '@shared/tabkind'
import { boostKey, frontKind } from '@shared/privacy'
import { kindSites } from '../privateSessions'
import type { BookmarkStore, HistoryStore } from '../history'
import type { SettingsStore } from '../settings'
import type { ActiveSite } from '../sites'
import type { SpaceStore } from '../spaces'
import { openSessionStore, type SessionStore } from '../sessionStore'
import { BoardMotion, PreloadQueue } from '@shared/preloadQueue'
import { BackgroundLoads } from '@shared/backgroundLoads'
import {
  THUMB_INTERVAL_MS,
  MEMORY_SWEEP_MS,
  DRIVEN_DOWNLOAD_MS,
  DOWNLOAD_HOP_MS,
  EMPTY_PAGE_SCRIPT,
  SOUND_HOLD_MS,
  ClosedTab,
  TabView,
  Tab,
  liveContents
} from './common'

/** What state() reads from a tab's page (see readPages). */
interface PageRead {
  url: string
  title: string
  loading: boolean
  audible: boolean
  muted: boolean
  back: boolean
  forward: boolean
}

/**
 * Each view's page, once looked up: a view keeps its page for life, and asking the view for it is a call into
 * Electron's native side, once per tab per push. A page that has gone is caught by the isDestroyed check after.
 */
const pageOfView = new WeakMap<TabView, WebContents>()
function viewContents(view: TabView): WebContents | null {
  let wc = pageOfView.get(view)
  if (!wc) {
    wc = view.webContents as WebContents | undefined
    if (!wc) return null
    pageOfView.set(view, wc)
  }
  return wc
}

/** Part of TabManager (src/main/tabs.ts): State, construction and queries. */
export abstract class TabsBase {
  protected tabs = new Map<number, Tab>() // insertion order is display order
  /** A page's view onto the window: over the other pages, under everything floating over them (shared/viewOrder.ts). */
  protected addPageView(view: View): void {
    const pages = new Set<unknown>([view])
    for (const t of this.tabs.values()) {
      pages.add(t.view)
      if (t.copy) pages.add(t.copy.view)
    }
    const kids = this.win.contentView.children
    this.win.contentView.addChildView(
      view,
      pageSlot(
        kids,
        view,
        (v) => pages.has(v),
        (v) => v instanceof WebContentsView && v.webContents === this.win.webContents
      )
    )
  }
  /** The welcome tour is on screen, alone in the window. */
  activeIsWelcome(): boolean {
    const wc = this.current() && liveContents(this.current()!)
    return !!wc && isWelcome(wc.getURL())
  }

  /** The kind of the tab on screen: its privacy picks the window's look (dark for private, purple for Tor). */
  activeKind(): TabKind {
    return kindOf(this.current())
  }

  /**
   * The kind of the page in front (shared/privacy.ts frontKind): while the board is up, the page open in its preview
   * (the pane with the keyboard in a split there), else normal: a private tab left active in the tab view behind the
   * board does not make the whole board private. Out of the board, the active tab's (the focused pane). The one rule
   * for the window's colours, its popover views, the panes:// pages, print and the board's own checks.
   */
  boardKind(): TabKind {
    return frontKind({
      canvasMode: this.canvasMode,
      previewOpen: this.previewOpen,
      previewKind: kindOf(this.pageTab()),
      activeKind: this.activeKind()
    })
  }

  /**
   * The page in front, which page actions (print) are for: the board preview's page (its focused pane) while it is
   * open, none on the board without one, else the active tab's. Matches boardKind.
   */
  frontContents(): WebContents | null {
    if (this.canvasMode && !this.previewOpen) return null
    const t = this.pageTab()
    const wc = t && !t.unloaded ? liveContents(t) : null
    return wc && !wc.isDestroyed() ? wc : null
  }

  /** The kind in front as the window was last told (pushNow): a change is pushed at once, not with the next batch. */
  protected shownKind: TabKind = 'normal'
  /** The kind in front changed (main/index.ts repaints the popover views and the panes:// pages). */
  onFrontKind: ((kind: TabKind) => void) | null = null

  /** The icon the window is given for a tab: a private or Tor tab's only as fetched through its own session. */
  protected shownIcon(t: Tab): string | null {
    return t.private ? (t.iconData ?? null) : t.favicon
  }

  /** A loaded tab's page, without bringing it on screen (null for an unloaded or closed tab). */
  /**
   * A download began in a page. A tab that never showed a page of its own (opened just for that link or address) has
   * nothing to show now: it closes, as in Chrome, so no blank tab or empty canvas card is left behind. The download
   * carries on in Downloads.
   */
  downloadStarted(wc: WebContents | undefined): void {
    if (!wc) return
    for (const [id, t] of this.tabs) {
      if (liveContents(t) !== wc) continue
      // A tab opened only to download a file (a link with target=_blank, a download button that opens a window) never
      // showed a page: it goes, as in Chrome. getURL() is no guide, it already names the file's address. A tab with a
      // page in it stays; its page is still there.
      if (!t.shownPage) return void this.close(id)
      // the address it was going to was the file: it is not on its way there any more (left set, the tab read as
      // still loading it: never ready for the board's preview, its next page's paint not waited for)
      if (t.navUrl) {
        t.navUrl = null
        this.refresh()
      }
      // A tab opened moments ago whose page was only a step on the way to the file (a sign-in hop, a page that sends
      // itself on to the download): nothing to read in it, so it goes too. A page with anything in it stays.
      // (opened in this run: a restored tab keeps when it was opened, for the recent rows, but was not opened now)
      if (t.openedAt > performance.timeOrigin && Date.now() - t.openedAt < DOWNLOAD_HOP_MS)
        void wc
          .executeJavaScript(EMPTY_PAGE_SCRIPT, false)
          .then((empty) => {
            if (empty === true && this.tabs.get(id) === t && liveContents(t) === wc) this.close(id)
          })
          .catch(() => {})
      return
    }
    // A pop-up opened only for the file (window.open of a download address) goes too, instead of staying blank.
    const popup = BrowserWindow.fromWebContents(wc)
    if (popup && popup !== this.win && !this.popupsShown.has(wc)) popup.close()
  }

  /**
   * A download that the person driving a live tab started (input from them in the last few seconds): refused, and the
   * host told. Files land on the host's computer, so only the host starts them. True when it was refused.
   */
  refuseDrivenDownload(): boolean {
    const now = Date.now()
    const driven = [...this.liveDrivenAt.values()].some((at) => now - at < DRIVEN_DOWNLOAD_MS)
    if (driven) this.say('Blocked a download started by the person driving your tab')
    return driven
  }

  /** Pop-up windows that have shown a page of their own (see downloadStarted). */
  protected popupsShown = new WeakSet<WebContents>()

  contentsOf(id: number): WebContents | null {
    const t = this.tabs.get(id)
    return t ? liveContents(t) : null
  }

  /** The page on screen, for printing. */
  activeContents(): WebContents | null {
    const t = this.current()
    return t ? liveContents(t) : null
  }
  /**
   * The page behind a web contents, for the selection chip: where its view sits in the window and its zoom. Null for a
   * private or Tor tab, one that is not a loaded web page, or one that is not on screen: nothing is offered there.
   */
  selectionHost(wc: WebContents): { view: { x: number; y: number }; zoom: number } | null {
    for (const [id, t] of this.tabs) {
      if (t.private || t.tor || t.unloaded || liveContents(t) !== wc) continue
      if (!this.visibleIds().includes(id) || this.overlay || !t.view.getVisible()) return null
      const b = t.view.getBounds()
      return { view: { x: b.x, y: b.y }, zoom: wc.getZoomFactor() }
    }
    return null
  }

  /** Ctrl+Shift+Y: show the ask chip for the page's current selection and put the keyboard on it. */
  onAskSelection: (() => void) | null = null
  /** Ctrl+Shift+S or the page menu: circle to search (main/circle.ts). */
  onCircle: (() => void) | null = null

  /** The page circle to search works on (the canvas preview's while it is open): where its view sits, and its kind. */
  circleTarget(): { wc: WebContents; bounds: Rect; kind: TabKind } | null {
    const t = this.pageTab()
    const wc = t && !t.unloaded ? liveContents(t) : null
    if (!t || !wc || wc.isDestroyed() || !t.view.getVisible()) return null
    // On screen, not "no overlay": the board holds the overlay for as long as it is open, and its preview's page is
    // on screen all the same (circling it never started). A tab view page parked off screen under an overlay is not.
    const bounds = t.view.getBounds()
    const [w, h] = this.win.getContentSize()
    if (!onScreen(bounds, w, h)) return null
    return { wc, bounds, kind: kindOf(t) }
  }
  /** Ctrl+P (our print view) and Ctrl+Shift+P (the system dialog). */
  onPrint: ((system: boolean) => void) | null = null
  /** Reader mode for the page on screen (wired in index.ts). */
  onReader: (() => void) | null = null
  /** The tab menu's "show it live" item for a tab in a space (shared spaces, main/share.ts; wired in index.ts). */
  liveMenu: ((tabId: number, spaceId: number) => MenuItemConstructorOptions | null) | null = null

  /** Called after every state change (the permission card and the site panel follow the tab on screen). */
  onRefresh: (() => void) | null = null
  /** A screen was shown (usage statistics, see main/usage.ts): 'board', 'tabs', 'preview', or 'page:<panes:// page>'. */
  onScreen: ((name: string) => void) | null = null
  /** Called when a page view is added to the window: the downloads bin lifts itself back above it. */
  onViewAdded: (() => void) | null = null
  /**
   * AI: the shorter title to show for a tab, or null to show its own. Asked on every state push, so it must be
   * quick; it is also what decides (through the AI policy) that a private or Tor tab never gets one.
   */
  aiTitle:
    ((t: { url: string; title: string; private: boolean; tor: boolean }) => string | null) | null =
    null
  /** AI: a page has finished loading in a tab (any kind: the receiver checks the kind before touching it). */
  onPageLoaded:
    | ((p: {
        id: number
        url: string
        title: string
        private: boolean
        tor: boolean
        wc: WebContents
      }) => void)
    | null = null
  /** The dot and flash on the taskbar button while something waits and the person is away. */
  protected taskbar: TaskbarAttention
  /**
   * When a real Ctrl (or Cmd) key was last down, or 0. A touchpad pinch reaches the page as a wheel event that claims
   * Ctrl is held, with no key behind it: only a wheel with the key really down opens the stack.
   */
  protected ctrlAt = 0
  protected ctrlHeld(): boolean {
    // the key repeats while held, so a keyUp that never arrived stops counting after a moment
    return this.ctrlAt > 0 && Date.now() - this.ctrlAt < 1500
  }
  /** The stack was opened with Shift+wheel (over a PDF), so letting go of Shift is what releases it. */
  protected shiftStack = false
  protected activeId: number | null = null
  protected nextId = 1
  protected layout: LayoutNode | null = null
  /** The tab whose video floats in Chromium's picture-in-picture window (told by preload/frame.ts), if any. */
  protected pipId: number | null = null
  /** Spaces: the active one owns `activeId` and `layout`; the others keep theirs here while hidden. */
  protected activeSpaceId = 0
  protected layouts = new Map<number, LayoutNode | null>()
  protected lastActive = new Map<number, number | null>()
  protected rects: Record<number, Rect> = {}
  /** The tabs whose pages are on screen in the tab view, alone or a split (see hold). */
  protected onView: number[] = []
  /**
   * Switching tabs, the pages that were on screen (one, or a split's) stay until the incoming ones can be shown in
   * their places (painted, and placed by the window), so the switch never shows an empty frame or a picture in
   * between. At most HOLD_MAX_MS.
   */
  protected hold: { rects: Map<number, Rect>; timer: NodeJS.Timeout } | null = null
  /**
   * Where the single page on screen was last placed. A tab switched to has no place of its own until the window
   * answers with it (a frame or more later), yet a single page always fills this same slot: it goes there at once
   * instead of staying hidden, with the outgoing page already gone and its picture showing meanwhile.
   */
  protected singleRect: Rect | null = null
  protected overlay = false
  /** Canvas mode is open: every page view is hidden for real (not just parked), so none paints or composites. */
  protected canvasMode = false
  /** The one tab whose real page is shown inside the canvas, and where. */
  protected liveId: number | null = null
  /**
   * The tab the canvas preview is about to show (see prepareLive): it paints out of sight until it goes live, so it
   * shows a finished frame, never an empty surface drawing itself in.
   */
  protected preparedId: number | null = null
  protected liveRect: Rect | null = null
  /** The preview pane last clicked or typed in (a split shows several): where page actions and Ctrl+W go. */
  protected previewFocus: number | null = null
  /** The other panes of a split shown in the canvas preview beside the live page: their pages, at these rects. */
  protected companions = new Map<number, Rect>()
  /**
   * The canvas preview is open (live or reader) and which tab it shows, if any: page shortcuts and actions (Ctrl+D,
   * Ctrl+F, zoom, site settings, back) go to that page instead of the hidden active tab.
   */
  protected previewOpen = false
  /** The guided tour is up: the shortcuts it teaches are its to catch, not the features' (see Tour.tsx). */
  protected tourOpen = false
  protected previewTab: number | null = null
  /** Tabs streaming live to their canvas card (setStreaming). */
  protected streaming = new Set<number>()
  /** Now playing across the spaces (shared/nowPlaying.ts), kept between pushes. */
  protected playing: PlayingList = NO_PLAYING
  /** Recent QUIC load failures by site, to tell a network blocking QUIC from one site failing (see describeError). */
  protected quicFailures: Array<{ host: string; at: number }> = []
  /** Tabs shown live to the others in a shared space (main/share.ts): they keep painting wherever they are. */
  protected liveShared = new Set<number>()
  /** When the person driving a live tab last sent input to it: a download it starts then is theirs, and refused. */
  protected liveDrivenAt = new Map<number, number>()
  /** Each live tab's remote input, in order: a key waits on the password check, and a click after it waits too. */
  protected liveInputs = new Map<number, Promise<void>>()
  /** Per live tab: the mouse buttons the driver holds (a drag or a text selection needs them on every move). */
  protected liveButtons = new Map<number, Set<'left' | 'right' | 'middle'>>()
  /** Per live tab: when the driver last pressed the right button (that page's menu is theirs, not a native one here). */
  protected liveRightAt = new Map<number, number>()
  /** Per live tab: the shape the watchers see it in. Out of the host's sight it takes that shape, so it fills theirs. */
  protected liveAspect = new Map<number, number>()
  /** Per live tab: whether a password field had the focus, asked at most every PW_CHECK_MS (typing is not slowed). */
  protected livePw = new Map<number, { at: number; yes: boolean }>()
  /** Each page's mouse cursor as it last said (a driver sees the page's own: a hand on links, a bar on text). */
  protected cursorOf = new WeakMap<WebContents, string>()
  /** Tabs closed, newest last, as they were (Ctrl+Shift+T brings the last back so). */
  /** The preview's page is stepped aside for a popover over it (see setLiveAside). */
  protected liveAside = false
  protected closedTabs: ClosedTab[] = []
  /** Taken as a close was asked for (the page goes before the tab does, and with it what it could tell). */
  protected closingSnap = new Map<number, ClosedTab>()
  protected pdf = new PdfViewerHelper()
  protected groups = new Map<number, TabGroup & { spaceId: number }>()
  /**
   * A group may have lost its last tab since pruneGroups last looked (a tab left a group, closed, or went to another
   * space; groups came back from a session). Set wherever that can happen, so a refresh need not walk every tab.
   */
  protected groupsDirty = true
  protected nextGroupId = 1
  /** One empty view shared by every unloaded tab, so they hold no page and no renderer process. */
  protected inert: WebContentsView | null = null
  protected saved = new SavedPages()
  /** The tabs' pictures: small ones in memory, big ones on disk (tabPics.ts). */
  protected pics = new TabPics(join(app.getPath('userData'), 'tab-pictures'))
  protected shownBefore = new Set<number>()

  protected fullscreenId: number | null = null
  protected notice: FullscreenNotice
  protected escHold: NodeJS.Timeout | null = null
  protected lastFind = ''
  /** The saved session (main/sessionDb.ts): read at startup, written by writeSession. */
  protected sessionStore: SessionStore = openSessionStore()
  /** The saved session could not be read as it was written (a crash): an older copy or nothing came back. */
  get sessionRecovered(): boolean {
    return this.sessionStore.source === 'backup' || this.sessionStore.source === 'broken'
  }
  protected sessionTimer: NodeJS.Timeout | null = null
  protected pushTimer: NodeJS.Timeout | NodeJS.Immediate | null = null
  protected pushedAt = 0
  /** Whether the canvas board is moving (canvas:moving): pictures, hover loads and state pushes wait for it. */
  protected motion = new BoardMotion()
  protected stillTimer: NodeJS.Timeout | null = null
  protected stillWaiters: Array<() => void> = []
  /** Tabs loading because the pointer rested on them (prewarm): a few at a time, none while the board moves. */
  protected preloads = new PreloadQueue()
  /** Tabs opened in the background: a few load at a time, the rest wait unloaded (shared/backgroundLoads.ts). */
  protected bgLoads = new BackgroundLoads()
  protected message: { id: number; text: string } | null = null
  protected messageId = 0
  protected messageTimer: NodeJS.Timeout | undefined
  protected torIdleTimer: NodeJS.Timeout | undefined

  constructor(
    protected win: BrowserWindow,
    protected session: Session,
    /** In-memory session for private tabs: nothing in it outlives them. */
    protected privateSession: Session,
    protected deps: {
      settings: SettingsStore
      /** A normal tab's icon: it may be kept on disk (FaviconCache). */
      favicons?: { allow: (url: string | null) => void }
      history: HistoryStore
      bookmarks: BookmarkStore
      spaces: SpaceStore
      dumps: DumpStore
      tor: TorManager
      /** The Chrome user agent, for the few sites that insist on Chrome (the sessions carry the plain one). */
      chromeUa: string
      /** The app icon, for pop-up windows. */
      icon: string
      /** In-memory session whose traffic goes through Tor's local proxy (and nowhere else). */
      torSession: Session
    }
  ) {
    this.activeSpaceId = deps.spaces.activeId()
    this.notice = new FullscreenNotice(win)
    win.on('resize', () => this.applyVisibility())
    // Timers outlive the window while the app quits (an update restarts it): they must not touch it then.
    const timers = [
      setInterval(() => {
        if (this.win.isDestroyed() || !this.win.isFocused()) return
        // a page that changed, or plays media (it changes with no event to say so), gets a fresh picture
        for (const id of this.visibleIds()) {
          const t = this.tabs.get(id)
          if (t && (t.dirty || t.media)) void this.snapshot(id)
          if (t?.dirty) this.edgesSoon() // a page that changed may have changed colour at its edge
        }
      }, THUMB_INTERVAL_MS),
      setInterval(() => this.sweepMemory(), MEMORY_SWEEP_MS)
    ]
    for (const t of timers) t.unref()
    win.once('closed', () => timers.forEach(clearInterval))
    this.taskbar = new TaskbarAttention(win)
    // Coming back to the window is looking at the tabs on screen: what waited in them is seen.
    win.on('focus', () => this.refresh())
  }

  /**
   * What web pages are told (light or dark) changed: a space switched, its mode picked, the system's (index.ts, from
   * SpaceStore). Not the window going dark for a private or Tor tab: pages never follow that.
   */
  pageThemeChanged(): void {
    this.applyDarkening()
    this.edgesSoon(400) // a page that follows dark mode repaints in other colours
  }

  // ---- queries ----

  initialData(): InitialData {
    const thumbs: Record<number, string> = {}
    for (const [id, t] of this.tabs) if (t.thumb) thumbs[id] = this.thumbLink(id, false)
    // The state as it is now, sent on as a patch first when it changed: what is handed back is exactly what the
    // patches have reached, so the window carries on from it with the next one (see TabsMirror).
    const changed = this.patcher.diff(this.state())
    if (changed && !this.win.isDestroyed()) this.win.webContents.send('tabs:patch', changed)
    const { state, v } = this.patcher.snapshot()!
    return { state, v, thumbs, canvas: this.startCanvas }
  }

  /** What went to the window last, to patch from (pushNow). */
  protected patcher = new TabsPatcher()

  // Pictures go to the window as panes-thumb:// addresses (served by thumbFor), not as data addresses: a picture is
  // tens of kilobytes of base64, a third bigger than its bytes, copied through IPC and every React prop that held it.
  protected thumbVer = new Map<number, number>()

  /** The window's address for a tab's picture; `fresh`: the picture changed (a new version, so a new address). */
  protected thumbLink(id: number, fresh: boolean): string {
    const v = (this.thumbVer.get(id) ?? 0) + (fresh || !this.thumbVer.has(id) ? 1 : 0)
    this.thumbVer.set(id, v)
    return `panes-thumb://t/${id}/${v}`
  }

  /** A tab's new picture: kept (on disk if big, never for a private or Tor tab) and the window told. */
  protected setThumb(id: number, t: Tab, jpeg: Buffer): void {
    this.pics.set(id, jpeg, !t.private && !t.tor)
    t.thumb = true
    this.send('tabs:thumb', id, this.thumbLink(id, true))
    if (!t.private && !t.tor) this.onPicture?.()
  }
  /** A normal tab's picture changed (the board keeps its pictures on disk for the next start: main/ai/canvas.ts). */
  onPicture: (() => void) | null = null

  /** The session was saved with the board up: it comes back on the board (see restoreOrNew), until it is left. */
  protected startCanvas = false

  /**
   * The tabs' state as the window shows it. Every tab is gone through once, and each page is asked its address,
   * title and the rest once (see readPages): unloaded tabs all show the one inert view, and asking each of thousands
   * of them the same questions, four times over, was most of the cost of a push.
   */
  protected state(): TabsState {
    // Every space's tabs, not only this one's: the space avatars carry what waits in the others.
    const now = Date.now()
    const read = this.readPages()
    // one lookup a tab (BookmarkStore.has goes through every bookmark)
    const bookmarked = new Set(this.deps.bookmarks.list().map((b) => b.url))
    const waiting: Array<{ id: number; spaceId: number; attention: TabAttention }> = []
    const tabs: TabInfo[] = []
    const spaceAudio: TabsState['spaceAudio'] = {}
    // now playing, every space (shared/nowPlaying.ts): the list kept here, shown the same in every view
    const facts: PlayingFacts[] = []
    let torTabs = 0
    for (const [id, t] of this.tabs) {
      if (t.tor) torTabs++
      const p = read(t)
      if (!p) continue
      const sounding = this.soundingRead(t, p, now)
      const attention = tabAttention(
        t.attention,
        { url: p.url, title: p.title, capture: t.capture, audible: sounding },
        now
      )
      waiting.push({ id, spaceId: t.spaceId, attention })
      if (t.spaceId === this.activeSpaceId)
        tabs.push(this.tabInfo(id, t, p, sounding, attention, bookmarked))
      const cur = (spaceAudio[t.spaceId] ??= { playing: false, muted: false })
      if (sounding && !p.muted) cur.playing = true
      else if (p.muted) cur.muted = true
      facts.push({
        id,
        sounding,
        muted: this.silencedRead(t, p),
        media: !t.unloaded && t.media,
        call: isCapturing(t.capture)
      })
    }
    this.playing = nextPlaying(this.playing, facts)
    const nowPlaying: PlayingTab[] = []
    for (const id of shownPlaying(this.playing, facts)) {
      const t = this.tabs.get(id)
      const p = t && read(t)
      if (!t || !p) continue
      const url = p.url || t.pending?.url || t.firstUrl
      const title = p.title || t.pending?.title || ''
      nowPlaying.push({
        id,
        spaceId: t.spaceId,
        url,
        title,
        aiTitle: this.aiTitle?.({ url, title, private: t.private, tor: t.tor }) ?? null,
        favicon: this.shownIcon(t),
        private: t.private,
        tor: t.tor,
        audible: this.soundingRead(t, p, now),
        muted: this.silencedRead(t, p),
        playing: !t.unloaded && t.media,
        capture: t.capture
      })
    }
    const tor = this.deps.tor.get()
    return {
      tabs,
      nowPlaying,
      activeId: this.activeId,
      layout: this.layout,
      spaces: this.deps.spaces.list(),
      spaceAudio,
      spaceAttention: spaceAttention(waiting),
      tor: {
        state: tor.state,
        progress: tor.progress,
        message: tor.message,
        tabs: torTabs
      },
      notice: this.message,
      screenKind: this.boardKind(),
      activeSpaceId: this.activeSpaceId,
      tabGroups: [...this.groups.values()]
        .filter((g) => g.spaceId === this.activeSpaceId)
        .map(({ id, name, color, collapsed }) => ({ id, name, color, collapsed }))
    }
  }

  /** One tab as the window shows it (see state). */
  private tabInfo(
    id: number,
    t: Tab,
    p: PageRead,
    audible: boolean,
    attention: TabAttention,
    bookmarked: ReadonlySet<string>
  ): TabInfo {
    // The error page stands in for the page that failed, so the address bar keeps showing that one.
    // What was entered shows from the moment it is entered, as in Chrome, not the page being left or about:blank,
    // until the new page commits (then it is the address the page really has, after redirects).
    const going = t.navUrl && p.loading && !t.failed ? t.navUrl : null
    const url =
      t.torTarget || going || (t.failed ? t.failed.url : p.url || t.pending?.url || t.firstUrl)
    const here = p.url
    return {
      id,
      playing: !t.unloaded && t.media,
      url,
      title:
        (going && (here === '' || here === 'about:blank') ? displayHost(going) : p.title) ||
        t.pending?.title ||
        '',
      favicon: this.shownIcon(t),
      loading: !!t.torTarget || p.loading,
      groupId: t.groupId,
      private: t.private,
      tor: t.tor,
      pinned: t.pinned,
      capture: t.capture,
      pip: this.pipId === id,
      unloaded: t.unloaded,
      usedAt: t.usedAt,
      openedAt: t.openedAt,
      ...(t.opener !== null && this.tabs.has(t.opener) ? { opener: t.opener } : {}),
      audible,
      muted: p.muted,
      attention,
      aiTitle: this.aiTitle?.({ url, title: p.title, private: t.private, tor: t.tor }) ?? null,
      bookmarked: bookmarked.has(url),
      canGoBack: p.back,
      canGoForward: p.forward
    }
  }

  /**
   * A reader of what state() needs from a tab's page, which asks each page once however many tabs show it (every
   * unloaded tab shows the one inert view). Null for a tab whose page is being torn down, as liveContents.
   */
  protected readPages(): (t: Tab) => PageRead | null {
    const reads = new Map<WebContents, PageRead | null>()
    return (t) => {
      const wc = viewContents(t.view)
      if (!wc) return null
      let r = reads.get(wc)
      if (r === undefined) {
        r = wc.isDestroyed()
          ? null
          : {
              url: wc.getURL(),
              title: wc.getTitle(),
              loading: wc.isLoading(),
              audible: wc.isCurrentlyAudible(),
              muted: wc.audioMuted,
              back: wc.navigationHistory.canGoBack(),
              forward: wc.navigationHistory.canGoForward()
            }
        reads.set(wc, r)
      }
      return r
    }
  }

  /** sounding() (navigation.ts) from a page read once (readPages). The two must say the same. */
  private soundingRead(t: Tab, p: PageRead, now: number): boolean {
    return p.audible || (t.media && now - t.lastSoundAt < SOUND_HOLD_MS)
  }

  /** silenced() (navigation.ts) from a page read once (readPages). The two must say the same. */
  private silencedRead(t: Tab, p: PageRead): boolean {
    return (
      p.muted ||
      pageSilenced({
        mediaQuiet: !t.unloaded && t.media && t.quiet,
        audible: p.audible,
        capturing: inCall(t.capture)
      })
    )
  }

  /** Ids of the active space's tabs, in display order. */
  protected own(): number[] {
    return [...this.tabs].filter(([, t]) => t.spaceId === this.activeSpaceId).map(([id]) => id)
  }

  /** Close the tab showing one of Panes' own pages (the welcome page, once it is done with). */
  closeInternal(page: string): void {
    for (const [id, t] of [...this.tabs]) {
      if (liveContents(t)?.getURL().startsWith(`panes://${page}`)) this.close(id)
    }
  }

  /** Let the user click an element on the active page; reports its selector, or null if they cancelled. */
  pickElement(done: (selector: string | null) => void): void {
    const tab = this.current()
    const wc = tab && liveContents(tab)
    if (!wc) return done(null)
    const onMessage = (e: { message: string }): void => {
      if (!e.message.startsWith(ZAP_PREFIX)) return
      wc.off('console-message', onMessage)
      done(e.message.slice(ZAP_PREFIX.length) || null)
    }
    wc.on('console-message', onMessage)
    wc.focus() // so Esc reaches the page
    wc.executeJavaScript(ZAP_SCRIPT, true).catch(() => {
      wc.off('console-message', onMessage)
      done(null)
    })
  }

  /** Tabs of a space that are not in a group or pinned and not private (what a group suggestion is made from). */
  groupCandidates(spaceId: number): Array<{ id: number; url: string; title: string }> {
    const out: Array<{ id: number; url: string; title: string }> = []
    for (const [id, t] of this.tabs) {
      if (t.spaceId !== spaceId || t.pinned || t.private || t.groupId !== null) continue
      const wc = liveContents(t)
      if (!wc || t.unloaded) continue
      out.push({ id, url: wc.getURL(), title: wc.getTitle() })
    }
    return out
  }

  /** Every tab with a page in it (any kind), for the AI to catch up on pages opened before it was switched on. */
  loadedPages(): Array<{
    id: number
    url: string
    title: string
    private: boolean
    tor: boolean
    wc: WebContents
  }> {
    const out: ReturnType<TabsBase['loadedPages']> = []
    for (const [id, t] of this.tabs) {
      const wc = liveContents(t)
      if (!wc || t.unloaded || t.failed) continue
      out.push({ id, url: wc.getURL(), title: wc.getTitle(), private: t.private, tor: t.tor, wc })
    }
    return out
  }

  /**
   * Every tab of the space on screen, for the chat panel: its address and title (a tab that is not loaded still has
   * both), whether it is the one shown, and its page when it has one. Private and Tor tabs are in the list because
   * the caller needs to know to leave them out (the chat policy does).
   */
  aiTabs(): Array<{
    id: number
    url: string
    title: string
    active: boolean
    private: boolean
    tor: boolean
    audible: boolean
    wc: WebContents | null
  }> {
    const out: ReturnType<TabsBase['aiTabs']> = []
    for (const [id, t] of this.tabs) {
      if (t.spaceId !== this.activeSpaceId) continue
      const wc = t.unloaded ? null : liveContents(t)
      out.push({
        id,
        url: t.pending?.url || wc?.getURL() || t.firstUrl,
        title: t.pending?.title || wc?.getTitle() || '',
        active: id === this.activeId,
        private: t.private,
        tor: t.tor,
        audible: !!wc && !wc.isDestroyed() && wc.isCurrentlyAudible(),
        wc
      })
    }
    return out
  }

  /** The active tab's page, space and session: what the site settings panel is about. */
  activeSite(): ActiveSite | null {
    const tab = this.pageTab()
    const wc = tab && liveContents(tab)
    if (!tab || !wc) return null
    return {
      url: tab.failed ? tab.failed.url : wc.getURL(),
      title: wc.getTitle(),
      favicon: this.shownIcon(tab),
      loading: wc.isLoading(),
      spaceId: tab.spaceId,
      contentsId: wc.id,
      session: this.sessionFor(tab),
      kind: kindOf(tab),
      capture: tab.capture
    }
  }

  /** Whether a page is a tab shown live to a shared space (its watchers see it, a guest may drive it). */
  isLiveShared(wc: WebContents): boolean {
    for (const id of this.liveShared) {
      const t = this.tabs.get(id)
      if (t && liveContents(t) === wc) return true
    }
    return false
  }

  /** A tab's page that is not on screen (a background tab). Anything that is not a tab's page is not hidden. */
  isHidden(wc: WebContents): boolean {
    const visible = new Set(this.onScreenIds())
    for (const [id, t] of this.tabs) if (liveContents(t) === wc) return !visible.has(id)
    return false
  }

  /**
   * Put each page's boost (a dark mode and tint set for its site in its space) into the page. A style
   * sheet only lives as long as the document, so this runs on every new page and after every change.
   */
  applyBoosts(): void {
    for (const tab of this.tabs.values()) void this.applyBoost(tab)
  }

  /**
   * Put the page's current boost in place of the last one. Edits arrive many times a second (a slider being
   * dragged), and swapping a style sheet is asynchronous: run one swap at a time per tab, and when more
   * edits arrive meanwhile just do one more swap with the newest, or sheets pile up and an old one can win.
   */
  protected async applyBoost(tab: Tab): Promise<void> {
    if (tab.boosting) {
      tab.boostAgain = true
      return
    }
    tab.boosting = true
    try {
      do {
        tab.boostAgain = false
        const wc = liveContents(tab)
        if (!wc || tab.unloaded) return
        const key = siteKey(wc.getURL())
        // a private or Tor tab's boosts are its kind's own, in memory (main/privateSessions.ts)
        const theme = !key
          ? undefined
          : tab.private
            ? kindSites.of(tab.tor ? 'tor' : 'private').boosts[boostKey(tab.spaceId, key)]
            : this.deps.spaces.get(tab.spaceId)?.sites[key]
        const css = theme ? siteThemeCss(theme) : ''
        try {
          if (tab.boostKey) await wc.removeInsertedCSS(tab.boostKey)
          tab.boostKey = null
          tab.boostKey = css ? await wc.insertCSS(css, { cssOrigin: 'user' }) : null
        } catch {
          tab.boostKey = null // the page went away mid-call
        }
      } while (tab.boostAgain)
    } finally {
      tab.boosting = false
    }
  }

  /** A page is up in the tab view (not the board, nothing laid over the pages): the touchpad swipes act on it. */
  pageShowing(): boolean {
    return !this.canvasMode && !this.overlay && this.current() !== null
  }

  /**
   * The page a sideways touchpad swipe goes back or forward in, and where it sits: the tab on screen, or on the board
   * the page live in the preview (the pane last used, in a split). Null when no page is on screen to swipe.
   */
  swipeTarget(): { wc: WebContents; rect: Rect; preview: boolean } | null {
    if (this.overlay || this.fullscreenId !== null) return null
    if (!this.canvasMode) {
      const t = this.current()
      const wc = t ? liveContents(t) : null
      const rect = this.activeRect()
      return wc && rect ? { wc, rect, preview: false } : null
    }
    if (!this.previewOpen) return null
    const id = this.pageTabId()
    if (id === null) return null
    const rect = id === this.liveId ? this.liveRect : (this.companions.get(id) ?? null)
    const t = this.tabs.get(id)
    const wc = t ? liveContents(t) : null
    return wc && rect ? { wc, rect, preview: true } : null
  }

  /**
   * Where a tab's page is shown now: its pane in the tab view; on the board, its place in the preview (the page, or a
   * split's other page). A picture is the size of where it was shown, not of the tab view's pane.
   */
  protected shownRect(id: number): Rect | null {
    if (!this.canvasMode) return this.rects[id] ?? null
    return id === this.liveId ? this.liveRect : (this.companions.get(id) ?? null)
  }

  /**
   * The pages of the split on screen, where they sit in the window: the tab view's panes, or the board preview's
   * split (its page and the others beside it). Empty when no split is on screen. For the split headers on hover.
   */
  splitPageRects(): Array<{ id: number; rect: Rect }> {
    if (this.canvasMode) {
      if (!this.previewOpen || this.liveId === null || !this.liveRect || this.companions.size === 0)
        return []
      return [
        { id: this.liveId, rect: this.liveRect },
        ...[...this.companions].map(([id, rect]) => ({ id, rect }))
      ]
    }
    const group = this.layout ? leaves(this.layout) : []
    if (group.length < 2 || this.activeId === null || !group.includes(this.activeId)) return []
    return group.flatMap((id) => (this.rects[id] ? [{ id, rect: this.rects[id] }] : []))
  }

  /** Where the page on screen sits, for cards that hang off its corner: on the board, the one live in the preview. */
  pageRect(): Rect | null {
    return this.canvasMode ? (this.previewOpen ? this.liveRect : null) : this.activeRect()
  }

  /** Where the active tab's page sits in the window, for things that hang off its corner. */
  activeRect(): Rect | null {
    return this.activeId === null ? null : (this.rects[this.activeId] ?? null)
  }

  protected current(): Tab | null {
    return this.activeId === null ? null : (this.tabs.get(this.activeId) ?? null)
  }

  /** The page that page actions are for: the canvas preview's while it is open (none if it has no tab), else current. */
  /** pageTab's id (see pageTab). */
  protected pageTabId(): number | null {
    const t = this.pageTab()
    for (const [id, x] of this.tabs) if (x === t) return id
    return null
  }

  /**
   * The web page in front of the person, for screen time: the tab view's page, or the board preview's (the board itself
   * with no page open shows none). Never a private or Tor tab, nor one let go.
   */
  inFront(): { id: number; url: string; playing: boolean } | null {
    if (this.overlay || (this.canvasMode && !this.previewOpen)) return null
    const id = this.pageTabId()
    const t = id === null ? undefined : this.tabs.get(id)
    if (id === null || !t || t.private || t.tor || t.unloaded) return null
    const wc = liveContents(t)
    if (!wc || wc.isDestroyed()) return null
    return { id, url: wc.getURL(), playing: t.media && !wc.audioMuted }
  }

  protected pageTab(): Tab | null {
    if (!this.canvasMode || !this.previewOpen) return this.current()
    const f = this.previewFocus
    const id =
      f !== null && (f === this.liveId || this.companions.has(f))
        ? f
        : (this.liveId ?? this.previewTab)
    return id === null ? null : (this.tabs.get(id) ?? null)
  }

  /** Tabs whose views are on screen: the whole tiled group when the active tab is in one, else just the active tab. */
  protected visibleIds(): number[] {
    if (this.activeId === null) return []
    const group = this.layout ? leaves(this.layout) : []
    return group.includes(this.activeId) ? group : [this.activeId]
  }

  /**
   * The tabs whose page the person sees now: the tab view's tab (or split), or on the canvas board only the page open
   * in its preview and the cards playing live. The tab view's tab is not loaded or kept for the board's sake.
   */
  protected onScreenIds(): number[] {
    if (!this.canvasMode) return this.visibleIds()
    const ids = new Set([...this.streaming, ...this.companions.keys()])
    if (this.liveId !== null) ids.add(this.liveId)
    return [...ids]
  }

  protected isBlank(tab: Tab): boolean {
    const wc = liveContents(tab)
    return !wc || (!tab.hasUrl && wc.getURL() === '')
  }

  /** Pages Panes closed itself (a tab closed or unloaded): their going is not the page closing its own tab. */
  protected closedByUs = new WeakSet<WebContents>()
  /** Pages asked to unload for a close (see close's `ask`), and those whose person chose to stay on them. */
  protected unloadAsked = new WeakSet<WebContents>()
  protected unloadStayed = new WeakSet<WebContents>()

  /**
   * Close a tab. `ask`: the person closed it (a close button, Ctrl+W), so the page may ask to stay first, as in
   * Chrome (unsaved work): it runs its beforeunload, and the tab goes once the page has gone (the destroyed handler in
   * wire closes it then), or stays if they choose to. A page that does not answer in time is closed anyway.
   */
  /** closeMany is running: refresh waits for it (see refresh). */
  protected holdRefresh = 0
  protected refreshHeld = false

  /** While the light or dark scheme flips under the pages, they stay out of sight behind their pictures. */
  protected settling = false
  protected settleTimer: NodeJS.Timeout | null = null

  /** Panes' own question card (PermissionManager.confirm), set by index.ts: closing a page with unsaved changes. */
  confirm:
    | ((
        c: {
          title: string
          detail?: string
          choices: Array<{ label: string; tone?: 'primary' | 'danger' }>
          image?: string
          align?: 'end'
        },
        wc: WebContents | null
      ) => Promise<number | null>)
    | null = null

  /** Set by the floating find bar (findFloat.ts): Ctrl+F in the tab view opens it, over the page. */
  onFind: (() => void) | null = null
  /** And told each search's result, and each time the pages are laid out again (it follows its page). */
  onFindResult: ((r: { active: number; matches: number }) => void) | null = null
  onLayout: (() => void) | null = null
  /** A page's saved copy standing in over its offline error page (main/offlineCopies.ts), once drawn; else null. */
  offlineCopyOf: ((wc: WebContents) => WebContentsView | null) | null = null

  /** A shared space's invite link: joined (main/share.ts) instead of opened as a page. True when it was one. */
  inviteHandler: ((url: string) => boolean) | null = null
  /** After Ctrl+T: typing keys are kept from where they land and sent to the window's field (see handleKey). */
  protected typeAhead: Keeping = NOT_KEEPING
  /** A search field is open in the window (SearchPalette): pages may not take the keyboard from it (see wire). */
  searchField = false

  /** The window has handled the keys sent after Ctrl+T up to `seq` and wants no more (shared/typeAhead keepDone). */
  typeAheadDone(seq: number): void {
    this.typeAhead = keepDone(this.typeAhead, seq)
  }

  /** A free path for a file in the download folder (DownloadManager.pathFor), set by index.ts. */
  savePath: ((filename: string) => string) | null = null

  /** Toasts shown for workers' notifications, held until done (a toast let go of loses its click). */
  protected workerToasts = new Set<Notification>()

  /** `sharp`: the pictures stand in for the pages on screen, so they must match them pixel for pixel. */
  /** The page views are shifted right and down by this much, at their own size (the window clips what runs off). */
  protected slideX = 0
  protected slideY = 0
  /** The views on screen that follow the slide, at their place without it (see setSlide). */
  protected slid = new Map<TabView, Rect>()

  /**
   * The preview's page steps aside for a popover over it (the bell, the address): parked out of the window at its own
   * size, still showing to its page. Taken off the window instead, the page was hidden and came back as a page shown
   * again: it laid itself out anew and its parts moved (YouTube). Coming back is now only a move.
   */
  /** Pages under an overlay that leaves them in view wait in the corner still painting (see PanesApi.setOverlayLive). */
  protected overlayLive = false

  /**
   * Hosts whose https: did not work this run (HTTPS-first): they load on http: without trying again. ponytail: kept
   * for the run only; after a restart such a host is tried over https: once more (one failed attempt each).
   */
  protected httpOnly = new Set<string>()
  protected sharpWant = new Map<number, number>()
  protected sharpening = false

  /** One capture of a tab at a time: two would each show it out of sight and hide it under the other. */
  protected hiddenShots = new Map<number, Promise<void>>()

  protected groupOf = (id: number): number | null => this.tabs.get(id)?.groupId ?? null

  /** Clearing browsing data: the pages saved to disk go too. */
  clearSavedPages = (): Promise<void> => this.saved.clear()
  /** The pages saved to disk, for the offline copies shown over an error page (main/offlineCopies.ts). */
  savedPages = (): SavedPages => this.saved

  /** Whether a site may send notifications (set by main/index.ts from the permission answers). */
  notifies: (url: string) => boolean = () => false

  protected readonly pushNow = (): void => {
    if (this.pushTimer) {
      clearTimeout(this.pushTimer as NodeJS.Timeout)
      clearImmediate(this.pushTimer as NodeJS.Immediate)
      this.pushTimer = null
    }
    if (this.win.isDestroyed()) return
    this.pushedAt = Date.now()
    const state = this.state()
    // only what changed since the last push (shared/tabPatch.ts); a push that changed nothing still goes, as a signal
    this.win.webContents.send('tabs:patch', this.patcher.diff(state, true))
    this.taskbar.update(windowAttention(state.spaceAttention))
    this.onRefresh?.()
    // what is on screen decides (boardKind): a private tab behind the board left the whole space dark, for good. The
    // welcome tour is not forced dark: it wears the light or dark picked for the space being set up (Welcome.tsx).
    const kind = this.boardKind()
    this.deps.spaces.setThemeOverride(kind !== 'normal' ? 'dark' : null)
    if (kind !== this.shownKind) {
      this.shownKind = kind
      this.onFrontKind?.(kind)
    }
  }

  // ---- defined in the parts above (src/main/tabs/*.ts and tabs.ts), called from here ----

  abstract addToGroup(tabId: number, groupId: number): void
  abstract applyDarkening(): void
  protected abstract applyVisibility(): void
  abstract edgesSoon(delay?: number): void
  abstract askAi(text: string | null): void
  protected abstract boardBrowsing(spaceId?: number): boolean
  protected abstract captureForCanvas(id: number): Promise<void>
  protected abstract checkPlaying(tab: Tab, wc: WebContents, fallback?: boolean): void
  abstract close(id: number, ask?: boolean): void
  protected abstract command(cmd: UiCommand): void
  abstract dumpTabs(close?: boolean): TabDump | null
  abstract duplicate(id: number, spaceId?: number): number | null
  protected abstract enterSpace(id: number): void
  abstract flushState(): void
  abstract moveTab(id: number, index: number, groupId?: number | null): void
  protected abstract newTabOrCard(): void
  protected abstract openMailto(link: string): void
  abstract printPage(): void
  protected abstract pushSoon(): void
  abstract refresh(): void
  protected abstract say(text: string): void
  protected abstract send(channel: string, ...args: unknown[]): void
  abstract sendFeedback(): void
  protected abstract sessionFor(tab: { private: boolean; tor: boolean }): Session
  abstract setCanvasMode(open: boolean): void
  protected abstract setLayout(next: LayoutNode | null): void
  abstract setPinned(id: number, pinned: boolean): void
  protected abstract showFromNotification(id: number): void
  protected abstract silenced(tab: Tab, wc: WebContents): boolean
  protected abstract snapshot(id: number, sharp?: boolean, leaving?: boolean): Promise<void>
  protected abstract sounding(tab: Tab, wc: WebContents): boolean
  abstract sweepMemory(force?: boolean): number
  abstract limitSoon(): void
  abstract switchSpace(id: number): void
  protected abstract thumbFits(id: number, t: Tab): boolean
  protected abstract unload(id: number): void
  protected abstract wire(id: number, tab: Tab): void
}
