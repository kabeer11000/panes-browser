/**
 * Connecting early (main/prefetch.ts): the site of a link the pointer rests on, or of the address bar's top
 * suggestion, is connected to (DNS, TCP and TLS) before it is asked for, which takes 100-300 ms off the page's start.
 * Only connections are opened: nothing is requested, so a site cannot tell and nothing on it runs.
 */

/** How long the pointer rests on a link before its site is connected to: passing over a link is not intent. */
export const HOVER_DWELL_MS = 80

/** One connection per site in this long: Chromium keeps an unused one open about this long anyway. */
export const PRECONNECT_EVERY_MS = 10_000

/** At most this many sites connected to in PRECONNECT_EVERY_MS: a page full of links swept by the pointer. */
export const PRECONNECT_BURST = 8

/** The address bar's pick settles for this long before its site is connected to (typing moves it on). */
export const SUGGESTION_SETTLE_MS = 150

/**
 * The origin to connect to for a link, or null when there is nothing to gain: not a web address, or the page's own
 * site (it is connected already). `pageUrl` is the page the link is on.
 */
export function linkOrigin(href: string, pageUrl: string): string | null {
  let u: URL
  try {
    u = new URL(href, pageUrl)
  } catch {
    return null
  }
  if (u.protocol !== 'http:' && u.protocol !== 'https:') return null
  try {
    if (new URL(pageUrl).origin === u.origin) return null
  } catch {
    // a page with no address of its own (about:blank): any web link is new
  }
  return u.origin
}

/**
 * The origin the address bar would load for an address already resolved (resolveInput), or null for anything but a
 * web address. With HTTPS-first on, an http: address is asked over https: first, so that is where to connect.
 */
export function typedOrigin(url: string, httpsFirst: boolean): string | null {
  let u: URL
  try {
    u = new URL(url)
  } catch {
    return null
  }
  if (u.protocol === 'http:' && httpsFirst && !isLocalHost(u.hostname)) u.protocol = 'https:'
  return u.protocol === 'http:' || u.protocol === 'https:' ? u.origin : null
}

const isLocalHost = (host: string): boolean =>
  host === 'localhost' || /^\d{1,3}(\.\d{1,3}){3}$/.test(host) || host.startsWith('[')

/**
 * Whether a tab may get ready for pages ahead of time: the setting is on, and the tab is neither private nor Tor (a
 * connection made for a private tab would come from the normal session, and Tor's must only go through Tor).
 */
export function preloadAllowed(o: { setting: boolean; private: boolean; tor: boolean }): boolean {
  return o.setting && !o.private && !o.tor
}

/**
 * Keeps connecting early cheap: one connection per origin in PRECONNECT_EVERY_MS, and no more than PRECONNECT_BURST
 * origins in that time.
 */
export class PreconnectThrottle {
  private last = new Map<string, number>()

  constructor(
    private every = PRECONNECT_EVERY_MS,
    private burst = PRECONNECT_BURST
  ) {}

  /** Whether to connect to `origin` now; counts it if so. */
  allow(origin: string, now: number): boolean {
    for (const [o, at] of this.last) if (now - at >= this.every) this.last.delete(o)
    if (this.last.has(origin) || this.last.size >= this.burst) return false
    this.last.set(origin, now)
    return true
  }
}
