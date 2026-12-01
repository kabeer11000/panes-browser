import { ipcMain, type Session, type WebContents } from 'electron'
import { homedir } from 'os'
import { linkOrigin, PreconnectThrottle, preloadAllowed, typedOrigin } from '@shared/prefetch'
import { resolveInput } from '@shared/url'
import type { SettingsStore } from './settings'

/**
 * Connecting early: the site of the page you are about to open is connected to (DNS, TCP, TLS) while you decide, so
 * its first request goes out on an open connection. From a link the pointer rests on (preload/linkHover.ts) and from
 * the address bar's pick as you type (SearchPalette). Only the normal session's connections: private and Tor tabs
 * never connect ahead (their pages' preload asks too, but from another session, and is ignored here).
 *
 * Chromium's own speculative loading is not used: in Electron 45 a speculation rule's prerender fails with
 * PreloadingUnsupportedByWebContents (Electron does not implement WebContentsDelegate::IsPrerender2Supported) and its
 * prefetch is accepted but never starts, so there is nothing to switch on.
 */
export function registerPrefetch(deps: {
  /** The normal tabs' session: the only one connected from. */
  tabSession: Session
  settings: SettingsStore
  /** Panes' own window: the only sender of what the address bar would open. */
  ui: () => WebContents | null
}): void {
  const throttle = new PreconnectThrottle()
  const connect = (origin: string, sockets: number): void => {
    if (!throttle.allow(origin, Date.now())) return
    try {
      deps.tabSession.preconnect({ url: origin, numSockets: sockets })
    } catch {
      // a session torn down at quit
    }
  }
  const allowed = (): boolean =>
    preloadAllowed({ setting: deps.settings.get().preloadPages, private: false, tor: false })

  // a page's link: only from a tab in the normal session (a private or Tor page's preload sends too, and is not heard)
  ipcMain.on('preconnect:link', (e, origin: unknown) => {
    if (typeof origin !== 'string' || origin.length > 300 || !allowed()) return
    if (e.sender.session !== deps.tabSession) return
    // what was sent must be an origin of a web address, other than the page's own
    const page = e.senderFrame?.url ?? e.sender.getURL()
    const checked = linkOrigin(origin, page)
    if (checked !== origin) return
    connect(origin, 1)
  })

  // the address bar's pick has settled: a page is about to open (the renderer sends nothing for a private or Tor tab)
  ipcMain.on('preconnect:typed', (e, input: unknown) => {
    if (typeof input !== 'string' || input.length > 2000 || !allowed()) return
    if (e.sender !== deps.ui()) return
    const s = deps.settings.get()
    const origin = typedOrigin(
      resolveInput(input, deps.settings.searchUrl(), homedir()),
      s.httpsFirst
    )
    // two sockets: the page and its first sub-resource request from the same site
    if (origin) connect(origin, 2)
  })
}
