import { kindOf, type TabKind } from './tabkind'
import type { SiteTheme } from './types/spaces'

/**
 * Decisions that keep private and Tor tabs apart from the normal profile: which kind of page is in front, what a
 * new page opened from one becomes, which addresses a Tor page may never reach. Pure, so each rule is tested on its
 * own (privacy.test.ts); the main process and the window only ask.
 */

export type PrivateKind = Exclude<TabKind, 'normal'>

/** The flags a tab of this kind is made with (Tab.private covers Tor tabs too). */
export const kindFlags = (kind: TabKind): { private: boolean; tor: boolean } => ({
  private: kind !== 'normal',
  tor: kind === 'tor'
})

/**
 * The kind of the page in front of the person, the one rule the window's colours, its popover views and the panes://
 * pages all follow. On the board it is the page open in its preview (the pane with the keyboard in a split there), or
 * normal with no page open: a private tab left active in the tab view behind the board says nothing about the board.
 * Out of the board, the active tab's (the focused pane of a split).
 */
export function frontKind(s: {
  canvasMode: boolean
  previewOpen: boolean
  /** The preview's page (its focused pane), when one is open. */
  previewKind: TabKind
  activeKind: TabKind
}): TabKind {
  if (!s.canvasMode) return s.activeKind
  return s.previewOpen ? s.previewKind : 'normal'
}

/**
 * The kind of the page the search palette acts for. On the board: the card's tab it was opened for (the preview's
 * address field), else a new card, which is normal; never the tab left active behind the board. In the tab view: the
 * active tab's.
 */
export function paletteKind(p: {
  onBoard: boolean
  /** On the board, the tab of the card the palette was opened for (undefined: none, a new card). */
  target?: { private: boolean; tor: boolean } | null
  active?: { private: boolean; tor: boolean } | null
}): TabKind {
  return p.onBoard ? kindOf(p.target) : kindOf(p.active)
}

/**
 * Whether what is typed may go to the search engine for suggestions. Only for a normal page, as the main process
 * sees it too: the request goes out on the normal session (the real address), so a private or Tor page in front
 * refuses it whatever the window says, and a caller that names no kind is refused.
 */
export function remoteSuggestAllowed(asked: unknown, front: TabKind): boolean {
  return asked === 'normal' && front === 'normal'
}

/** The page menu's "open in another kind of tab" item for a link: a Tor page offers a new Tor tab, never a private one. */
export function otherKindLinkItem(kind: TabKind): { label: string; kind: PrivateKind } {
  return kind === 'tor'
    ? { label: 'Open link in new Tor tab', kind: 'tor' }
    : { label: 'Open link in private tab', kind: 'private' }
}

/** Panes' own pages that belong in the tab they were opened in (a failed load, the reader of that tab's page). */
const IN_PLACE = new Set(['error', 'reader'])

/**
 * Whether an address must open in a normal tab instead of a private or Tor one: Panes' own pages (settings, history,
 * passwords...) read and change the normal profile, and in a private tab their links and theme would cross over.
 */
export function opensInNormalTab(url: string, kind: TabKind): boolean {
  if (kind === 'normal') return false
  const m = /^panes:\/\/([a-z-]{1,30})/i.exec(url)
  return !!m && !IN_PLACE.has(m[1].toLowerCase())
}

/**
 * Whether a card opens live in the board's preview rather than in the reader. A private or Tor card always does: the
 * reader has nothing for it (its text is never read), so it opened as an empty card.
 */
export function previewStartsLive(c: {
  /** The card's model kind ('page', 'private', ...). */
  kind: string
  /** The reader is the board's way to open pages (else every page opens live). */
  reader: boolean
  call: boolean
  unreadable: boolean
  /** The page was last looked at live (the board's saved preference for its address). */
  savedLive: boolean
  forceLive?: boolean
}): boolean {
  if (c.kind === 'private') return true
  return c.forceLive ?? ((!c.reader && c.kind === 'page') || c.call || c.unreadable || c.savedLive)
}

const ipv4 = (host: string): number[] | null => {
  const m = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/.exec(host)
  if (!m) return null
  const parts = m.slice(1).map(Number)
  return parts.every((n) => n <= 255) ? parts : null
}

function localV4([a, b]: number[]): boolean {
  return (
    a === 0 || // "this network" (0.0.0.0 reaches the machine itself)
    a === 10 ||
    a === 127 ||
    (a === 100 && b >= 64 && b <= 127) || // carrier-grade NAT
    (a === 169 && b === 254) || // link-local
    (a === 172 && b >= 16 && b <= 31) ||
    (a === 192 && b === 168)
  )
}

function localV6(host: string): boolean {
  const h = host.toLowerCase()
  if (h === '::' || h === '::1') return true
  // an IPv4 address written as IPv6 (::ffff:127.0.0.1, which the URL parser turns into ::ffff:7f00:1)
  const mapped = /^::ffff:([0-9a-f]{1,4}):([0-9a-f]{1,4})$/.exec(h)
  if (mapped) {
    const hi = parseInt(mapped[1], 16)
    const lo = parseInt(mapped[2], 16)
    return localV4([hi >> 8, hi & 255, lo >> 8, lo & 255])
  }
  const dotted = /^::ffff:(\d{1,3}(?:\.\d{1,3}){3})$/.exec(h)
  if (dotted) {
    const v4 = ipv4(dotted[1])
    return !!v4 && localV4(v4)
  }
  const first = parseInt(h.split(':')[0] || '0', 16)
  return (
    (first & 0xfe00) === 0xfc00 || // unique local fc00::/7
    (first & 0xffc0) === 0xfe80 // link-local fe80::/10
  )
}

/**
 * Whether an address points at this machine or the local network: loopback, private and link-local ranges, and
 * names that only mean something here (localhost, *.local). A Tor page must never reach these: Panes runs a local AI
 * server, and a router's or a device's page would learn that this person is behind Tor. Addresses are read the way
 * the browser reads them (new URL turns 0x7f.1 and 2130706433 into 127.0.0.1).
 */
export function isLocalAddress(url: string): boolean {
  let host: string
  try {
    host = new URL(url).hostname
  } catch {
    return false
  }
  if (!host) return false
  host = host.replace(/\.$/, '').toLowerCase()
  if (host.startsWith('[') && host.endsWith(']')) return localV6(host.slice(1, -1))
  const v4 = ipv4(host)
  if (v4) return localV4(v4)
  return (
    host === 'localhost' ||
    host.endsWith('.localhost') ||
    host.endsWith('.local') ||
    host.endsWith('.home.arpa') ||
    host.endsWith('.internal')
  )
}

/** The per-site choices a private or Tor tab makes from the site panel (the normal profile keeps them in settings). */
export interface KindSiteSettings {
  adblockOffSites: string[]
  adblockCosmeticOffSites: string[]
  adblockAggressiveSites: string[]
  neverUnloadSites: string[]
  mutedSites: string[]
  siteZoom: Record<string, number>
  /** A site's boost (its look and the elements hidden on it), by space and site: `${spaceId} ${site}`. */
  boosts: Record<string, SiteTheme>
}

export const emptyKindSites = (): KindSiteSettings => ({
  adblockOffSites: [],
  adblockCosmeticOffSites: [],
  adblockAggressiveSites: [],
  neverUnloadSites: [],
  mutedSites: [],
  siteZoom: {},
  boosts: {}
})

/** The key a boost is kept under in KindSiteSettings.boosts. */
export const boostKey = (spaceId: number, site: string): string => `${spaceId} ${site}`

/**
 * One value per private kind, made on first use and dropped as a whole when that kind's last tab closes: a private or
 * Tor tab's site choices, the hosts it found had no https, its icons. Held in memory only, never saved.
 */
export class PerKind<T> {
  private by = new Map<PrivateKind, T>()
  constructor(private make: () => T) {}

  of(kind: PrivateKind): T {
    let v = this.by.get(kind)
    if (v === undefined) {
      v = this.make()
      this.by.set(kind, v)
    }
    return v
  }

  /** What this kind holds, without making it (undefined when nothing is held). */
  peek(kind: PrivateKind): T | undefined {
    return this.by.get(kind)
  }

  reset(kind: PrivateKind): void {
    this.by.delete(kind)
  }
}

/** The private and Tor tabs' site choices, apart from each other and from the normal profile's settings. */
export class KindSites extends PerKind<KindSiteSettings> {
  constructor() {
    super(emptyKindSites)
  }

  update(kind: PrivateKind, patch: Partial<KindSiteSettings>): void {
    Object.assign(this.of(kind), patch)
  }
}
