import { kindOf } from './errors'

/**
 * Whether a failed load is one a saved copy should stand in for: the network is gone (or names do not resolve,
 * which is how being offline often shows on Windows). Any other failure (a refused connection, a bad certificate,
 * a blocked page) is the site's, and its error page says so.
 */
export function offlineFailure(description: string): boolean {
  const kind = kindOf(description)
  return kind === 'offline' || kind === 'dns'
}

/** How often, while a saved copy stands in, Panes checks whether the site can be reached again. */
export const ONLINE_CHECK_MS = 15_000

const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec']

/** "3:05 pm", in local time. */
function clock(d: Date): string {
  const h = d.getHours()
  const m = String(d.getMinutes()).padStart(2, '0')
  return `${h % 12 || 12}:${m} ${h < 12 ? 'am' : 'pm'}`
}

/**
 * The banner over a saved copy: "Offline, saved at 3:05 pm", with the day when it was not saved today ("Offline,
 * saved 28 Nov at 3:05 pm"; the year too when it was not this year).
 */
export function offlineBanner(savedAt: number, now: number): string {
  const d = new Date(savedAt)
  const n = new Date(now)
  if (d.toDateString() === n.toDateString()) return `Offline, saved at ${clock(d)}`
  const year = d.getFullYear() === n.getFullYear() ? '' : ` ${d.getFullYear()}`
  return `Offline, saved ${d.getDate()} ${MONTHS[d.getMonth()]}${year} at ${clock(d)}`
}

/** The saved copy's key for a failed address: the address itself, or (saved without one) without its #fragment. */
export function copyKeys(url: string): string[] {
  const i = url.indexOf('#')
  return i < 0 ? [url] : [url, url.slice(0, i)]
}
