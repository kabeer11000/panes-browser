import {
  app,
  nativeTheme,
  powerMonitor,
  WebContentsView,
  type Session,
  type WebContents
} from 'electron'
import { TAB_GROUPS } from '@shared/tabgroups'
import { browseWith } from '@shared/browse'
import { NO_CAPTURE, NO_HOLD } from '@shared/capture'
import { FRESH_MEMO } from '@shared/attention'
import { isOffscreen, OffscreenPage } from '../offscreenPage'
import { applyIdentity } from '../identity'
import { closePage } from '../closingPage'
import { torIdentity, wantsChromeIdentity, type FixedIdentity } from '@shared/identity'
import { kindOf } from '@shared/tabkind'
import type { PrivateKind } from '@shared/privacy'
import { memoryRoomy, overLoadedLimit, pickPreloads } from '@shared/memory'
import { PRELOAD_LOAD_MAX_MS } from '@shared/preloadQueue'
import { BACKGROUND_LOAD_MAX_MS } from '@shared/backgroundLoads'
import { join } from 'path'
import { leaves, removeTab, remapLayout } from '@shared/layout'
import { landAfterClose } from '@shared/closeNext'
import { recentOthers } from '@shared/ai/previewBar'
import { keepHistory, type NavHistory } from '@shared/navHistory'
import { KeptByInputs } from '@shared/sessionText'
import { savedTime, type SessionRow } from '@shared/sessionRows'
import { homedir, totalmem } from 'os'
import { availableMemory } from '../availableMemory'
import { displayHost, resolveInput } from '@shared/url'
import {
  HOLD_AFTER_READY_MS,
  UNLOAD_WAIT_MS,
  PAINTED_SCRIPT,
  AWAIT_PAINT_MAX_MS,
  VIEW_RADIUS,
  WARM_MAX_MS,
  PRELOAD_START_MS,
  PRELOAD_GAP_MS,
  PRELOAD_IDLE_S,
  TOR_IDLE_MS,
  NOTICE_MS,
  ClosedTab,
  CLOSED_MAX,
  PLACE_SCRIPT,
  placeScript,
  TabView,
  Tab,
  liveContents,
  THAW_PLAY_SCRIPT,
  inFrames,
  historyOf
} from './common'
import { TabsBase } from './base'

/** What every Tor tab says it is (the same as its session's, main/index.ts). */
const TOR_ID = torIdentity(process.versions.chrome)

/**
 * One tab in the saved session (main/sessionDb.ts), keys in the order they are written. Its back/forward list is saved
 * beside it (SessionRow.history), read back only when the tab loads.
 */
interface SessionRecord {
  url: string
  spaceId: number
  title: string
  favicon: string | null
  groupId: number | null
  pinned: boolean
  shown: number
  opened: number
}

/** A tab's saved texts (see TabsLifecycle.sessionTexts and SessionRow). */
interface SessionTexts {
  text: string
  groupId: number | null
  history: string | null | undefined
}

/** Part of TabManager (src/main/tabs.ts): Tab lifecycle: creating, loading, closing. */
export abstract class TabsLifecycle extends TabsBase {
  // ---- tab lifecycle ----

  protected sessionFor(tab: { private: boolean; tor: boolean }): Session {
    return tab.tor ? this.deps.torSession : tab.private ? this.privateSession : this.session
  }

  protected makeView(isPrivate = false, isTor = false): TabView {
    const webPreferences = {
      session: this.sessionFor({ private: isPrivate, tor: isTor }),
      sandbox: true,
      // like Chrome: a page may not start playing sound until you have interacted with it
      autoplayPolicy: 'document-user-activation-required' as const,
      preload: join(__dirname, '../preload/internal.js')
    }
    // Drawn off screen into the window's canvases (experimental, see OffscreenPage): only with the graphics hardware
    // compositing, as the frames are GPU textures.
    // (known before the GPU reports in, unlike liveCardsAllowed: the first tabs are made at startup). Never with a
    // screen reader on: an offscreen page has no accessibility tree for it to read.
    const offscreen =
      this.deps.settings.get().offscreenPages &&
      app.isHardwareAccelerationEnabled() &&
      !app.isAccessibilitySupportEnabled()
    return this.placeView(
      offscreen
        ? new OffscreenPage(this.win, webPreferences)
        : new WebContentsView({ webPreferences })
    )
  }

  /** A tab's view, made or adopted, set up the same way: rounded, hidden, sized to the tab area, in the window. */
  protected placeView(view: TabView): TabView {
    view.setBorderRadius(VIEW_RADIUS)
    view.setBackgroundColor('#ffffff')
    // a page loaded out of sight (pre-loading) lays out at its real size, not 0x0: no second layout when shown
    const at = this.activeRect()
    if (at) view.setBounds(at)
    view.setVisible(false)
    this.wakeForCalls(view.webContents)
    if (!isOffscreen(view)) {
      this.addPageView(view)
      this.onViewAdded?.()
    }
    return view
  }

  /** DevTools for a tab's page: docked beside a native view; in a window of its own for a page drawn off screen. */
  protected toggleDevTools(tab: Tab | null | undefined): void {
    const wc = tab?.view.webContents
    if (!wc || wc.isDestroyed()) return
    if (!isOffscreen(tab.view)) return wc.toggleDevTools()
    if (wc.isDevToolsOpened()) wc.closeDevTools()
    else wc.openDevTools({ mode: 'detach' })
  }

  /**
   * DevTools as Chrome's shortcuts open it: Ctrl+Shift+J on the Console, Ctrl+Shift+C picking an element on the page.
   * Opened first if it is closed (the panel is chosen once its front end has loaded); pressed again while it is open
   * on that panel, it closes, as the plain toggle does.
   */
  protected devToolsAt(tab: Tab | null | undefined, what: 'console' | 'inspect'): void {
    const wc = tab?.view.webContents
    if (!wc || wc.isDestroyed()) return
    const go = (): void => {
      const dt = wc.devToolsWebContents
      if (!dt || dt.isDestroyed()) return
      const js =
        what === 'console'
          ? "DevToolsAPI.showPanel('console')"
          : 'DevToolsAPI.enterInspectElementMode()'
      void dt.executeJavaScript(js).catch(() => undefined)
    }
    if (wc.isDevToolsOpened()) return go()
    wc.once('devtools-opened', () => {
      const dt = wc.devToolsWebContents
      if (!dt) return
      // the front end needs a moment after it opens before its panels can be picked
      if (dt.isLoading()) dt.once('did-finish-load', () => setTimeout(go, 150))
      else setTimeout(go, 150)
    })
    this.toggleDevTools(tab)
  }

  /**
   * A frozen page runs no script and draws nothing: a script sent to it, or a picture asked of it, would wait until
   * it is shown. Every such call wakes it first, here in one place for every caller (it rests again at the next sweep
   * if it is still hidden and idle).
   */
  protected wakeForCalls(wc: WebContents): void {
    const calls = wc as unknown as Record<string, (...args: unknown[]) => unknown>
    for (const name of [
      'executeJavaScript',
      'executeJavaScriptInIsolatedWorld',
      'capturePage',
      'printToPDF'
    ]) {
      const call = calls[name].bind(wc)
      calls[name] = (...args: unknown[]) => {
        const tab = [...this.tabs.values()].find((t) => !t.unloaded && t.view.webContents === wc)
        if (tab?.rest === 'frozen') void this.thaw(tab)
        return call(...args)
      }
    }
  }

  /**
   * Have a tab's page paint a fresh frame out of sight, then let it be shown: placed so that only its transparent
   * rounded corner is inside the window (as captureHidden does), it counts as visible, wakes if frozen, and draws.
   * Its picture shows in its place meanwhile. Done after two animation frames in the page, or WARM_MAX_MS at most.
   * `size`: the size it will be shown at (the canvas preview's slot), else its place in the tab view.
   */
  async warm(id: number, size?: { width: number; height: number }): Promise<void> {
    const t = this.tabs.get(id)
    const wc = t && liveContents(t)
    if (
      !t ||
      !wc ||
      t.unloaded ||
      t.awaiting ||
      t.warming ||
      this.isBlank(t) ||
      wc.isLoadingMainFrame()
    )
      return
    if (t.rest === 'frozen') void this.thaw(t)
    t.warming = true
    t.warmSize = size ?? null
    this.applyVisibility()
    const started = Date.now()
    try {
      await Promise.race([
        wc.executeJavaScript(
          'new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(() => r(1))))',
          false
        ),
        new Promise((r) => setTimeout(r, WARM_MAX_MS))
      ])
    } catch {
      // gone, or navigating: shown as it is
    }
    if (process.env['PANES_DEBUG'])
      console.log('[warm]', wc.getURL().slice(0, 60), Date.now() - started, 'ms')
    t.warming = false
    t.warmSize = null
    if (!this.win.isDestroyed()) this.applyVisibility()
  }

  /**
   * The pointer rests on a tab, so it is likely to be opened next: a frozen page starts running and one that was
   * unloaded starts loading, out of sight, so the click finds it ready.
   */
  prewarm(id: number): void {
    const t = this.tabs.get(id)
    if (!t || this.onScreenIds().includes(id)) return
    if (t.rest === 'frozen') void this.thaw(t)
    if (t.pending && !t.private && !t.tor) {
      // a few at a time and never while the board moves (see shared/preloadQueue.ts): a sweep over a board of 100
      // cards started dozens of loads at once, and panning while they loaded stuttered
      this.preloads.want(id, Date.now())
      this.pumpPreloads()
    }
  }

  /** Start the hover loads that may start now. */
  protected pumpPreloads(): void {
    for (;;) {
      const id = this.preloads.next(Date.now(), this.boardMoving())
      if (id === null) return
      const t = this.tabs.get(id)
      if (!t || !t.pending || t.private || t.tor || this.win.isDestroyed()) {
        this.preloads.done(id)
        continue
      }
      t.lastShownAt = Date.now() // not unloaded again by the next sweep
      this.ensureLoaded(id, t)
      const wc = liveContents(t)
      if (!wc) {
        this.preloads.done(id)
        continue
      }
      let timer: NodeJS.Timeout | undefined = undefined
      let over = false
      const finish = (): void => {
        if (over) return
        over = true
        clearTimeout(timer)
        if (!wc.isDestroyed()) {
          wc.off('did-stop-loading', stopped)
          wc.off('destroyed', finish)
        }
        this.preloads.done(id)
        this.pumpPreloads()
      }
      // the blank page a new view loads first to set its identity up (applyIdentity) is not the page itself
      const stopped = (): void => {
        if (wc.isDestroyed() || !/^(about:blank)?$/.test(wc.getURL())) finish()
      }
      wc.on('did-stop-loading', stopped)
      wc.once('destroyed', finish)
      timer = setTimeout(finish, PRELOAD_LOAD_MAX_MS)
    }
  }

  /**
   * The canvas board started or stopped moving (a pan, fling or zoom). While it moves, the work that costs main a
   * frame waits: pictures of pages (captureHidden), hover loads, and state pushes go out at most every
   * MOVING_PUSH_MS. The board says so again every second of a long move; unsaid, it lapses (MOTION_EXPIRE_MS).
   */
  setBoardMoving(on: boolean): void {
    const now = Date.now()
    this.motion.set(on, now)
    if (this.stillTimer) clearTimeout(this.stillTimer)
    this.stillTimer = null
    if (on) this.stillTimer = setTimeout(() => this.settled(), this.motion.left(now) + 5)
    else this.settled()
  }

  /** Whether the canvas board is moving now. */
  boardMoving(): boolean {
    return this.canvasMode && this.motion.moving(Date.now())
  }

  /** Resolves once the board is still (at once when it is). */
  protected whenStill(): Promise<void> {
    if (!this.boardMoving()) return Promise.resolve()
    return new Promise((resolve) => this.stillWaiters.push(resolve))
  }

  /** The board came to rest (or the word that it moves lapsed): what waited goes ahead. */
  protected settled(): void {
    if (this.boardMoving()) return
    if (this.stillTimer) clearTimeout(this.stillTimer)
    this.stillTimer = null
    const waiting = this.stillWaiters
    this.stillWaiters = []
    for (const go of waiting) go()
    this.flushState()
    this.pumpPreloads()
  }

  /** Let a frozen page run again (without being shown): its caches stay given back. */
  protected thaw(tab: Tab): Promise<void> {
    tab.rest = 'purged'
    const wc = liveContents(tab)
    if (!wc?.debugger.isAttached()) return Promise.resolve()
    const replay = tab.frozePaused
    tab.frozePaused = false
    return wc.debugger
      .sendCommand('Page.setWebLifecycleState', { state: 'active' })
      .catch(() => undefined)
      .then(() => (replay && !wc.isDestroyed() ? inFrames(wc, THAW_PLAY_SCRIPT) : undefined))
      .then(() => {
        // Chromium often says nothing of media starting in a page out of sight: asked, so the island shows it playing
        if (replay && !wc.isDestroyed()) this.checkPlaying(tab, wc)
      })
  }

  /** A page reported its media changing (preload/frame.ts): asked again what plays. */
  mediaChanged(wc: WebContents): void {
    for (const t of this.tabs.values())
      if (liveContents(t) === wc) return t.unloaded ? undefined : this.checkPlaying(t, wc)
  }

  /** Ask a tab's page again what plays (after the island acted on it: a page out of sight may send no event). */
  recheckPlaying(id: number): void {
    const t = this.tabs.get(id)
    const wc = t && liveContents(t)
    if (t && wc && !t.unloaded) this.checkPlaying(t, wc)
  }

  /**
   * Something is about to be done in a tab's page from outside it (the now-playing island): it is running, and counts
   * as just used, so it is not frozen again under the action. Resolves once it runs (what freezing paused playing again).
   */
  async rouse(id: number): Promise<void> {
    const t = this.tabs.get(id)
    if (!t) return
    t.lastShownAt = Date.now()
    if (t.rest === 'frozen') await this.thaw(t)
  }

  protected inertView(): WebContentsView {
    this.inert ??= new WebContentsView({ webPreferences: { sandbox: true } })
    return this.inert
  }

  /** Drop a tab's page. The shared inert view is never closed. */
  protected destroyView(tab: Tab): void {
    if (tab.unloaded) return
    if (!isOffscreen(tab.view) && !this.win.isDestroyed())
      this.win.contentView.removeChildView(tab.view)
    const wc = liveContents(tab) // already gone when the page closed itself
    if (!wc) return
    this.closedByUs.add(wc)
    closePage(wc)
  }

  create(
    input = '',
    activate = true,
    spaceId = this.activeSpaceId,
    lazy?: { title: string; favicon: string | null; history?: NavHistory | null },
    isPrivate = false,
    isTor = false,
    /** A page a script opened (window.open): its view, adopted as it is, still linked to the page that opened it,
     * and the address it is on its way to (it loads that itself; loading it again would drop a form's POST). */
    opened?: { view: TabView; url: string },
    /** The tab it is opened from (see TabInfo.opener): known from its first update, as its card is placed by it. */
    opener?: number
  ): number {
    const url = opened ? '' : resolveInput(input, this.deps.settings.searchUrl(), homedir())
    const id = this.nextId++
    // opened behind the one in front (not a restored tab, not a page a script opened): a few load at a time, the
    // rest wait unloaded for their turn (see shared/backgroundLoads.ts)
    const background = !activate && !!url && !lazy && !opened
    const queued = background && !this.bgLoads.open(id)
    const unloaded = !!(url && (lazy || queued))
    const tab: Tab = {
      view: opened?.view ?? (unloaded ? this.inertView() : this.makeView(isPrivate, isTor)),
      private: isPrivate || isTor,
      tor: isTor,
      torTarget: null,
      navUrl: null,
      capture: NO_CAPTURE,
      captureFrames: new Map(),
      captureHold: NO_HOLD,
      captureTimer: null,
      attention: FRESH_MEMO,
      notes: null,
      identity: null,
      pinned: false,
      favicon: null,
      thumb: false,
      thumbAt: 0,
      thumbSharp: false,
      thumbSize: { w: 0, h: 0 },
      thumbTimer: null,
      dirty: true,
      hasUrl: false,
      shownPage: false,
      spaceId,
      pending: null,
      unloaded,
      lastShownAt: Date.now(),
      groupId: null,
      darkened: false,
      boostKey: null,
      boosting: false,
      media: false,
      quiet: false,
      frozePaused: false,
      lastSoundAt: 0,
      boostAgain: false,
      failed: null,
      flat: false,
      keyLock: false,
      awaiting: false,
      copy: null,
      rest: 'awake',
      warming: false,
      warmSize: null,
      usedAt: 0,
      // a restored tab is not new: only one opened now counts as recent from its opening (the recent tabs rows)
      openedAt: lazy ? 0 : Date.now(),
      opener: null,
      firstUrl: ''
    }
    this.tabs.set(id, tab)
    if (opener !== undefined) this.setOpener(id, opener)
    if (!unloaded) this.wire(id, tab)
    if (opened) {
      tab.hasUrl = true
      tab.navUrl = opened.url
    }

    if (url) {
      tab.hasUrl = true
      if (lazy) {
        tab.pending = { url, title: lazy.title, history: lazy.history }
        tab.favicon = lazy.favicon
        // a normal tab's icon from before (the session, an import): it may be kept on disk too
        if (!tab.private && !tab.tor) this.deps.favicons?.allow(lazy.favicon)
      } else if (queued) tab.pending = { url, title: displayHost(url) || url, history: null }
      else {
        this.go(tab, url)
        this.limitSoon()
        if (background) this.watchBackgroundLoad(id)
      }
    }
    // a space browsed with the canvas (or while the canvas board is open) keeps the person on the board
    const toBoard =
      activate &&
      !!(url || opened) &&
      !tab.private &&
      (this.boardBrowsing(spaceId) || (this.canvasMode && spaceId === this.activeSpaceId))
    if (activate && !toBoard) this.activate(id, true)
    else this.refresh()
    if (toBoard) this.send('canvas:show-tab', id)
    this.flushState() // the caller may hand the new id to the window straight away
    return id
  }

  /**
   * Start loading an address, once the tab has taken on the identity that address wants. A first page that
   * loads before that sees one browser in its user agent and another in its client hints.
   */
  /**
   * How a pop-up (a sign-in window) looks: centred over the browser, the size the page asked for, in the colours
   * of the browser's scheme, with the browser's icon and no menu bar. The title bar stays: it shows the address
   * you are signing in on.
   */
  protected popupOptions(
    features: string,
    session: Session
  ): Electron.BrowserWindowConstructorOptions {
    const asked = (name: string, fallback: number): number => {
      const m = new RegExp(`${name}=(\\d+)`, 'i').exec(features)
      return m ? Number(m[1]) : fallback
    }
    const width = Math.min(Math.max(asked('width', 480), 360), 900)
    const height = Math.min(Math.max(asked('height', 640), 400), 900)
    const at = this.win.getBounds()
    return {
      width,
      height,
      x: Math.round(at.x + (at.width - width) / 2),
      y: Math.round(at.y + (at.height - height) / 3),
      minWidth: 360,
      minHeight: 400,
      parent: this.win,
      autoHideMenuBar: true,
      title: 'Panes',
      icon: this.deps.icon,
      backgroundColor: nativeTheme.shouldUseDarkColors ? '#16161c' : '#ffffff',
      webPreferences: { session, sandbox: true }
    }
  }

  protected identities(tab: { private: boolean; tor: boolean }): {
    plain: string
    chrome: string
    fixed?: FixedIdentity
  } {
    // a Tor tab says one identity whatever the site, never Chrome's or the real platform (shared/identity.ts)
    if (tab.tor) return { plain: TOR_ID.userAgent, chrome: TOR_ID.userAgent, fixed: TOR_ID }
    return { plain: this.sessionFor(tab).getUserAgent(), chrome: this.deps.chromeUa }
  }

  /** `history`: a restored back/forward list to bring back with the page (its current entry is `url`). */
  protected go(tab: Tab, url: string, history?: NavHistory | null): void {
    // A Tor tab with Tor not up yet holds what it was asked to load until Tor is, so a search or address typed while
    // Tor connects neither fails nor has to be typed again. (Tor is started if nothing has started it.)
    if (tab.tor && this.deps.tor.get().state !== 'ready') {
      tab.torTarget = url
      tab.hasUrl = true
      void this.deps.tor.start(this.deps.settings.get().torSnowflake)
      this.refresh()
      return
    }
    tab.navUrl = url
    this.refresh()
    const wc = tab.view.webContents
    const ids = this.identities(tab)
    const plain = (): void => void wc.loadURL(url).catch(() => {}) // ERR_ABORTED on redirects is normal
    // Restoring (scroll and forms kept, from cache) is only allowed as a view's very first load, so it cannot wait
    // for the identity's blank first page: done first, the identity set up after. Only for a page that does not need
    // the Chrome identity from its first request; one that does (Google's) loads afresh below.
    if (history && !tab.identity && wc.getURL() === '' && !wantsChromeIdentity(url)) {
      // set up once the page commits, not once it has loaded: a navigation asked for meanwhile waits on it
      const committed = new Promise<void>((resolve) => {
        const done = (): void => {
          wc.off('did-navigate', done)
          wc.off('did-fail-load', done)
          wc.off('destroyed', done)
          resolve()
        }
        wc.once('did-navigate', done)
        wc.once('did-fail-load', done)
        wc.once('destroyed', done)
      })
      wc.navigationHistory.restore(history).catch(plain)
      tab.identity = committed.then(() =>
        wc.isDestroyed() ? undefined : applyIdentity(wc, ids, url, false)
      )
      return
    }
    const ready = (tab.identity ??= applyIdentity(wc, ids, url))
    void ready.then(() => {
      if (!wc.isDestroyed()) plain() // a view that has loaded a page (the blank one) can no longer restore
    })
  }

  /** `askForAddress`: a blank tab you just opened should take typing straight away; one you merely switched to should not pop the command bar open. */
  activate(id: number, askForAddress = false): void {
    const tab = this.tabs.get(id)
    if (!tab) return
    if (tab.spaceId !== this.activeSpaceId) this.enterSpace(tab.spaceId)
    if (this.activeId !== id) this.left(this.activeId)
    this.activeId = id
    const group = tab.groupId === null ? undefined : this.groups.get(tab.groupId)
    if (group) group.collapsed = false // opening a tab in a folded group unfolds it
    this.refresh()
    this.focusActive(askForAddress)
  }

  /** Tab `id` was opened from `from` (both open, in one space): see TabInfo.opener. */
  setOpener(id: number, from: number | null): void {
    const tab = this.tabs.get(id)
    const src = from === null ? undefined : this.tabs.get(from)
    if (!tab || !src || id === from || src.spaceId !== tab.spaceId) return
    tab.opener = from
    this.pushSoon()
  }

  /** A tab was left for another: closing it later no longer goes back to the tab it was opened from. */
  protected left(id: number | null): void {
    const tab = id === null ? undefined : this.tabs.get(id)
    if (!tab || tab.opener === null) return
    tab.opener = null
    this.pushSoon()
  }

  /**
   * Go to a tab you asked for (the search palette, the assistant, a tab list, the now-playing island). On the board
   * it opens in the preview over its card and the board stays; a tab of another space switches to that space first,
   * then opens there the same way (its board shows it once its card is in, see showNow), or as the tab itself when
   * that space browses with tabs.
   */
  show(id: number): void {
    const tab = this.tabs.get(id)
    if (!tab) return
    const other = tab.spaceId !== this.activeSpaceId
    if (other) this.switchSpace(tab.spaceId)
    // the board stays only in a space browsed with it: one browsed with tabs shows the tab itself
    const board =
      this.canvasMode &&
      (!other ||
        browseWith(this.deps.settings.get().browseWith, this.deps.spaces.get(tab.spaceId)) ===
          'canvas')
    if (board) this.send('canvas:show-tab', id)
    else this.activate(id)
  }

  /**
   * Give the keyboard to what is on screen: a blank tab's address bar lives in the window's own page, anything else
   * is the page itself. Also run once the window first shows, since showing it hands the keyboard to its own page.
   */
  focusActive(askForAddress = false): void {
    const tab = this.current()
    if (!tab) return
    if (this.isBlank(tab)) {
      this.win.webContents.focus()
      if (askForAddress) this.command('focus-address')
    } else if (!this.overlay) {
      tab.view.webContents.focus()
    }
  }

  /**
   * Close several tabs at once (the board's bulk close): each as close(id, true) would, but the window is told once,
   * at the end, instead of after every tab.
   */
  closeMany(ids: number[]): void {
    this.holdRefresh++
    try {
      for (const id of ids) this.close(id, true)
    } finally {
      this.holdRefresh--
    }
    if (this.holdRefresh === 0 && this.refreshHeld) {
      this.refreshHeld = false
      this.refresh()
    }
  }

  close(id: number, ask = false): void {
    const tab = this.tabs.get(id)
    if (!tab) return
    const page = liveContents(tab)
    if (
      ask &&
      page &&
      !tab.unloaded &&
      tab.rest === 'awake' && // a frozen page cannot answer: it would only make the close wait
      /^https?:/i.test(page.getURL())
    ) {
      if (this.unloadAsked.has(page)) return // already asking
      this.unloadAsked.add(page)
      // what it is now, before the page goes (it may be gone by the time the tab is: then nothing could be read)
      const snap = this.captureClosed(id, tab)
      if (snap) {
        this.closingSnap.set(id, snap)
        void page
          .executeJavaScript(PLACE_SCRIPT, false)
          .then((p: { t: unknown; y: unknown } | null) => {
            if (typeof p?.t === 'number' && Number.isFinite(p.t)) snap.media = p.t
            if (typeof p?.y === 'number' && Number.isFinite(p.y)) snap.scroll = Math.max(0, p.y)
          })
          .catch(() => undefined)
      }
      closePage(page, { waitForBeforeUnload: true })
      setTimeout(() => {
        this.unloadAsked.delete(page)
        const stayed = this.unloadStayed.delete(page)
        if (stayed) this.closingSnap.delete(id)
        if (!stayed && !page.isDestroyed() && this.tabs.get(id) === tab) this.close(id)
      }, UNLOAD_WAIT_MS)
      return
    }
    if (this.pipId === id) this.pipId = null // its floating video closes with the page, which may not say so
    const snap = this.closingSnap.get(id) ?? this.captureClosed(id, tab)
    this.closingSnap.delete(id)
    if (snap) {
      this.closedTabs.push(snap)
      if (this.closedTabs.length > CLOSED_MAX) this.closedTabs.shift()
    }

    // the split it was a pane of, as it was on screen (see landAfterClose)
    const split = this.layout ? leaves(this.layout) : []
    if (this.layout) this.setLayout(removeTab(this.layout, id))
    const ids = this.own()
    const idx = ids.indexOf(id)
    if (tab.thumbTimer) clearTimeout(tab.thumbTimer)
    // its picture is kept a moment: a closing card still shows it as it goes
    if (tab.thumb)
      setTimeout(() => {
        this.pics.delete(id)
        this.thumbVer.delete(id)
      }, 30_000).unref()
    this.tabs.delete(id)
    if (tab.groupId !== null) this.groupsDirty = true
    this.dropCopy(tab)
    this.destroyView(tab)
    this.tabGone(tab)

    if (this.activeId !== id) return this.refresh()
    this.activeId = null
    // the other pane of its split, the tab it was opened from (not left since), else the tab used just before it;
    // the one beside it only when none is known (shared/closeNext, the same rule as the board's preview)
    const others = ids.flatMap((o) => {
      const t = o === id ? undefined : this.tabs.get(o)
      return t ? [{ id: o, usedAt: t.usedAt, openedAt: t.openedAt }] : []
    })
    const next =
      landAfterClose(id, {
        recent: recentOthers(others, id, () => true, Infinity),
        opener: tab.opener,
        split,
        can: (o) => this.tabs.has(o) && ids.includes(o)
      }) ??
      ids[idx + 1] ??
      ids[idx - 1]
    if (next !== undefined) this.activate(next)
    else this.create() // never leave the window tab-less
  }

  /** A tab that leaves no trace: its own cookies and storage, gone when the last private tab closes. */
  newPrivateTab(input = ''): number {
    return this.create(input, true, this.activeSpaceId, undefined, true)
  }

  /**
   * A Tor tab opens at once. If Tor is not up yet the tab waits, saying how far Tor has got, while Tor starts in the
   * background, and loads what was asked for the moment it is up. Until then Tor's session has no way out (its proxy
   * points at nothing), so nothing can load outside Tor.
   */
  newTorTab(input = ''): void {
    clearTimeout(this.torIdleTimer)
    if (this.deps.tor.get().state === 'ready') {
      this.create(input, true, this.activeSpaceId, undefined, true, true)
      return
    }
    const id = this.create('', true, this.activeSpaceId, undefined, true, true)
    const tab = this.tabs.get(id)
    if (tab) tab.torTarget = input
    void this.deps.tor.start(this.deps.settings.get().torSnowflake) // already starting: the same attempt
  }

  /** Tor's state changed and its proxy matches it: Tor tabs that were waiting load, and the window is told. */
  torChanged(): void {
    if (this.deps.tor.get().state === 'ready') {
      for (const tab of this.tabs.values()) {
        if (tab.torTarget === null) continue
        const target = tab.torTarget
        tab.torTarget = null
        const url = resolveInput(target, this.deps.settings.searchUrl(), homedir())
        if (!url) continue
        tab.hasUrl = true
        this.go(tab, url)
      }
    }
    this.refresh()
  }

  /**
   * With the last Tor tab closed Tor is left running a while (another may be opened at once), then stopped, so it is
   * not left connected, using the network, with nothing to serve.
   */
  protected torTabsChanged(): void {
    clearTimeout(this.torIdleTimer)
    if ([...this.tabs.values()].some((t) => t.tor)) return
    this.torIdleTimer = setTimeout(() => {
      if (![...this.tabs.values()].some((t) => t.tor)) this.deps.tor.stop()
    }, TOR_IDLE_MS)
    this.torIdleTimer.unref()
  }

  /** Say something short in the window for a few seconds. */
  protected say(text: string): void {
    this.message = { id: ++this.messageId, text }
    clearTimeout(this.messageTimer)
    this.messageTimer = setTimeout(() => {
      this.message = null
      this.refresh()
    }, NOTICE_MS)
    this.messageTimer.unref()
    this.refresh()
  }

  /** Open private tabs, Tor tabs included: never saved, so a restart closes them for good. */
  privateTabCount(): number {
    let n = 0
    for (const t of this.tabs.values()) if (t.private) n++
    return n
  }

  /**
   * A tab is gone (closed, or its space deleted): Tor's idle timer, and the kind's traces once its last tab is gone.
   * Every way a tab leaves goes through here, so a private or Tor session never outlives its tabs.
   */
  protected tabGone(tab: Tab): void {
    if (tab.tor) this.torTabsChanged()
    const kind = kindOf(tab)
    if (kind !== 'normal' && ![...this.tabs.values()].some((t) => kindOf(t) === kind))
      this.kindDone(kind)
  }

  /** The kind's other traces, kept in main (main/index.ts: its permission answers, certificate exceptions...). */
  onKindDone: ((kind: PrivateKind) => void) | null = null

  /**
   * The last private (or the last Tor) tab closed: everything its session kept goes, each kind on its own, so a Tor
   * tab closing does not wipe the private tabs still open, nor the other way round. Its cookies and storage, its
   * cache, the HTTP sign-ins it was given, its open connections (a reused one would link the next tab to this one),
   * and what main keeps for it (onKindDone). For Tor, main also asks for a new identity: fresh circuits.
   */
  protected kindDone(kind: PrivateKind): void {
    const s = kind === 'tor' ? this.deps.torSession : this.privateSession
    void s
      .clearStorageData()
      .then(() => s.clearCache())
      .then(() => s.clearAuthCache())
      .then(() => s.clearHostResolverCache())
      .then(() => s.closeAllConnections())
      .catch(() => undefined)
    this.onKindDone?.(kind)
  }

  /** A tab's title as it shows (its page's, or the one it was saved with while unloaded); '' when unknown. */
  /** A tab's address as it is now (null: no such tab, it closed). */
  /**
   * A tab's address as it is now, for a shared space's room: null when there is no such tab, or it is not a normal tab
   * of that space now (a board's card ids are tab ids from when it was saved, and ids start again each launch: an old
   * card's id can name another space's tab, which must never reach the room).
   */
  tabUrl(id: number, spaceId: number): string | null {
    const t = this.tabs.get(id)
    if (!t || t.spaceId !== spaceId || t.private || t.tor) return null
    const wc = t.unloaded ? null : liveContents(t)
    return t.pending?.url || wc?.getURL() || t.firstUrl
  }

  tabTitle(id: number): string {
    const t = this.tabs.get(id)
    if (!t) return ''
    const wc = t.unloaded ? null : liveContents(t)
    return t.pending?.title || wc?.getTitle() || ''
  }

  /** A tab as it is now, to bring back after it closes (never a private or Tor one); null when there is nothing. */
  protected captureClosed(id: number, tab: Tab): ClosedTab | null {
    if (tab.private || tab.tor) return null
    const wc = tab.unloaded ? null : liveContents(tab)
    const url = tab.pending?.url || wc?.getURL() || ''
    if (!url) return null
    return {
      id,
      url,
      title: tab.pending?.title || wc?.getTitle() || '',
      favicon: tab.favicon,
      history: (wc && historyOf(wc)) || this.historyFor(id, tab),
      spaceId: tab.spaceId,
      media: null,
      scroll: 0,
      index: [...this.tabs]
        .filter(([, t]) => t.spaceId === tab.spaceId)
        .findIndex(([i]) => i === id),
      groupId: tab.groupId
    }
  }

  /**
   * Ctrl+Shift+T: the last tab closed, as it was: its pages with their scroll and forms (restored, not loaded again),
   * its video at the same moment, in its space. On the board it opens in the preview, its card where it was.
   */
  reopenClosed(): void {
    const c = this.closedTabs.pop()
    if (!c) return
    const spaceId = this.deps.spaces.get(c.spaceId) ? c.spaceId : this.activeSpaceId
    const onBoard = this.canvasMode && spaceId === this.activeSpaceId
    if (onBoard) this.send('canvas:reopen-at', c.id) // its card goes back to where the closed one was
    const id = this.create(c.url, !onBoard, spaceId, {
      title: c.title,
      favicon: c.favicon,
      history: c.history
    })
    if (onBoard) this.send('canvas:show-tab', id)
    // back in its place among the tabs, and in its group while the group is still there
    if (c.index >= 0 && spaceId === c.spaceId && spaceId === this.activeSpaceId) {
      const group = c.groupId !== null ? this.groups.get(c.groupId) : undefined
      this.moveTab(id, c.index, group && group.spaceId === spaceId ? group.id : undefined)
    }
    if (c.media !== null || c.scroll > 0) this.placeWhenReady(id, c.media, c.scroll)
  }

  /** Its scroll and its video's moment back once the page can take them (tried for a while: both come late). */
  protected placeWhenReady(id: number, t: number | null, y: number): void {
    let tries = 0
    const timer = setInterval(() => {
      const tab = this.tabs.get(id)
      const wc = tab && !tab.unloaded ? liveContents(tab) : null
      if (!tab || ++tries > 40) return clearInterval(timer)
      if (!wc || wc.isLoading()) return
      void wc
        .executeJavaScript(placeScript(t === null ? null : Math.round(t * 10) / 10, y), false)
        .then((done) => done === true && clearInterval(timer))
        .catch(() => undefined)
    }, 500)
  }

  step(delta: 1 | -1): void {
    const ids = this.own()
    if (ids.length < 2 || this.activeId === null) return
    const i = ids.indexOf(this.activeId)
    this.activate(ids[(i + delta + ids.length) % ids.length])
  }

  protected activateIndex(i: number): void {
    const ids = this.own()
    const id = i === 8 ? ids[ids.length - 1] : ids[i] // Ctrl+9 jumps to the last tab
    if (id !== undefined) this.activate(id)
  }

  /**
   * A background tab's load (see shared/backgroundLoads.ts): once it ends (loaded, failed, closed, or given up after
   * BACKGROUND_LOAD_MAX_MS), the next tab waiting its turn starts, if it still waits unloaded, is not on screen (shown,
   * it loaded then) and the loaded-tab limit has room.
   */
  protected watchBackgroundLoad(id: number): void {
    const tab = this.tabs.get(id)
    const wc = tab ? liveContents(tab) : null
    let over = false
    let timer: NodeJS.Timeout | undefined = undefined
    const finish = (): void => {
      if (over) return
      over = true
      clearTimeout(timer)
      if (wc && !wc.isDestroyed()) {
        wc.off('did-stop-loading', stopped)
        wc.off('destroyed', finish)
      }
      if (this.win.isDestroyed()) return
      const st = this.deps.settings.get()
      let loaded = 0
      for (const t of this.tabs.values()) if (!t.unloaded && !t.pending) loaded++
      const shown = new Set(this.onScreenIds())
      const next = this.bgLoads.done(id, (n) => {
        const t = this.tabs.get(n)
        return (
          !!t?.pending &&
          !shown.has(n) &&
          !overLoadedLimit(loaded + 1, st.maxLoadedTabs, st.memorySaver)
        )
      })
      const t = next === null ? undefined : this.tabs.get(next)
      if (next === null || !t) return
      this.ensureLoaded(next, t)
      this.watchBackgroundLoad(next)
    }
    if (!wc) return finish()
    // the blank page a new view loads first to set its identity up (applyIdentity) is not the page itself
    const stopped = (): void => {
      if (wc.isDestroyed() || !/^(about:blank)?$/.test(wc.getURL())) finish()
    }
    wc.on('did-stop-loading', stopped)
    wc.once('destroyed', finish)
    timer = setTimeout(finish, BACKGROUND_LOAD_MAX_MS)
    timer.unref()
  }

  /** Start loading a restored tab. Called whenever a tab is about to be shown. */
  protected ensureLoaded(id: number, tab: Tab): void {
    if (!tab.pending) return
    const { url } = tab.pending
    const history = this.historyFor(id, tab)
    this.unreadHistory.delete(id) // from now on read from the page
    tab.pending = null
    if (tab.unloaded) {
      tab.view = this.makeView(tab.private, tab.tor)
      tab.identity = null // a new page: its identity is set up again (see go)
      tab.flat = false
      tab.unloaded = false
      this.wire(id, tab)
    }
    // the saved copy starts loading first: from disk it is drawn long before the live page. Only for a tab with no
    // picture of its own: over its picture it was a third look between the picture and the page (picture, half-drawn
    // copy, page), two jumps where one will do
    if (!tab.private && !tab.tor && !tab.thumb) this.openCopy(tab, url)
    this.load(tab, url, history)
    this.limitSoon()
  }

  /** Show the tab's page as saved to disk while the live one loads (see SavedPages): dropped once that has drawn. */
  protected openCopy(tab: Tab, url: string): void {
    const opened = this.saved.open(url, () => {
      const copy = tab.copy
      if (!copy || copy.view !== opened?.view || !tab.awaiting) return
      copy.ready = true
      void copy.scrolled().then((y) => (copy.y = y))
      this.applyVisibility()
    })
    if (!opened) return
    this.addPageView(opened.view)
    this.onViewAdded?.()
    tab.copy = { ...opened, ready: false, y: null }
  }

  /**
   * The live page has drawn: the saved copy goes. Scrolled meanwhile, the live page is taken to the same place
   * first, so reading carries on where it was.
   */
  protected dropCopy(tab: Tab): void {
    const copy = tab.copy
    if (!copy) return
    tab.copy = null
    const close = (): void => {
      if (copy.view.webContents.isDestroyed()) return
      this.win.contentView.removeChildView(copy.view)
      copy.view.webContents.close()
    }
    const wc = liveContents(tab)
    if (!copy.ready || !wc) return close()
    void copy
      .scrolled()
      .then((y) =>
        y !== null && copy.y !== null && y !== copy.y && !wc.isDestroyed()
          ? wc.executeJavaScript(`window.scrollTo(0, ${y})`, false)
          : undefined
      )
      .catch(() => undefined)
      .finally(close)
  }

  /**
   * Load a restored tab's page. Its view has shown nothing yet, so revealing it at once would flash
   * blank white; it stays hidden, with the tab's snapshot (or a placeholder) showing in its place,
   * until the page has painted.
   */
  protected load(tab: Tab, url: string, history?: NavHistory | null): void {
    const wc = tab.view.webContents
    tab.awaiting = true
    tab.firstUrl = url
    let timer: NodeJS.Timeout = setTimeout(() => release(), AWAIT_PAINT_MAX_MS)
    // dom-ready, or the load ending first (a quick page): revealed once it has drawn, HOLD_AFTER_READY_MS at most
    let painting = false
    const onReady = (): void => {
      if (painting || wc.isDestroyed() || wc.getURL() === 'about:blank' || tab.navUrl) return
      painting = true
      clearTimeout(timer)
      timer = setTimeout(() => release(), HOLD_AFTER_READY_MS)
      wc.executeJavaScript(PAINTED_SCRIPT, false).then(release, () => {}) // a failure leaves it to the timer
    }
    let done = false
    // only the page itself failing: a frame in it that fails (an ad, an embed) leaves it loading
    const onFail = (
      _e: unknown,
      _code: number,
      _desc: string,
      _url: string,
      main: boolean
    ): void => {
      if (main) release()
    }
    const release = (): void => {
      clearTimeout(timer)
      if (done || wc.isDestroyed()) return
      done = true
      wc.off('dom-ready', onReady)
      wc.off('did-fail-load', onFail)
      wc.off('did-stop-loading', onReady)
      if (!tab.awaiting) return
      tab.awaiting = false
      this.refresh() // re-applies visibility, which now reveals the view
      this.dropCopy(tab)
    }
    wc.on('dom-ready', onReady)
    wc.on('did-stop-loading', onReady)
    wc.on('did-fail-load', onFail)
    this.go(tab, url, history)
  }

  /**
   * Open saved tabs when the user chose to restore (or `always`: a restart to update), otherwise a fresh blank tab.
   * Only the active tab loads; the rest wait until they are shown, so a pile of tabs never all start playing at once.
   */
  restoreOrNew(always = false): void {
    const saved = this.sessionStore.value
    const keys = this.sessionStore.keys
    const known = new Set(this.deps.spaces.list().map((sp) => sp.id))
    if ((always || this.deps.settings.get().startup === 'restore') && saved.tabs.length > 0) {
      for (const g of TAB_GROUPS ? (saved.groups ?? []) : []) {
        if (!known.has(g.spaceId)) continue
        this.groups.set(g.id, { ...g })
        this.groupsDirty = true // a saved group whose tabs did not come back goes
        this.nextGroupId = Math.max(this.nextGroupId, g.id + 1)
      }
      // The window is told once, after the last tab, not once per tab: each create pushed the state of every tab made
      // so far, which made bringing back thousands of tabs take time in the square of their number.
      this.holdRefresh++
      let ids: number[]
      try {
        ids = saved.tabs.map((t, i) => {
          const history = t.history ? keepHistory(t.history.entries, t.history.index) : null
          const id = this.create(
            t.url,
            false,
            known.has(t.spaceId) ? t.spaceId : this.activeSpaceId,
            { title: t.title ?? '', favicon: t.favicon ?? null, history }
          )
          this.sessionKeys.set(id, keys[i])
          // its back/forward list stays in the store until the tab loads (see historyFor)
          if (this.sessionStore.lazyHistory) this.unreadHistory.set(id, keys[i])
          const tab = this.tabs.get(id)
          const g = t.groupId == null ? undefined : this.groups.get(t.groupId)
          if (tab && g && g.spaceId === tab.spaceId) tab.groupId = g.id
          if (tab && t.pinned === true) tab.pinned = true
          // the recent rows and pre-loading come back in the order they had (see savedTime)
          if (tab) tab.usedAt = savedTime(t.shown)
          if (tab) tab.openedAt = savedTime(t.opened)
          return id
        })
      } finally {
        this.holdRefresh--
      }
      if (this.holdRefresh === 0 && this.refreshHeld) {
        this.refreshHeld = false
        this.refresh()
      }
      // each space comes back on the tab it was on, with its split view (tabs of another space are not taken in)
      const inSpace = (i: number | null, spaceId: number): number | null => {
        const id = i === null ? undefined : ids[i]
        return id !== undefined && this.tabs.get(id)?.spaceId === spaceId ? id : null
      }
      for (const sp of saved.spaces ?? []) {
        if (!known.has(sp.spaceId)) continue
        const layout = sp.layout ? remapLayout(sp.layout, (i) => inSpace(i, sp.spaceId)) : null
        if (sp.spaceId === this.activeSpaceId) this.setLayout(layout)
        else this.layouts.set(sp.spaceId, layout)
        const on = inSpace(sp.active, sp.spaceId)
        if (on !== null && sp.spaceId !== this.activeSpaceId) this.lastActive.set(sp.spaceId, on)
      }
      // closed on the board: open on it, and the tab view's tab is not loaded for a view nobody sees
      if (saved.canvas) {
        this.startCanvas = true
        // the board holds the pages off screen once its page has started (setOverlay); until then no page is put
        // up either, so the window never shows the tab view on its way to the board
        this.overlay = true
        this.setCanvasMode(true)
      }
      const own = ids.filter((id) => this.tabs.get(id)?.spaceId === this.activeSpaceId)
      const pick = ids[Math.min(saved.active, ids.length - 1)]
      this.activate(own.includes(pick) ? pick : (own[0] ?? this.create()))
      void this.preloadRecent()
    } else {
      this.create()
    }
  }

  /**
   * After a restart, load the tabs used most recently (Settings, preloadTabs) in the background, so they open at
   * once instead of loading when picked. Opening Panes comes first: it starts only once the window is up and the
   * page on screen has loaded, then takes one tab at a time with a pause between, each hidden and throttled. Once
   * loaded they rest like any hidden tab (caches given back, then frozen; see pickRests). Only with memory to spare
   * (memoryRoomy, checked before each): short of it, a tab loaded ahead would only be unloaded again by the memory
   * saver, its loading wasted and other programs pushed to disk meanwhile.
   */
  protected async preloadRecent(): Promise<void> {
    const wait = (ms: number): Promise<void> => new Promise((r) => setTimeout(r, ms).unref())
    const until = async (done: () => boolean, maxMs: number): Promise<void> => {
      for (const end = Date.now() + maxMs; !done() && Date.now() < end;) await wait(250)
    }
    await wait(PRELOAD_START_MS)
    // nothing on screen still loading (a slow first page has the network and CPU to itself)
    await until(
      () =>
        this.onScreenIds().every((id) => {
          const t = this.tabs.get(id)
          const wc = t && liveContents(t)
          return !t || t.unloaded || !wc?.isLoading()
        }),
      15_000
    )
    const picks = pickPreloads(
      [...this.tabs].map(([id, t]) => ({
        id,
        usedAt: t.usedAt,
        web: /^https?:/i.test(t.pending?.url ?? ''),
        loaded: !t.pending
      })),
      this.deps.settings.get().preloadTabs
    )
    for (const id of picks) {
      const t = this.tabs.get(id)
      if (this.win.isDestroyed() || this.deps.settings.get().preloadTabs === 0) return
      if (!t?.pending) continue // opened (or closed) meanwhile
      // only while the person is not using the computer: a heavy page loading (YouTube took most of a 2-core
      // machine for ten seconds) made the board and pages on screen stutter
      await until(() => powerMonitor.getSystemIdleTime() >= PRELOAD_IDLE_S, 10 * 60_000)
      if (!t.pending || this.win.isDestroyed()) continue
      if (!memoryRoomy(availableMemory() / 1024 ** 2, totalmem() / 1024 ** 2)) return
      t.lastShownAt = Date.now() // fresh: the memory saver does not unload it straight away
      this.ensureLoaded(id, t)
      await until(() => !t.awaiting, 10_000)
      await wait(PRELOAD_GAP_MS)
    }
  }

  /** Write the open tabs to the session store (debounced; shutdown() writes it immediately). */
  protected persistSession(): void {
    if (this.sessionTimer) return
    this.sessionTimer = setTimeout(() => {
      this.sessionTimer = null
      this.writeSession()
    }, 1500)
  }

  /**
   * Each tab's record as last written, as JSON (shared/sessionText.ts), and its back/forward list's. An unloaded tab's
   * record changes only when it is moved, grouped, pinned or used, so its text is kept, and the store, seeing the same
   * text, writes nothing for it; a loaded tab's back/forward list and page state are read from the page each time (they
   * change without telling, a scroll), but only the loaded few are.
   */
  private sessionTexts = new KeptByInputs<number, SessionTexts>()
  /** Each tab's rows in the saved session (SessionRow.key): kept across restarts, so a save rewrites only its own. */
  private sessionKeys = new Map<number, number>()
  private nextSessionKey = this.sessionStore.keys.reduce((m, k) => Math.max(m, k), 0) + 1
  /**
   * Restored tabs whose back/forward list (with its page state, most of the session's size) is still only in the store
   * (see SessionStore.lazyHistory), by their row key: read once the tab loads or closes (historyFor), so startup
   * parses none of them.
   */
  private unreadHistory = new Map<number, number>()

  /** A tab's back/forward list: its own, else the one saved for it when it was left in the store. */
  protected historyFor(id: number, tab: Tab): NavHistory | null {
    const own = tab.pending?.history ?? null
    const key = this.unreadHistory.get(id)
    if (own || key === undefined) return own
    const text = this.sessionStore.history(key)
    if (!text) return null
    try {
      const saved = JSON.parse(text) as { entries?: unknown; index?: unknown } | null
      return keepHistory(saved?.entries, saved?.index)
    } catch {
      return null
    }
  }

  private sessionKey(id: number): number {
    let key = this.sessionKeys.get(id)
    if (key === undefined) this.sessionKeys.set(id, (key = this.nextSessionKey++))
    return key
  }

  protected writeSession(): void {
    const rows: SessionRow[] = []
    const used = new Set<number | null>() // groups with a saved tab in them
    let active = 0
    const at = new Map<number, number>() // tab id -> its place in `rows`
    for (const [id, t] of this.tabs) {
      if (t.private) continue // private tabs are never written down
      const pending = t.pending
      const wc = pending ? null : liveContents(t)
      const url = pending ? pending.url : (wc?.getURL() ?? '')
      if (!/^(https?|file):/i.test(url)) continue
      if (id === this.activeId) active = rows.length
      at.set(id, rows.length)
      const make = (title: string, history: NavHistory | null, unread: boolean): SessionTexts => {
        const record: SessionRecord = {
          url,
          spaceId: t.spaceId,
          title,
          favicon: t.favicon,
          groupId: t.groupId,
          pinned: t.pinned,
          shown: t.usedAt,
          opened: t.openedAt
        }
        return {
          text: JSON.stringify(record),
          groupId: t.groupId,
          // never read back since the restart: the saved one stays as it is
          history: unread ? undefined : history === null ? null : JSON.stringify(history)
        }
      }
      let kept: SessionTexts
      if (pending) {
        const history = pending.history ?? null
        const unread = this.unreadHistory.has(id)
        kept = this.sessionTexts.get(
          id,
          [
            url,
            t.spaceId,
            pending.title,
            t.favicon,
            t.groupId,
            t.pinned,
            history,
            t.usedAt,
            t.openedAt,
            unread
          ],
          () => make(pending.title, history, unread)
        )
      } else {
        kept = make(wc?.getTitle() ?? '', wc ? historyOf(wc) : null, false)
        this.sessionTexts.forget(id)
      }
      used.add(kept.groupId)
      rows.push({
        key: this.sessionKey(id),
        space: t.spaceId,
        text: kept.text,
        history: kept.history
      })
    }
    this.sessionTexts.sweep()
    if (this.sessionKeys.size > this.tabs.size)
      for (const id of this.sessionKeys.keys()) {
        if (this.tabs.has(id)) continue
        this.sessionKeys.delete(id) // closed
        this.unreadHistory.delete(id)
      }
    const groups = [...this.groups.values()].filter((g) => used.has(g.id))
    const spaces = this.deps.spaces.list().map((sp) => {
      const here = sp.id === this.activeSpaceId
      const layout = here ? this.layout : (this.layouts.get(sp.id) ?? null)
      const on = here ? this.activeId : (this.lastActive.get(sp.id) ?? null)
      return {
        spaceId: sp.id,
        active: on === null ? null : (at.get(on) ?? null),
        layout: layout ? remapLayout(layout, (id) => at.get(id) ?? null) : null
      }
    })
    // only the rows that changed are written (see shared/sessionRows.ts)
    this.sessionStore.save(rows, { active, groups, spaces, canvas: this.canvasMode })
  }

  /** A save still waiting (persistSession) is written now: Panes is quitting by a way that skips the window's close. */
  flushSession(): void {
    if (!this.sessionTimer) return
    clearTimeout(this.sessionTimer)
    this.sessionTimer = null
    this.writeSession()
    this.sessionStore.flush() // the JSON store may have flushed before this save: it must not wait on a timer
  }

  /** The window is closing: bring a floating video back (so its window does not keep the app alive) and save the session now. */
  shutdown(): void {
    void this.privateSession.clearStorageData().catch(() => undefined)
    void this.deps.torSession.clearStorageData().catch(() => undefined)
    this.deps.tor.stop()
    if (this.sessionTimer) clearTimeout(this.sessionTimer)
    this.sessionTimer = null
    this.writeSession()
  }
}
