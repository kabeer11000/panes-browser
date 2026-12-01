import { app, type Session } from 'electron'
import { isLocalAddress, KindSites, type KindSiteSettings, type PrivateKind } from '@shared/privacy'
import type { TabKind } from '@shared/tabkind'
import type { Settings } from '@shared/types'
import type { SettingsStore } from './settings'

/** The site panel's choices made in private and Tor tabs: in memory, per kind, gone with the kind's last tab. */
export const kindSites = new KindSites()

/** The per-site lists the site panel sets (KindSiteSettings without the boosts, which live in the spaces). */
export type SiteLists = Omit<KindSiteSettings, 'boosts'>

/**
 * The site lists a tab of this kind goes by: the saved settings for a normal tab, its kind's own in-memory lists for a
 * private or Tor one. Those start empty: a private tab reads nothing of the normal profile's choices (a site's zoom,
 * read back in a Tor tab, would tell the site something about this person).
 */
export function siteListsFor(kind: TabKind, s: Settings): SiteLists {
  if (kind !== 'normal') return kindSites.of(kind)
  return {
    adblockOffSites: s.adblockOffSites,
    adblockCosmeticOffSites: s.adblockCosmeticOffSites,
    adblockAggressiveSites: s.adblockAggressiveSites,
    neverUnloadSites: s.neverUnloadSites,
    mutedSites: s.mutedSites,
    siteZoom: s.siteZoom
  }
}

/** Change a kind's site lists: the settings file for the normal profile, memory only for a private or Tor kind. */
export function writeSiteLists(
  kind: TabKind,
  settings: SettingsStore,
  patch: Partial<SiteLists>
): void {
  if (kind === 'normal') settings.update(patch)
  else kindSites.update(kind, patch)
}

const kinds = new WeakMap<Session, PrivateKind>()

/** Whether a session is the private or the Tor one (null for the normal profile's, or any other). */
export function privateKindOf(session: Session | null | undefined): PrivateKind | null {
  return (session && kinds.get(session)) ?? null
}

/**
 * Set up the private or the Tor session's own protections, once, as it is made:
 * - pages are told not to resolve names ahead of time (X-DNS-Prefetch-Control: off): a prefetch is a lookup the
 *   system's resolver makes, outside Tor's proxy, naming the sites linked from the page;
 * - Tor only: nothing on this machine or the local network can be reached (loopback, private ranges, *.local). The
 *   proxy's `<-loopback>` stops Chromium sending loopback past the proxy; this refuses the rest outright, as a page in
 *   a Tor tab has no business with Panes' local AI server, a router or a printer.
 */
export function guardPrivateSession(session: Session, kind: PrivateKind): void {
  kinds.set(session, kind)
  session.webRequest.onHeadersReceived((details, callback) => {
    if (details.resourceType !== 'mainFrame' && details.resourceType !== 'subFrame')
      return callback({})
    const headers: Record<string, string[]> = {}
    for (const [name, value] of Object.entries(details.responseHeaders ?? {}))
      if (name.toLowerCase() !== 'x-dns-prefetch-control') headers[name] = value
    headers['X-DNS-Prefetch-Control'] = ['off']
    callback({ responseHeaders: headers })
  })
  // The session's one request listener (Electron allows one): the ad blocker is never attached to Tor's session.
  if (kind === 'tor')
    session.webRequest.onBeforeRequest((details, callback) =>
      callback(isLocalAddress(details.url) ? { cancel: true } : {})
    )
  watchContents()
}

let watching = false

/**
 * WebRTC for every page made in a private or Tor session: the tab, a sign-in pop-up, a page a script opened, whatever
 * made it. Set where every web contents is made, so no path that creates one can miss it.
 * - Tor: no UDP outside the proxy (Tor carries no UDP, so WebRTC finds no way out that would show the real address).
 * - Private: only the public address the site sees anyway; no local network addresses, which would set this computer
 *   apart. Not the Tor policy: with no proxy in a private tab, it would leave calls with no way to connect at all.
 */
function watchContents(): void {
  if (watching) return
  watching = true
  app.on('web-contents-created', (_e, wc) => {
    const kind = privateKindOf(wc.session)
    if (kind)
      wc.setWebRTCIPHandlingPolicy(
        kind === 'tor' ? 'disable_non_proxied_udp' : 'default_public_interface_only'
      )
  })
}

const ICON_MAX = 256 * 1024

/**
 * A private or Tor tab's icon, fetched through that tab's own session (Tor's proxy, its in-memory cache), as a data:
 * address for the window to show. Null when there is none to show: not a web address, not an image, too large, or
 * Tor not answering. Nothing is written to disk.
 */
export async function fetchIconData(session: Session, url: string): Promise<string | null> {
  if (url.startsWith('data:image/')) return url.length <= ICON_MAX * 2 ? url : null
  if (!/^https?:\/\//i.test(url)) return null
  try {
    const res = await session.fetch(url, {
      signal: AbortSignal.timeout(10_000),
      credentials: 'omit',
      cache: 'no-store'
    })
    const type = (res.headers.get('content-type') ?? '').split(';')[0].trim().toLowerCase()
    if (!res.ok || !type.startsWith('image/')) return null
    const bytes = Buffer.from(await res.arrayBuffer())
    if (bytes.length === 0 || bytes.length > ICON_MAX) return null
    return `data:${type};base64,${bytes.toString('base64')}`
  } catch {
    return null
  }
}
