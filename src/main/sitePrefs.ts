import { app, webContents, type Session, type WebContents } from 'electron'
import { pageMedia, pageScheme } from '@shared/pageScheme'
import type { SpaceMode } from '@shared/types'

/**
 * Interface settings that reach websites too:
 * - animations off (Panes' own), or animations stopped on websites: every site is told the person prefers reduced
 *   motion (`prefers-reduced-motion: reduce`, through the tab's debugger, which every tab has from before its first
 *   page: see identity.ts), as the system's own setting would; sites that honour it calm their own motion.
 * - animations stopped on websites: on top of that, every page's CSS animations and transitions are made to end at
 *   once. A millionth of a second rather than none: at zero the browser skips the events that say an animation or
 *   transition ended, and pages that wait for them (menus, carousels, dialogs) were left stuck half-way. Motion a
 *   page drives from script, frame by frame, is its own and is left alone.
 * - blur off: frosted-glass backgrounds (`backdrop-filter`) are turned off in every page, the costly kind of blur;
 *   other filters are left alone (a blur cannot be taken out of a filter list without the rest).
 * - light or dark: every page is told the space's own (shared/pageScheme.ts), never the dark the window wears while
 *   a private or Tor tab is in front; a Tor page is always told light.
 * Only the scheme reaches Tor tabs (a preference no one else has is one more thing to tell them apart by); none of it
 * reaches Panes' own pages.
 */
export interface SitePrefs {
  /** Panes' own animations are on. */
  motion: boolean
  /** Websites' animations may run (off: stopped). */
  siteMotion: boolean
  /** Websites may blur behind (backdrop-filter). */
  blur: boolean
  /** The active space's mode, and whether the system is dark (for a space that follows it). */
  mode: SpaceMode
  systemDark: boolean
}

const NO_BLUR_CSS =
  '*, *::before, *::after { backdrop-filter: none !important; -webkit-backdrop-filter: none !important; }'
const NO_MOTION_CSS =
  '*, *::before, *::after { animation-duration: 0.001ms !important; animation-delay: 0s !important;' +
  ' animation-iteration-count: 1 !important; transition-duration: 0.001ms !important;' +
  ' transition-delay: 0s !important; scroll-behavior: auto !important; }'

let state: () => SitePrefs = () => ({
  motion: true,
  siteMotion: true,
  blur: true,
  mode: 'system',
  systemDark: false
})
let sessions: ReadonlySet<Session> = new Set()
let torSession: Session | null = null
/** The media features last sent to each page (their key): a refresh sends a page only what changed for it. */
const sentMedia = new WeakMap<WebContents, string>()
/** Pages outside the tabs' sessions that are told as a normal tab is (the saved copy standing in for a tab's page). */
const alsoNormal = new WeakSet<WebContents>()

/**
 * A page that stands in for a normal tab's (main/savedPages.ts) is told the same as one: without it, it followed the
 * window's dark for a private or Tor tab in front, and flipped on the way back. Applied as its document is ready
 * (before it is shown); its debugger is attached then if it is not already.
 */
export function followAsNormalTab(wc: WebContents): void {
  alsoNormal.add(wc)
}
/** The stylesheet put into each page now, and its key (to take it out again). */
const inserted = new WeakMap<WebContents, { css: string; key: string }>()

const ours = (wc: WebContents): boolean =>
  !wc.isDestroyed() && sessions.has(wc.session) && !wc.getURL().startsWith('panes://')

/**
 * The light-or-dark and reduced-motion preferences into a tab (call once its debugger is attached), if they differ
 * from what it was last told: a theme change sends nothing to the pages it does not change.
 */
export function applyMediaTo(wc: WebContents): void {
  if (wc.isDestroyed()) return
  const extra = alsoNormal.has(wc)
  if (extra && !wc.debugger.isAttached()) {
    try {
      wc.debugger.attach('1.3')
    } catch {
      return // another client holds it
    }
  }
  if (!wc.debugger.isAttached()) return
  const tor = torSession !== null && wc.session === torSession
  if (!tor && !extra && !ours(wc)) return
  if (tor && wc.getURL().startsWith('panes://')) return
  const p = state()
  const media = pageMedia(
    pageScheme(p.mode, p.systemDark, tor),
    tor ? null : !p.motion || !p.siteMotion
  )
  if (sentMedia.get(wc) === media.key) return
  sentMedia.set(wc, media.key)
  void wc.debugger
    .sendCommand('Emulation.setEmulatedMedia', { features: media.features })
    .catch(() => sentMedia.delete(wc)) // not taken: tried again with the next change or page
}

function cssFor(p: SitePrefs): string {
  return (p.blur ? '' : NO_BLUR_CSS) + (p.siteMotion ? '' : NO_MOTION_CSS)
}

function applyCssTo(wc: WebContents): void {
  if (!ours(wc)) return
  const css = cssFor(state())
  const now = inserted.get(wc)
  if (now?.css === css) return
  if (now) {
    inserted.delete(wc)
    void wc.removeInsertedCSS(now.key).catch(() => undefined)
  }
  if (!css) return
  void wc
    .insertCSS(css, { cssOrigin: 'user' })
    .then((key) => {
      if (!wc.isDestroyed()) inserted.set(wc, { css, key })
    })
    .catch(() => undefined)
}

/**
 * Follow the settings in the pages of `tabSessions` (normal and private tabs), and the light-or-dark one in Tor's.
 * Returns refresh, for a change of any of them.
 */
export function registerSitePrefs(
  tabSessions: Session[],
  tor: Session,
  prefs: () => SitePrefs
): { refresh: () => void } {
  state = prefs
  sessions = new Set(tabSessions)
  torSession = tor
  const watch = (wc: WebContents): void => {
    // a new document has none of what was put into the last one (the media features are told again too, in case a
    // new renderer took over: a page told already gets nothing new)
    wc.on('did-start-navigation', (_e, _url, inPlace, isMainFrame) => {
      if (isMainFrame && !inPlace) {
        inserted.delete(wc)
        sentMedia.delete(wc)
      }
    })
    wc.on('dom-ready', () => {
      applyCssTo(wc)
      applyMediaTo(wc)
    })
  }
  webContents.getAllWebContents().forEach(watch)
  app.on('web-contents-created', (_e, wc) => watch(wc))
  return {
    refresh: () => {
      for (const wc of webContents.getAllWebContents()) {
        applyCssTo(wc)
        applyMediaTo(wc)
      }
    }
  }
}
