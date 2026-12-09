import { app, WebContentsView, type WebContents, type WebFrameMain } from 'electron'
import { ZOOM_LEVEL_MAX, ZOOM_LEVEL_MIN } from '@shared/memory'
import { type TabMute } from '@shared/mute'
import { type CaptureHold, type CaptureState } from '@shared/capture'
import { type AttentionMemo } from '@shared/attention'
import { OffscreenPage } from '../offscreenPage'
import { type Rest } from '@shared/memory'
import { keepHistory, type NavHistory } from '@shared/navHistory'

/** How long a navigation Panes started counts as the one a page's "Leave site?" is about (Tab.leaving). */
export const LEAVE_ASK_MS = 3000
/** How far a touchpad pinch may magnify a page (visual zoom, over its layout). */
export const PINCH_MAX = 4
/** The page's main video, as LiveVideo wants it (see TabManager.liveVideo). Runs in the page; reads only layout. */
export const LIVE_VIDEO_SCRIPT = `(() => {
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
export function parkedSize(
  width: number,
  height: number,
  aspect?: number
): { width: number; height: number } {
  if (!aspect) return { width, height }
  return { width, height: Math.round(Math.min(2400, Math.max(400, width / aspect))) }
}
export const PW_CHECK_MS = 400
export const CANVAS_THUMB_WIDTH = 480 // pictures taken for the canvas are small at once: about 30 KB each
/** See the tab's dom-ready: no part of a web page can drag the window. */
export const NO_WINDOW_DRAG =
  '*, *::before, *::after { -webkit-app-region: no-drag !important; app-region: no-drag !important; }'
export const THUMB_INTERVAL_MS = 2500
export const SNAPSHOT_TIMEOUT_MS = 250 // overlays open without waiting longer than this for snapshots
/** Search keeps the page in view (a live stream lands over its picture): it waits at most this for a new picture. */
export const CHANGED_SNAPSHOT_MS = 80
/** After dom-ready, a freshly loaded page is revealed once it has drawn content, or after this long at most. */
export const HOLD_AFTER_READY_MS = 800
/** While a tab shows a capture, how often it looks again for frames that went away without saying so. */
export const CAPTURE_RECHECK_MS = 2000
/** How long a page closed by the person has to run its beforeunload before it is closed anyway. */
export const UNLOAD_WAIT_MS = 1500
/**
 * Resolves two frames after the page's first contentful paint (at once if that is past): what a browser waits for
 * before it swaps the old picture for a new page (paint holding), so the page is never seen drawing itself in.
 */
export const PAINTED_SCRIPT = `new Promise((r) => {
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
export const liveCardsAllowed = (): boolean =>
  app.getGPUFeatureStatus().gpu_compositing.startsWith('enabled')
export const AWAIT_PAINT_MAX_MS = 2500 // never keep a view hidden longer than this, whatever the page does
export const VIEW_RADIUS = 12
export const ZOOM_STEP = 0.5
export const ZOOM_MIN = ZOOM_LEVEL_MIN
export const ZOOM_MAX = ZOOM_LEVEL_MAX
export const PARKED_X = -20000 // where views wait, out of sight, while an overlay is open
export const MEMORY_SWEEP_MS = 30_000
/** A tab out of sight this long paints out of sight before it is shown again (see warm), at most this long. */
export const WARM_AFTER_MS = 3000
export const WARM_MAX_MS = 350
export const HOLD_MAX_MS = 450
/** Pre-loading after a restart waits this long after the start, and this long between tabs (see preloadRecent). */
export const PRELOAD_START_MS = 5000
export const PRELOAD_GAP_MS = 1500
/** ...and each waits until there has been no input (keys, mouse, touchpad) for this many seconds. */
export const PRELOAD_IDLE_S = 3
/** The tabs' state goes to the window at most this often (one frame). */
export const PUSH_EVERY_MS = 16
/**
 * ...and at most this often while the canvas board moves: each push re-renders the board, and pages loading behind it
 * sent one a frame (spinners, titles, icons, addresses), which the board drew mid-pan. They catch up as it settles.
 */
export const MOVING_PUSH_MS = 250
export const ESC_HOLD_MS = 1000
export const SOUND_HOLD_MS = 20_000 // how long a quiet stretch of playing media keeps its speaker
export const STACK_STEP = 160 // one card of the tab stack, in the renderer's wheel units
export const OPEN_EXTERNALLY = new Set(['mailto:', 'tel:'])
/** Tor is left running this long after the last Tor tab closes. */
export const TOR_IDLE_MS = 5 * 60_000
/** How long a message about something that just happened stays in the window. */
/** A download this soon after the driver's last input is theirs (see refuseDrivenDownload). */
export const DRIVEN_DOWNLOAD_MS = 4000
/** A tab this young whose page is empty when a download starts in it was only a step on the way to the file. */
export const DOWNLOAD_HOP_MS = 30_000
/** Whether a page shows nothing at all: no text, no picture, video, frame or drawing. */
export const EMPTY_PAGE_SCRIPT = `(() => {
  const b = document.body
  if (!b) return true
  if ((b.innerText || '').trim()) return false
  return !document.querySelector('img,video,iframe,canvas,embed,object,svg,input,button')
})()`
export const NOTICE_MS = 4000

/**
 * Picture in picture (see togglePip): closes the floating video if there is one, else floats the largest video that is
 * playing (or, failing that, the largest one). 'none' when the frame has no video.
 */
export const VIDEO_PIP_SCRIPT = `(() => {
  if (document.pictureInPictureElement) return document.exitPictureInPicture().then(() => 'closed')
  const vs = [...document.querySelectorAll('video')].filter((v) => v.readyState > 0 && !v.disablePictureInPicture)
  const area = (v) => v.clientWidth * v.clientHeight
  const playing = vs.filter((v) => !v.paused).sort((a, b) => area(b) - area(a))
  const v = playing[0] ?? vs.sort((a, b) => area(b) - area(a))[0]
  return v ? v.requestPictureInPicture().then(() => 'open') : 'none'
})()`

/** A closed tab, enough to bring it back where it was: its pages (scroll and forms too), its video's moment, its place. */
export interface ClosedTab {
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
export const CLOSED_MAX = 25
/** Where the page is: how far down, and the moment of its largest video that has started (or null). */
export const PLACE_SCRIPT = `(() => {
  const v = [...document.querySelectorAll('video')].filter((v) => v.readyState > 0 && !v.ended && v.currentTime > 3)
    .sort((a, b) => b.clientWidth * b.clientHeight - a.clientWidth * a.clientHeight)[0]
  return { t: v ? v.currentTime : null, y: Math.round(scrollY) }
})()`
/**
 * Back to that place once the page is ready for it: the scroll (if the page did not come back there by itself) and the
 * video's moment. True when done; the caller tries again until it is (players and long pages come late).
 */
export const placeScript = (t: number | null, y: number): string => `(() => {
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
export type TabView = WebContentsView | OffscreenPage

export interface Tab {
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
  /** When its page, crashed while on screen, was last loaded again by itself (events.ts render-process-gone). */
  crashReloadAt?: number
  favicon: string | null
  /** A new page committed and its first icon has not come yet: that one is not a badge being drawn into it. */
  newPage?: boolean
  /** A private or Tor tab's icon as a data: address, fetched through the tab's own session (events.ts privateIcon):
   * the window is only ever given this, never `favicon`, which it would load on the normal session. */
  iconData?: string | null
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
  /** When the page was last found holding a live connection (hasOpenConnection): not frozen, not asked again soon. */
  connectedAt?: number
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
  /** The tab it was opened from, until it is left for another (see TabInfo.opener). */
  opener: number | null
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
export function liveContents(tab: Tab): WebContents | null {
  const wc = tab.view.webContents as WebContents | undefined
  return wc && !wc.isDestroyed() ? wc : null
}

/** True when some audio or video element in the page plays (not paused, not ended, with data to play). */
/**
 * What a frame's media is doing: `p` something plays, `q` all that plays is silenced by the page itself (Instagram's
 * muted videos, its own mute button), which the tab's own mute does not show.
 */
export const PLAYING_SCRIPT = `(() => {
  const on = [...document.querySelectorAll('video, audio')].filter((m) => !m.paused && !m.ended && m.readyState > 2)
  return { p: on.length > 0, q: on.length > 0 && on.every((m) => m.muted || m.volume === 0) }
})()`
/** The page's own mute taken off what plays (the island's speaker, on a page that silenced its video itself). */
export const UNMUTE_SCRIPT = `(() => {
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
export const FREEZE_PAUSE_SCRIPT = `(() => {
  const on = [...document.querySelectorAll('video, audio')].filter((m) => !m.paused && !m.ended)
  globalThis.__panesFrozen = on
  for (const m of on) m.pause()
  return on.length
})()`
/** Woken again: what freezing paused plays on (unless it went, or was played meanwhile). */
export const THAW_PLAY_SCRIPT = `(() => {
  const back = (globalThis.__panesFrozen || []).filter((m) => m.isConnected && m.paused)
  globalThis.__panesFrozen = []
  for (const m of back) m.play().catch(() => undefined)
})()`

/**
 * Whether anything plays in a page and whether the page silenced all of it (PLAYING_SCRIPT, every frame); null when it
 * could not say in time (frozen, going away).
 */
export function askPlaying(wc: WebContents): Promise<{ p: boolean; q: boolean } | null> {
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
export function inFrames(wc: WebContents, script: string): Promise<unknown[]> {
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
export function historyOf(wc: WebContents): NavHistory | null {
  try {
    return keepHistory(wc.navigationHistory.getAllEntries(), wc.navigationHistory.getActiveIndex())
  } catch {
    return null
  }
}
