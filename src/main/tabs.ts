import {
  app,
  BrowserWindow,
  clipboard,
  ClipboardItem,
  dialog,
  Notification,
  nativeImage,
  nativeTheme,
  powerMonitor,
  screen,
  shell,
  webFrameMain,
  WebContentsView,
  type Event,
  type Input,
  type MenuItemConstructorOptions,
  type MouseWheelInputEvent,
  type Session,
  type WebContents,
  type WebFrameMain
} from 'electron'
import { stopCaptureIn } from './permissions'
import { writeFileSync } from 'fs'
import { writeFile } from 'fs/promises'
import { popupMenu } from './menuFloat'
import { pathToFileURL } from 'url'
import {
  GROUP_COLORS,
  GROUP_COLOR_NAMES,
  groupAfterMove,
  nextGroupColor,
  placeInGroup,
  sanitizeGroupPatch,
  TAB_GROUPS,
  type TabGroup
} from '@shared/tabgroups'
import { browseWith } from '@shared/browse'
import { stageBackground } from '@shared/color'
import { siteListed, ZOOM_LEVEL_MAX, ZOOM_LEVEL_MIN } from '@shared/memory'
import { siteKey, siteThemeCss } from '@shared/sitetheme'
import { innerRect } from '@shared/geometry'
import { isMuted, muteAfterSiteChange, toggledTabMute, type TabMute } from '@shared/mute'
import {
  holdCapture,
  mergeCapture,
  NO_CAPTURE,
  NO_HOLD,
  isCapturing,
  inCall,
  CAPTURE_PREFIX,
  parseCapture,
  sameCapture,
  type CaptureHold,
  type CaptureKind,
  type CaptureState
} from '@shared/capture'
import { TYPE_AHEAD_MS, typeAheadKey } from '@shared/typeAhead'
import {
  FRESH_MEMO,
  NO_ATTENTION,
  noteFavicon,
  noteNotification,
  noteSeen,
  noteTitle,
  RING_MS,
  spaceAttention,
  tabAttention,
  windowAttention,
  type AttentionMemo,
  type TabAttention
} from '@shared/attention'
import { NOTIFY_PREFIX, parseNotify } from '@shared/notify'
import type { WorkerNote } from '@shared/swNotify'
import { driverKeyAllowed, electronKey, pointerOver, type RemoteInput } from '@shared/share/live'
import { ESC_SCRIPT, isPreviewEsc } from '@shared/previewEsc'
import { TaskbarAttention } from './attention'
import { dumpableTabs, type TabDump } from '@shared/dumps'
import type { DumpStore } from './dumps'
import type { TorManager } from './tor'
import { ZAP_PREFIX, ZAP_SCRIPT } from '@shared/zap'
import {
  forgetPlaying,
  nextPlaying,
  NO_PLAYING,
  shownPlaying,
  type PlayingFacts,
  type PlayingList
} from '@shared/nowPlaying'
import { errorPageUrl, noteQuicFailure, quicLooksBlocked } from '@shared/errors'
import { FullscreenNotice } from './fullscreenNotice'
import { freemem, totalmem } from 'os'
import { isOffscreen, OffscreenPage } from './offscreenPage'
import { VIDEO_RECT_SCRIPT, videoRegion, type VideoRegion } from '@shared/ai/tabStream'
import { applyIdentity, followIdentity } from './identity'
import { wantsChromeIdentity } from '@shared/identity'
import { PdfViewerHelper } from './pdf'
import { runningMode } from './performance'
import { trimProcess } from './trim'
import { SavedPages } from './savedPages'
import {
  KEEP_WARM,
  pickPreloads,
  pickRests,
  pidsToTrim,
  memoryNeedMb,
  memoryRoomy,
  pickUnloads,
  type MemoryPolicy,
  type Rest,
  type RestFacts,
  type TabFacts
} from '@shared/memory'
import { join } from 'path'
import { TabPics } from './tabPics'
import { qrBitmap } from '@shared/qr'
import { internalUrl, type InternalPage } from '@shared/settings'
import { pdfFileName } from '@shared/print'
import { shareItems, type ShareAct, type ShareFacts } from '@shared/ai/canvasMenu'
import {
  applyDrop,
  insertTab,
  leaf,
  leaves,
  normalizeLayout,
  removeTab,
  ROOT_TARGET,
  remapLayout,
  rowOf,
  setRatios,
  type Edge,
  type LayoutNode
} from '@shared/layout'
import { keepHistory, type NavHistory } from '@shared/navHistory'
import { bulkOpenList } from '@shared/selection'
import type {
  InitialData,
  MemoryStats,
  OpenItem,
  PageMenuPick,
  Rect,
  SpacePatch,
  TabCardInfo,
  TabInfo,
  TabsState,
  PlayingTab,
  UiCommand
} from '@shared/types'
import { displayHost, resolveInput } from '@shared/url'
import { pageCaps, zoomPercent } from '@shared/ai/previewBar'
import { isWelcome, kindOf, type TabKind } from '@shared/tabkind'
import { showContextMenu } from './contextMenu'
import { feedbackMailto } from './feedback'
import { mailtoWebUrl } from '@shared/mailto'
import type { BookmarkStore, HistoryStore } from './history'
import type { SettingsStore } from './settings'
import type { ActiveSite } from './sites'
import type { SpaceStore } from './spaces'
import { JsonStore } from './store'
import { holdUnseen } from './unseen'
import { hostOf, httpsUpgrade } from '@shared/httpsFirst'

/** How long a navigation Panes started counts as the one a page's "Leave site?" is about (Tab.leaving). */
const LEAVE_ASK_MS = 3000
/** How far a touchpad pinch may magnify a page (visual zoom, over its layout). */
const PINCH_MAX = 4
/** The page's main video, as LiveVideo wants it (see TabManager.liveVideo). Runs in the page; reads only layout. */
const LIVE_VIDEO_SCRIPT = `(() => {
  const W = innerWidth, H = innerHeight
  let best = null, area = 0
  for (const v of document.querySelectorAll('video')) {
    if (v.readyState < 2 || !v.videoWidth || !v.videoHeight) continue
    const e = v.getBoundingClientRect()
    const k = Math.min(e.width / v.videoWidth, e.height / v.videoHeight)
    const w = v.videoWidth * k, h = v.videoHeight * k
    const l = Math.max(0, e.left + (e.width - w) / 2), t = Math.max(0, e.top + (e.height - h) / 2)
    const r = Math.min(W, e.left + (e.width + w) / 2), b = Math.min(H, e.top + (e.height + h) / 2)
    if (r - l <= 0 || b - t <= 0 || (r - l) * (b - t) <= area) continue
    area = (r - l) * (b - t)
    best = [l / W, t / H, (r - l) / W, (b - t) / H]
  }
  return best && area >= W * H * 0.08 ? best : null
})()`

/** How long a live tab's "is a password field focused" answer holds before keys ask again (a click resets it). */
/**
 * A tab painting out of sight: its own slot's size, or (shown live, with the watchers' shape known) that shape at the
 * slot's width, so their picture has no bars. Kept between sane bounds.
 */
function parkedSize(
  width: number,
  height: number,
  aspect?: number
): { width: number; height: number } {
  if (!aspect) return { width, height }
  return { width, height: Math.round(Math.min(2400, Math.max(400, width / aspect))) }
}
const PW_CHECK_MS = 400
const THUMB_WIDTH = 800
const CANVAS_THUMB_WIDTH = 480 // pictures taken for the canvas are small at once: about 30 KB each
/** See the tab's dom-ready: no part of a web page can drag the window. */
const NO_WINDOW_DRAG =
  '*, *::before, *::after { -webkit-app-region: no-drag !important; app-region: no-drag !important; }'
const THUMB_INTERVAL_MS = 2500
const SNAPSHOT_TIMEOUT_MS = 250 // overlays open without waiting longer than this for snapshots
/** After dom-ready, a freshly loaded page is revealed once it has drawn content, or after this long at most. */
const HOLD_AFTER_READY_MS = 800
/** While a tab shows a capture, how often it looks again for frames that went away without saying so. */
const CAPTURE_RECHECK_MS = 2000
/** How long a page closed by the person has to run its beforeunload before it is closed anyway. */
const UNLOAD_WAIT_MS = 1500
/**
 * Resolves two frames after the page's first contentful paint (at once if that is past): what a browser waits for
 * before it swaps the old picture for a new page (paint holding), so the page is never seen drawing itself in.
 */
const PAINTED_SCRIPT = `new Promise((r) => {
  const done = () => requestAnimationFrame(() => requestAnimationFrame(() => r(1)))
  const fcp = (list) => list.some((e) => e.name === 'first-contentful-paint')
  if (fcp(performance.getEntriesByType('paint'))) return done()
  try {
    const o = new PerformanceObserver((l) => { if (fcp(l.getEntries())) { o.disconnect(); done() } })
    o.observe({ type: 'paint', buffered: true })
  } catch { done() }
})`
/**
 * Whether cards may show their tab live (tab streams, any site's video). Only with the graphics hardware compositing:
 * drawn in software, one live card took a whole core of a 2-core machine and the video in it dropped most of its
 * frames (measured: 95% CPU, 89 of 150 frames dropped; 0 dropped with the card's picture instead).
 */
const liveCardsAllowed = (): boolean =>
  app.getGPUFeatureStatus().gpu_compositing.startsWith('enabled')
const AWAIT_PAINT_MAX_MS = 2500 // never keep a view hidden longer than this, whatever the page does
const VIEW_RADIUS = 12
const ZOOM_STEP = 0.5
const ZOOM_MIN = ZOOM_LEVEL_MIN
const ZOOM_MAX = ZOOM_LEVEL_MAX
const PARKED_X = -20000 // where views wait, out of sight, while an overlay is open
const MEMORY_SWEEP_MS = 30_000
/** A tab out of sight this long paints out of sight before it is shown again (see warm), at most this long. */
const WARM_AFTER_MS = 3000
const WARM_MAX_MS = 350
const HOLD_MAX_MS = 450
/** Pre-loading after a restart waits this long after the start, and this long between tabs (see preloadRecent). */
const PRELOAD_START_MS = 5000
const PRELOAD_GAP_MS = 1500
/** ...and each waits until there has been no input (keys, mouse, touchpad) for this many seconds. */
const PRELOAD_IDLE_S = 3
/** The tabs' state goes to the window at most this often (one frame). */
const PUSH_EVERY_MS = 16
const ESC_HOLD_MS = 1000
const SOUND_HOLD_MS = 20_000 // how long a quiet stretch of playing media keeps its speaker
const STACK_STEP = 160 // one card of the tab stack, in the renderer's wheel units
const OPEN_EXTERNALLY = new Set(['mailto:', 'tel:'])
/** Tor is left running this long after the last Tor tab closes. */
const TOR_IDLE_MS = 5 * 60_000
/** How long a message about something that just happened stays in the window. */
/** A download this soon after the driver's last input is theirs (see refuseDrivenDownload). */
const DRIVEN_DOWNLOAD_MS = 4000
/** A tab this young whose page is empty when a download starts in it was only a step on the way to the file. */
const DOWNLOAD_HOP_MS = 30_000
/** Whether a page shows nothing at all: no text, no picture, video, frame or drawing. */
const EMPTY_PAGE_SCRIPT = `(() => {
  const b = document.body
  if (!b) return true
  if ((b.innerText || '').trim()) return false
  return !document.querySelector('img,video,iframe,canvas,embed,object,svg,input,button')
})()`
const NOTICE_MS = 4000

/**
 * Picture in picture (see togglePip): closes the floating video if there is one, else floats the largest video that is
 * playing (or, failing that, the largest one). 'none' when the frame has no video.
 */
const VIDEO_PIP_SCRIPT = `(() => {
  if (document.pictureInPictureElement) return document.exitPictureInPicture().then(() => 'closed')
  const vs = [...document.querySelectorAll('video')].filter((v) => v.readyState > 0 && !v.disablePictureInPicture)
  const area = (v) => v.clientWidth * v.clientHeight
  const playing = vs.filter((v) => !v.paused).sort((a, b) => area(b) - area(a))
  const v = playing[0] ?? vs.sort((a, b) => area(b) - area(a))[0]
  return v ? v.requestPictureInPicture().then(() => 'open') : 'none'
})()`

/** A closed tab, enough to bring it back where it was: its pages (scroll and forms too), its video's moment, its place. */
interface ClosedTab {
  id: number
  url: string
  title: string
  favicon: string | null
  history: NavHistory | null
  spaceId: number
  /** Where its video was, in seconds; null without one playing. */
  media: number | null
  /** How far down the page was (a page loaded afresh, as Google's are, does not get its saved scroll back). */
  scroll: number
  /** Its place among its space's tabs, and its group: Ctrl+Shift+T puts it back there, as Chrome does. */
  index: number
  groupId: number | null
}
const CLOSED_MAX = 25
/** Where the page is: how far down, and the moment of its largest video that has started (or null). */
const PLACE_SCRIPT = `(() => {
  const v = [...document.querySelectorAll('video')].filter((v) => v.readyState > 0 && !v.ended && v.currentTime > 3)
    .sort((a, b) => b.clientWidth * b.clientHeight - a.clientWidth * a.clientHeight)[0]
  return { t: v ? v.currentTime : null, y: Math.round(scrollY) }
})()`
/**
 * Back to that place once the page is ready for it: the scroll (if the page did not come back there by itself) and the
 * video's moment. True when done; the caller tries again until it is (players and long pages come late).
 */
const placeScript = (t: number | null, y: number): string => `(() => {
  // when the page is long enough to get there (sooner, the scroll stops short); again if the page itself jumps back
  // to the top as its scripts start (YouTube does); settled once it has stayed there a moment, or the person scrolled
  if (${y} > 0 && !window.__panesPlaced) {
    const at = window.__panesAt
    if (Math.abs(scrollY - ${y}) <= 5) {
      if (at && Date.now() - at > 1500) window.__panesPlaced = true
    } else if (scrollY > 10 && at) window.__panesPlaced = true
    else {
      if (document.documentElement.scrollHeight - innerHeight < ${y}) return false
      scrollTo(0, ${y})
      window.__panesAt = window.__panesAt || Date.now()
    }
    if (!window.__panesPlaced) return false
  }
  if (${t} === null) return true
  const v = [...document.querySelectorAll('video')].filter((v) => v.readyState > 0)
    .sort((a, b) => b.clientWidth * b.clientHeight - a.clientWidth * a.clientHeight)[0]
  if (!v) return false
  if (Math.abs(v.currentTime - ${t}) > 2) v.currentTime = ${t}
  return true
})()`

/** How a tab's page is shown: a native view, or drawn off screen into the window (OffscreenPage). */
type TabView = WebContentsView | OffscreenPage

interface Tab {
  /** A native view, or (offscreenPages) a page drawn off screen into the window's own canvases. */
  view: TabView
  /**
   * A navigation Panes started in this tab (an address, Back, Forward, Reload), kept a moment: a page that objects to
   * being left ("Leave site?") is asked about on Panes' own card, and on Leave the same navigation runs again.
   */
  leaving?: { at: number; again: () => void }
  /** Leave was picked: the page's objection is passed over once, for the navigation run again. */
  passUnload?: boolean
  /** The person's own mute for this tab (shared/mute.ts), kept apart from the page so it outlives navigations and
   * a page brought back after unloading; the page's audioMuted is worked out from it and the site (applyMute). */
  mute?: TabMute
  favicon: string | null
  /** Whether the tab has a picture (its bytes are in `pics`). */
  thumb: boolean
  /** When `thumb` was captured (ms since epoch); 0 before the first capture. */
  thumbAt: number
  /** The picture was taken at (nearly) the page's own size, not shrunk for the overview. */
  thumbSharp: boolean
  /** The size of the page when the picture was taken: a picture of another shape would be stretched. */
  thumbSize: { w: number; h: number }
  thumbTimer: NodeJS.Timeout | null
  /** The page may look different from `thumb` (input, navigation, sound). Snapshots read the GPU back, so an unchanged page is not captured again. */
  dirty: boolean
  /** Created with a URL, so it is loading rather than blank even while getURL() is still empty. */
  hasUrl: boolean
  /** A page (not the first about:blank) has been shown in it: one that never got there is only a download's tab. */
  shownPage: boolean
  spaceId: number
  /** Restored or unloaded, not loaded yet: loads the first time the tab is shown. */
  pending: { url: string; title: string; history?: NavHistory | null } | null
  /** No page of its own: `view` is the shared inert one. Loading builds a real view. */
  unloaded: boolean
  /** Last time the tab was on screen (ms since epoch), for the memory saver. */
  lastShownAt: number
  /** Sidebar group (not the tiled split group). Members of a group are always neighbours. */
  groupId: number | null
  /** A media element on the page is playing (it may be between sounds), and when sound last started or stopped. */
  media: boolean
  /** All that plays is silenced by the page itself (see PLAYING_SCRIPT). */
  quiet: boolean
  /** Freezing paused media in the page, played again when it wakes (see FREEZE_PAUSE_SCRIPT). */
  frozePaused: boolean
  lastSoundAt: number
  /** Whether the page currently has Chromium's automatic dark mode forced on. */
  darkened: boolean
  /** Key of the style sheet a boost put into the page, so it can be taken out again. */
  /** A private tab: kept out of history, the saved session and saved sessions, in its own in-memory session. */
  private: boolean
  tor: boolean
  /** A Tor tab opened before Tor was ready: what to load once it is ('' for a blank tab); null when it is not waiting. */
  torTarget: string | null
  /** The address being loaded, from the moment it is entered until its page commits (see state). */
  navUrl: string | null
  /** What the tab shows the page capturing: what its frames report (see CAPTURE_SCRIPT), held through short gaps. */
  capture: CaptureState
  /** The last report of each frame that has one, by frame tree node id. */
  captureFrames: Map<number, CaptureState>
  captureHold: CaptureHold
  captureTimer: NodeJS.Timeout | null
  /** Pinned tabs sit together at the start of the list. */
  pinned: boolean
  /** The tab's Chrome identity is in place; nothing is loaded before it is. Set up when the tab first loads something. */
  identity: Promise<void> | null
  boostKey: string | null
  /** A style-sheet swap is under way, and whether another edit arrived during it. */
  boosting: boolean
  boostAgain: boolean
  /** The page grabbed the keyboard (games, remote desktops), so Esc only leaves full screen when held. */
  keyLock: boolean
  /** Square corners (the page fills the screen), not the rounded ones of a page inside the window. */
  flat: boolean
  /** The load that failed, while the tab shows Panes' error page for it. */
  failed: { url: string; code: number; desc: string } | null
  /** An http: page asked over https: first (HTTPS-first): what was asked, what is tried, and when. */
  upgraded?: { from: string; to: string; at: number }
  /** The https: address that failed before going back to http: (out of the history once the http: page is in). */
  fellBack?: string
  /** A page loaded into a view that had shown nothing: the view stays hidden until it has painted. */
  awaiting: boolean
  /** While it is `awaiting`: its page as saved to disk (SavedPages), shown in its place once drawn. */
  copy: {
    view: WebContentsView
    ready: boolean
    y: number | null
    scrolled: () => Promise<number | null>
  } | null
  /** Put to rest while hidden (caches given back, or frozen); woken as it is shown or scripted (see pickRests). */
  rest: Rest
  /**
   * Coming back on screen, it paints out of sight first (see warm), while its picture stands in: a page that was
   * hidden a while has no frame to show, and revealed at once it would draw itself in like a page loading.
   */
  warming: boolean
  warmSize: { width: number; height: number } | null
  /** Last time it was on screen, kept across restarts (lastShownAt restarts with Panes): what pre-loading goes by. */
  usedAt: number
  /** When it was opened this run (ms since epoch); 0 for a restored tab. */
  openedAt: number
  /** Where the first load went, so the tab has an address while the page has not committed yet. */
  firstUrl: string
  /** What is new in the tab since the person last looked (see shared/attention). */
  attention: AttentionMemo
  /**
   * The notification hook is in the current document (null: not, or not yet), with the ids of the notifications it
   * reported. Only those can be clicked, so a page cannot pull itself to the front by printing a fake click.
   */
  notes: Set<number> | null
}

/** The tab's live WebContents, or null while it is being torn down (reading it then would throw). */
function liveContents(tab: Tab): WebContents | null {
  const wc = tab.view.webContents as WebContents | undefined
  return wc && !wc.isDestroyed() ? wc : null
}

/** True when some audio or video element in the page plays (not paused, not ended, with data to play). */
/**
 * What a frame's media is doing: `p` something plays, `q` all that plays is silenced by the page itself (Instagram's
 * muted videos, its own mute button), which the tab's own mute does not show.
 */
const PLAYING_SCRIPT = `(() => {
  const on = [...document.querySelectorAll('video, audio')].filter((m) => !m.paused && !m.ended && m.readyState > 2)
  return { p: on.length > 0, q: on.length > 0 && on.every((m) => m.muted || m.volume === 0) }
})()`
/** The page's own mute taken off what plays (the island's speaker, on a page that silenced its video itself). */
const UNMUTE_SCRIPT = `(() => {
  for (const m of document.querySelectorAll('video, audio')) {
    if (m.paused || m.ended) continue
    m.muted = false
    if (m.volume === 0) m.volume = 1
  }
})()`
/**
 * Before a page is frozen, what plays in it is paused (and remembered): media left playing in a frozen page broke its
 * sound when it ran again (Instagram's "audio renderer error"). How many it paused.
 */
const FREEZE_PAUSE_SCRIPT = `(() => {
  const on = [...document.querySelectorAll('video, audio')].filter((m) => !m.paused && !m.ended)
  globalThis.__panesFrozen = on
  for (const m of on) m.pause()
  return on.length
})()`
/** Woken again: what freezing paused plays on (unless it went, or was played meanwhile). */
const THAW_PLAY_SCRIPT = `(() => {
  const back = (globalThis.__panesFrozen || []).filter((m) => m.isConnected && m.paused)
  globalThis.__panesFrozen = []
  for (const m of back) m.play().catch(() => undefined)
})()`

/**
 * Whether anything plays in a page and whether the page silenced all of it (PLAYING_SCRIPT, every frame); null when it
 * could not say in time (frozen, going away).
 */
function askPlaying(wc: WebContents): Promise<{ p: boolean; q: boolean } | null> {
  const ask = inFrames(wc, PLAYING_SCRIPT).then((all) => {
    const on = all.filter(
      (r): r is { p: boolean; q: boolean } => !!r && (r as { p?: unknown }).p === true
    )
    return { p: on.length > 0, q: on.length > 0 && on.every((r) => r.q) }
  })
  return Promise.race([ask, new Promise<null>((r) => setTimeout(() => r(null), 800))]).catch(
    () => null
  )
}

/** Run a script in every frame of a page (a video is often in a frame of its own); a frame that fails gives null. */
function inFrames(wc: WebContents, script: string): Promise<unknown[]> {
  let frames: WebFrameMain[]
  try {
    frames = wc.mainFrame.framesInSubtree.filter((f) => !f.isDestroyed())
  } catch {
    return Promise.resolve([])
  }
  return Promise.all(
    frames.map((f) =>
      f.executeJavaScript(script, false).then(
        (v: unknown) => v,
        () => null
      )
    )
  )
}

/** A live page's back/forward list, as worth keeping (see keepHistory). */
function historyOf(wc: WebContents): NavHistory | null {
  try {
    return keepHistory(wc.navigationHistory.getAllEntries(), wc.navigationHistory.getActiveIndex())
  } catch {
    return null
  }
}

export class TabManager {
  private tabs = new Map<number, Tab>() // insertion order is display order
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
   * What the canvas board works with: while it is up, the page open in its preview (private, Tor or normal), else
   * normal: a private tab left active in the tab view behind the board does not make the whole board private. Out
   * of the board, the active tab's kind.
   */
  boardKind(): TabKind {
    if (!this.canvasMode) return this.activeKind()
    return this.previewOpen ? kindOf(this.pageTab()) : 'normal'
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
      if (t.openedAt > 0 && Date.now() - t.openedAt < DOWNLOAD_HOP_MS)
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
  private popupsShown = new WeakSet<WebContents>()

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
    if (!t || !wc || wc.isDestroyed() || !t.view.getVisible() || this.overlay) return null
    return { wc, bounds: t.view.getBounds(), kind: kindOf(t) }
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
  private taskbar: TaskbarAttention
  /**
   * When a real Ctrl (or Cmd) key was last down, or 0. A touchpad pinch reaches the page as a wheel event that claims
   * Ctrl is held, with no key behind it: only a wheel with the key really down opens the stack.
   */
  private ctrlAt = 0
  private ctrlHeld(): boolean {
    // the key repeats while held, so a keyUp that never arrived stops counting after a moment
    return this.ctrlAt > 0 && Date.now() - this.ctrlAt < 1500
  }
  /** The stack was opened with Shift+wheel (over a PDF), so letting go of Shift is what releases it. */
  private shiftStack = false
  private activeId: number | null = null
  private nextId = 1
  private layout: LayoutNode | null = null
  /** The tab whose video floats in Chromium's picture-in-picture window (told by preload/frame.ts), if any. */
  private pipId: number | null = null
  /** Spaces: the active one owns `activeId` and `layout`; the others keep theirs here while hidden. */
  private activeSpaceId = 0
  private layouts = new Map<number, LayoutNode | null>()
  private lastActive = new Map<number, number | null>()
  private rects: Record<number, Rect> = {}
  /** The tab whose page is on screen alone in the tab view (see hold). */
  private onView: number | null = null
  /**
   * Switching tabs, the page that was on screen stays until the incoming one can be shown in its place (painted, and
   * placed by the window), so the switch never shows an empty frame or a picture in between. At most HOLD_MAX_MS.
   */
  private hold: { id: number; rect: Rect; timer: NodeJS.Timeout } | null = null
  private overlay = false
  /** Canvas mode is open: every page view is hidden for real (not just parked), so none paints or composites. */
  private canvasMode = false
  /** The one tab whose real page is shown inside the canvas, and where. */
  private liveId: number | null = null
  /**
   * The tab the canvas preview is about to show (see prepareLive): it paints out of sight until it goes live, so it
   * shows a finished frame, never an empty surface drawing itself in.
   */
  private preparedId: number | null = null
  private liveRect: Rect | null = null
  /** The preview pane last clicked or typed in (a split shows several): where page actions and Ctrl+W go. */
  private previewFocus: number | null = null
  /** The other panes of a split shown in the canvas preview beside the live page: their pages, at these rects. */
  private companions = new Map<number, Rect>()
  /**
   * The canvas preview is open (live or reader) and which tab it shows, if any: page shortcuts and actions (Ctrl+D,
   * Ctrl+F, zoom, site settings, back) go to that page instead of the hidden active tab.
   */
  private previewOpen = false
  /** The guided tour is up: the shortcuts it teaches are its to catch, not the features' (see Tour.tsx). */
  private tourOpen = false
  private previewTab: number | null = null
  /** Tabs streaming live to their canvas card (setStreaming). */
  private streaming = new Set<number>()
  /** Now playing across the spaces (shared/nowPlaying.ts), kept between pushes. */
  private playing: PlayingList = NO_PLAYING
  /** Recent QUIC load failures by site, to tell a network blocking QUIC from one site failing (see describeError). */
  private quicFailures: Array<{ host: string; at: number }> = []
  /** Tabs shown live to the others in a shared space (main/share.ts): they keep painting wherever they are. */
  private liveShared = new Set<number>()
  /** When the person driving a live tab last sent input to it: a download it starts then is theirs, and refused. */
  private liveDrivenAt = new Map<number, number>()
  /** Each live tab's remote input, in order: a key waits on the password check, and a click after it waits too. */
  private liveInputs = new Map<number, Promise<void>>()
  /** Per live tab: the mouse buttons the driver holds (a drag or a text selection needs them on every move). */
  private liveButtons = new Map<number, Set<'left' | 'right' | 'middle'>>()
  /** Per live tab: when the driver last pressed the right button (that page's menu is theirs, not a native one here). */
  private liveRightAt = new Map<number, number>()
  /** Per live tab: the shape the watchers see it in. Out of the host's sight it takes that shape, so it fills theirs. */
  private liveAspect = new Map<number, number>()
  /** Per live tab: whether a password field had the focus, asked at most every PW_CHECK_MS (typing is not slowed). */
  private livePw = new Map<number, { at: number; yes: boolean }>()
  /** Each page's mouse cursor as it last said (a driver sees the page's own: a hand on links, a bar on text). */
  private cursorOf = new WeakMap<WebContents, string>()
  /** Tabs closed, newest last, as they were (Ctrl+Shift+T brings the last back so). */
  /** The preview's page is stepped aside for a popover over it (see setLiveAside). */
  private liveAside = false
  private closedTabs: ClosedTab[] = []
  /** Taken as a close was asked for (the page goes before the tab does, and with it what it could tell). */
  private closingSnap = new Map<number, ClosedTab>()
  private pdf = new PdfViewerHelper()
  private groups = new Map<number, TabGroup & { spaceId: number }>()
  private nextGroupId = 1
  /** One empty view shared by every unloaded tab, so they hold no page and no renderer process. */
  private inert: WebContentsView | null = null
  private saved = new SavedPages()
  /** The tabs' pictures: small ones in memory, big ones on disk (tabPics.ts). */
  private pics = new TabPics(join(app.getPath('userData'), 'tab-pictures'))
  private shownBefore = new Set<number>()

  private fullscreenId: number | null = null
  private notice: FullscreenNotice
  private escHold: NodeJS.Timeout | null = null
  private lastFind = ''
  private sessionStore = new JsonStore<{
    tabs: Array<{
      url: string
      spaceId: number
      title?: string
      favicon?: string | null
      groupId?: number | null
      pinned?: boolean
      history?: NavHistory | null
      /** Last on screen (ms since epoch), for pre-loading after a restart. */
      shown?: number
    }>
    active: number
    groups?: Array<TabGroup & { spaceId: number }>
    /** The canvas board was up when it was saved. */
    canvas?: boolean
    /** Per space: its split view and the tab it was on, tabs by their place in `tabs`. */
    spaces?: Array<{ spaceId: number; active: number | null; layout: LayoutNode | null }>
  }>('session-v2', { tabs: [], active: 0 })
  /** The saved session could not be read as it was written (a crash): an older copy or nothing came back. */
  get sessionRecovered(): boolean {
    return this.sessionStore.source === 'backup' || this.sessionStore.source === 'broken'
  }
  private sessionTimer: NodeJS.Timeout | null = null
  private pushTimer: NodeJS.Timeout | NodeJS.Immediate | null = null
  private pushedAt = 0
  private message: { id: number; text: string } | null = null
  private messageId = 0
  private messageTimer: NodeJS.Timeout | undefined
  private torIdleTimer: NodeJS.Timeout | undefined

  constructor(
    private win: BrowserWindow,
    private session: Session,
    /** In-memory session for private tabs: nothing in it outlives them. */
    private privateSession: Session,
    private deps: {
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
        }
      }, THUMB_INTERVAL_MS),
      setInterval(() => this.sweepMemory(), MEMORY_SWEEP_MS)
    ]
    for (const t of timers) t.unref()
    win.once('closed', () => timers.forEach(clearInterval))
    nativeTheme.on('updated', () => this.applyDarkening())
    this.taskbar = new TaskbarAttention(win)
    // Coming back to the window is looking at the tabs on screen: what waited in them is seen.
    win.on('focus', () => this.refresh())
  }

  // ---- queries ----

  initialData(): InitialData {
    const thumbs: Record<number, string> = {}
    for (const [id, t] of this.tabs) if (t.thumb) thumbs[id] = this.thumbLink(id, false)
    return { state: this.state(), thumbs, canvas: this.startCanvas }
  }

  // Pictures go to the window as panes-thumb:// addresses (served by thumbBytes), not as data addresses: a picture is
  // tens of kilobytes of base64, a third bigger than its bytes, copied through IPC and every React prop that held it.
  private thumbVer = new Map<number, number>()

  /** The window's address for a tab's picture; `fresh`: the picture changed (a new version, so a new address). */
  private thumbLink(id: number, fresh: boolean): string {
    const v = (this.thumbVer.get(id) ?? 0) + (fresh || !this.thumbVer.has(id) ? 1 : 0)
    this.thumbVer.set(id, v)
    return `panes-thumb://t/${id}/${v}`
  }

  /** A tab's picture, as bytes, for panes-thumb:// (main/index.ts); null when it has none. */
  thumbBytes(id: number): Buffer | null {
    return this.pics.get(id)
  }

  /** A tab's new picture: kept (on disk if big, never for a private or Tor tab) and the window told. */
  private setThumb(id: number, t: Tab, jpeg: Buffer): void {
    this.pics.set(id, jpeg, !t.private && !t.tor)
    t.thumb = true
    this.send('tabs:thumb', id, this.thumbLink(id, true))
  }

  /** The session was saved with the board up: it comes back on the board (see restoreOrNew), until it is left. */
  private startCanvas = false

  private state(): TabsState {
    // Every space's tabs, not only this one's: the space avatars carry what waits in the others.
    const now = Date.now()
    const waiting: Array<{ id: number; spaceId: number; attention: TabAttention }> = []
    for (const [id, t] of this.tabs) {
      const wc = liveContents(t)
      if (!wc) continue
      const facts = {
        url: wc.getURL(),
        title: wc.getTitle(),
        capture: t.capture,
        audible: this.sounding(t, wc)
      }
      waiting.push({ id, spaceId: t.spaceId, attention: tabAttention(t.attention, facts, now) })
    }
    const attention = new Map(waiting.map((w) => [w.id, w.attention]))
    const tabs: TabInfo[] = []
    for (const [id, t] of this.tabs) {
      if (t.spaceId !== this.activeSpaceId) continue
      const wc = liveContents(t)
      if (!wc) continue
      // The error page stands in for the page that failed, so the address bar keeps showing that one.
      // What was entered shows from the moment it is entered, as in Chrome, not the page being left or about:blank,
      // until the new page commits (then it is the address the page really has, after redirects).
      const going = t.navUrl && wc.isLoading() && !t.failed ? t.navUrl : null
      const url =
        t.torTarget ||
        going ||
        (t.failed ? t.failed.url : wc.getURL() || t.pending?.url || t.firstUrl)
      const here = wc.getURL()
      tabs.push({
        id,
        playing: !t.unloaded && t.media,
        url,
        title:
          (going && (here === '' || here === 'about:blank') ? displayHost(going) : wc.getTitle()) ||
          t.pending?.title ||
          '',
        favicon: t.favicon,
        loading: !!t.torTarget || wc.isLoading(),
        groupId: t.groupId,
        private: t.private,
        tor: t.tor,
        pinned: t.pinned,
        capture: t.capture,
        pip: this.pipId === id,
        unloaded: t.unloaded,
        usedAt: t.usedAt,
        openedAt: t.openedAt,
        audible: this.sounding(t, wc),
        muted: wc.audioMuted,
        attention: attention.get(id) ?? NO_ATTENTION,
        aiTitle:
          this.aiTitle?.({ url, title: wc.getTitle(), private: t.private, tor: t.tor }) ?? null,
        bookmarked: this.deps.bookmarks.has(url),
        canGoBack: wc.navigationHistory.canGoBack(),
        canGoForward: wc.navigationHistory.canGoForward()
      })
    }
    const spaceAudio: TabsState['spaceAudio'] = {}
    for (const t of this.tabs.values()) {
      const wc = liveContents(t)
      if (!wc) continue
      const cur = (spaceAudio[t.spaceId] ??= { playing: false, muted: false })
      if (this.sounding(t, wc) && !wc.audioMuted) cur.playing = true
      else if (wc.audioMuted) cur.muted = true
    }
    // now playing, every space (shared/nowPlaying.ts): the list kept here, shown the same in every view
    const facts: PlayingFacts[] = []
    for (const [id, t] of this.tabs) {
      const wc = liveContents(t)
      if (!wc) continue
      facts.push({
        id,
        sounding: this.sounding(t, wc),
        muted: this.silenced(t, wc),
        media: !t.unloaded && t.media,
        call: isCapturing(t.capture)
      })
    }
    this.playing = nextPlaying(this.playing, facts)
    const nowPlaying: PlayingTab[] = []
    for (const id of shownPlaying(this.playing, facts)) {
      const t = this.tabs.get(id)
      const wc = t && liveContents(t)
      if (!t || !wc) continue
      const url = wc.getURL() || t.pending?.url || t.firstUrl
      const title = wc.getTitle() || t.pending?.title || ''
      nowPlaying.push({
        id,
        spaceId: t.spaceId,
        url,
        title,
        aiTitle: this.aiTitle?.({ url, title, private: t.private, tor: t.tor }) ?? null,
        favicon: t.favicon,
        private: t.private,
        tor: t.tor,
        audible: this.sounding(t, wc),
        muted: this.silenced(t, wc),
        playing: !t.unloaded && t.media,
        capture: t.capture
      })
    }
    return {
      tabs,
      nowPlaying,
      activeId: this.activeId,
      layout: this.layout,
      spaces: this.deps.spaces.list(),
      spaceAudio,
      spaceAttention: spaceAttention(waiting),
      tor: {
        state: this.deps.tor.get().state,
        progress: this.deps.tor.get().progress,
        message: this.deps.tor.get().message,
        tabs: [...this.tabs.values()].filter((t) => t.tor).length
      },
      notice: this.message,
      screenKind: this.boardKind(),
      activeSpaceId: this.activeSpaceId,
      tabGroups: [...this.groups.values()]
        .filter((g) => g.spaceId === this.activeSpaceId)
        .map(({ id, name, color, collapsed }) => ({ id, name, color, collapsed }))
    }
  }

  /** Ids of the active space's tabs, in display order. */
  private own(): number[] {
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
    const out: ReturnType<TabManager['loadedPages']> = []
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
    const out: ReturnType<TabManager['aiTabs']> = []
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
      favicon: tab.favicon,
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
  private async applyBoost(tab: Tab): Promise<void> {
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
        const theme = key ? this.deps.spaces.get(tab.spaceId)?.sites[key] : undefined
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

  /** Where the page on screen sits, for cards that hang off its corner: on the board, the one live in the preview. */
  pageRect(): Rect | null {
    return this.canvasMode ? (this.previewOpen ? this.liveRect : null) : this.activeRect()
  }

  /** Where the active tab's page sits in the window, for things that hang off its corner. */
  activeRect(): Rect | null {
    return this.activeId === null ? null : (this.rects[this.activeId] ?? null)
  }

  private current(): Tab | null {
    return this.activeId === null ? null : (this.tabs.get(this.activeId) ?? null)
  }

  /** The page that page actions are for: the canvas preview's while it is open (none if it has no tab), else current. */
  /** pageTab's id (see pageTab). */
  private pageTabId(): number | null {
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

  private pageTab(): Tab | null {
    if (!this.canvasMode || !this.previewOpen) return this.current()
    const f = this.previewFocus
    const id =
      f !== null && (f === this.liveId || this.companions.has(f))
        ? f
        : (this.liveId ?? this.previewTab)
    return id === null ? null : (this.tabs.get(id) ?? null)
  }

  /** Tabs whose views are on screen: the whole tiled group when the active tab is in one, else just the active tab. */
  private visibleIds(): number[] {
    if (this.activeId === null) return []
    const group = this.layout ? leaves(this.layout) : []
    return group.includes(this.activeId) ? group : [this.activeId]
  }

  /**
   * The tabs whose page the person sees now: the tab view's tab (or split), or on the canvas board only the page open
   * in its preview and the cards playing live. The tab view's tab is not loaded or kept for the board's sake.
   */
  private onScreenIds(): number[] {
    if (!this.canvasMode) return this.visibleIds()
    const ids = new Set([...this.streaming, ...this.companions.keys()])
    if (this.liveId !== null) ids.add(this.liveId)
    return [...ids]
  }

  private isBlank(tab: Tab): boolean {
    const wc = liveContents(tab)
    return !wc || (!tab.hasUrl && wc.getURL() === '')
  }

  // ---- tab lifecycle ----

  private sessionFor(tab: { private: boolean; tor: boolean }): Session {
    return tab.tor ? this.deps.torSession : tab.private ? this.privateSession : this.session
  }

  private makeView(isPrivate = false, isTor = false): TabView {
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
  private placeView(view: TabView): TabView {
    view.setBorderRadius(VIEW_RADIUS)
    view.setBackgroundColor('#ffffff')
    // a page loaded out of sight (pre-loading) lays out at its real size, not 0x0: no second layout when shown
    const at = this.activeRect()
    if (at) view.setBounds(at)
    view.setVisible(false)
    this.wakeForCalls(view.webContents)
    if (!isOffscreen(view)) {
      this.win.contentView.addChildView(view)
      this.onViewAdded?.()
    }
    return view
  }

  /** DevTools for a tab's page: docked beside a native view; in a window of its own for a page drawn off screen. */
  private toggleDevTools(tab: Tab | null | undefined): void {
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
  private devToolsAt(tab: Tab | null | undefined, what: 'console' | 'inspect'): void {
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
  private wakeForCalls(wc: WebContents): void {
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
      t.lastShownAt = Date.now() // not unloaded again by the next sweep
      this.ensureLoaded(id, t)
    }
  }

  /** Let a frozen page run again (without being shown): its caches stay given back. */
  private thaw(tab: Tab): Promise<void> {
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

  private inertView(): WebContentsView {
    this.inert ??= new WebContentsView({ webPreferences: { sandbox: true } })
    return this.inert
  }

  /** Drop a tab's page. The shared inert view is never closed. */
  private destroyView(tab: Tab): void {
    if (tab.unloaded) return
    if (!isOffscreen(tab.view)) this.win.contentView.removeChildView(tab.view)
    const wc = liveContents(tab) // already gone when the page closed itself
    if (!wc) return
    this.closedByUs.add(wc)
    wc.close()
  }

  /** Pages Panes closed itself (a tab closed or unloaded): their going is not the page closing its own tab. */
  private closedByUs = new WeakSet<WebContents>()
  /** Pages asked to unload for a close (see close's `ask`), and those whose person chose to stay on them. */
  private unloadAsked = new WeakSet<WebContents>()
  private unloadStayed = new WeakSet<WebContents>()

  create(
    input = '',
    activate = true,
    spaceId = this.activeSpaceId,
    lazy?: { title: string; favicon: string | null; history?: NavHistory | null },
    isPrivate = false,
    isTor = false,
    /** A page a script opened (window.open): its view, adopted as it is, still linked to the page that opened it,
     * and the address it is on its way to (it loads that itself; loading it again would drop a form's POST). */
    opened?: { view: TabView; url: string }
  ): number {
    const url = opened ? '' : resolveInput(input, this.deps.settings.searchUrl())
    const unloaded = !!(url && lazy)

    const id = this.nextId++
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
      firstUrl: ''
    }
    this.tabs.set(id, tab)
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
      } else {
        this.go(tab, url)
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
  private popupOptions(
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

  private identities(tab: { private: boolean; tor: boolean }): { plain: string; chrome: string } {
    return { plain: this.sessionFor(tab).getUserAgent(), chrome: this.deps.chromeUa }
  }

  /** `history`: a restored back/forward list to bring back with the page (its current entry is `url`). */
  private go(tab: Tab, url: string, history?: NavHistory | null): void {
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
    this.activeId = id
    const group = tab.groupId === null ? undefined : this.groups.get(tab.groupId)
    if (group) group.collapsed = false // opening a tab in a folded group unfolds it
    this.refresh()
    this.focusActive(askForAddress)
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
   * Close a tab. `ask`: the person closed it (a close button, Ctrl+W), so the page may ask to stay first, as in
   * Chrome (unsaved work): it runs its beforeunload, and the tab goes once the page has gone (the destroyed handler in
   * wire closes it then), or stays if they choose to. A page that does not answer in time is closed anyway.
   */
  /** closeMany is running: refresh waits for it (see refresh). */
  private holdRefresh = 0
  private refreshHeld = false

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
      page.close({ waitForBeforeUnload: true })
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
    this.dropCopy(tab)
    this.destroyView(tab)
    if (tab.tor) this.torTabsChanged()
    if (tab.private) this.forgetPrivateIfDone()

    if (this.activeId !== id) return this.refresh()
    this.activeId = null
    const next = ids[idx + 1] ?? ids[idx - 1]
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
        const url = resolveInput(target, this.deps.settings.searchUrl())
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
  private torTabsChanged(): void {
    clearTimeout(this.torIdleTimer)
    if ([...this.tabs.values()].some((t) => t.tor)) return
    this.torIdleTimer = setTimeout(() => {
      if (![...this.tabs.values()].some((t) => t.tor)) this.deps.tor.stop()
    }, TOR_IDLE_MS)
    this.torIdleTimer.unref()
  }

  /** Say something short in the window for a few seconds. */
  private say(text: string): void {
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

  private forgetPrivateIfDone(): void {
    if ([...this.tabs.values()].some((t) => t.private)) return
    void this.deps.torSession
      .clearStorageData()
      .then(() => this.deps.torSession.clearCache())
      .catch(() => undefined)
    void this.privateSession
      .clearStorageData()
      .then(() => this.privateSession.clearCache())
      .catch(() => undefined)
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
  private captureClosed(id: number, tab: Tab): ClosedTab | null {
    if (tab.private || tab.tor) return null
    const wc = tab.unloaded ? null : liveContents(tab)
    const url = tab.pending?.url || wc?.getURL() || ''
    if (!url) return null
    return {
      id,
      url,
      title: tab.pending?.title || wc?.getTitle() || '',
      favicon: tab.favicon,
      history: (wc && historyOf(wc)) || tab.pending?.history || null,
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
  private placeWhenReady(id: number, t: number | null, y: number): void {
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

  private activateIndex(i: number): void {
    const ids = this.own()
    const id = i === 8 ? ids[ids.length - 1] : ids[i] // Ctrl+9 jumps to the last tab
    if (id !== undefined) this.activate(id)
  }

  /** Start loading a restored tab. Called whenever a tab is about to be shown. */
  private ensureLoaded(id: number, tab: Tab): void {
    if (!tab.pending) return
    const { url, history } = tab.pending
    tab.pending = null
    if (tab.unloaded) {
      tab.view = this.makeView(tab.private, tab.tor)
      tab.identity = null // a new page: its identity is set up again (see go)
      tab.flat = false
      tab.unloaded = false
      this.wire(id, tab)
    }
    // the saved copy starts loading first: from disk it is drawn long before the live page
    if (!tab.private && !tab.tor) this.openCopy(tab, url)
    this.load(tab, url, history)
  }

  /** Show the tab's page as saved to disk while the live one loads (see SavedPages): dropped once that has drawn. */
  private openCopy(tab: Tab, url: string): void {
    const opened = this.saved.open(url, () => {
      const copy = tab.copy
      if (!copy || copy.view !== opened?.view || !tab.awaiting) return
      copy.ready = true
      void copy.scrolled().then((y) => (copy.y = y))
      this.applyVisibility()
    })
    if (!opened) return
    this.win.contentView.addChildView(opened.view)
    this.onViewAdded?.()
    tab.copy = { ...opened, ready: false, y: null }
  }

  /**
   * The live page has drawn: the saved copy goes. Scrolled meanwhile, the live page is taken to the same place
   * first, so reading carries on where it was.
   */
  private dropCopy(tab: Tab): void {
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
  private load(tab: Tab, url: string, history?: NavHistory | null): void {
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
    const known = new Set(this.deps.spaces.list().map((sp) => sp.id))
    if ((always || this.deps.settings.get().startup === 'restore') && saved.tabs.length > 0) {
      for (const g of TAB_GROUPS ? (saved.groups ?? []) : []) {
        if (!known.has(g.spaceId)) continue
        this.groups.set(g.id, { ...g })
        this.nextGroupId = Math.max(this.nextGroupId, g.id + 1)
      }
      const ids = saved.tabs.map((t) => {
        const id = this.create(
          t.url,
          false,
          known.has(t.spaceId) ? t.spaceId : this.activeSpaceId,
          {
            title: t.title ?? '',
            favicon: t.favicon ?? null,
            history: t.history ? keepHistory(t.history.entries, t.history.index) : null
          }
        )
        const tab = this.tabs.get(id)
        const g = t.groupId == null ? undefined : this.groups.get(t.groupId)
        if (tab && g && g.spaceId === tab.spaceId) tab.groupId = g.id
        if (tab && t.pinned === true) tab.pinned = true
        if (tab && typeof t.shown === 'number' && Number.isFinite(t.shown)) tab.usedAt = t.shown
        return id
      })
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
   * loaded they rest like any hidden tab (caches given back, then frozen; see pickRests).
   */
  private async preloadRecent(): Promise<void> {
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
      t.lastShownAt = Date.now() // fresh: the memory saver does not unload it straight away
      this.ensureLoaded(id, t)
      await until(() => !t.awaiting, 10_000)
      await wait(PRELOAD_GAP_MS)
    }
  }

  /** Write the open tabs to the session store (debounced; shutdown() writes it immediately). */
  private persistSession(): void {
    if (this.sessionTimer) return
    this.sessionTimer = setTimeout(() => {
      this.sessionTimer = null
      this.writeSession()
    }, 1500)
  }

  private writeSession(): void {
    const tabs: Array<{
      url: string
      spaceId: number
      title: string
      favicon: string | null
      groupId: number | null
      pinned: boolean
      history: NavHistory | null
      shown: number
    }> = []
    let active = 0
    const at = new Map<number, number>() // tab id -> its place in `tabs`
    for (const [id, t] of this.tabs) {
      if (t.private) continue // private tabs are never written down
      const wc = liveContents(t)
      const url = t.pending?.url ?? wc?.getURL() ?? ''
      if (!/^(https?|file):/i.test(url)) continue
      if (id === this.activeId) active = tabs.length
      at.set(id, tabs.length)
      tabs.push({
        url,
        spaceId: t.spaceId,
        title: t.pending?.title ?? wc?.getTitle() ?? '',
        favicon: t.favicon,
        groupId: t.groupId,
        pinned: t.pinned,
        history: t.pending ? (t.pending.history ?? null) : wc ? historyOf(wc) : null,
        shown: t.usedAt
      })
    }
    const used = new Set(tabs.map((t) => t.groupId))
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
    this.sessionStore.value = { tabs, active, groups, spaces, canvas: this.canvasMode }
    this.sessionStore.save()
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

  // ---- spaces ----

  /** Park the current space's layout and active tab, then make `id` the active space (no tab activation). */
  private enterSpace(id: number): void {
    this.layouts.set(this.activeSpaceId, this.layout)
    this.lastActive.set(this.activeSpaceId, this.activeId)
    this.activeSpaceId = id
    this.deps.spaces.setActive(id)
    this.layout = this.layouts.get(id) ?? null
    const own = this.own()
    const remembered = this.lastActive.get(id)
    this.activeId = remembered != null && own.includes(remembered) ? remembered : (own[0] ?? null)
  }

  /** While the light or dark scheme flips under the pages, they stay out of sight behind their pictures. */
  private settling = false
  private settleTimer: NodeJS.Timeout | null = null

  private settle(ms: number): void {
    this.settling = true
    if (this.settleTimer) clearTimeout(this.settleTimer)
    this.settleTimer = setTimeout(() => {
      this.settling = false
      this.settleTimer = null
      this.applyVisibility()
    }, ms)
    this.settleTimer.unref()
  }

  switchSpace(id: number): void {
    if (id === this.activeSpaceId || !this.deps.spaces.get(id)) return
    const dark = nativeTheme.shouldUseDarkColors
    this.enterSpace(id)
    // Going from a dark space to a light one (or back) repaints every page: do not show that happening.
    if (nativeTheme.shouldUseDarkColors !== dark) this.settle(170)
    if (this.activeId === null) this.create()
    else this.activate(this.activeId)
  }

  /** Make a new space and switch to it. */
  createSpace(): ReturnType<SpaceStore['add']> {
    const space = this.deps.spaces.add()
    this.switchSpace(space.id)
    return space
  }

  updateSpace(id: number, patch: SpacePatch): void {
    this.deps.spaces.update(id, patch)
    this.refresh()
  }

  /** Delete a space and close every tab in it. The last space cannot be deleted. */
  deleteSpace(id: number): void {
    const list = this.deps.spaces.list()
    if (list.length <= 1 || !this.deps.spaces.get(id)) return
    if (id === this.activeSpaceId) {
      this.switchSpace((list.find((sp) => sp.id !== id) as { id: number }).id)
    }
    for (const [tid, t] of [...this.tabs]) {
      if (t.spaceId !== id) continue
      if (t.thumbTimer) clearTimeout(t.thumbTimer)
      this.tabs.delete(tid)
      this.destroyView(t)
    }
    this.layouts.delete(id)
    this.lastActive.delete(id)
    this.deps.spaces.remove(id)
    this.refresh()
  }

  /** Move a tab to another space (it leaves any split it was in). */
  moveTabToSpace(tabId: number, spaceId: number): void {
    const tab = this.tabs.get(tabId)
    if (!tab || tab.spaceId === spaceId || !this.deps.spaces.get(spaceId)) return
    const wasActive = this.activeId === tabId
    if (this.layout) this.setLayout(removeTab(this.layout, tabId))
    tab.spaceId = spaceId
    tab.groupId = null // groups belong to one space
    if (wasActive) {
      this.activeId = null
      const next = this.own()[0]
      if (next !== undefined) this.activate(next)
      else this.create()
    } else {
      this.refresh()
    }
  }

  /** Dev aid: save a PNG of the active tab so layout problems can be inspected without a screen. */
  async debugShot(file: string): Promise<void> {
    const cur = this.current()
    console.log(
      '[debug] active',
      this.activeId,
      'url',
      cur?.view.webContents.getURL(),
      'bounds',
      JSON.stringify(cur?.view.getBounds()),
      'visible',
      cur?.view.getVisible(),
      'rects',
      JSON.stringify(this.rects),
      'overlay',
      this.overlay
    )
    const img = await cur?.view.webContents.capturePage()
    if (img) writeFileSync(file, img.toPNG())
    const ui = await this.win.webContents.capturePage()
    writeFileSync(file.replace('.png', '-ui.png'), ui.toPNG())
  }

  /**
   * Float the video of the page on screen (on the board, the one in the preview) in Chromium's picture-in-picture
   * window, as Chrome does, or bring it back. The page stays where it is; frames are tried in turn (an embedded
   * player is in its own).
   */
  togglePip(): void {
    if (this.pipId !== null) return this.exitPip()
    const wc = this.pageTab() && liveContents(this.pageTab()!)
    if (!wc) return
    void (async () => {
      for (const frame of wc.mainFrame.framesInSubtree) {
        const r = await frame.executeJavaScript(VIDEO_PIP_SCRIPT, true).catch(() => 'none')
        if (r !== 'none') return
      }
    })()
  }

  exitPip(): void {
    const tab = this.pipId === null ? undefined : this.tabs.get(this.pipId)
    const wc = tab && liveContents(tab)
    for (const frame of wc?.mainFrame.framesInSubtree ?? [])
      void frame
        .executeJavaScript(
          'document.pictureInPictureElement && document.exitPictureInPicture().catch(() => {})',
          true
        )
        .catch(() => undefined)
  }

  /**
   * A page's video went into picture in picture, or came out of it (preload/frame.ts). Out and still playing is the
   * floating window's "back to tab" (its close pauses): the tab is brought up, in whatever space, board included.
   */
  nativePip(wc: WebContents, on: boolean, playing = false): void {
    let id: number | null = null
    for (const [tid, t] of this.tabs) if (liveContents(t) === wc) id = tid
    if (id === null) return
    if (on) this.pipId = id
    else if (this.pipId === id) this.pipId = null
    else return
    this.refresh()
    if (!on && playing) this.showFromNotification(id)
  }

  /** Dev aid: the page of the current tab. */
  debugContents(): WebContents | undefined {
    return this.current()?.view.webContents
  }

  /** Dev aid: which tabs have actually started loading. */
  debugTabs(): Array<{ id: number; shownUrl: string; loaded: string; pending: boolean }> {
    return [...this.tabs].map(([id, t]) => ({
      id,
      shownUrl: this.state().tabs.find((x) => x.id === id)?.url ?? '(other space)',
      loaded: liveContents(t)?.getURL() ?? '',
      pending: !!t.pending
    }))
  }

  /** Dev aid: drag the theme picker's wheel with real mouse events and report whether the space changed. */
  async debugPicker(): Promise<void> {
    const wc = this.current()?.view.webContents
    if (!wc) return console.log('[picker] no tab')
    const spaces = (): Promise<string> =>
      wc.executeJavaScript('window.panesInternal.spacesList().then((l) => JSON.stringify(l[0]))')
    console.log('[picker] before', await spaces())
    const rect = JSON.parse(
      await wc.executeJavaScript(
        "(() => { const el = document.querySelector('.tp-wheel'); el.scrollIntoView({block:'center'}); const r = el.getBoundingClientRect(); return JSON.stringify({x:r.x,y:r.y,w:r.width,h:r.height}) })()"
      )
    )
    const cx = Math.round(rect.x + rect.w / 2)
    const cy = Math.round(rect.y + rect.h / 2)
    const at = (dx: number, dy: number): { x: number; y: number } => ({ x: cx + dx, y: cy + dy })
    wc.sendInputEvent({ type: 'mouseDown', ...at(60, 0), button: 'left', clickCount: 1 })
    for (const [dx, dy] of [
      [55, 10],
      [40, 40],
      [0, 60],
      [-40, 40]
    ]) {
      wc.sendInputEvent({ type: 'mouseMove', ...at(dx, dy), modifiers: ['leftbuttondown'] })
      await new Promise((r) => setTimeout(r, 40))
    }
    wc.sendInputEvent({ type: 'mouseUp', ...at(-40, 40), button: 'left', clickCount: 1 })
    await new Promise((r) => setTimeout(r, 500))
    console.log('[picker] after ', await spaces())
  }

  // ---- navigation ----

  /** Focus the tab already showing this internal page, or open it in a new tab. */
  /** `hash` scrolls the page to a section (settings: ai). */
  openInternal(page: InternalPage, hash?: string): void {
    const base = internalUrl(page)
    const url = hash ? `${base}#${hash}` : base
    for (const [id, t] of this.tabs) {
      const wc = liveContents(t)
      if (t.spaceId === this.activeSpaceId && wc?.getURL().startsWith(base)) {
        if (hash)
          void wc
            .executeJavaScript(`location.hash = ${JSON.stringify(hash)}`)
            .catch(() => undefined)
        if (this.boardBrowsing()) return this.send('canvas:show-tab', id)
        return this.activate(id)
      }
    }
    this.create(url)
  }

  toggleBookmark(): void {
    const tab = this.pageTab()
    if (!tab) return
    const wc = tab.view.webContents
    if (!/^https?:/i.test(wc.getURL())) return
    this.deps.bookmarks.toggle(wc.getURL(), wc.getTitle(), tab.favicon)
    this.refresh()
  }

  find(text: string, forward = true): void {
    const wc = this.pageTab()?.view.webContents
    if (!wc) return
    if (!text) return this.stopFind()
    const isNew = text !== this.lastFind
    this.lastFind = text
    wc.findInPage(text, isNew ? {} : { forward, findNext: true })
  }

  stopFind(): void {
    this.lastFind = ''
    this.pageTab()?.view.webContents.stopFindInPage('clearSelection')
  }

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

  /** The keyboard back to the page find searched (the find bar closed). */
  focusPage(): void {
    const wc = this.pageTab()?.view.webContents
    if (wc && !wc.isDestroyed()) wc.focus()
  }

  /** Set by the floating find bar (findFloat.ts): Ctrl+F in the tab view opens it, over the page. */
  onFind: (() => void) | null = null
  /** And told each search's result, and each time the pages are laid out again (it follows its page). */
  onFindResult: ((r: { active: number; matches: number }) => void) | null = null
  onLayout: (() => void) | null = null

  /** The page find searches, and where it is in the window (content coordinates), or null when there is none. */
  findTarget(): { id: number; rect: Rect } | null {
    const id = this.pageTabId()
    const r = id === null ? undefined : this.rects[id]
    if (id === null || !r || r.width <= 0 || r.height <= 0) return null
    return {
      id,
      rect: { x: r.x + this.slideX, y: r.y + this.slideY, width: r.width, height: r.height }
    }
  }

  private zoom(delta: number | null, tab = this.pageTab()): void {
    const wc = tab?.view.webContents
    if (!wc) return
    const base = this.defaultZoom(tab?.spaceId)
    const next = delta === null ? base : wc.getZoomLevel() + delta
    const level = Math.min(ZOOM_MAX, Math.max(ZOOM_MIN, next))
    wc.setZoomLevel(level)
    if (this.canvasMode && this.previewOpen) this.send('canvas:preview-key', 'zoom') // its bar shows the level
    // the zoom belongs to the site: it comes back whenever the site is opened (none kept when it is the default)
    const key = siteKey(wc.getURL())
    if (!key) return
    const rest = { ...this.deps.settings.get().siteZoom }
    if (level === base) delete rest[key]
    else rest[key] = level
    this.deps.settings.update({ siteZoom: rest })
  }

  /** How large pages start out in a space: its own setting, else the general one. */
  defaultZoom(spaceId?: number): number {
    const own = spaceId === undefined ? undefined : this.deps.spaces.get(spaceId)?.ui.pageZoom
    return own ?? this.deps.settings.get().pageZoom
  }

  /** Put each page at the zoom saved for its site (100% where none is saved). */
  applyZoom(): void {
    const saved = this.deps.settings.get().siteZoom
    for (const tab of this.tabs.values()) {
      const wc = liveContents(tab)
      if (!wc || tab.unloaded) continue
      const key = siteKey(wc.getURL())
      const level = key ? (saved[key] ?? this.defaultZoom(tab.spaceId)) : 0
      if (key && wc.getZoomLevel() !== level) wc.setZoomLevel(level)
    }
  }

  private setFullscreen(id: number | null): void {
    this.fullscreenId = id
    this.win.setFullScreen(id !== null)
    this.applyVisibility()
    const tab = id === null ? undefined : this.tabs.get(id)
    if (tab) {
      let host = ''
      try {
        host = new URL(liveContents(tab)?.getURL() ?? '').host
      } catch {
        // not a URL: the notice just names no site
      }
      this.notice.show(host || 'This page', tab.keyLock)
    } else {
      this.notice.hide()
      this.cancelEscHold()
      for (const t of this.tabs.values()) t.keyLock = false
    }
  }

  /** A page asked to lock the keyboard (navigator.keyboard.lock): from now on leaving full screen takes a held Esc. */
  markKeyboardLock(wc: WebContents): void {
    for (const t of this.tabs.values()) if (liveContents(t) === wc) t.keyLock = true
  }

  private cancelEscHold(): void {
    if (this.escHold) clearTimeout(this.escHold)
    this.escHold = null
  }

  /** Esc held for a second leaves full screen on a page that has the keyboard locked. */
  private trackEscHold(input: Input): boolean {
    if (input.key !== 'Escape' || this.fullscreenId === null) return false
    const tab = this.tabs.get(this.fullscreenId)
    if (!tab?.keyLock) return false
    if (input.type === 'keyUp') this.cancelEscHold()
    else if (input.type === 'keyDown' && !input.isAutoRepeat && !this.escHold) {
      this.escHold = setTimeout(() => {
        this.escHold = null
        void liveContents(tab)
          ?.executeJavaScript('document.exitFullscreen()', true)
          .catch(() => {})
      }, ESC_HOLD_MS)
    }
    return true
  }

  /** Load an address or search in a given tab (the canvas preview's address field), without switching to it. */
  navigateTab(id: number, input: string): boolean {
    const tab = this.tabs.get(id)
    const url = resolveInput(input, this.deps.settings.searchUrl())
    if (!tab || !url) return false
    tab.hasUrl = true
    this.leave(tab, () => this.go(tab, url))
    this.refresh()
    return true
  }

  /** A shared space's invite link: joined (main/share.ts) instead of opened as a page. True when it was one. */
  inviteHandler: ((url: string) => boolean) | null = null
  /** Until when keys typed into a page are the coming search's, after Ctrl+T (see handleKey). */
  private typeAheadUntil = 0
  /** A search field is open in the window (SearchPalette): pages may not take the keyboard from it (see wire). */
  searchField = false

  /**
   * The search field opened or closed. Opening, the window takes the keyboard then and there: after Ctrl+T in a page
   * (the board's preview) the page had it back once it was done with the key, and the field showed with no caret.
   */
  setSearchField(open: boolean): void {
    this.searchField = open
    if (open && !this.win.isDestroyed()) this.win.webContents.focus()
  }

  navigate(input: string): void {
    const url = resolveInput(input, this.deps.settings.searchUrl())
    if (!url || this.inviteHandler?.(url)) return
    const tab = this.current()
    if (!tab) {
      this.create(url)
      return
    }
    tab.hasUrl = true
    this.leave(tab, () => this.go(tab, url))
    if (!this.canvasMode && !this.overlay) tab.view.webContents.focus()
    this.refresh()
  }

  /** Run a navigation Panes starts, remembering it (Tab.leaving) so a page's "Leave site?" can run it again. */
  private leave(tab: Tab, act: () => void): void {
    tab.leaving = { at: Date.now(), again: act }
    act()
  }

  back(): void {
    const tab = this.pageTab()
    if (tab) this.leave(tab, () => tab.view.webContents.navigationHistory.goBack())
  }
  forward(): void {
    const tab = this.pageTab()
    if (tab) this.leave(tab, () => tab.view.webContents.navigationHistory.goForward())
  }
  reload(hard = false): void {
    const tab = this.pageTab()
    if (!tab) return
    const wc = tab.view.webContents
    // Reloading an error page means trying the address that failed, not showing the error again.
    if (tab.failed) void wc.loadURL(tab.failed.url).catch(() => {})
    else this.leave(tab, () => (hard ? wc.reloadIgnoringCache() : wc.reload()))
  }

  /** Back, forward or reload for one tab, whether or not it is the one on screen (the canvas preview's buttons). */
  navTab(id: number, what: 'back' | 'forward' | 'reload' | 'stop'): void {
    const tab = this.tabs.get(id)
    const wc = tab && liveContents(tab)
    if (!tab || !wc) return
    if (what === 'back') this.leave(tab, () => wc.navigationHistory.goBack())
    else if (what === 'forward') this.leave(tab, () => wc.navigationHistory.goForward())
    else if (what === 'stop') wc.stop()
    else if (tab.failed) void wc.loadURL(tab.failed.url).catch(() => {})
    else this.leave(tab, () => wc.reload())
  }

  /** Next or previous match of the last search, or open the find bar if there has been none. */
  private findAgain(forward: boolean): void {
    if (this.lastFind) this.find(this.lastFind, forward)
    else this.command('find')
  }

  /** Move the current tab one place along the list (Ctrl+Shift+PageUp/Down). */
  private moveActive(delta: 1 | -1): void {
    if (this.activeId === null) return
    const i = this.own().indexOf(this.activeId)
    const to = i + delta
    if (i === -1 || to < 0 || to >= this.own().length) return
    this.moveTab(this.activeId, delta > 0 ? to + 1 : to)
  }

  private viewSource(url = this.pageTab()?.view.webContents.getURL()): void {
    if (!url || !/^https?:/i.test(url)) return
    // on the board the source opens as a card, shown in the preview (the board stays up)
    const id = this.canvasMode ? this.create('', false) : this.create('')
    void this.tabs.get(id)?.view.webContents.loadURL(`view-source:${url}`)
    if (this.canvasMode) this.send('canvas:show-tab', id)
  }

  private async savePage(): Promise<void> {
    const wc = this.current()?.view.webContents
    if (!wc || !/^https?:/i.test(wc.getURL())) return
    const name = (wc.getTitle() || 'page')
      .replace(/[\\/:*?"<>|]+/g, ' ')
      .trim()
      .slice(0, 80)
    const { canceled, filePath } = await dialog.showSaveDialog(this.win, {
      defaultPath: `${name}.html`,
      filters: [{ name: 'Web page', extensions: ['html'] }]
    })
    if (!canceled && filePath) await wc.savePage(filePath, 'HTMLComplete').catch(() => {})
  }

  /** A free path for a file in the download folder (DownloadManager.pathFor), set by index.ts. */
  savePath: ((filename: string) => string) | null = null

  /** A QR code of a page's address on Panes' card (Chrome's "Create QR code"): copied or saved from there. */
  async showQr(id = this.activeId): Promise<void> {
    const tab = id === null ? undefined : this.tabs.get(id)
    const wc = tab && liveContents(tab)
    const url = wc?.getURL() ?? ''
    if (!wc || !this.confirm || !/^https?:/i.test(url) || url.length > 2000) return
    const { width, height, bgra } = qrBitmap(url)
    const img = nativeImage.createFromBitmap(Buffer.from(bgra), { width, height })
    const host = new URL(url).hostname
    // the window's, not the page's: asked from the board for a card's tab (a page not on screen), a page's card would
    // wait unseen until that page showed, then come up over its preview
    const pick = await this.confirm(
      {
        title: 'Scan to open this page',
        detail: new URL(url).host,
        image: img.toDataURL(),
        align: 'end',
        choices: [
          { label: 'Copy image' },
          { label: 'Save to Downloads' },
          { label: 'Done', tone: 'primary' }
        ]
      },
      null
    )
    if (pick === 0)
      await clipboard.write([
        new ClipboardItem({
          'image/png': new Blob([new Uint8Array(img.toPNG())], { type: 'image/png' })
        })
      ])
    else if (pick === 1 && this.savePath) {
      const file = this.savePath(`${host} QR code.png`)
      await writeFile(file, img.toPNG()).catch(() => undefined)
    }
  }

  /** Direct "Save as PDF" of the page on screen (the print dialog has its own; this is for the command bar). */
  private async savePdf(): Promise<void> {
    const wc = this.current()?.view.webContents
    if (!wc || !/^(https?|file):/i.test(wc.getURL())) return
    const { canceled, filePath } = await dialog.showSaveDialog(this.win, {
      defaultPath: pdfFileName(wc.getTitle(), wc.getURL()),
      filters: [{ name: 'PDF', extensions: ['pdf'] }]
    })
    if (canceled || !filePath) return
    writeFileSync(filePath, await wc.printToPDF({ printBackground: true }))
  }

  /** Close every tab of this space except the page on screen and pinned tabs. */
  closeOthers(): void {
    for (const id of this.own()) {
      if (id !== this.activeId && !this.tabs.get(id)?.pinned) this.close(id)
    }
  }

  /**
   * An action from the command bar that the window's own UI does not handle itself (see ACTIONS in shared/search.ts).
   * Returns false for an id it does not know.
   */
  runAction(id: string): boolean {
    const tab = this.current()
    const active = this.activeId
    const settings =
      (hash: string): (() => void) =>
      () =>
        this.openInternal('settings', hash)
    const page =
      (p: InternalPage): (() => void) =>
      () =>
        this.openInternal(p)
    const run: Record<string, () => unknown> = {
      'new-tab': () => this.newTabOrCard(),
      'new-private': () => this.newPrivateTab(),
      'new-tor': () => this.newTorTab(),
      reopen: () => this.reopenClosed(),
      'close-tab': () => active !== null && this.close(active, true),
      'close-others': () => this.closeOthers(),
      duplicate: () => active !== null && this.duplicate(active),
      pin: () => tab && active !== null && this.setPinned(active, !tab.pinned),
      mute: () => active !== null && this.toggleMute(active),
      reader: () => this.onReader?.(),
      'ask-selection': () => this.onAskSelection?.(),
      circle: () => this.onCircle?.(),
      find: () => this.command('find'),
      bookmark: () => this.toggleBookmark(),
      reload: () => this.reload(),
      'hard-reload': () => this.reload(true),
      split: () => this.toggleSplit(),
      pip: () => this.togglePip(),
      fullscreen: () => this.win.setFullScreen(!this.win.isFullScreen()),
      'zoom-in': () => this.zoom(ZOOM_STEP),
      'zoom-out': () => this.zoom(-ZOOM_STEP),
      'zoom-reset': () => this.zoom(null),
      print: () => this.printPage(),
      'save-pdf': () => void this.savePdf(),
      'save-page': () => void this.savePage(),
      'qr-code': () => void this.showQr(),
      'open-file': () => void this.openFile(),
      'view-source': () => this.viewSource(),
      devtools: () => this.toggleDevTools(tab),
      'ai-setup': settings('ai'),
      passwords: page('passwords'),
      privacy: page('privacy'),
      software: page('software'),
      history: page('history'),
      'screen-time': page('screen-time'),
      bookmarks: page('bookmarks'),
      downloads: page('downloads'),
      settings: page('settings'),
      'settings-search': settings('search'),
      'settings-appearance': settings('appearance'),
      'settings-tabs': settings('tabs'),
      'settings-downloads': settings('downloads'),
      'settings-privacy': settings('privacy'),
      'settings-clear-data': settings('clear-data'),
      stack: () => this.command('open-stack'),
      grid: () => this.command('toggle-taskview'),
      'save-session': () => this.dumpTabs(),
      welcome: () => this.create('panes://welcome'),
      feedback: () => this.sendFeedback()
    }
    if (!Object.hasOwn(run, id)) return false
    run[id]()
    return true
  }

  private async openFile(): Promise<void> {
    const { canceled, filePaths } = await dialog.showOpenDialog(this.win, {
      properties: ['openFile']
    })
    if (!canceled && filePaths[0]) this.create(pathToFileURL(filePaths[0]).href)
  }
  stop(): void {
    const tab = this.current()
    if (tab?.torTarget) {
      // cancel what a Tor tab is holding for Tor: back to the blank tab it was
      tab.torTarget = null
      tab.hasUrl = false
      this.refresh()
    }
    tab?.view.webContents.stop()
  }

  // ---- split view (tiling layout) ----

  /** Single place the layout changes: drops degenerate layouts and keeps a group contiguous in the tab list. */
  private setLayout(next: LayoutNode | null): void {
    this.layout = normalizeLayout(next)
    const group = this.layout ? leaves(this.layout) : []
    if (group.length < 2) return
    const ids = [...this.tabs.keys()]
    const first = Math.min(...group.map((g) => ids.indexOf(g)))
    const rest = ids.filter((i) => !group.includes(i))
    const at = ids.slice(0, first).filter((i) => !group.includes(i)).length
    const ordered = [...rest.slice(0, at), ...group, ...rest.slice(at)]
    this.tabs = new Map(ordered.map((i) => [i, this.tabs.get(i)!]))
  }

  private layoutWith(targetId: number): LayoutNode {
    return this.layout && leaves(this.layout).includes(targetId) ? this.layout : leaf(targetId)
  }

  /** Open id beside the active tab (to its right). */
  splitWith(id: number): void {
    if (this.activeId === null || id === this.activeId || !this.tabs.has(id)) return
    const base = this.layoutWith(this.activeId)
    this.setLayout(leaves(base).includes(id) ? base : insertTab(base, this.activeId, id, 'right'))
    this.activate(id)
  }

  /** Tile the picked tabs side by side, in list order, beside the tab on screen when it is one of them. */
  splitMany(ids: number[]): void {
    const order = [...this.tabs.keys()].filter((id) => ids.includes(id))
    if (order.length < 2) return
    const anchor =
      this.activeId !== null && order.includes(this.activeId) ? this.activeId : order[0]
    let next = this.layoutWith(anchor)
    if (next.type === 'leaf') next = rowOf(order)
    else {
      let prev = anchor
      for (const id of order) {
        if (leaves(next).includes(id)) continue
        next = insertTab(next, prev, id, 'right')
        prev = id
      }
    }
    this.setLayout(next)
    this.activate(anchor)
  }

  /** Dissolve the whole group; every tab stays open. */
  unsplit(keepId?: number): void {
    this.setLayout(null)
    if (keepId !== undefined && this.tabs.has(keepId)) this.activate(keepId)
    else this.refresh()
  }

  /** Mute or unmute a whole site: its open tabs now, and any tab that goes there later. */
  setSiteMuted(key: string, muted: boolean): void {
    const rest = this.deps.settings.get().mutedSites.filter((s) => s !== key)
    this.deps.settings.update({ mutedSites: muted ? [...rest, key] : rest })
    for (const t of this.tabs.values()) {
      const wc = liveContents(t)
      if (!wc || siteKey(wc.getURL()) !== key) continue
      // muting the site silences its tabs, even one heard as an exception; a tab muted on its own stays muted
      if (muted && t.mute === 'off') t.mute = undefined
      this.applyMute(t)
    }
    this.refresh()
  }

  /** Whether this site is muted (Mute site). */
  private siteMuted(url: string): boolean {
    const site = siteKey(url)
    return !!site && siteListed(site, this.deps.settings.get().mutedSites)
  }

  /** Put the tab's sound as its own choice and its site say (shared/mute.ts), on the page it has now or is going to. */
  private applyMute(tab: Tab, url?: string): void {
    const wc = liveContents(tab)
    if (!wc) return
    const muted = isMuted(tab.mute, this.siteMuted(url ?? wc.getURL()))
    if (wc.audioMuted !== muted) wc.audioMuted = muted
  }

  /**
   * Work out what the tab shows from what its frames report, held through short gaps (see holdCapture), and send
   * state only when that changes: the badge neither blinks when a call swaps devices nor re-renders on every report.
   */
  private showCapture(tab: Tab, was = tab.capture): void {
    if (tab.captureTimer) clearTimeout(tab.captureTimer)
    tab.captureTimer = null
    const wc = liveContents(tab)
    if (!wc || wc.isDestroyed()) {
      // no page any more (unloaded, closed): nothing can be capturing, whatever was last reported
      tab.captureFrames.clear()
      tab.captureHold = NO_HOLD
      tab.capture = NO_HOLD.shown
      if (!sameCapture(was, tab.capture)) this.refresh()
      return
    }
    // A frame that is gone reports nothing more: a call widget's iframe taken out of the page (no navigation, so
    // nothing else clears it) left its last "on" standing, and the call badge stuck until something else reported.
    const alive = new Set(wc.mainFrame.framesInSubtree.map((f) => f.frameTreeNodeId))
    for (const node of tab.captureFrames.keys())
      if (!alive.has(node)) tab.captureFrames.delete(node)
    const reported = mergeCapture(tab.captureFrames.values())
    const { hold, settleIn } = holdCapture(tab.captureHold, reported, Date.now())
    tab.captureHold = hold
    tab.capture = hold.shown
    // while something shows, look again now and then for frames that went away without a word
    const next = settleIn ?? (inCall(hold.shown) ? CAPTURE_RECHECK_MS : null)
    if (next !== null) tab.captureTimer = setTimeout(() => this.showCapture(tab), next)
    if (!sameCapture(was, hold.shown)) this.refresh()
  }

  /**
   * Whether a tab is making sound, for its speaker. Chromium reports the sound itself, which drops out in every quiet
   * moment of a film or a call; a tab whose media is playing and was audible a moment ago stays marked through them.
   */
  /** Whether anything in the page really plays now (any frame's audio or video), set on `tab.media`. */
  /** Ask the page whether anything plays; `fallback` is taken when it cannot say (no answer, or a private page). */
  private checkPlaying(tab: Tab, wc: WebContents, fallback?: boolean): void {
    if (tab.private || tab.tor) return this.takePlaying(tab, wc, null, fallback) // no script into those pages for this
    void askPlaying(wc).then((v) => this.takePlaying(tab, wc, v, fallback))
  }

  /** What the page said plays (null: it could not say, so `fallback` is taken), kept on the tab. */
  private takePlaying(
    tab: Tab,
    wc: WebContents,
    v: { p: boolean; q: boolean } | null,
    fallback?: boolean
  ): void {
    const now = v ? v.p : fallback
    if (now === undefined || wc.isDestroyed()) return
    const quiet = v ? v.q : now && tab.quiet
    if (tab.media === now && tab.quiet === quiet) return
    tab.media = now
    tab.quiet = quiet
    this.refresh()
  }

  /** Muted as the island shows it: the tab, or the page silencing all it plays. */
  private silenced(tab: Tab, wc: WebContents): boolean {
    return wc.audioMuted || (!tab.unloaded && tab.media && tab.quiet)
  }

  private sounding(tab: Tab, wc: WebContents): boolean {
    return wc.isCurrentlyAudible() || (tab.media && Date.now() - tab.lastSoundAt < SOUND_HOLD_MS)
  }

  /** The speaker on a space: silence what is playing in it, or bring back what was silenced. */
  toggleSpaceMute(spaceId: number): void {
    const own = [...this.tabs.values()].filter((t) => t.spaceId === spaceId)
    const playing = own.filter((t) => {
      const wc = liveContents(t)
      return !!wc && this.sounding(t, wc) && !wc.audioMuted
    })
    for (const t of playing.length > 0 ? playing : own) {
      const wc = liveContents(t)
      if (!wc || !(playing.length > 0 || wc.audioMuted)) continue
      t.mute = playing.length > 0 ? 'on' : 'off'
      this.applyMute(t)
    }
    this.refresh()
  }

  /** What a frame of a page captures now, as its preload reports it (see shared/capture.ts captureShim). */
  captureReport(wc: WebContents, frame: WebFrameMain | null, data: string): void {
    const state = parseCapture(CAPTURE_PREFIX + data)
    const node = frame && !frame.isDestroyed() ? frame.frameTreeNodeId : undefined
    if (!state || node === undefined) return
    for (const t of this.tabs.values()) {
      if (liveContents(t) !== wc) continue
      t.captureFrames.set(node, state)
      this.showCapture(t)
      return
    }
  }

  /** End what a page captures (the Stop sharing button): its tracks are stopped, which the page sees as the user ending it. */
  stopCapture(id: number, kinds: CaptureKind[]): void {
    const tab = this.tabs.get(id)
    const wc = tab && liveContents(tab)
    if (!wc) return
    stopCaptureIn(wc, kinds)
  }

  toggleMute(id: number): void {
    const tab = this.tabs.get(id)
    const wc = tab && liveContents(tab)
    if (!wc) return
    const flip = (): void => {
      tab.mute = toggledTabMute(tab.mute, this.siteMuted(wc.getURL()))
      this.applyMute(tab)
      this.refresh()
    }
    if (wc.audioMuted || !tab.media || tab.unloaded || tab.private || tab.tor) return flip()
    // Something plays and the tab is not muted: the page is asked first whether it silenced it itself (Instagram's
    // mute button; the sound stopping is only reported a moment later). Then the speaker unmutes it in the page.
    void this.rouse(id)
      .then(() => askPlaying(wc))
      .then(async (v) => {
        if (wc.isDestroyed()) return
        this.takePlaying(tab, wc, v)
        if (!v?.q) return flip()
        await inFrames(wc, UNMUTE_SCRIPT)
        this.checkPlaying(tab, wc)
      })
  }

  /** Take one pane out of the group (the tab stays open). */
  closePane(id: number): void {
    if (!this.layout) return
    const group = leaves(this.layout)
    this.setLayout(removeTab(this.layout, id))
    const rest = group.filter((g) => g !== id)
    if (this.activeId === id && rest.length > 0) this.activate(rest[0])
    else this.refresh()
  }

  /** Take a pane out of the group and show it on its own, full size. */
  popOut(id: number): void {
    if (!this.layout || !this.tabs.has(id)) return
    this.setLayout(removeTab(this.layout, id))
    this.activate(id)
  }

  /** Load an address or search in a new tab and tile it beside the current one. */
  openInSplit(input: string): void {
    const base = this.activeId
    const id = this.createLike(base, input)
    if (base !== null) {
      this.activate(base)
      this.splitWith(id)
    }
  }

  toggleSplit(): void {
    if (this.activeId === null) return
    if (this.visibleIds().length > 1) return this.unsplit(this.activeId)
    const active = this.activeId
    // the partner is the next tab of the same kind: a private tab is never paired with an ordinary one, nor a Tor tab
    // with a private one, since they would share a window but not their cookies or their route
    const ids = this.own()
    const same = ids.filter((id) => id === active || this.sameKind(id, active))
    const partner =
      same.length > 1 ? same[(same.indexOf(active) + 1) % same.length] : this.createLike(active, '')
    this.splitWith(partner)
  }

  /** Whether two tabs are alike in how private they are: ordinary, private, or private through Tor. */
  private sameKind(a: number, b: number): boolean {
    const x = this.tabs.get(a)
    const y = this.tabs.get(b)
    return !!x && !!y && x.private === y.private && x.tor === y.tor
  }

  /** A new tab, not shown, of the same kind as another: a private tab opens a private one, a Tor tab a Tor one. */
  private createLike(base: number | null, input: string): number {
    const from = base === null ? undefined : this.tabs.get(base)
    return this.create(input, false, this.activeSpaceId, undefined, !!from?.private, !!from?.tor)
  }

  /**
   * Drop a tab (from the sidebar or another pane) on an edge of the pane showing targetId.
   * Edges tile it beside that pane; centre swaps with it or replaces it.
   */
  dropTab(id: number, targetId: number, edge: Edge | 'center'): void {
    if (!this.tabs.has(id) || (targetId !== ROOT_TARGET && !this.tabs.has(targetId))) return
    // The target may belong to a group other than the active one (dragging in the overview).
    const next = applyDrop(this.layout, id, targetId, edge)
    if (next === this.layout) return
    this.setLayout(next)
    this.activate(id)
  }

  /** Move the focused pane one step in a direction by swapping with its nearest neighbour there. */
  movePane(dir: Edge): void {
    const id = this.activeId
    const me = id === null ? undefined : this.rects[id]
    if (id === null || !me || this.visibleIds().length < 2) return
    const cx = me.x + me.width / 2
    const cy = me.y + me.height / 2
    let best: number | null = null
    let bestDist = Infinity
    for (const other of this.visibleIds()) {
      const r = this.rects[other]
      if (other === id || !r) continue
      const dx = r.x + r.width / 2 - cx
      const dy = r.y + r.height / 2 - cy
      const ahead = dir === 'left' ? -dx : dir === 'right' ? dx : dir === 'top' ? -dy : dy
      if (ahead <= 0) continue
      const dist = ahead + (dir === 'left' || dir === 'right' ? Math.abs(dy) : Math.abs(dx)) * 2
      if (dist < bestDist) {
        best = other
        bestDist = dist
      }
    }
    if (best !== null) this.dropTab(id, best, 'center')
  }

  updateRatios(path: number[], ratios: number[]): void {
    if (!this.layout) return
    this.layout = setRatios(this.layout, path, ratios)
    this.refresh()
  }

  /** Reorder a tab in the sidebar. A tab in a group moves its whole group with it. */
  moveTab(id: number, index: number, groupId?: number | null): void {
    if (!this.tabs.has(id)) return
    // a tab in a tiled group moves with the group
    this.moveTogether(
      this.layout && leaves(this.layout).includes(id) ? leaves(this.layout) : [id],
      index,
      groupId,
      id
    )
  }

  /** Several tabs picked with Shift or Ctrl, dropped as one: they end up side by side at the drop, in list order. */
  moveTabs(ids: number[], index: number, groupId?: number | null): void {
    const own = this.own()
    const moving = own.filter((i) => ids.includes(i))
    if (moving.length > 0) this.moveTogether(moving, index, groupId, moving[0])
  }

  /** `lead` is the tab that was grabbed: whether it is pinned says which end of the list the drop belongs to. */
  private moveTogether(
    group: number[],
    index: number,
    groupId: number | null | undefined,
    lead: number
  ): void {
    const own = this.own()
    const rest = own.filter((i) => !group.includes(i))
    const removedBefore = group.filter((g) => own.indexOf(g) < index).length
    // Pinned tabs keep to the start of the list and the others to what follows it.
    const pinnedRest = rest.filter((i) => this.tabs.get(i)?.pinned).length
    const mine = !!this.tabs.get(lead)?.pinned
    const raw = Math.max(0, Math.min(rest.length, index - removedBefore))
    const at = mine ? Math.min(raw, pinnedRest) : Math.max(raw, pinnedRest)
    rest.splice(at, 0, ...group)
    this.reorder(rest)
    // A tab dropped between two members of a sidebar group joins it; one dragged away leaves it.
    for (const gid of group) {
      const tab = this.tabs.get(gid)
      if (!tab) continue
      // the drop says which group (or none) it ends up in; without that, its neighbours decide
      const wanted =
        groupId === undefined
          ? groupAfterMove(rest, this.groupOf, gid)
          : groupId !== null && this.groups.get(groupId)?.spaceId === tab.spaceId
            ? groupId
            : null
      tab.groupId = tab.pinned || !TAB_GROUPS ? null : wanted
    }
    this.setLayout(this.layout) // a loose tab dropped inside a split group gets pushed out of it
    this.refresh()
  }

  /** Write a new order for this space's tabs back into the slots they occupy in the global order. */
  private reorder(order: number[]): void {
    const own = new Set(this.own())
    const global = [...this.tabs.keys()]
    let k = 0
    for (let i = 0; i < global.length; i++) if (own.has(global[i])) global[i] = order[k++]
    this.tabs = new Map(global.map((i) => [i, this.tabs.get(i)!]))
  }

  // ---- attention and notifications ----

  /** The person has this tab in front of them: on screen, nothing over it, in the focused window. */
  private looking(id: number): boolean {
    return (
      !this.win.isDestroyed() &&
      this.win.isFocused() &&
      !this.overlay &&
      this.visibleIds().includes(id)
    )
  }

  /**
   * Put the notification hook into the tab's page if its site may notify (the script checks, and does nothing
   * otherwise). Runs at dom-ready and again when the tab leaves the screen, which covers a site allowed after load.
   */
  /**
   * A page's notification, or a click on its toast, as the frame preload reports it (see preload/frame.ts): the tab
   * is marked, or brought forward.
   */
  notifyReport(wc: WebContents, data: string): void {
    for (const [id, t] of this.tabs) {
      if (liveContents(t) !== wc) continue
      t.notes ??= new Set()
      this.onNotifyReport(id, t, NOTIFY_PREFIX + data)
      return
    }
  }

  private onNotifyReport(id: number, tab: Tab, message: string): void {
    const report = parseNotify(message)
    // Reports count only from a document the hook is in: anything else printing the prefix is ignored.
    if (!report || !tab.notes) return // tab.notes: the reports of this document
    if (report.kind === 'click') {
      if (tab.notes.delete(report.id)) this.showFromNotification(id)
      return
    }
    tab.notes.add(report.id)
    if (tab.notes.size > 100) tab.notes.delete(tab.notes.values().next().value as number) // the oldest
    const before = tab.attention.ringUntil
    tab.attention = noteNotification(
      tab.attention,
      { title: report.title, body: report.body },
      this.looking(id),
      Date.now()
    )
    // a ringing call stops ringing on its own after a while: look again then
    if (tab.attention.ringUntil !== before) setTimeout(() => this.refresh(), RING_MS + 250)
    this.refresh()
  }

  /** Toasts shown for workers' notifications, held until done (a toast let go of loses its click). */
  private workerToasts = new Set<Notification>()

  /**
   * A site's service worker showed a notification (main/index.ts, allowed sites only): its newest tab is marked as a
   * page's own notification marks it, and the toast Electron would have dropped is shown; a click brings the tab up,
   * or opens where the notification points (the site, if it said nowhere) when no tab of it is open.
   */
  workerNotification(origin: string, note: WorkerNote): void {
    let tabId: number | null = null
    let newest = -1
    for (const [id, t] of this.tabs) {
      if (t.private || t.tor) continue
      const url = t.pending?.url || liveContents(t)?.getURL() || ''
      if (!url.startsWith(origin + '/') && url !== origin) continue
      if ((t.usedAt ?? 0) > newest) {
        newest = t.usedAt ?? 0
        tabId = id
      }
    }
    const tab = tabId === null ? undefined : this.tabs.get(tabId)
    if (tab && tabId !== null) {
      tab.attention = noteNotification(
        tab.attention,
        { title: note.title, body: note.body },
        this.looking(tabId),
        Date.now()
      )
      this.refresh()
    }
    if (!Notification.isSupported()) return
    const toast = new Notification({ title: note.title || displayHost(origin), body: note.body })
    this.workerToasts.add(toast)
    const done = (): void => void this.workerToasts.delete(toast)
    toast.on('close', done)
    toast.on('click', () => {
      done()
      if (tabId !== null && this.tabs.has(tabId)) return this.showFromNotification(tabId)
      const id = this.create(note.url ?? origin)
      this.showFromNotification(id)
    })
    toast.show()
  }

  /** The tab's page is in the board's preview (its own page or a split's other pane). */
  private inPreview(id: number): boolean {
    return this.canvasMode && (id === this.liveId || this.companions.has(id))
  }

  /** Have the page report Esc that it did not use itself (shared/previewEsc), so the preview can close on it. */
  private hookPreviewEsc(tab: Tab): void {
    const wc = liveContents(tab)
    if (wc && !tab.unloaded) void wc.executeJavaScript(ESC_SCRIPT).catch(() => undefined)
  }

  /** Esc in the preview's page that the page left alone: the preview closes, as Esc anywhere on the board would. */
  private onPreviewEsc(id: number): void {
    if (this.inPreview(id) && this.fullscreenId === null) this.send('canvas:preview-key', 'close')
  }

  /** A toast from this tab was clicked: bring the window up and show the tab, in whatever space it is in. */
  private showFromNotification(id: number): void {
    if (this.win.isDestroyed() || !this.tabs.has(id)) return
    if (this.win.isMinimized()) this.win.restore()
    this.win.show()
    this.win.focus()
    this.activate(id)
  }

  /** A click inside a split pane moves focus (and the address bar) to that pane's tab. */
  private focusPane(id: number): void {
    // a pane of the canvas preview (its page or a split's other page): page actions go to the one being used
    if (this.canvasMode && (id === this.liveId || this.companions.has(id))) {
      this.previewFocus = id
      return
    }
    if (this.overlay || this.activeId === id || !this.visibleIds().includes(id)) return
    this.activeId = id
    this.refresh()
  }

  // ---- layout / overlay ----

  setRects(rects: Record<number, Rect>): void {
    const next: Record<number, Rect> = {}
    for (const [id, r] of Object.entries(rects)) {
      next[Number(id)] = innerRect(r)
    }
    this.rects = next
    this.applyVisibility()
  }

  /** `sharp`: the pictures stand in for the pages on screen, so they must match them pixel for pixel. */
  /** The page views are shifted right and down by this much, at their own size (the window clips what runs off). */
  private slideX = 0
  private slideY = 0

  setSlide(x: number, y: number): void {
    const nx = Math.max(0, Math.min(600, Math.round(x)))
    const ny = Math.max(0, Math.min(200, Math.round(y)))
    if (nx === this.slideX && ny === this.slideY) return
    this.slideX = nx
    this.slideY = ny
    // Every frame of a slide: only the views that ride it move, to where the last full pass put them plus the slide
    // (nothing else changes during one). A pass that has not run yet does all of it.
    if (this.slid.size === 0) return this.applyVisibility()
    for (const [view, r] of this.slid) {
      if (!view.webContents.isDestroyed()) view.setBounds({ ...r, x: r.x + nx, y: r.y + ny })
    }
  }
  /** The views on screen that follow the slide, at their place without it (see setSlide). */
  private slid = new Map<TabView, Rect>()

  /** The normal session (cookies and cache of ordinary tabs), for fetches the canvas makes for the person. */
  normalSession(): Session {
    return this.session
  }

  /** A tab's page for reading it (never a private or Tor one: the caller asks `private` and refuses). */
  pageFor(id: number): {
    wc: WebContents
    url: string
    title: string
    private: boolean
    tor: boolean
    unloaded: boolean
    loading: boolean
  } | null {
    const t = this.tabs.get(id)
    const wc = t && liveContents(t)
    if (!t || !wc) return null
    return {
      wc,
      url: wc.getURL() || t.pending?.url || '',
      title: wc.getTitle(),
      private: t.private,
      tor: t.tor,
      unloaded: t.unloaded,
      loading: wc.isLoading()
    }
  }

  /**
   * Show one tab's real page inside the canvas, exactly at `rect` (window coordinates, scale 1, never transformed),
   * or none (null). There is only ever one: the canvas hides every other view. A tab that is not loaded yet loads.
   */
  setLive(id: number | null, rect?: Rect): void {
    const prevId = this.liveId
    const changed = prevId !== id
    const prepared = this.preparedId !== null ? this.tabs.get(this.preparedId) : undefined
    if (prepared && !prepared.warming) prepared.warmSize = null
    if (
      prepared &&
      this.preparedId !== id &&
      !this.streaming.has(this.preparedId!) &&
      !this.companions.has(this.preparedId!)
    ) {
      const pw = liveContents(prepared)
      if (pw) pw.setBackgroundThrottling(true) // was readied for the preview, but never shown in it
    }
    this.preparedId = null
    if (changed) this.liveAside = false // a page newly in the preview is not stepped aside
    this.liveId = id
    this.liveRect = id !== null && rect ? rect : null
    // a video watched in the preview leaves it: its card takes the frame it was on
    if (prevId !== null && prevId !== id && this.canvasMode) this.grabStill(prevId)
    // a page still playing as it leaves the preview streams to its card from now on: hidden (and throttled) until the
    // board's next list, its video could be paused by Chromium and the card would show it stopped. The board's list
    // (setStreaming) has the last word a moment later.
    const leaving = prevId !== null && prevId !== id ? this.tabs.get(prevId) : undefined
    if (
      leaving?.media &&
      this.canvasMode &&
      !leaving.private &&
      !leaving.tor &&
      !leaving.unloaded &&
      liveCardsAllowed()
    )
      this.streaming.add(prevId!)
    if (
      prevId !== null &&
      prevId !== id &&
      !this.streaming.has(prevId) &&
      !this.companions.has(prevId)
    ) {
      const prevTab = this.tabs.get(prevId)
      const prevWc = prevTab && liveContents(prevTab)
      if (prevWc) prevWc.setBackgroundThrottling(true)
    }
    const t = id !== null ? this.tabs.get(id) : undefined
    // looked at in the preview (and the one just left was, until now): it counts as used, for pre-loading
    const prevTab = prevId !== null ? this.tabs.get(prevId) : undefined
    if (prevTab && changed) prevTab.usedAt = Date.now()
    if (t) t.usedAt = Date.now()
    // the window's recent rows go by these times: it hears them now, not with whatever changes next
    if (changed) this.pushSoon()
    if (id !== null && t) {
      this.ensureLoaded(id, t)
      t.awaiting = false
      if (changed && !t.unloaded && !this.win.isDestroyed()) {
        if (!isOffscreen(t.view)) this.win.contentView.addChildView(t.view)
        this.onViewAdded?.()
      }
      const wc = liveContents(t)
      if (wc) wc.setBackgroundThrottling(false)
      if (changed) this.hookPreviewEsc(t) // Esc the page leaves alone closes the preview
    }
    // the page leaving the preview has the keyboard (read before it is hidden)
    const hadKeys = id === null && !!prevTab && !!liveContents(prevTab)?.isFocused()
    this.applyVisibility()
    if (id !== null && t && !t.unloaded) {
      const wc = liveContents(t)
      if (wc) {
        wc.invalidate()
        if (changed) wc.focus()
      }
    } else if (hadKeys && !this.win.isDestroyed()) {
      // back to the board, or Delete, the arrows and the board's other keys would go to a page no longer shown
      this.win.webContents.focus()
    }
  }

  /**
   * The other panes of a split, live beside the preview's page (window coordinates at rest, like setLive). Each loads
   * if need be, is brought over the board and kept painting; one no longer listed goes back to hidden and throttled.
   * Never private or Tor tabs.
   */
  setCompanions(list: Array<{ id: number; rect: Rect }>): void {
    const next = new Map<number, Rect>()
    for (const { id, rect } of list) {
      const t = this.tabs.get(id)
      if (!t || t.private || t.tor || id === this.liveId) continue
      next.set(id, rect)
    }
    for (const id of this.companions.keys()) {
      if (next.has(id) || id === this.liveId || this.streaming.has(id)) continue
      const t = this.tabs.get(id)
      const wc = t && liveContents(t)
      if (wc) wc.setBackgroundThrottling(true)
    }
    for (const [id, rect] of next) {
      const t = this.tabs.get(id)!
      const isNew = !this.companions.has(id)
      this.ensureLoaded(id, t)
      t.awaiting = false
      if (!t.unloaded && isNew && !this.win.isDestroyed()) {
        t.view.setBounds(rect)
        // over the board, like the live page
        if (!isOffscreen(t.view)) this.win.contentView.addChildView(t.view)
        this.onViewAdded?.()
      }
      if (isNew) this.hookPreviewEsc(t)
      const wc = liveContents(t)
      if (wc) wc.setBackgroundThrottling(false)
    }
    this.companions = next
    this.applyVisibility()
  }

  /** The tab whose page the canvas preview shows now (null: none). */
  liveTab(): number | null {
    return this.liveId
  }

  /**
   * The preview's page steps aside for a popover over it (the bell, the address): parked out of the window at its own
   * size, still showing to its page. Taken off the window instead, the page was hidden and came back as a page shown
   * again: it laid itself out anew and its parts moved (YouTube). Coming back is now only a move.
   */
  /** Pages under an overlay that leaves them in view wait in the corner still painting (see PanesApi.setOverlayLive). */
  private overlayLive = false
  setOverlayLive(on: boolean): void {
    if (this.overlayLive === on) return
    this.overlayLive = on
    if (this.overlay) this.applyVisibility()
  }

  setLiveAside(on: boolean): void {
    if (this.liveAside === on) return
    this.liveAside = on
    this.applyVisibility()
  }

  /** Start loading a tab that is about to go live (an unloaded one would otherwise only start once shown). */
  prepareLive(id: number, rect?: Rect): void {
    const t = this.tabs.get(id)
    if (!t) return
    this.ensureLoaded(id, t)
    if (t.rest === 'frozen') void this.thaw(t) // running again before it is shown, so its first frame is ready
    const wc = liveContents(t)
    if (wc) wc.setBackgroundThrottling(false)
    // painting out of sight, at the slot's size, while the preview grows and the page loads: shown complete
    if (id !== this.liveId) {
      this.preparedId = id
      t.warmSize = rect ?? t.warmSize
      this.applyVisibility()
    }
  }

  /** The person took a paused tab off the now-playing island. */
  forgetPlaying(id: number): void {
    this.playing = forgetPlaying(this.playing, id)
    this.refresh()
  }

  /** The canvas preview opened, changed card or closed (see pageTab). */
  setPreview(open: boolean, tab: number | null): void {
    if (open && !this.previewOpen) this.onScreen?.('preview')
    this.previewOpen = open
    this.previewTab = open ? tab : null
  }

  /**
   * Load a tab that was let go (restored, or unloaded by the memory saver) and wait until its page has loaded, for
   * something to be done in it (play on its canvas card). Its page, or null if it did not come back in time.
   */
  async wake(id: number): Promise<WebContents | null> {
    const t = this.tabs.get(id)
    if (!t) return null
    this.ensureLoaded(id, t)
    const until = Date.now() + 10_000
    while (!this.liveReady(id) && Date.now() < until) await new Promise((r) => setTimeout(r, 100))
    return this.liveReady(id) ? liveContents(t) : null
  }

  /**
   * Whether the live tab's page is there to show (the canvas waits for that before it swaps the snapshot out): its
   * own document has loaded. Frames inside it (ads, embeds, chat widgets) may load for a long while yet; waiting for
   * them kept a finished page behind its picture for seconds.
   */
  liveReady(id: number): boolean {
    const t = this.tabs.get(id)
    const wc = t && liveContents(t)
    return this.liveCommitted(id) && !!wc && !wc.isLoadingMainFrame()
  }

  /**
   * Whether the tab's page has committed: its own document (past the about:blank a new view starts with), not held
   * behind its picture until it paints (see load). The canvas preview shows it from its first paint (see painted).
   */
  liveCommitted(id: number): boolean {
    const t = this.tabs.get(id)
    const wc = t && liveContents(t)
    const u = wc ? wc.getURL() : ''
    return (
      !!t &&
      !t.unloaded &&
      !t.pending &&
      !t.awaiting &&
      !t.navUrl &&
      !!wc &&
      u !== '' &&
      u !== 'about:blank'
    )
  }

  /** Resolves once the tab's page has drawn its first content (Chrome's paint holding), or after `ms` at most. */
  async painted(id: number, ms: number): Promise<void> {
    const t = this.tabs.get(id)
    const wc = t && liveContents(t)
    if (!wc || ms <= 0) return
    await Promise.race([
      wc.executeJavaScript(PAINTED_SCRIPT, false).catch(() => {}),
      new Promise<void>((r) => setTimeout(r, ms))
    ])
  }

  /** Ctrl+T: a new tab, or on the canvas board a new card where the person asks for it. */
  private newTabOrCard(): void {
    // first of all, so not a key typed straight after Ctrl+T is lost while the field it is for is still on its way
    this.send('ui:command', 'type-ahead', Date.now())
    this.typeAheadUntil = Date.now() + TYPE_AHEAD_MS
    if (this.canvasMode) {
      // the preview's live page is a native view over the board: the new-card popover would open under it, unseen
      if (this.previewOpen) this.send('canvas:preview-key', 'close')
      // the keyboard is in a page view when Ctrl+T comes from one: the popover's field can only take typing once the
      // window's own page has it
      if (!this.win.isDestroyed()) this.win.webContents.focus()
      this.send('canvas:new')
    } else this.create()
  }

  /**
   * Open an address the assistant was asked to open, and show it. On the canvas board the person stays on the
   * board: the tab opens behind it, and the board shows its card in the preview, live (one click pops it out).
   */
  openForAssistant(url: string): number {
    if (!this.canvasMode) return this.create(url)
    const id = this.create(url, false)
    this.send('canvas:show-tab', id)
    return id
  }

  /** Canvas mode opened or closed (see main/ai/canvas.ts). */
  setCanvasMode(open: boolean): void {
    if (this.canvasMode === open) return
    this.onScreen?.(open ? 'board' : 'tabs')
    // the video being watched, as it is this moment: its card shows this frame until its stream comes in
    if (open && this.activeId !== null) this.grabStill(this.activeId)
    this.canvasMode = open
    if (!open) {
      this.startCanvas = false
      this.setLive(null) // its page goes back to being throttled, like any hidden one
      this.setCompanions([])
      this.setPreview(false, null)
      this.setStreaming([]) // the board's streams end with it: throttled and hidden again
    }
    this.refresh() // what counts as on screen changed: the tab view's tab loads again if it was let go
  }

  /**
   * The canvas cards showing their tab live (a tab stream into the board's own page). Those tabs keep painting and
   * are not throttled while hidden; the rest go back to normal. Never private or Tor tabs, whose cards show nothing.
   */
  setStreaming(ids: number[]): void {
    const next = new Set(
      ids.filter((id) => {
        const t = this.tabs.get(id)
        return this.canvasMode && !!t && !t.private && !t.tor && !t.unloaded && liveCardsAllowed()
      })
    )
    for (const id of new Set([...this.streaming, ...next])) {
      const t = this.tabs.get(id)
      const wc = t && liveContents(t)
      if (
        wc &&
        id !== this.liveId &&
        !this.companions.has(id) &&
        next.has(id) !== this.streaming.has(id)
      )
        wc.setBackgroundThrottling(!next.has(id))
    }
    const started = [...next].filter((id) => !this.streaming.has(id))
    this.streaming = next
    this.applyVisibility()
    // a page that was hidden has no new frame to send until it repaints: ask for one, so the stream starts at once
    for (const id of started) {
      const t = this.tabs.get(id)
      const wc = t && liveContents(t)
      if (wc && !wc.isDestroyed()) wc.invalidate()
    }
  }

  /**
   * A stream id of a streaming tab's page, registered to the window's own interface: only that renderer can open it,
   * and only for 10 seconds.
   */
  streamSource(id: number): string | null {
    const t = this.tabs.get(id)
    const wc = t && liveContents(t)
    // the preview's page under a popover; a page under the tab view's search or a card (setOverlayLive)
    const aside =
      (id === this.liveId && this.liveAside) ||
      (this.overlay && this.overlayLive && this.visibleIds().includes(id))
    if (!wc || (!this.streaming.has(id) && !this.liveShared.has(id) && !aside)) return null
    try {
      return wc.getMediaSourceId(this.win.webContents)
    } catch {
      return null
    }
  }

  /** Where the playing video is in a streaming tab's page (null: none, so its card keeps its picture). */
  /**
   * The frame a playing video is on now, cut to the video, sent to the board as that card's picture
   * (`canvas:still`), so a card never shows an old poster while its live stream starts. Taken as the tab leaves the
   * screen (capturePage still draws a page that has just been hidden). Only a page whose media plays.
   */
  private grabStill(id: number): void {
    const t = this.tabs.get(id)
    const wc = t && liveContents(t)
    if (!t || !wc || !t.media || t.private || t.tor || t.unloaded) return
    const b = t.view.getBounds()
    if (b.width < 50 || b.height < 50) return
    const size = { w: b.width, h: b.height }
    void this.videoRegion(id)
      .then(async (r) => {
        if (!r || wc.isDestroyed()) return
        const rect = {
          x: Math.max(0, Math.round(r.x * size.w)),
          y: Math.max(0, Math.round(r.y * size.h)),
          width: Math.round(r.w * size.w),
          height: Math.round(r.h * size.h)
        }
        if (rect.width < 40 || rect.height < 40) return
        const img = await wc.capturePage(rect)
        if (img.isEmpty() || wc.isDestroyed()) return
        const small = img.getSize().width > 640 ? img.resize({ width: 640, quality: 'good' }) : img
        this.send(
          'canvas:still',
          id,
          `data:image/jpeg;base64,${small.toJPEG(82).toString('base64')}`
        )
      })
      .catch(() => undefined)
  }

  async videoRegion(id: number): Promise<VideoRegion | null> {
    const t = this.tabs.get(id)
    const wc = t && liveContents(t)
    if (!t || !wc || t.private || t.tor) return null
    try {
      return videoRegion(
        await Promise.race([
          wc.executeJavaScript(VIDEO_RECT_SCRIPT),
          new Promise((res) => setTimeout(() => res(null), 1500))
        ])
      )
    } catch {
      return null
    }
  }

  /** Something is drawn over the page (the space editor, the command bar, a tab being dragged). */
  /** The guided tour opened or closed (see tourOpen). */
  setTourOpen(open: boolean): void {
    this.tourOpen = open
  }

  overlayOpen(): boolean {
    return this.overlay
  }

  /** The canvas board is up (it holds the overlay for as long as it is open). */
  inCanvas(): boolean {
    return this.canvasMode
  }

  /**
   * The board is up in a space browsed with the canvas (not one opened by hand over tabs): what the person opens
   * shows on the board instead of taking the window as a tab.
   */
  private boardBrowsing(spaceId = this.activeSpaceId): boolean {
    return (
      this.canvasMode &&
      spaceId === this.activeSpaceId &&
      browseWith(this.deps.settings.get().browseWith, this.deps.spaces.get(spaceId)) === 'canvas'
    )
  }

  async setOverlay(open: boolean, snapshot = true, sharp = false): Promise<void> {
    if (open && snapshot) {
      // The overlay shows the page as it was a moment ago, so a page on screen that changed since its last picture
      // (input, a load, sound, media playing) is taken again now, however recent that picture: an unchanged page
      // keeps it. The wait is capped (SNAPSHOT_TIMEOUT_MS); a capture that runs over updates the picture after.
      const stale = this.visibleIds().filter((id) => {
        const t = this.tabs.get(id)
        return (
          !!t &&
          (!t.thumb || (sharp && !t.thumbSharp) || !this.thumbFits(id, t) || t.dirty || t.media)
        )
      })
      if (stale.length > 0) {
        await Promise.race([
          Promise.all(stale.map((id) => this.snapshot(id, sharp))),
          new Promise((resolve) => setTimeout(resolve, SNAPSHOT_TIMEOUT_MS))
        ])
      }
    }
    this.overlay = open
    this.refresh()
    const cur = this.current()
    if (open) this.win.webContents.focus()
    else if (cur && !this.isBlank(cur)) cur.view.webContents.focus()
  }

  /**
   * Decide the hold for this pass (see hold): started when the single page on screen changes to another tab, ended as
   * soon as the incoming page is ready to show (it has painted, and the window has placed it), or after HOLD_MAX_MS.
   */
  private holdFor(single: number | null): { id: number; rect: Rect } | null {
    const drop = (): null => {
      if (this.hold) clearTimeout(this.hold.timer)
      this.hold = null
      return null
    }
    if (single === null) {
      this.onView = null
      return drop()
    }
    const prev = this.onView
    const prevTab = prev !== null ? this.tabs.get(prev) : undefined
    if (
      prev !== null &&
      prev !== single &&
      !this.hold &&
      prevTab &&
      !prevTab.unloaded &&
      !prevTab.awaiting &&
      !this.isBlank(prevTab) &&
      this.rects[prev]
    ) {
      const timer = setTimeout(() => {
        if (this.hold?.timer !== timer) return
        this.hold = null
        this.onView = null // not held again: the incoming page shows when it can, its picture standing in meanwhile
        this.applyVisibility()
      }, HOLD_MAX_MS)
      this.hold = { id: prev, rect: this.rects[prev], timer }
    }
    const t = this.tabs.get(single)
    const ready =
      !t ||
      ((!!this.rects[single] || !this.isBlank(t)) &&
        !t.warming &&
        (!t.awaiting || !!t.copy?.ready || t.unloaded))
    if (this.hold && (this.hold.id === single || !this.tabs.has(this.hold.id))) drop()
    if (!ready && this.hold) return this.hold
    this.onView = single
    return drop()
  }

  /**
   * Position the visible tabs' views. While a UI overlay is open they are parked off-screen at full
   * size instead of hidden: a hidden view drops its picture and flashes black when it returns, a
   * parked one keeps it. Blank tabs show renderer UI instead of a view.
   */
  private applyVisibility(): void {
    if (this.win.isDestroyed()) return
    const shown = this.visibleIds()
    const [w, h] = this.win.getContentSize()
    const single =
      !this.canvasMode && !this.overlay && this.fullscreenId === null && shown.length === 1
        ? shown[0]
        : null
    const hold = this.holdFor(single)
    this.slid.clear()
    for (const [id, tab] of this.tabs) {
      if (hold && id === hold.id) {
        // the page being left, kept in place until the incoming one is ready (see hold)
        tab.view.setBounds({
          ...hold.rect,
          x: hold.rect.x + this.slideX,
          y: hold.rect.y + this.slideY
        })
        tab.view.setVisible(true)
        this.slid.set(tab.view, hold.rect)
        continue
      }
      const normal = shown.includes(id)
        ? (this.rects[id] ?? (id === single && hold ? hold.rect : null))
        : null
      // HTML5 fullscreen (video etc.) takes the whole window for that tab only.
      const placed =
        this.fullscreenId !== null
          ? id === this.fullscreenId
            ? { x: 0, y: 0, width: w, height: h }
            : null
          : normal
      // a live page that went full screen (a video) is no longer held to the slot: it takes the window, whether it is
      // the preview's own page or the other pane of a split in it. The panes that did not go full screen step aside
      // meanwhile, instead of staying drawn over (or under) the full-screen one.
      const liveFull =
        this.canvasMode &&
        this.fullscreenId === id &&
        (id === this.liveId || this.companions.has(id))
      const otherFull = this.fullscreenId !== null && this.fullscreenId !== id
      const companion =
        this.canvasMode && !liveFull && !otherFull ? this.companions.get(id) : undefined
      const live =
        (this.canvasMode &&
          id === this.liveId &&
          this.liveRect !== null &&
          !liveFull &&
          !otherFull) ||
        !!companion
      // A tab streaming to its card must keep painting. Like captureHidden: shown with only its top-left pixels
      // inside the window's bottom-right corner, which its rounded corner leaves transparent, so none of it is seen.
      // a tab shown live to others keeps painting too, wherever it is (on screen in the tab view, it is just there)
      const sharedLive = this.liveShared.has(id) && !(placed && !this.canvasMode && !this.overlay)
      const streamed =
        !live &&
        !liveFull &&
        !tab.unloaded &&
        ((this.canvasMode && this.streaming.has(id)) || sharedLive)
      const pageRect = streamed ? (this.rects[id] ?? this.activeRect()) : null
      // the live rect is the slot at rest: it rides the hover sidebar's and top bar's slide like any page view
      const liveAt = companion ?? (id === this.liveId ? this.liveRect : null)
      const slides =
        (live && liveAt) || (!streamed && placed && !this.overlay && this.fullscreenId === null)
      // stepped aside for a popover over it: parked in the window's corner at its own size (as a streaming tab is),
      // so it keeps painting and the preview shows it live (a tab stream) under the popover, not a still picture
      const rect =
        live && liveAt && this.liveAside
          ? { x: w - 3, y: h - 3, width: liveAt.width, height: liveAt.height }
          : live && liveAt
            ? { ...liveAt, x: liveAt.x + this.slideX, y: liveAt.y + this.slideY }
            : streamed
              ? {
                  x: w - 3,
                  y: h - 3,
                  ...parkedSize(
                    Math.max(800, pageRect?.width ?? w),
                    Math.max(600, pageRect?.height ?? h),
                    sharedLive ? this.liveAspect.get(id) : undefined
                  )
                }
              : placed && this.overlay && !liveFull
                ? this.overlayLive
                  ? { x: w - 3, y: h - 3, width: placed.width, height: placed.height }
                  : { ...placed, x: PARKED_X }
                : placed && this.fullscreenId === null
                  ? { ...placed, x: placed.x + this.slideX, y: placed.y + this.slideY }
                  : placed
      const wanted =
        rect !== null &&
        !this.isBlank(tab) &&
        !tab.torTarget &&
        !this.settling &&
        (live || liveFull || streamed || !this.canvasMode)
      const show = wanted && !tab.awaiting
      // its saved copy stands in for it, in its place, until the live page has drawn
      if (tab.copy) {
        const on = wanted && tab.awaiting && tab.copy.ready && rect !== null
        if (on) tab.copy.view.setBounds(rect)
        tab.copy.view.setVisible(on)
        if (on && slides && rect)
          this.slid.set(tab.copy.view, {
            ...rect,
            x: rect.x - this.slideX,
            y: rect.y - this.slideY
          })
      }
      // A full-screen page has no window edge to be rounded against.
      const flat = this.fullscreenId === id
      if (flat !== tab.flat && !tab.unloaded) {
        tab.flat = flat
        tab.view.setBorderRadius(flat ? 0 : VIEW_RADIUS)
      }
      // Painting out of sight before it is shown, at its real size, all but a corner pixel outside: a page coming back
      // (see warm), one loading for its place (see load: revealed once it has drawn), one the preview is about to show.
      const aside =
        tab.warming ||
        (tab.awaiting && (wanted || (!this.canvasMode && shown.includes(id)))) || // (its slot may not be known yet)
        (this.canvasMode && id === this.preparedId && id !== this.liveId)
      if (aside && !tab.unloaded) {
        const size = tab.warmSize ?? rect ?? this.rects[id] ?? this.activeRect()
        tab.view.setBounds({
          x: w - 3,
          y: h - 3,
          width: Math.max(320, size?.width ?? w),
          height: Math.max(240, size?.height ?? h)
        })
        tab.view.setVisible(true)
        continue
      }
      if (show) tab.view.setBounds(rect)
      tab.view.setVisible(show)
      if (show && slides && rect)
        this.slid.set(tab.view, { ...rect, x: rect.x - this.slideX, y: rect.y - this.slideY })
    }
    this.onLayout?.() // the floating find bar keeps to its page
  }

  // ---- events ----

  private wire(id: number, tab: Tab): void {
    if (isOffscreen(tab.view)) tab.view.tabId = id // the board finds the page's canvas by its tab
    const wc = tab.view.webContents
    const refresh = (): void => this.refresh()
    // A page that takes the keyboard by itself while a search field is open in the window (a field it focuses as it
    // loads, window.focus()) gives it back: the search stayed open, but what was typed next went into the page. A
    // click in the page is the person's own choice, and stands.
    let pressedAt = 0
    wc.on('input-event', (_e, input) => {
      if (input.type === 'mouseDown' || input.type === 'touchStart') pressedAt = Date.now()
    })
    wc.on('focus', () => {
      if (this.searchField && Date.now() - pressedAt > 1000 && !this.win.isDestroyed())
        this.win.webContents.focus()
    })
    // A page that closes itself (window.close(), as many download pages do once the file has started) takes its tab
    // with it, as in Chrome. Left in place the tab held a page that was gone: a frozen picture, and every action on it
    // (reload, back) failed.
    wc.once('destroyed', () => {
      if (!this.closedByUs.has(wc) && this.tabs.get(id) === tab) this.close(id)
    })
    // A page asking to stay (unsaved work in a form or an editor) as it is closed or left: Chrome's question. With
    // no answer here Electron keeps the page, so typing an address or a link did nothing at all.
    wc.on('will-prevent-unload', (e) => {
      if (this.win.isDestroyed()) return e.preventDefault()
      // Leave was picked on Panes' card: the navigation run again goes past the page's objection
      if (tab.passUnload) {
        tab.passUnload = false
        return e.preventDefault()
      }
      // A navigation Panes started (an address, Back, Forward, Reload): asked on Panes' own card. It is stopped for
      // now (not prevented), and on Leave it runs again. One the page started itself keeps the system question below.
      const leaving = tab.leaving
      if (
        leaving &&
        Date.now() - leaving.at < LEAVE_ASK_MS &&
        !this.unloadAsked.has(wc) &&
        this.confirm
      ) {
        tab.leaving = undefined
        void this.confirm(
          {
            title: 'Leave site?',
            detail: 'Changes you made may not be saved.',
            choices: [{ label: 'Stay' }, { label: 'Leave', tone: 'danger' }]
          },
          null
        ).then((i) => {
          if (i !== 1 || this.tabs.get(id) !== tab || wc.isDestroyed()) return
          tab.passUnload = true
          leaving.again()
          setTimeout(() => (tab.passUnload = false), LEAVE_ASK_MS) // never left set for a later navigation
        })
        return
      }
      // Closing the tab: asked on Panes' own card, not a system dialog. The page stays for now (not prevented) and the
      // tab closes only on Leave. A navigation away keeps the system's question: it is answered there and then.
      if (this.unloadAsked.has(wc) && this.confirm) {
        this.unloadStayed.add(wc) // the close's timer leaves it be while it is asked
        void this.confirm(
          {
            title: 'Leave site?',
            detail: 'Changes you made may not be saved.',
            choices: [{ label: 'Stay' }, { label: 'Leave', tone: 'danger' }]
          },
          null
        ).then((i) => {
          if (i === 1 && this.tabs.get(id) === tab) this.close(id)
        })
        return
      }
      const choice = dialog.showMessageBoxSync(this.win, {
        type: 'question',
        buttons: ['Leave', 'Stay'],
        defaultId: 0,
        cancelId: 1,
        noLink: true,
        title: 'Leave site?',
        message: 'Leave site?',
        detail: 'Changes you made may not be saved.'
      })
      if (choice === 0) e.preventDefault()
      else if (this.unloadAsked.has(wc)) this.unloadStayed.add(wc)
    })
    // A page whose renderer died (crashed, out of memory) shows a "this page crashed" page with Reload, as Chrome's
    // sad tab does, instead of its last frame frozen on screen.
    wc.on('render-process-gone', (_e, d) => {
      if (d.reason === 'clean-exit' || this.tabs.get(id) !== tab) return
      const url = tab.failed?.url ?? wc.getURL()
      tab.failed = { url, code: 0, desc: 'PAGE_CRASHED' }
      const space = this.deps.spaces.get(tab.spaceId)
      const theme = space ? { color: space.color, tint: space.tint } : undefined
      const back = wc.navigationHistory.canGoBack()
      void wc.loadURL(errorPageUrl(url, 0, 'PAGE_CRASHED', back, theme)).catch(() => {})
      refresh()
    })
    wc.on('did-navigate', (_e, url) => {
      // a new view commits about:blank first: that is not the page that was asked for
      if (url !== 'about:blank') {
        tab.navUrl = null
        tab.shownPage = true
      }
      // Panes' own pages (settings, history, downloads...) count as screens; never a web address
      const page = /^panes:\/\/([a-z-]{1,30})/i.exec(url)?.[1]
      if (page) this.onScreen?.('page:' + page.toLowerCase())
    })

    if (process.env['PANES_DEBUG']) {
      wc.on('console-message', (e) =>
        console.log('[tab console]', e.message, e.sourceId + ':' + e.lineNumber)
      )
      wc.on('did-fail-load', (_e, code, desc, url) =>
        console.log('[tab fail-load]', code, desc, url)
      )
      wc.on('render-process-gone', (_e, d) => console.log('[tab gone]', d.reason))
      wc.on('preload-error', (_e, path, err) => console.log('[tab preload-error]', path, err))
    }
    this.pdf.attach(wc)
    const tabSession = this.sessionFor(tab)
    // Nothing about the real network address may leave through WebRTC in a Tor tab.
    if (tab.tor) wc.setWebRTCIPHandlingPolicy('disable_non_proxied_udp')
    wc.on('did-create-window', (child, details) => {
      // A pop-up (Google sign-in, for one) is on its way to an address already: give it the identity that address wants
      // without loading anything, and keep it matched as it moves on.
      const ids = { plain: tabSession.getUserAgent(), chrome: this.deps.chromeUa }
      void applyIdentity(child.webContents, ids, details.url, false)
      child.webContents.on('did-start-navigation', (d) => {
        if (d.isMainFrame && !d.isSameDocument) followIdentity(child.webContents, ids, d.url)
      })
      child.webContents.on('did-navigate', (_e, url) => {
        if (url !== 'about:blank') this.popupsShown.add(child.webContents)
      })
    })
    wc.on('did-start-loading', refresh)
    wc.on('dom-ready', () => {
      // A page's own `app-region: drag` (web apps mark title bars with it) would move the whole window: Panes is
      // frameless, and Electron honours it in any page it shows. A user style, so it outranks the page's !important.
      if (!wc.isDestroyed())
        void wc.insertCSS(NO_WINDOW_DRAG, { cssOrigin: 'user' }).catch(() => undefined)
      this.applyDarkening() // covers tabs created or restored after the theme last changed
      this.applyZoom()
      tab.boostKey = null // a new document starts without the old sheet
      void this.applyBoost(tab)
      if (this.inPreview(id)) this.hookPreviewEsc(tab) // a page navigated to inside the preview
    })
    wc.on('audio-state-changed', () => {
      tab.dirty = true
      tab.lastSoundAt = Date.now()
      // what plays, and the page's own mute button (the island's speaker follows): asked on every change of sound, as
      // Chromium's media events do not always come for a page out of sight
      this.checkPlaying(tab, wc)
      refresh()
      // the speaker stays while the media plays on through a quiet stretch; when that grace runs out it goes
      setTimeout(refresh, SOUND_HOLD_MS + 250)
    })
    // these come per media element (an ad or a hover preview pausing says nothing of the main video): the page is
    // asked what plays after each, and that is what play/pause buttons show
    wc.on('media-started-playing', () => {
      tab.media = true
      refresh()
      this.checkPlaying(tab, wc)
    })
    // not "stopped" at once: the page's answer decides, so a card's stream does not stop and start again when an
    // ad or a hover preview pauses beside the main video. A page that cannot be asked takes the event's word.
    wc.on('media-paused', () => this.checkPlaying(tab, wc, false))
    wc.on('did-start-navigation', (_e, _url, _inPlace, isMainFrame) => {
      if (isMainFrame) tab.media = tab.quiet = false
    })
    wc.on('did-fail-load', (_e, code, desc, url, isMainFrame) => {
      // -3 is a navigation cut short (a redirect, a download, you clicking elsewhere): not a failure
      if (!isMainFrame || code === -3 || url.startsWith('panes://')) return
      // the https: tried first did not work (no https there, a bad certificate): the page as it was asked, on http:
      const up = tab.upgraded
      if (up && hostOf(url) === hostOf(up.to)) {
        tab.upgraded = undefined
        tab.fellBack = url
        this.httpOnly.add(hostOf(up.from))
        return void wc.loadURL(up.from).catch(() => {})
      }
      tab.failed = { url, code, desc }
      const back = wc.navigationHistory.canGoBack()
      const space = this.deps.spaces.get(tab.spaceId)
      const theme = space ? { color: space.color, tint: space.tint } : undefined
      // a QUIC error is the network's only when QUIC keeps failing on different sites (see describeError)
      let quicBlocked = false
      if (/QUIC/i.test(desc)) {
        const now = Date.now()
        let host = url
        try {
          host = new URL(url).hostname
        } catch {
          // not an address: counted as it is
        }
        this.quicFailures = noteQuicFailure(this.quicFailures, host, now)
        quicBlocked = quicLooksBlocked(this.quicFailures, now)
      }
      void wc.loadURL(errorPageUrl(url, code, desc, back, theme, quicBlocked)).catch(() => {})
    })
    wc.on('did-navigate', () => {
      tab.leaving = undefined // it went: nothing is left to ask about (see will-prevent-unload)
      tab.upgraded = undefined // the page is here (on https:, or where a redirect took it): nothing to fall back from
      // the failed https: try is no page of the person's: Back skips it, as in Chrome
      const failed = tab.fellBack
      tab.fellBack = undefined
      if (failed) {
        const h = wc.navigationHistory
        const i = h.getActiveIndex() - 1
        if (i >= 0 && h.getEntryAtIndex(i)?.url === failed) h.removeEntryAtIndex(i)
      }
      // Chromium keeps an entry for the address that failed, and the error page came after it: Back from the error
      // page went to that address, which failed again and brought the error page back, so Back did nothing. The
      // failed entry goes; Back leaves the error page for the page before it, as in Chrome.
      if (tab.failed && wc.getURL().startsWith('panes://error')) {
        const h = wc.navigationHistory
        const i = h.getActiveIndex() - 1
        if (i >= 0 && h.getEntryAtIndex(i)?.url === tab.failed.url) h.removeEntryAtIndex(i)
      }
      // The blank page a new view is primed with (identity.ts) is no page of the person's: going back reached it
      // (about:blank, after the first real page). Out of the history once a page has come after it, as in Chrome,
      // where back stops at the first page.
      const h = wc.navigationHistory
      if (h.getActiveIndex() > 0 && h.getEntryAtIndex(0)?.url === 'about:blank')
        h.removeEntryAtIndex(0)
      // A new document: the notifications told of so far were the old one's. Not on starting to navigate: a
      // navigation that turns into a download leaves the old document in place.
      tab.notes = null
      if (!wc.getURL().startsWith('panes://error')) tab.failed = null
      tab.keyLock = false
      if (!tab.private) this.deps.history.add(wc.getURL(), wc.getTitle())
      this.lastFind = ''
      refresh()
    })
    wc.on('did-navigate-in-page', (_e, url, isMainFrame) => {
      if (isMainFrame) tab.dirty = true // an app that changes page without loading one (Gmail, YouTube)
      if (isMainFrame && !tab.private) this.deps.history.add(url, wc.getTitle())
      refresh()
    })
    wc.on('page-title-updated', (_e, title) => {
      tab.dirty = true
      if (!tab.private) this.deps.history.updateMeta(wc.getURL(), { title })
      tab.attention = noteTitle(tab.attention, title, this.looking(id))
      refresh()
    })
    wc.on('found-in-page', (_e, r) => {
      // the page find runs in: the active tab, or the canvas preview's
      if (this.pageTab() === tab) {
        const result = { active: r.activeMatchOrdinal, matches: r.matches }
        this.send('ui:find-result', result)
        this.onFindResult?.(result)
      }
    })
    wc.on('cursor-changed', (_e, type) => this.cursorOf.set(wc, type))
    wc.on('context-menu', (_e, params) =>
      [...this.liveRightAt].some(([, at]) => Date.now() - at < 600)
        ? undefined // the driver's right click: no native menu on the host's screen, where they cannot see it
        : showContextMenu(this.win, wc, params, {
            qr: () => void this.showQr(id),
            openTab: (u) =>
              tab.tor
                ? this.create(u, true, this.activeSpaceId, undefined, true, true)
                : tab.private
                  ? this.newPrivateTab(u)
                  : this.create(u),
            openPrivate: (u) => this.newPrivateTab(u),
            onBoard: this.canvasMode,
            openSplit: (u) => {
              // on the board: beside the page in the preview (it then shows the two side by side), not the tab view's
              const base = this.canvasMode ? id : this.activeId
              const nid = this.create(u, false)
              if (base !== null) {
                this.activate(base)
                this.splitWith(nid)
              }
            },
            pip: () => this.togglePip(),
            print: () => this.printPage(),
            // chat never reads a private or Tor tab, so there is nothing to ask about there
            // AI turned off: no "Ask AI" in the page's menu (it would open a conversation that cannot answer)
            askAi:
              tab.private || tab.tor || !this.deps.settings.get().ai.enabled
                ? null
                : (text) => this.askAi(text),
            explain:
              tab.private ||
              tab.tor ||
              !this.deps.settings.get().ai.enabled ||
              !this.deps.settings.get().ai.selectionAsk
                ? null
                : () => this.onAskSelection?.(),
            circle: () => this.onCircle?.(),
            searchUrl: (t) => this.deps.settings.searchUrl() + encodeURIComponent(t),
            viewSource: () => this.viewSource(wc.getURL())
          })
    )
    wc.on('enter-html-full-screen', () => this.setFullscreen(id))
    wc.on('leave-html-full-screen', () => this.setFullscreen(null))
    wc.on('did-stop-loading', () => {
      tab.dirty = true
      this.refresh()
      this.scheduleSnapshot(id)
      // the canvas board has every view hidden: a page that loads there is pictured off-screen for its card
      if (this.canvasMode) {
        if (tab.thumbTimer) clearTimeout(tab.thumbTimer)
        tab.thumbTimer = setTimeout(() => void this.captureForCanvas(id), 500)
      }
    })
    wc.on('did-finish-load', () => {
      // Pinch to zoom magnifies the page where the fingers are, as on a Mac: the page keeps its layout and the view
      // zooms over it (Electron leaves it off). Ctrl+wheel and Ctrl+= stay the page zoom that re-lays the page out.
      void wc.setVisualZoomLevelLimits(1, PINCH_MAX).catch(() => undefined)
      if (tab.failed) return
      this.onPageLoaded?.({
        id,
        url: wc.getURL(),
        title: wc.getTitle(),
        private: tab.private,
        tor: tab.tor,
        wc
      })
    })
    wc.on('did-start-navigation', (details) => {
      if (!details.isMainFrame || details.isSameDocument) return
      if (this.tryHttps(tab, wc, details.url)) return
      followIdentity(wc, this.identities(tab), details.url)
      tab.favicon = null
      // the tab's own mute goes with it; a muted site is silent in any tab, and leaving one is heard again
      if (siteKey(details.url) !== siteKey(wc.getURL())) tab.mute = muteAfterSiteChange(tab.mute)
      this.applyMute(tab, details.url)
      // panes:// pages are separate documents, so the view shows its own background between
      // navigations. Match the page's stage colour so moving between them does not flash white.
      const space = this.deps.spaces.get(tab.spaceId)
      const dark =
        space?.mode === 'system' || !space ? nativeTheme.shouldUseDarkColors : space.mode === 'dark'
      tab.view.setBackgroundColor(
        details.url.startsWith('panes://') && space
          ? stageBackground(space.color, space.tint, dark)
          : '#ffffff'
      )
    })
    // Capture is reported per frame (a call widget can be an iframe; see captureReport). A page's capture ends with
    // its document, so it is cleared when a new one commits (not when a navigation merely starts: a download or a
    // 204 never replaces the page, which goes on capturing), and a frame's when that frame is replaced or removed.
    wc.on('did-frame-navigate', (_e, _url, _code, _status, isMainFrame, processId, routingId) => {
      const was = tab.capture
      if (isMainFrame) {
        tab.captureFrames.clear()
        tab.captureHold = NO_HOLD // a new page has captured nothing: no hold carries over to it
      } else {
        const node = webFrameMain.fromId(processId, routingId)?.frameTreeNodeId
        if (node === undefined || !tab.captureFrames.delete(node)) return
      }
      this.showCapture(tab, was)
    })
    wc.on('console-message', (e) => {
      if (isPreviewEsc(e.message)) this.onPreviewEsc(id)
    })
    wc.on('page-favicon-updated', (_e, favicons) => {
      // A page swapping one icon for another (not its first icon after loading) is drawing a badge into it.
      const next = favicons[0] ?? null
      if (tab.favicon && next && next !== tab.favicon && !wc.isLoading()) {
        tab.attention = noteFavicon(tab.attention, this.looking(id))
      }
      tab.favicon = next
      if (!tab.private && !tab.tor) {
        this.deps.history.updateMeta(wc.getURL(), { favicon: tab.favicon })
        this.deps.favicons?.allow(next)
      }
      this.refresh()
    })
    wc.on('before-input-event', (e, input) => {
      if (input.type === 'keyDown') tab.dirty = true
      this.handleKey(e, input)
    })
    wc.on('focus', () => this.focusPane(id))
    // Ctrl+wheel over a page drives the tab stack (page zoom is not wired up, so nothing fights it).
    wc.on('input-event', (_e, ev) => {
      if (ev.type === 'mouseDown' || ev.type === 'mouseWheel') tab.dirty = true
      if (ev.type === 'mouseDown') this.focusPane(id)
      if (ev.type !== 'mouseWheel') return
      // The built-in PDF viewer (and anything else in an extension frame) uses Ctrl+wheel to zoom: there the
      // stack opens on Shift+wheel instead (and Ctrl+Tab still works).
      const inExtension = wc.mainFrame.framesInSubtree.some((f) =>
        f.url.startsWith('chrome-extension://')
      )
      const wanted = inExtension ? ['shift'] : ['control', 'ctrl']
      if (!ev.modifiers?.some((m) => wanted.includes(m))) return
      if (!inExtension && !this.ctrlHeld()) return // a pinch, not Ctrl and scroll
      this.shiftStack = inExtension
      const { wheelTicksY = 0, deltaY = 0 } = ev as MouseWheelInputEvent
      // Chromium's wheel delta is positive for scroll-up; the renderer expects DOM units (down is positive).
      this.send('ui:stack-wheel', wheelTicksY !== 0 ? -wheelTicksY * 100 : -deltaY)
    })
    // a link DevTools opens (a source file, a request's address, "Open in new tab"): a tab of Panes', in the page's
    // space, instead of nothing at all
    wc.on('devtools-open-url', (_e, url) => {
      if (/^https?:\/\//i.test(url))
        this.create(url, true, tab.spaceId, undefined, tab.private, tab.tor)
    })
    wc.setWindowOpenHandler(({ url, features, disposition }) => {
      // Sign-in flows (Google, Figma, ...) open a popup and message the page that opened it, so a
      // real popup window must stay linked to its opener. Ordinary links still become tabs. An empty page
      // (about:blank) is one a script means to write into or navigate itself, so it too must keep its opener:
      // as a separate tab it would be cut off from the page that wanted it (and was once searched for).
      if (
        disposition === 'new-window' ||
        url === 'about:blank' ||
        url === '' ||
        /\b(width|height|popup)\b/i.test(features)
      ) {
        return {
          action: 'allow',
          overrideBrowserWindowOptions: this.popupOptions(features, tabSession)
        }
      }
      // A tab like any other, but the page that opened it keeps hold of it, as in Chrome: window.open(url) hands
      // back the new window (sites took the null they got as "pop-up blocked"), and the two can talk.
      const adopted = this.adoptable(id, url)
      if (adopted) {
        return {
          action: 'allow',
          outlivesOpener: true,
          createWindow: (options) => this.adoptOpened(options, url, id).webContents
        }
      }
      this.openLink(url, id)
      return { action: 'deny' }
    })
    wc.on('will-navigate', (e, url) => {
      if (this.inviteHandler?.(url)) return e.preventDefault()
      if (this.externalScheme(url)) {
        e.preventDefault()
        this.openLink(url, id)
      }
    })
  }

  /**
   * Hosts whose https: did not work this run (HTTPS-first): they load on http: without trying again. ponytail: kept
   * for the run only; after a restart such a host is tried over https: once more (one failed attempt each).
   */
  private httpOnly = new Set<string>()

  /**
   * HTTPS-first: an http: page on a public host is asked over https: instead (Chrome's HTTPS upgrades). True when the
   * navigation was replaced. The https: page sending you back to http: (a site that has no https) is let through,
   * and so is every host whose https: failed before; did-fail-load goes back to http: when the https: one fails.
   */
  private tryHttps(tab: Tab, wc: WebContents, url: string): boolean {
    const up = tab.upgraded
    if (up && url.startsWith('https:') && hostOf(url) === hostOf(up.to)) return false // the attempt itself
    tab.upgraded = undefined
    if (!this.deps.settings.get().httpsFirst) return false
    const host = hostOf(url)
    // straight back to http: from the https: just tried (within a few seconds): this site has no https
    if (up && host === hostOf(up.from) && url.startsWith('http:') && Date.now() - up.at < 10_000) {
      this.httpOnly.add(host)
      return false
    }
    if (this.httpOnly.has(host)) return false
    const to = httpsUpgrade(url)
    if (!to) return false
    tab.upgraded = { from: url, to, at: Date.now() }
    // a tick later: a navigation started inside another's start fails at once (ERR_FAILED); this one replaces it
    setImmediate(() => {
      if (!wc.isDestroyed() && tab.upgraded?.to === to) void wc.loadURL(to).catch(() => {})
    })
    return true
  }

  /**
   * Whether a page opened from this tab can be adopted as a tab, still linked to its opener: not an address handed to
   * another app, not from a private or Tor tab (those open through their own paths), not with pages drawn off screen.
   */
  private adoptable(from: number, url: string): boolean {
    const opener = this.tabs.get(from)
    if (!opener || opener.private || opener.tor || this.externalScheme(url)) return false
    return !this.deps.settings.get().offscreenPages
  }

  /** A page a script opened, as a tab (see adoptable): on the board, behind it with an arrow from its opener. */
  private adoptOpened(
    options: Electron.BrowserWindowConstructorOptions,
    url: string,
    from: number
  ): TabView {
    const view = this.placeView(
      new WebContentsView({
        webPreferences: options.webPreferences,
        // Electron's own contents for the new page, made with the opener link: adopted, not replaced
        webContents: (options as { webContents?: WebContents }).webContents
      })
    )
    const onBoard = this.canvasMode
    const id = this.create('', !onBoard, this.activeSpaceId, undefined, false, false, { view, url })
    if (onBoard) this.send('canvas:link-opened', from, id)
    const group = this.tabs.get(from)?.groupId ?? null
    if (group !== null) this.addToGroup(id, group)
    return view
  }

  private externalScheme(url: string): boolean {
    try {
      return OPEN_EXTERNALLY.has(new URL(url).protocol)
    } catch {
      return false
    }
  }

  /** mailto:/tel: go to the OS; everything else becomes a tab. */
  private openLink(url: string, from?: number): void {
    if (this.inviteHandler?.(url)) return
    if (this.externalScheme(url)) {
      if (url.toLowerCase().startsWith('mailto:')) return this.openMailto(url)
      return void shell.openExternal(url)
    }
    const opener = from === undefined ? undefined : this.tabs.get(from)
    // on the canvas board the page opens behind it, as a card the board draws an arrow to, shown in the preview
    const onBoard = this.canvasMode && from !== undefined && !opener?.private && !opener?.tor
    const id = opener?.tor
      ? this.create(url, true, this.activeSpaceId, undefined, true, true)
      : opener?.private
        ? this.newPrivateTab(url)
        : onBoard
          ? this.create(url, false)
          : this.create(url)
    if (onBoard) this.send('canvas:link-opened', from, id)
    // A link opened from a tab in a group joins that group, at its bottom.
    const group = from === undefined ? null : (this.tabs.get(from)?.groupId ?? null)
    if (group !== null) this.addToGroup(id, group)
  }

  /** Browser shortcuts. Registered on every tab and the UI window so they work wherever focus is. */
  handleKey(event: Event, input: Input): void {
    // the real Ctrl key, as the keyboard says it (see ctrlHeld)
    if (input.type === 'keyDown' && (input.control || input.meta)) this.ctrlAt = Date.now()
    else if (input.type === 'keyUp' && (input.key === 'Control' || input.key === 'Meta'))
      this.ctrlAt = 0
    if (this.trackEscHold(input)) return // the page still sees the key; only the exit is timed
    if (input.type === 'keyUp' && (input.key === 'Control' || input.key === 'Meta')) {
      this.send('ui:stack-release')
      return
    }
    // a stack opened with Shift+wheel (over a PDF) is let go of with Shift
    if (input.type === 'keyUp' && input.key === 'Shift' && this.shiftStack) {
      this.shiftStack = false
      this.send('ui:stack-release')
      return
    }
    if (input.type !== 'keyDown') return
    // Typed just after Ctrl+T, before the window has the keyboard (a busy machine, a heavy page): the keys still land
    // in the page that had it, where they are its shortcuts (YouTube's k, f, m) and the search never sees them. They
    // are the search's: kept from the page and handed to the field that is coming.
    if (
      Date.now() < this.typeAheadUntil &&
      typeAheadKey('', {
        key: input.key,
        ctrlKey: !!input.control,
        metaKey: !!input.meta,
        altKey: !!input.alt
      }) !== null
    ) {
      event.preventDefault()
      this.send('ui:type-ahead-key', input.key)
      return
    }
    const mod = input.control || input.meta
    const k = input.key.toLowerCase()
    // the tour asks for a shortcut and must see it, without the feature running under it (Ctrl+Shift+K would swap
    // the window for the board and end the tour): every modified key goes to the tour alone while it is up
    // (Alt+F4 still closes the window)
    if (this.tourOpen && (mod || input.alt || /^f\d+$/.test(k)) && !(input.alt && k === 'f4')) {
      this.send('ui:tour-key', {
        key: input.key,
        ctrlKey: !!input.control,
        metaKey: !!input.meta,
        shiftKey: !!input.shift,
        altKey: !!input.alt
      })
      event.preventDefault()
      return
    }
    let handled = true

    if (mod && !input.alt && !input.shift) {
      if (k === 't') this.newTabOrCard()
      else if (k === 'w' && this.canvasMode) {
        // on the board: the page in the preview closes; the preview goes back to the page it was opened from (the
        // arrow into its card), or closes with it. With none open the board takes the
        // key (it closes the selected card's tab). Never the tab view's tab, which is not on screen.
        const id = this.previewOpen ? (this.pageTab() ? this.pageTabId() : null) : null
        if (id !== null) {
          // the preview's own page: the preview closes with it; a split's other pane: only that pane goes
          if (!this.companions.has(id)) this.send('canvas:preview-key', 'back')
          this.close(id, true)
        } else handled = false
      } else if (k === 'w' && this.activeId !== null) this.close(this.activeId, true)
      else if (k === 'f4' && this.activeId !== null) this.close(this.activeId, true)
      else if (k === 'l') this.command('focus-address')
      else if (k === 'r') this.reload()
      else if (k === 'f5') this.reload(true)
      else if (k === 'u') this.viewSource()
      else if (k === 'b') this.command('toggle-sidebar')
      else if (k === '\\') this.toggleSplit()
      else if (k === 'f') this.command('find')
      else if (k === 'g')
        this.findAgain(true) // as F3 (Chrome's Ctrl+G)
      // on the board Ctrl+D duplicates the selected cards (the board's own key handler)
      else if (k === 'd' && !this.canvasMode) this.toggleBookmark()
      else if (k === 'h') this.openInternal('history')
      else if (k === 'j') this.openInternal('downloads')
      else if (k === ',') this.openInternal('settings')
      else if (k === 'p') this.onPrint?.(false)
      else if (k === 'm') this.runAction('mute')
      else if (k === '=' || k === '+') this.zoom(ZOOM_STEP)
      else if (k === '-') this.zoom(-ZOOM_STEP)
      else if (k === '0') this.zoom(null)
      else if (k === 'tab')
        this.send('ui:stack-wheel', STACK_STEP) // hold Ctrl and tap Tab: fly through the stack, release to land
      else if (k === 'pagedown') this.step(1)
      else if (k === 'pageup') this.step(-1)
      else if (/^[1-9]$/.test(k)) this.activateIndex(Number(k) - 1)
      else handled = false
    } else if (mod && input.alt && !input.shift) {
      const target = /^[1-9]$/.test(k) ? this.deps.spaces.list()[Number(k) - 1] : undefined
      if (target) this.switchSpace(target.id)
      else handled = false
    } else if (mod && input.shift && !input.alt) {
      if (k === ' ') this.command('open-stack')
      else if (k === 'f12' && this.deps.settings.get().debugPanes)
        this.win.webContents.openDevTools({ mode: 'detach' }) // Panes' own interface (Settings, debugging)
      else if (k === 'r') this.reload(true)
      else if (k === 'n') this.newPrivateTab()
      else if (k === 'delete') this.openInternal('settings', 'clear-data')
      else if (k === 'b') this.openInternal('bookmarks')
      else if (k === 'g')
        this.findAgain(false) // as Shift+F3
      else if (k === 'j') this.devToolsAt(this.current(), 'console')
      else if (k === 'c') this.devToolsAt(this.current(), 'inspect')
      else if (k === 'pagedown') this.moveActive(1)
      else if (k === 'pageup') this.moveActive(-1)
      else if (k === 'tab') this.send('ui:stack-wheel', -STACK_STEP)
      else if (k === 'a') this.command('toggle-taskview')
      else if (k === 'p') this.onPrint?.(true)
      else if (k === 'e') this.runAction('reader')
      else if (k === 'y') this.runAction('ask-selection')
      else if (k === 's') this.runAction('circle')
      else if (k === 'k') this.command('toggle-canvas')
      else if (k === 'l') this.command('toggle-chat')
      else if (k === 't') this.reopenClosed()
      else if (k === 'o') this.openInternal('bookmarks')
      else if (k === 'd') this.dumpTabs()
      else if (k === 'i') this.toggleDevTools(this.current())
      else if (k === '+') this.zoom(ZOOM_STEP)
      else handled = false
    } else if (input.alt && input.shift && !mod) {
      const dirs: Record<string, Edge> = {
        arrowleft: 'left',
        arrowright: 'right',
        arrowup: 'top',
        arrowdown: 'bottom'
      }
      if (dirs[k]) this.movePane(dirs[k])
      else handled = false
    } else if (input.alt && !mod && !input.shift) {
      if (k === 'arrowleft') this.back()
      else if (k === 'arrowright') this.forward()
      else if (k === 'p') this.togglePip()
      else if (k === 'd') this.command('focus-address')
      else handled = false
    } else if (k === 'f5' && !mod) {
      this.reload()
    } else if (k === 'f6' && !mod) {
      this.command('focus-address')
    } else if (k === 'f3' && !mod) {
      this.findAgain(!input.shift)
    } else if (k === 'f11' && !mod) {
      this.win.setFullScreen(!this.win.isFullScreen())
    } else if (k === 'f12' && !mod) {
      this.toggleDevTools(this.current())
    } else if (k === 'escape' && this.fullscreenId !== null) {
      this.setFullscreen(null)
    } else {
      handled = false
    }
    if (handled) event.preventDefault()
  }

  // ---- thumbnails ----

  private scheduleSnapshot(id: number): void {
    const tab = this.tabs.get(id)
    if (!tab) return
    if (tab.thumbTimer) clearTimeout(tab.thumbTimer)
    tab.thumbTimer = setTimeout(() => void this.snapshot(id), 800)
  }

  /** Whether a tab's picture has the shape of the page as it is now (it is shown in its place). */
  private thumbFits(id: number, t: Tab): boolean {
    const r = this.rects[id]
    if (!r || t.thumbSize.w === 0) return false
    return Math.abs(r.width - t.thumbSize.w) <= 3 && Math.abs(r.height - t.thumbSize.h) <= 3
  }

  /** `leaving`: it is going off screen this moment (a just-hidden page can still be captured). */
  private async snapshot(id: number, sharp = false, leaving = false): Promise<void> {
    const tab = this.tabs.get(id)
    if (!tab || this.overlay || (!leaving && !this.visibleIds().includes(id)) || this.isBlank(tab))
      return
    const startedAt = Date.now()
    try {
      tab.dirty = false // before the capture: a change that lands while it runs marks it again
      const img = await tab.view.webContents.capturePage()
      if (img.isEmpty()) tab.dirty = true // nothing taken: the page still differs from its picture
      // a newer picture landed while this one was taken (the preview's, a load's): it is kept
      if (img.isEmpty() || !this.tabs.has(id) || tab.thumbAt > startedAt) return
      const width = sharp ? img.getSize().width : THUMB_WIDTH
      const picture = sharp ? img : img.resize({ width, quality: 'good' })
      const jpeg = picture.toJPEG(sharp ? 82 : 72)
      tab.thumbSharp = sharp
      const at = this.rects[id]
      tab.thumbSize = at ? { w: at.width, h: at.height } : { w: 0, h: 0 }
      tab.thumbAt = Date.now()
      this.setThumb(id, tab, jpeg)
    } catch {
      tab.dirty = true // tab closed or view torn down mid-capture
    }
  }

  // ---- canvas (main/ai/canvas.ts): pictures of tabs that are not on screen ----

  /** The tabs of a space with what the canvas needs to know about their pictures. */
  canvasTabs(spaceId: number): Array<{
    id: number
    url: string
    title: string
    private: boolean
    tor: boolean
    unloaded: boolean
    thumbAt: number
    hasThumb: boolean
  }> {
    const out: ReturnType<TabManager['canvasTabs']> = []
    for (const [id, t] of this.tabs) {
      if (t.spaceId !== spaceId) continue
      const wc = liveContents(t)
      out.push({
        id,
        url: t.pending?.url ?? wc?.getURL() ?? t.firstUrl,
        title: t.pending?.title || wc?.getTitle() || '',
        private: t.private,
        tor: t.tor,
        unloaded: t.unloaded,
        thumbAt: t.thumbAt,
        hasThumb: !!t.thumb
      })
    }
    return out
  }

  /** A fresh picture of a loaded tab that may be hidden. Never for a private or Tor tab. */
  /** A page that loaded while the canvas is up: its picture, tried a few times (the first capture can fail). */
  private async captureForCanvas(id: number): Promise<void> {
    for (let i = 0; i < 3; i++) {
      const before = this.tabs.get(id)?.thumbAt
      await this.captureHidden(id)
      const t = this.tabs.get(id)
      if (!t || !this.canvasMode || t.thumbAt !== before) return
      await new Promise((res) => setTimeout(res, 500 + i * 500))
    }
  }

  /**
   * Sharper pictures for cards shown larger than their picture (the board zoomed in on them), at about the width they
   * take on screen: one tab at a time (each is shown out of sight for a moment), the newest ask first.
   */
  sharpen(list: Array<{ id: number; width: number }>): void {
    for (const { id, width } of list) this.sharpWant.set(id, width)
    if (this.sharpening) return
    this.sharpening = true
    void (async () => {
      try {
        while (this.sharpWant.size > 0 && this.canvasMode) {
          const [id, width] = [...this.sharpWant].pop()!
          this.sharpWant.delete(id)
          // a picture at the page's own size is as sharp as it gets: a card shown wider than the page is not taken
          // again on every pan of the board
          const t = this.tabs.get(id)
          if (t?.thumbSharp && !t.dirty) continue
          await this.captureHidden(id, width)
        }
      } finally {
        this.sharpWant.clear()
        this.sharpening = false
      }
    })()
  }
  private sharpWant = new Map<number, number>()
  private sharpening = false

  /** One capture of a tab at a time: two would each show it out of sight and hide it under the other. */
  private hiddenShots = new Map<number, Promise<void>>()
  captureHidden(id: number, width = CANVAS_THUMB_WIDTH): Promise<void> {
    const running = this.hiddenShots.get(id)
    if (running) return running
    const p = this.captureHiddenNow(id, width).finally(() => this.hiddenShots.delete(id))
    this.hiddenShots.set(id, p)
    return p
  }

  private async captureHiddenNow(id: number, width: number): Promise<void> {
    const startedAt = Date.now()
    const tab = this.tabs.get(id)
    const wc = tab && liveContents(tab)
    if (!tab || !wc || tab.private || tab.tor || tab.unloaded || tab.failed || this.isBlank(tab)) {
      return
    }
    try {
      // A hidden view draws nothing, and one that was never on screen (opened while the canvas is up) has no size
      // either. Off the window it counts as hidden too, so it is shown with only its top-left pixel inside the
      // window's bottom-right corner, which its own rounded corner leaves transparent: nothing shows, yet it paints.
      // The page must not learn it was shown (sites take it as read, see shared/unseen.ts): held first.
      let hidden = !tab.view.getVisible()
      if (hidden) {
        await holdUnseen(wc, true)
        hidden = this.tabs.has(id) && !tab.view.getVisible() // (shown, or closed, meanwhile)
        if (!hidden) void holdUnseen(wc, false, tab.view.getVisible())
      }
      if (hidden) {
        const b = tab.view.getBounds()
        const [w, h] = this.win.getContentSize()
        const r = this.activeRect()
        tab.view.setBounds({
          x: w - 3,
          y: h - 3,
          width: b.width >= 64 ? b.width : Math.max(800, r?.width ?? w),
          height: b.height >= 64 ? b.height : Math.max(600, r?.height ?? h)
        })
        tab.view.setVisible(true)
        wc.invalidate()
        await new Promise((res) => setTimeout(res, 400))
      }
      let img: Electron.NativeImage | null
      tab.dirty = false // before the capture, as in snapshot: a change that lands while it runs marks it again
      try {
        // a page that never draws must not hold the card up: give up after a while (the card keeps its words)
        img = await Promise.race([
          wc.capturePage(undefined, { stayHidden: true }),
          new Promise<null>((res) => setTimeout(() => res(null), 2500))
        ])
      } finally {
        // back out of sight unless it became the page on screen (or the live page) meanwhile
        if (hidden && this.tabs.has(id)) {
          this.applyVisibility()
          void holdUnseen(wc, false, tab.view.getVisible())
        }
      }
      if (!img || img.isEmpty()) tab.dirty = true // nothing taken: still differs from its picture
      if (!img || img.isEmpty() || !this.tabs.has(id) || tab.thumbAt > startedAt) return
      const full = img.getSize().width
      const w = Math.min(full, Math.max(CANVAS_THUMB_WIDTH, Math.round(width)))
      const jpeg = (w < full ? img.resize({ width: w, quality: 'good' }) : img).toJPEG(
        w > CANVAS_THUMB_WIDTH ? 80 : 70
      )
      tab.thumbSharp = w >= full
      tab.thumbSize = { w: 0, h: 0 }
      tab.thumbAt = Date.now()
      this.setThumb(id, tab, jpeg)
    } catch {
      // closed mid-capture
    }
  }

  /**
   * Show a tab live to the others in a shared space, or stop: it is loaded, kept painting and unthrottled while it is.
   * False when it cannot be (no such tab, private or Tor).
   */
  setLiveShared(id: number, on: boolean): boolean {
    const t = this.tabs.get(id)
    if (on && (!t || t.private || t.tor)) return false
    if (on) {
      this.liveShared.add(id)
      if (t!.rest === 'frozen') void this.thaw(t!) // a frozen page sends no frames: the watchers would see it stopped
      this.ensureLoaded(id, t!)
    } else {
      this.liveShared.delete(id)
      this.liveDrivenAt.delete(id)
      this.liveInputs.delete(id)
      this.liveButtons.delete(id)
      this.liveRightAt.delete(id)
      this.liveAspect.delete(id)
      this.livePw.delete(id)
    }
    const wc = t && liveContents(t)
    if (wc && !wc.isDestroyed())
      wc.setBackgroundThrottling(!on && id !== this.activeId && !this.streaming.has(id))
    this.applyVisibility()
    return true
  }

  /**
   * Where the person's pointer is over a tab shown live, as fractions of its page; null when it is not over the page
   * on screen (tab capture draws no cursor, so the host's window sends it to the watchers itself).
   */
  pointerIn(id: number): { x: number; y: number } | null {
    const t = this.tabs.get(id)
    if (!t || this.win.isDestroyed() || !this.win.isFocused() || !t.view.getVisible()) return null
    const [w, h] = this.win.getContentSize()
    return pointerOver(
      screen.getCursorScreenPoint(),
      this.win.getContentBounds(),
      t.view.getBounds(),
      {
        w,
        h
      }
    )
  }

  /** The tab's address and title, for those it is shown to. */
  liveInfo(id: number): { url: string; title: string } | null {
    const t = this.tabs.get(id)
    const wc = t && liveContents(t)
    if (!t || !wc || wc.isDestroyed()) return null
    return { url: wc.getURL(), title: wc.getTitle() }
  }

  /**
   * Someone the person let take control of a tab shown live (main/share.ts) moved, clicked, scrolled or typed: done to
   * the page as if here. Positions come as fractions of the page, so the two need not be the same size.
   */
  setLiveAspect(id: number, aspect: number): void {
    if (!this.liveShared.has(id) || Math.abs((this.liveAspect.get(id) ?? 0) - aspect) < 0.02) return
    this.liveAspect.set(id, aspect)
    this.applyVisibility()
  }

  /** The live tab's page cursor (CSS name, as Chromium says it), for whoever drives it. */
  /**
   * Where the main video of a live tab's page is, for the watchers' Focus on video: the biggest one with a picture,
   * as the picture itself (its own black bars left out), clipped to the page, in fractions of the page; null when
   * there is none worth it. Videos inside frames are not looked for (ponytail: embedded players show the whole page).
   */
  async liveVideo(id: number): Promise<[number, number, number, number] | null> {
    const t = this.tabs.get(id)
    const wc = t && this.liveShared.has(id) ? liveContents(t) : undefined
    if (!wc || wc.isDestroyed()) return null
    try {
      const r: unknown = await wc.executeJavaScript(LIVE_VIDEO_SCRIPT)
      return Array.isArray(r) && r.length === 4 ? (r as [number, number, number, number]) : null
    } catch {
      return null
    }
  }

  liveCursor(id: number): string {
    const t = this.tabs.get(id)
    const wc = t && liveContents(t)
    return (wc && !wc.isDestroyed() && this.cursorOf.get(wc)) || 'default'
  }

  remoteInput(id: number, ev: RemoteInput): void {
    // the driver drives the page, never the host's browser: no browser shortcuts, no paste of the host's clipboard,
    // no middle click (a new tab in the host's browser)
    if (ev.t === 'key' && !driverKeyAllowed(ev.key, ev.mods)) return
    if ((ev.t === 'down' || ev.t === 'up') && ev.b === 'middle') return
    this.liveDrivenAt.set(id, Date.now())
    // the pointer at once (a click, a drag, a scroll must not wait behind keys); keys in order, after their check
    if (ev.t !== 'key' && ev.t !== 'char') return void this.applyRemoteInput(id, ev)
    const next = (this.liveInputs.get(id) ?? Promise.resolve()).then(() =>
      this.applyRemoteInput(id, ev)
    )
    this.liveInputs.set(
      id,
      next.catch(() => {})
    )
  }

  /**
   * Keys never reach a password field for the person driving: true when one has the focus in any frame of the page.
   * Errs closed (a frame that cannot be asked counts as no, but any frame saying yes blocks).
   */
  private async passwordFocused(wc: WebContents): Promise<boolean> {
    const probe =
      "(() => { const a = document.activeElement; return !!a && a.tagName === 'INPUT' && a.type === 'password' })()"
    const frames = wc.mainFrame.framesInSubtree.filter((f) => !f.isDestroyed())
    const said = await Promise.all(frames.map((f) => f.executeJavaScript(probe).catch(() => false)))
    return said.some((v) => v === true)
  }

  private async applyRemoteInput(id: number, ev: RemoteInput): Promise<void> {
    if (!this.liveShared.has(id)) return
    const t = this.tabs.get(id)
    const wc = t && liveContents(t)
    if (!t || !wc || wc.isDestroyed()) return
    if (ev.t === 'key' || ev.t === 'char') {
      const pw = this.livePw.get(id)
      let yes = pw?.yes ?? false
      if (!pw || Date.now() - pw.at > PW_CHECK_MS) {
        yes = await this.passwordFocused(wc)
        this.livePw.set(id, { at: Date.now(), yes })
      }
      if (yes) return
    }
    if (wc.isDestroyed() || !this.liveShared.has(id)) return
    const { width, height } = t.view.getBounds()
    const at = (v: number, size: number): number => Math.round(Math.min(1, Math.max(0, v)) * size)
    let held = this.liveButtons.get(id)
    if (!held) this.liveButtons.set(id, (held = new Set()))
    switch (ev.t) {
      case 'move':
      case 'down':
      case 'up': {
        const b = ev.b ?? 'left'
        if (ev.t === 'down') {
          held.add(b)
          this.livePw.delete(id) // a click may move the focus: the next key asks again
          if (b === 'right') this.liveRightAt.set(id, Date.now())
        }
        if (ev.t === 'up') held.delete(b)
        wc.sendInputEvent({
          type: ev.t === 'move' ? 'mouseMove' : ev.t === 'down' ? 'mouseDown' : 'mouseUp',
          x: at(ev.x, width),
          y: at(ev.y, height),
          // a move with a button held is a drag (selecting text, a slider, a scrollbar)
          button: ev.t === 'move' ? ([...held][0] ?? 'left') : b,
          clickCount: ev.n ?? 1,
          modifiers: [...held].map((h) => `${h}buttondown` as const)
        })
        break
      }
      case 'wheel':
        wc.sendInputEvent({
          type: 'mouseWheel',
          x: at(ev.x, width),
          y: at(ev.y, height),
          deltaX: -ev.dx,
          deltaY: -ev.dy,
          canScroll: true,
          hasPreciseScrollingDeltas: true
        })
        break
      case 'key':
        wc.sendInputEvent({
          type: ev.up ? 'keyUp' : 'keyDown',
          keyCode: electronKey(ev.key),
          modifiers: ev.mods
        })
        break
      case 'char':
        wc.sendInputEvent({ type: 'char', keyCode: ev.text })
        break
    }
  }

  /** When a tab's picture was taken (0 when it has none). */
  thumbAt(id: number): number {
    const t = this.tabs.get(id)
    return t && t.thumb ? t.thumbAt || 1 : 0 // one from the disk cache (a restored tab) counts as old, not none
  }

  /** The picture a normal tab has (null for private and Tor tabs, which are never kept or shown elsewhere). */
  thumbOf(id: number): Buffer | null {
    const t = this.tabs.get(id)
    return t && !t.private && !t.tor && t.thumb ? this.pics.get(id) : null
  }

  /** Give a tab with no picture one from the disk cache (an unloaded tab after a restart). */
  /** A picture of the page as it is right now (the canvas preview's, as it closes): the tab's picture from now on. */
  takeThumb(id: number, jpeg: Buffer, takenAt = Date.now()): void {
    const t = this.tabs.get(id)
    // never over a newer one (a picture kept from the preview is handed over a moment after it was taken)
    if (!t || t.private || t.tor || t.thumbAt > takenAt) return
    t.thumbAt = takenAt
    t.thumbSharp = false
    t.dirty = false
    this.setThumb(id, t, jpeg)
  }

  seedThumb(id: number, jpeg: Buffer): void {
    const t = this.tabs.get(id)
    if (!t || t.private || t.tor || t.thumb) return
    this.setThumb(id, t, jpeg)
  }

  // ---- dark websites ----

  /**
   * Pages already follow a dark space through prefers-color-scheme (Electron's theme matches the space).
   * This also asks Chromium to darken the pages that have no dark theme of their own, which it leaves
   * alone on pages that do. Needs the DevTools protocol; cheap, and only attached while it is wanted.
   */
  private setDarkening(tab: Tab, on: boolean): void {
    const wc = liveContents(tab)
    if (!wc || tab.unloaded || tab.darkened === on) return
    tab.darkened = on
    const dbg = wc.debugger
    void (async () => {
      try {
        if (on) {
          if (!dbg.isAttached()) dbg.attach('1.3')
          await dbg.sendCommand('Emulation.setAutoDarkModeOverride', { enabled: true })
        } else if (dbg.isAttached()) {
          await dbg.sendCommand('Emulation.setAutoDarkModeOverride', {})
          // stays attached: the Chrome identity override lives on the same debugger
        }
      } catch {
        tab.darkened = !on // the page went away mid-call; the next sweep retries
      }
    })()
  }

  /**
   * Bring every tab in line with the current theme and the setting. Panes' own pages are left alone: they are drawn
   * for the scheme already, and Chromium's darkening would wipe out their light-on-dark surfaces and buttons.
   */
  applyDarkening(): void {
    const on = this.deps.settings.get().darkenSites && nativeTheme.shouldUseDarkColors
    for (const t of this.tabs.values()) {
      const own = liveContents(t)?.getURL().startsWith('panes://') ?? false
      this.setDarkening(t, on && !own)
    }
  }

  // ---- tab groups ----

  private groupOf = (id: number): number | null => this.tabs.get(id)?.groupId ?? null

  /** A group with no tabs left is gone. */
  private pruneGroups(): void {
    const used = new Set([...this.tabs.values()].map((t) => t.groupId))
    for (const id of this.groups.keys()) if (!used.has(id)) this.groups.delete(id)
  }

  /** Take a tab out of its group, parking it just after the group so the group stays one run. */
  private leaveGroup(id: number): void {
    const tab = this.tabs.get(id)
    const old = tab?.groupId
    if (!tab || old == null) return
    tab.groupId = null
    this.reorder(placeInGroup(this.own(), this.groupOf, id, old))
  }

  /** Pin a tab (it moves to the end of the pinned ones) or unpin it (to just after them). */
  setPinned(id: number, pinned: boolean): void {
    const tab = this.tabs.get(id)
    if (!tab || tab.pinned === pinned) return
    tab.pinned = pinned
    if (pinned) tab.groupId = null // a pinned tab stands alone
    const own = this.own().filter((i) => i !== id)
    const pinnedCount = own.filter((i) => this.tabs.get(i)?.pinned).length
    own.splice(pinnedCount, 0, id)
    this.reorder(own)
    this.refresh()
    this.persistSession()
  }

  /** Save what is open in this space as a session; `close` also closes those tabs (a quick clear-out). */
  dumpTabs(close = false): TabDump | null {
    const open = this.state().tabs.filter((t) => !t.private)
    const dump = this.deps.dumps.add(dumpableTabs(open))
    if (dump && close) {
      const saved = new Set(dump.tabs.map((t) => t.url))
      for (const t of open) if (saved.has(t.url)) this.close(t.id)
    }
    const n = dump?.tabs.length ?? 0
    this.say(
      dump
        ? `Saved ${n} ${n === 1 ? 'tab' : 'tabs'} as "${dump.name}"${close ? ' and closed them' : ''}`
        : 'There are no web pages open to save'
    )
    return dump
  }

  /**
   * Open pages from a list (the history page's selection): the first becomes the tab you are on, and the rest wait
   * unloaded, with their title and icon, until they are visited, so opening fifty pages does not start fifty
   * processes. The page is not trusted: only web addresses, once each, and a capped number get through.
   */
  openMany(items: OpenItem[]): number {
    const list = bulkOpenList(items)
    list.forEach((it, i) => {
      const lazy =
        i === 0
          ? undefined
          : {
              title: typeof it.title === 'string' ? it.title.slice(0, 500) : '',
              favicon: typeof it.favicon === 'string' ? it.favicon : null
            }
      this.create(it.url, i === 0, this.activeSpaceId, lazy)
    })
    return list.length
  }

  /**
   * Open another browser's open tabs (an import) in the active space: each one unloaded, so a hundred tabs
   * start a hundred titles and not a hundred pages, all gathered into one group named after the browser. The
   * person is not moved onto them (the welcome page keeps the focus), so none is activated. A page already open
   * in the space is not opened again, and an import run twice fills the group of that name rather than making a
   * second one. How many tabs opened.
   */
  addImportedTabs(groupName: string, imported: { url: string; title: string }[]): number {
    const open = new Set<string>()
    for (const t of this.tabs.values()) {
      if (t.spaceId !== this.activeSpaceId) continue
      const wc = t.unloaded ? null : liveContents(t)
      const url = t.pending?.url || wc?.getURL() || t.firstUrl
      if (url) open.add(url)
    }
    const ids: number[] = []
    for (const t of imported) {
      if (typeof t.url !== 'string' || open.has(t.url)) continue
      open.add(t.url)
      const title = typeof t.title === 'string' ? t.title.slice(0, 500) : ''
      ids.push(this.create(t.url, false, this.activeSpaceId, { title, favicon: null }))
    }
    if (!ids.length) return 0
    const existing = [...this.groups.values()].find(
      (g) => g.spaceId === this.activeSpaceId && g.name === groupName
    )
    let groupId = existing?.id ?? null
    if (groupId === null) {
      this.createGroup(ids[0], groupName)
      groupId = this.tabs.get(ids[0])?.groupId ?? null
    }
    if (groupId !== null)
      for (const tid of ids)
        if (this.tabs.get(tid)?.groupId !== groupId) this.addToGroup(tid, groupId)
    return ids.length
  }

  /** Open a saved session as a new group of tabs, named after it. */
  openDump(id: number): void {
    const dump = this.deps.dumps.get(id)
    if (!dump || dump.tabs.length === 0) return
    const ids = dump.tabs.map((t, i) => this.create(t.url, i === 0))
    this.createGroup(ids[0], dump.name)
    for (const tid of ids.slice(1)) this.addToGroup(tid, this.tabs.get(ids[0])?.groupId ?? -1)
  }

  /** The group a tab is in, if any. */
  groupIdOf(tabId: number): number | null {
    return this.tabs.get(tabId)?.groupId ?? null
  }

  createGroup(tabId: number, name = ''): void {
    const tab = this.tabs.get(tabId)
    if (!TAB_GROUPS || !tab || tab.pinned) return
    this.leaveGroup(tabId)
    const used = [...this.groups.values()]
      .filter((g) => g.spaceId === tab.spaceId)
      .map((g) => g.color)
    const id = this.nextGroupId++
    this.groups.set(id, {
      id,
      spaceId: tab.spaceId,
      name,
      color: nextGroupColor(used),
      collapsed: false
    })
    tab.groupId = id
    this.refresh()
    if (!name) this.send('ui:rename-group', id) // a new group is named straight away
  }

  addToGroup(tabId: number, groupId: number): void {
    const tab = this.tabs.get(tabId)
    const group = this.groups.get(groupId)
    if (
      !TAB_GROUPS ||
      !tab ||
      tab.pinned ||
      !group ||
      group.spaceId !== tab.spaceId ||
      tab.groupId === groupId
    )
      return
    this.leaveGroup(tabId)
    tab.groupId = groupId
    this.reorder(placeInGroup(this.own(), this.groupOf, tabId, groupId))
    this.refresh()
  }

  removeFromGroup(tabId: number): void {
    this.leaveGroup(tabId)
    this.refresh()
  }

  updateGroup(id: number, raw: unknown): void {
    const group = this.groups.get(id)
    if (!group) return
    Object.assign(group, sanitizeGroupPatch(raw))
    this.refresh()
  }

  private ungroup(id: number): void {
    for (const t of this.tabs.values()) if (t.groupId === id) t.groupId = null
    this.refresh()
  }

  private closeGroup(id: number): void {
    const members = [...this.tabs].filter(([, t]) => t.groupId === id).map(([tid]) => tid)
    for (const tid of members) this.close(tid)
  }

  tabMenu(
    id: number,
    picked: number[] = [],
    share: ShareFacts | null = null
  ): Promise<ShareAct | null> {
    return new Promise((resolve) => this.showTabMenu(id, picked, share, resolve))
  }

  private showTabMenu(
    id: number,
    picked: number[],
    share: ShareFacts | null,
    resolve: (pick: ShareAct | null) => void
  ): void {
    const tab = this.tabs.get(id)
    if (!tab) return resolve(null)
    if (picked.length > 1 && picked.includes(id)) {
      // several tabs picked with Shift or Ctrl: the actions that make sense for all of them
      popupMenu(
        this.win,
        [
          { label: `Add ${picked.length} tabs to split view`, click: () => this.splitMany(picked) },
          {
            label: `Duplicate ${picked.length} tabs`,
            click: () => picked.forEach((t) => this.duplicate(t))
          },
          { type: 'separator' },
          {
            label: `Close ${picked.length} tabs`,
            click: () => picked.forEach((t) => this.close(t))
          }
        ],
        { callback: () => resolve(null) }
      )
      return
    }
    const others = [...this.groups.values()].filter(
      (g) => g.spaceId === tab.spaceId && g.id !== tab.groupId
    )
    const items: MenuItemConstructorOptions[] = [
      {
        label: tab.pinned ? 'Unpin tab' : 'Pin tab',
        click: () => this.setPinned(id, !tab.pinned)
      },
      { label: 'Duplicate tab', click: () => this.duplicate(id) },
      ...(() => {
        if (tab.private || tab.tor) return []
        // on the board, its sharing as its card's menu has it (the board runs the pick); elsewhere, presenting
        const items: MenuItemConstructorOptions[] = share
          ? shareItems(share).map((i) => ({
              label: i.label,
              click: () => resolve(i.id as ShareAct)
            }))
          : [this.liveMenu?.(id, tab.spaceId)].filter((x): x is MenuItemConstructorOptions => !!x)
        return items.length ? [{ type: 'separator' } as MenuItemConstructorOptions, ...items] : []
      })(),
      ...(TAB_GROUPS
        ? [
            { type: 'separator' } as MenuItemConstructorOptions,
            {
              label: 'Add to new group',
              click: () => this.createGroup(id),
              enabled: !tab.pinned
            }
          ]
        : [])
    ]
    const saveItems: MenuItemConstructorOptions[] = [
      { label: 'Save all tabs as a session', click: () => this.dumpTabs() },
      { label: 'Save all tabs and close them', click: () => this.dumpTabs(true) }
    ]
    if (TAB_GROUPS && others.length > 0) {
      items.push({
        label: 'Add to group',
        submenu: others.map((g) => ({
          label: g.name || 'Unnamed group',
          click: () => this.addToGroup(id, g.id)
        }))
      })
    }
    if (TAB_GROUPS && tab.groupId !== null) {
      items.push({ label: 'Remove from group', click: () => this.removeFromGroup(id) })
    }
    const wcOf = liveContents(tab)
    const key = wcOf ? siteKey(wcOf.getURL()) : null
    const siteMuted = !!key && siteListed(key, this.deps.settings.get().mutedSites)
    items.push(
      { type: 'separator' },
      {
        label: wcOf?.audioMuted ? 'Unmute tab' : 'Mute tab',
        enabled: !!wcOf,
        click: () => this.toggleMute(id)
      },
      {
        label: siteMuted ? 'Unmute site' : 'Mute site',
        enabled: !!key,
        click: () => key && this.setSiteMuted(key, !siteMuted)
      },
      ...saveItems,
      { type: 'separator' },
      {
        label: tab.unloaded ? 'Tab is unloaded' : inCall(tab.capture) ? 'In a call' : 'Unload tab',
        // the page on screen cannot be thrown away; pages that are not web pages have nothing to reload from; and a
        // call would be hung up
        enabled: !tab.unloaded && id !== this.activeId && !inCall(tab.capture),
        click: () => {
          this.unload(id)
          this.refresh()
        }
      },
      { label: 'Close tab', click: () => this.close(id, true) }
    )
    popupMenu(this.win, items, { callback: () => resolve(null) })
  }

  /** The browser's own pages and actions, for layouts with no sidebar footer to hold them. */
  appMenu(x: number, y: number): void {
    const page = (label: string, to: InternalPage): MenuItemConstructorOptions => ({
      label,
      click: () => this.openInternal(to)
    })
    popupMenu(
      this.win,
      [
        { label: 'New tab', accelerator: 'CmdOrCtrl+T', click: () => this.newTabOrCard() },
        { label: 'New Tor tab', click: () => this.newTorTab() },
        {
          label: 'New private tab',
          accelerator: 'CmdOrCtrl+Shift+N',
          click: () => this.newPrivateTab()
        },
        {
          label: 'Reopen closed tab',
          accelerator: 'CmdOrCtrl+Shift+T',
          click: () => this.reopenClosed()
        },
        { type: 'separator' },
        page('Bookmarks', 'bookmarks'),
        page('History', 'history'),
        page('Downloads', 'downloads'),
        page('Passwords', 'passwords'),
        page('Private and Tor', 'privacy'),
        page('Screen time', 'screen-time'),
        { type: 'separator' },
        { label: 'Find in page', accelerator: 'CmdOrCtrl+F', click: () => this.command('find') },
        { label: 'Print...', accelerator: 'CmdOrCtrl+P', click: () => this.printPage() },
        { label: 'Save all tabs as a session', click: () => this.dumpTabs() },
        { label: 'Save page as...', click: () => void this.savePage() },
        { label: 'Open file...', click: () => void this.openFile() },
        { label: 'View page source', accelerator: 'CmdOrCtrl+U', click: () => this.viewSource() },
        { type: 'separator' },
        {
          label: 'Canvas',
          accelerator: 'CmdOrCtrl+Shift+K',
          click: () => this.command('toggle-canvas')
        },
        ...(this.deps.settings.get().ai.enabled
          ? [
              {
                label: 'Chat',
                accelerator: 'CmdOrCtrl+Shift+L',
                click: () => this.command('toggle-chat')
              }
            ]
          : []),
        { type: 'separator' },
        {
          label: 'Settings',
          accelerator: 'CmdOrCtrl+,',
          click: () => this.openInternal('settings')
        },
        { label: 'AI settings', click: () => this.openInternal('settings', 'ai') },
        page('About and updates', 'software'),
        { label: 'Welcome tour', click: () => this.create('panes://welcome') },
        { label: 'Send feedback', click: () => this.sendFeedback() }
      ],
      { x, y }
    )
  }

  /**
   * The usual things to do with a page, for one tab wherever it is shown (the canvas preview): a native menu, so it
   * draws over the live page. What the board does itself (pop out, ask) comes back as the picked item's id.
   */
  pageMenu(
    id: number,
    x?: number,
    y?: number,
    live?: boolean,
    share: ShareFacts | null = null
  ): Promise<PageMenuPick | null> {
    const tab = this.tabs.get(id)
    const wc = tab && liveContents(tab)
    if (!tab || !wc) return Promise.resolve(null)
    const url = wc.getURL()
    const priv = tab.private || tab.tor
    const caps = pageCaps(url, priv)
    const shown = live === true
    const sep: MenuItemConstructorOptions = { type: 'separator' }
    const when = (
      ok: boolean,
      ...items: MenuItemConstructorOptions[]
    ): MenuItemConstructorOptions[] => (ok ? items : [])
    return new Promise((resolve) => {
      // what the board does itself comes back at once: on some platforms the click lands after the close callback
      const pick = (what: PageMenuPick) => (): void => resolve(what)
      const items: MenuItemConstructorOptions[] = [
        {
          label: 'Back',
          accelerator: 'Alt+Left',
          enabled: wc.navigationHistory.canGoBack(),
          click: () => wc.navigationHistory.goBack()
        },
        {
          label: 'Forward',
          accelerator: 'Alt+Right',
          enabled: wc.navigationHistory.canGoForward(),
          click: () => wc.navigationHistory.goForward()
        },
        { label: 'Reload', accelerator: 'CmdOrCtrl+R', click: () => this.navTab(id, 'reload') },
        sep,
        // in a shared space: present it, share it, as its card's menu does (the board runs the pick)
        ...(share && !priv
          ? [
              ...shareItems(share).map((i) => ({
                label: i.label,
                click: pick(i.id as ShareAct)
              })),
              sep
            ]
          : []),
        ...when(caps.bookmark, {
          label: this.deps.bookmarks.has(url) ? 'Remove bookmark' : 'Bookmark this page',
          accelerator: 'CmdOrCtrl+D',
          click: () => {
            this.deps.bookmarks.toggle(url, wc.getTitle(), tab.favicon)
            this.refresh()
          }
        }),
        ...when(caps.copy, { label: 'Copy link', click: () => clipboard.writeText(url) }),
        ...when(caps.copy && /^https?:/i.test(url), {
          label: 'QR code for this page',
          click: () => void this.showQr(id)
        }),
        ...when(shown, {
          label: 'Find in page...',
          accelerator: 'CmdOrCtrl+F',
          click: pick('find')
        }),
        ...when(shown, {
          label: `Zoom (${zoomPercent(wc.getZoomLevel())}%)`,
          submenu: [
            {
              label: 'Zoom in',
              accelerator: 'CmdOrCtrl+=',
              click: () => this.zoom(ZOOM_STEP, tab)
            },
            {
              label: 'Zoom out',
              accelerator: 'CmdOrCtrl+-',
              click: () => this.zoom(-ZOOM_STEP, tab)
            },
            { label: 'Actual size', accelerator: 'CmdOrCtrl+0', click: () => this.zoom(null, tab) }
          ]
        }),
        sep,
        ...when(caps.site, { label: 'Site settings...', click: pick('site') }),
        { label: wc.audioMuted ? 'Unmute tab' : 'Mute tab', click: () => this.toggleMute(id) },
        sep,
        ...when(live !== undefined, {
          label: shown ? 'Show as reader' : 'Show the live page',
          click: pick(shown ? 'reader' : 'live')
        }),
        ...when(!priv && this.deps.settings.get().ai.enabled, {
          label: 'Ask about this page',
          click: pick('ask')
        }),
        ...when(caps.source, sep, {
          label: 'View page source',
          accelerator: 'CmdOrCtrl+U',
          click: () => this.viewSource(url)
        }),
        sep,
        {
          label: 'Settings',
          accelerator: 'CmdOrCtrl+,',
          click: () => this.openInternal('settings')
        },
        { label: 'Close preview', accelerator: 'Esc', click: pick('close') }
      ]
      // a point low in the window (the preview's toolbar set at the bottom): the menu ends there instead of starting
      // there, so it rises from the button rather than running off the window
      const [, winH] = this.win.getContentSize()
      popupMenu(this.win, items, {
        ...(x !== undefined && y !== undefined && { x: Math.round(x), y: Math.round(y) }),
        up: y !== undefined && y > winH * 0.6,
        callback: () => resolve(null)
      })
    })
  }

  groupMenu(id: number): void {
    const group = this.groups.get(id)
    if (!group) return
    popupMenu(this.win, [
      { label: 'Rename', click: () => this.send('ui:rename-group', id) },
      {
        label: group.collapsed ? 'Expand' : 'Collapse',
        click: () => this.updateGroup(id, { collapsed: !group.collapsed })
      },
      {
        label: 'Colour',
        submenu: GROUP_COLORS.map((color, i) => ({
          label: GROUP_COLOR_NAMES[i],
          type: 'radio' as const,
          checked: group.color.toLowerCase() === color,
          click: () => this.updateGroup(id, { color })
        }))
      },
      { type: 'separator' },
      { label: 'Ungroup', click: () => this.ungroup(id) },
      { label: 'Close group', click: () => this.closeGroup(id) }
    ])
  }

  // ---- memory saver ----

  private memoryPolicy(): MemoryPolicy {
    const st = this.deps.settings.get()
    return {
      enabled: st.memorySaver,
      idleMin: st.unloadIdleMin,
      maxLoaded: st.maxLoadedTabs,
      otherSpaces: st.unloadOtherSpaces,
      neverSites: st.neverUnloadSites,
      keepWarm: KEEP_WARM
    }
  }

  private memoryFacts(): TabFacts[] {
    const facts: TabFacts[] = []
    const visible = this.onScreenIds()
    // each tab's share of its process's memory (tabs of one site share one), for the heaviest-first picks
    const kbOf = new Map<number, number>()
    for (const m of app.getAppMetrics())
      kbOf.set(m.pid, m.memory.privateBytes ?? m.memory.workingSetSize)
    const pidOf = new Map<number, number>()
    const sharing = new Map<number, number>()
    for (const [id, t] of this.tabs) {
      const wc = !t.unloaded && liveContents(t)
      if (!wc) continue
      const pid = wc.getOSProcessId()
      pidOf.set(id, pid)
      sharing.set(pid, (sharing.get(pid) ?? 0) + 1)
    }
    for (const [id, t] of this.tabs) {
      const wc = liveContents(t)
      const pid = pidOf.get(id)
      const kb = pid === undefined ? undefined : kbOf.get(pid)
      const mb = kb === undefined ? undefined : kb / 1024 / (sharing.get(pid!) ?? 1)
      const url = t.unloaded || !wc ? '' : wc.getURL()
      const isWeb = /^(https?|file):/i.test(url)
      let host = ''
      try {
        host = new URL(url).hostname
      } catch {
        // not a URL: no host to match against the never-unload list
      }
      facts.push({
        id,
        loaded: isWeb && !t.unloaded && !t.awaiting,
        visible: visible.includes(id),
        busy:
          !!wc &&
          !t.unloaded &&
          (this.sounding(t, wc) ||
            wc.isLoading() ||
            wc.isDevToolsOpened() ||
            this.pipId === id ||
            this.fullscreenId === id ||
            this.liveShared.has(id) || // shown live to a shared space: unloaded or frozen, everyone's picture stops
            inCall(t.capture)), // in a call (even one only listened to): unloading or freezing it would hang up
        host,
        inActiveSpace: t.spaceId === this.activeSpaceId,
        lastShownAt: t.lastShownAt,
        // WhatsApp, Slack, mail: once it has notified or shown an unread count, it stays to tell of new ones
        messenger: (t.notes?.size ?? 0) > 0 || t.attention.count > 0 || t.attention.seenCount > 0,
        mb
      })
    }
    return facts
  }

  /** Clearing browsing data: the pages saved to disk go too. */
  clearSavedPages = (): Promise<void> => this.saved.clear()

  /** Unload tabs the memory saver says are done with. `force` takes every tab that is safe to take. */
  sweepMemory(force = false): number {
    if (this.win.isDestroyed()) return 0
    const facts = this.memoryFacts()
    const freeMb = freemem() / 1024 ** 2
    const totalMb = totalmem() / 1024 ** 2
    const needMb = force ? 0 : memoryNeedMb(freeMb, totalMb)
    const roomy = !force && memoryRoomy(freeMb, totalMb)
    const ids = pickUnloads(facts, this.memoryPolicy(), Date.now(), force, needMb, roomy)
    for (const id of ids) this.unload(id)
    // saved pages of tabs that are gone go too (none before the tabs are restored: they would all look gone)
    if (this.tabs.size > 0) {
      const keep = new Set<string>()
      for (const t of this.tabs.values()) {
        const url = t.pending?.url || liveContents(t)?.getURL()
        if (url) keep.add(url)
      }
      this.saved.prune(keep)
    }
    if (ids.length > 0) this.refresh()
    if (!force) this.rest(facts.filter((f) => !ids.includes(f.id)))
    return ids.length
  }

  /** Whether a site may send notifications (set by main/index.ts from the permission answers). */
  notifies: (url: string) => boolean = () => false

  /**
   * Hidden tabs that stay loaded give back what they can, and stop running once they have been out of sight a while
   * (see pickRests). Nothing is reloaded: shown again, a page is exactly as it was, at once.
   */
  private rest(facts: TabFacts[]): void {
    const framePids = (wc: WebContents): number[] => {
      try {
        return wc.mainFrame.framesInSubtree.map((f) => f.osProcessId)
      } catch {
        return [] // the page is going away
      }
    }
    const restFacts: RestFacts[] = []
    for (const f of facts) {
      const t = this.tabs.get(f.id)
      const wc = t && liveContents(t)
      if (!t || !wc || t.unloaded) continue
      restFacts.push({
        ...f,
        rest: t.rest,
        pid: wc.getOSProcessId(),
        notifies: this.notifies(wc.getURL()),
        framePids: framePids(wc)
      })
    }
    const { purge, freeze } = pickRests(restFacts, this.memoryPolicy(), Date.now())
    const send = (t: Tab, method: string, params: object): Promise<unknown> => {
      const wc = liveContents(t)
      return wc?.debugger.isAttached()
        ? wc.debugger.sendCommand(method, params).catch(() => undefined)
        : Promise.resolve()
    }
    for (const id of purge) {
      const t = this.tabs.get(id)!
      t.rest = 'purged'
      void send(t, 'Memory.simulatePressureNotification', { level: 'moderate' }) // keeps decoded images: less to redo on return
    }
    const frozen: Promise<unknown>[] = []
    for (const id of freeze) {
      const t = this.tabs.get(id)!
      const wc = liveContents(t)
      t.rest = 'frozen'
      // what plays (a silent video: a sounding page is never frozen) is paused first, and plays on when it wakes
      const pause =
        t.media && wc && !t.private && !t.tor
          ? inFrames(wc, FREEZE_PAUSE_SCRIPT).then((n) => {
              if (n.some((x) => typeof x === 'number' && x > 0)) t.frozePaused = true
            })
          : Promise.resolve()
      frozen.push(
        // woken meanwhile (shown, the island): it stays running
        pause.then(() =>
          t.rest === 'frozen'
            ? send(t, 'Page.setWebLifecycleState', { state: 'frozen' })
            : undefined
        )
      )
    }
    // a process all of whose pages are now frozen gives its memory back to Windows (main/trim.ts): shown again, the
    // tab carries on as it was, no reload
    const trim = pidsToTrim(restFacts, freeze)
    if (trim.length > 0)
      void Promise.all(frozen).then(() => {
        for (const pid of trim) trimProcess(pid)
      })
  }

  /** Throw a tab's page away, keeping its title, icon, snapshot and address so it comes back when shown. */
  private unload(id: number): void {
    const tab = this.tabs.get(id)
    const wc = tab && liveContents(tab)
    if (!tab || !wc || tab.unloaded) return
    const url = wc.getURL()
    if (!/^(https?|file):/i.test(url)) return
    tab.pending = { url, title: wc.getTitle(), history: historyOf(wc) }
    tab.firstUrl = url
    tab.awaiting = false
    if (tab.thumbTimer) clearTimeout(tab.thumbTimer)
    tab.thumbTimer = null
    this.destroyView(tab)
    tab.view = this.inertView()
    tab.unloaded = true
    tab.darkened = false
  }

  /**
   * Open the same page again in a new tab beside this one, of the same kind (a private tab gives a private one).
   * `spaceId` (a paste): the copy is made in that space, not shown, and left for the caller to place.
   */
  duplicate(id: number, spaceId?: number): number | null {
    const t = this.tabs.get(id)
    const wc = t && liveContents(t)
    if (!t || !wc) return null
    const url = t.failed ? t.failed.url : wc.getURL() || t.pending?.url || t.firstUrl
    if (spaceId !== undefined) {
      if (!this.deps.spaces.get(spaceId)) return null
      return this.create(url, false, spaceId, undefined, t.private, t.tor)
    }
    const copy = this.create(url, true, t.spaceId, undefined, t.private, t.tor)
    this.moveTab(copy, this.own().indexOf(id) + 1)
    return copy
  }

  /** Feedback by email: the email app, or a Gmail page in a tab when there is no email app. */
  sendFeedback(): void {
    this.openMailto(feedbackMailto())
  }

  /**
   * A mailto: link: to the email app, or, if a web mail service is chosen in Settings (or the system has no email app
   * to give it to), to that service's compose page in a tab.
   */
  /** A mailto: address opened the way Settings says (the email app, or a web mail's compose page in a tab). */
  mail(link: string): void {
    this.openMailto(link)
  }

  private openMailto(link: string): void {
    const handler = this.deps.settings.get().mailHandler
    const web = (h: 'gmail' | 'outlook' | 'yahoo'): void => {
      const url = mailtoWebUrl(link, h)
      if (url) this.create(url)
    }
    if (handler !== 'system') return web(handler)
    shell.openExternal(link).catch(() => web('gmail'))
  }

  /** What a tab's hover card shows. The process list is read here, once, when a card opens. */
  cardInfo(id: number): TabCardInfo | null {
    const t = this.tabs.get(id)
    const wc = t && liveContents(t)
    if (!t || !wc) return null
    const url = t.failed ? t.failed.url : wc.getURL() || t.pending?.url || t.firstUrl
    let memoryMb: number | null = null
    let shared = false
    if (!t.unloaded) {
      const pid = wc.getOSProcessId()
      const metric = app.getAppMetrics().find((m) => m.pid === pid)
      if (metric) {
        // tabs of one site can share a renderer: each is shown its share of it
        let sharing = 0
        for (const other of this.tabs.values()) {
          const ow = !other.unloaded && liveContents(other)
          if (ow && ow.getOSProcessId() === pid) sharing++
        }
        shared = sharing > 1
        const kb = metric.memory.privateBytes ?? metric.memory.workingSetSize
        memoryMb = Math.round(kb / 1024 / Math.max(1, sharing))
      }
    }
    return {
      title: wc.getTitle() || t.pending?.title || '',
      host: /^(https?|file|panes):/i.test(url) ? displayHost(url) : '',
      memoryMb,
      shared,
      unloaded: t.unloaded,
      audible: this.sounding(t, wc),
      muted: wc.audioMuted,
      private: t.private,
      tor: t.tor
    }
  }

  /** Memory Panes is using across all its processes, and how many tabs hold a page. */
  memoryStats(): MemoryStats {
    // each process's own memory (as Task Manager's and Chrome's): the working sets counted shared libraries and GPU
    // memory again in every process, so the sum read far above what Panes really holds
    const kb = app
      .getAppMetrics()
      .reduce((sum, m) => sum + (m.memory.privateBytes ?? m.memory.workingSetSize), 0)
    let unloaded = 0
    for (const t of this.tabs.values()) if (t.unloaded) unloaded++
    return {
      usedMb: Math.round(kb / 1024),
      loaded: this.tabs.size - unloaded,
      unloaded,
      runningMode: runningMode(),
      totalGb: Math.round((totalmem() / 1024 ** 3) * 10) / 10
    }
  }

  // ---- renderer sync ----

  /** Push the tabs' state to the window again (something it shows changed without a tab event). */
  refresh(): void {
    if (this.win.isDestroyed()) return
    // inside closeMany: once, at its end
    if (this.holdRefresh > 0) {
      this.refreshHeld = true
      return
    }
    this.pruneGroups()
    const visible = this.onScreenIds()
    const now = Date.now()
    // coming back after a while out of sight: painted out of sight first (lastShownAt is still when it left)
    for (const id of visible) {
      const t = this.tabs.get(id)
      if (
        t &&
        !this.shownBefore.has(id) &&
        (t.rest !== 'awake' || now - t.lastShownAt >= WARM_AFTER_MS)
      )
        void this.warm(id)
    }
    // A tab is "recently shown" while on screen and from the moment it leaves it, so idle time starts then.
    for (const id of new Set([...visible, ...this.shownBefore])) {
      const t = this.tabs.get(id)
      if (t) t.lastShownAt = now
      // and a sharp picture of it as it was, which stands in for it, full size, when it comes back (see warm)
      // and the page itself saved to disk, to show at once if it is unloaded or Panes restarts (see SavedPages)
      const wc = t && !visible.includes(id) && !t.private && !t.tor && liveContents(t)
      if (t && wc && !t.awaiting)
        void this.saved.save(wc, wc.getURL(), t.dirty || !this.saved.fresh(wc.getURL()))
      if (
        t &&
        !visible.includes(id) &&
        !this.canvasMode &&
        !t.unloaded &&
        (!t.thumbSharp || t.dirty)
      )
        void this.snapshot(id, true, true)
    }
    this.shownBefore = new Set(visible)
    for (const id of visible) {
      const t = this.tabs.get(id)
      if (t?.rest === 'frozen') void this.thaw(t) // Chromium wakes it as it is shown; this says so to the page too
      if (t) t.rest = 'awake'
      if (t) t.usedAt = now
      if (t) this.ensureLoaded(id, t)
      if (t && this.looking(id)) t.attention = noteSeen(t.attention)
    }
    this.applyVisibility()
    this.persistSession()
    this.pushSoon()
  }

  /**
   * Send the tabs' state to the window: at most once a frame. A page loading fires a burst of events (start, navigate,
   * title, favicon, stop) and a busy app retitles itself often; each push rebuilds every tab's state and re-renders the
   * whole interface, so a burst becomes one push. An event after a quiet spell still goes out at once.
   */
  private pushSoon(): void {
    if (this.pushTimer) return
    const wait = Math.max(0, this.pushedAt + PUSH_EVERY_MS - Date.now())
    this.pushTimer = wait > 0 ? setTimeout(this.pushNow, wait) : setImmediate(this.pushNow)
  }

  /** Send any state still waiting now, so what follows reaches the window after it (a new tab's id, say). */
  flushState(): void {
    if (this.pushTimer) this.pushNow()
  }

  private readonly pushNow = (): void => {
    if (this.pushTimer) {
      clearTimeout(this.pushTimer as NodeJS.Timeout)
      clearImmediate(this.pushTimer as NodeJS.Immediate)
      this.pushTimer = null
    }
    if (this.win.isDestroyed()) return
    this.pushedAt = Date.now()
    const state = this.state()
    this.win.webContents.send('tabs:state', state)
    this.taskbar.update(windowAttention(state.spaceAttention))
    this.onRefresh?.()
    // what is on screen decides (boardKind): a private tab behind the board left the whole space dark, for good. The
    // welcome tour is not forced dark: it wears the light or dark picked for the space being set up (Welcome.tsx).
    this.deps.spaces.setThemeOverride(this.boardKind() !== 'normal' ? 'dark' : null)
  }

  /** Print... from a menu or the command bar: the same dialog as Ctrl+P. */
  printPage(): void {
    this.onPrint?.(false)
  }

  /** Open the chat panel, with `text` (a selection) in its box when given. */
  askAi(text: string | null): void {
    if (!this.win.isDestroyed()) this.win.webContents.focus()
    this.send('ui:ask-ai', text)
  }

  private command(cmd: UiCommand): void {
    // The page view holds the keyboard when the shortcut is pressed; the find box can only take typing once the
    // window's own page does.
    if (cmd === 'find' && !this.win.isDestroyed()) this.win.webContents.focus()
    // the canvas preview has its own address and find box: these keys are its, not the board's or the top bar's
    if (this.canvasMode && this.previewOpen && (cmd === 'find' || cmd === 'focus-address')) {
      if (!this.win.isDestroyed()) this.win.webContents.focus()
      return this.send('canvas:preview-key', cmd === 'find' ? 'find' : 'address')
    }
    // the tab view's find floats over the page, in a view of its own (findFloat.ts)
    if (cmd === 'find' && this.onFind && !this.canvasMode) return this.onFind()
    this.send('ui:command', cmd)
  }

  private send(channel: string, ...args: unknown[]): void {
    this.flushState() // what is sent may name a tab the window must already know
    if (!this.win.isDestroyed()) this.win.webContents.send(channel, ...args)
  }
}
