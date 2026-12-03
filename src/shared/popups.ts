/**
 * Chrome's pop-up blocker, which Electron does not have: a page could open any number of windows and tabs without a
 * click (pop-unders, ad tabs). A page's window.open() made without the person's input (no transient user activation,
 * which Chromium tracks per frame, iframes included) asks main first; main says whether the site may (its "Pop-ups"
 * setting) and offers the blocked one on Panes' card. Opens made on a click (sign-in pop-ups, links) never ask.
 */

/** The longest address the card is given (a page could pass a megabyte of data: URL). */
export const POPUP_URL_MAX = 2000

/**
 * Replaces window.open in a page's world. `bridge.allowed` is a synchronous call to main, made only for an open with
 * no user activation (rare), so nothing is added to ordinary opens. Self-contained: Electron runs it from its source.
 */
export function popupShim(
  bridge: { allowed: (url: string) => unknown },
  g: typeof globalThis = globalThis
): void {
  const open = g.open
  if (typeof open !== 'function') return
  g.open = function open_(this: unknown, ...args: unknown[]): Window | null {
    if (g.navigator?.userActivation?.isActive !== false) return open.apply(this ?? g, args as [])
    let url = args[0] === undefined || args[0] === null ? '' : String(args[0])
    try {
      url = new URL(url, g.location?.href).href
    } catch {
      // not an address: passed as it is (main only opens http and https)
    }
    return bridge.allowed(url) === true ? open.apply(this ?? g, args as []) : null
  } as typeof open
}

/** What a blocked open comes to, from the site's "Pop-ups" setting: let through, blocked quietly, or blocked and offered. */
export function popupVerdict(setting: 'allow' | 'block' | undefined): 'open' | 'quiet' | 'offer' {
  return setting === 'allow' ? 'open' : setting === 'block' ? 'quiet' : 'offer'
}

/** The address a blocked pop-up can be opened at from the card: http(s) only, never a script or data address. */
export function offerableUrl(url: unknown): string | null {
  if (typeof url !== 'string' || url.length > POPUP_URL_MAX) return null
  try {
    const u = new URL(url)
    return u.protocol === 'https:' || u.protocol === 'http:' ? u.href : null
  } catch {
    return null
  }
}
