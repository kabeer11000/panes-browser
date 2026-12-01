import { app, webContents, type Session, type WebContents } from 'electron'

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
 * Not in Tor tabs (a preference no one else has is one more thing to tell them apart by), nor Panes' own pages.
 */
export interface SitePrefs {
  /** Panes' own animations are on. */
  motion: boolean
  /** Websites' animations may run (off: stopped). */
  siteMotion: boolean
  /** Websites may blur behind (backdrop-filter). */
  blur: boolean
}

const NO_BLUR_CSS =
  '*, *::before, *::after { backdrop-filter: none !important; -webkit-backdrop-filter: none !important; }'
const NO_MOTION_CSS =
  '*, *::before, *::after { animation-duration: 0.001ms !important; animation-delay: 0s !important;' +
  ' animation-iteration-count: 1 !important; transition-duration: 0.001ms !important;' +
  ' transition-delay: 0s !important; scroll-behavior: auto !important; }'

let state: () => SitePrefs = () => ({ motion: true, siteMotion: true, blur: true })
let sessions: ReadonlySet<Session> = new Set()
/** The stylesheet put into each page now, and its key (to take it out again). */
const inserted = new WeakMap<WebContents, { css: string; key: string }>()

const ours = (wc: WebContents): boolean =>
  !wc.isDestroyed() && sessions.has(wc.session) && !wc.getURL().startsWith('panes://')

/** The reduced-motion preference into a tab, now (call once its debugger is attached). */
export function applyMotionTo(wc: WebContents): void {
  if (!ours(wc) || !wc.debugger.isAttached()) return
  const p = state()
  const reduce = !p.motion || !p.siteMotion
  void wc.debugger
    .sendCommand('Emulation.setEmulatedMedia', {
      features: [{ name: 'prefers-reduced-motion', value: reduce ? 'reduce' : '' }]
    })
    .catch(() => undefined)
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
 * Follow the settings in the pages of `tabSessions` (normal and private tabs; not Tor's). Returns refresh, for a
 * change of any of them.
 */
export function registerSitePrefs(
  tabSessions: Session[],
  prefs: () => SitePrefs
): { refresh: () => void } {
  state = prefs
  sessions = new Set(tabSessions)
  const watch = (wc: WebContents): void => {
    // a new document has none of what was put into the last one
    wc.on('did-start-navigation', (_e, _url, inPlace, isMainFrame) => {
      if (isMainFrame && !inPlace) inserted.delete(wc)
    })
    wc.on('dom-ready', () => {
      applyCssTo(wc)
      applyMotionTo(wc)
    })
  }
  webContents.getAllWebContents().forEach(watch)
  app.on('web-contents-created', (_e, wc) => watch(wc))
  return {
    refresh: () => {
      for (const wc of webContents.getAllWebContents()) {
        applyCssTo(wc)
        applyMotionTo(wc)
      }
    }
  }
}
