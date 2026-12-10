import type { Rect } from '../types'

/**
 * What the canvas preview's site bar and its right-click menu offer for a page. One answer for both, so the bar
 * and the native menu never disagree.
 */
export interface PageCaps {
  /** An ordinary web page (http or https). */
  web: boolean
  /** Bookmarks are never written from a private or Tor tab. */
  bookmark: boolean
  copy: boolean
  /** Site settings (permissions, blocker, data) exist only for web origins. */
  site: boolean
  source: boolean
}

export function pageCaps(url: string | undefined, priv: boolean): PageCaps {
  const web = /^https?:\/\//i.test(url ?? '')
  return { web, bookmark: web && !priv, copy: web, site: web, source: web }
}

/**
 * The live page's box at rest: the board is measured on screen, where the hover sidebar and the pulled-out top bar
 * shift it by the slide. The main process adds the slide back to the native view itself (as for ordinary tabs), so
 * the view moves in step with the slide instead of being left where it was measured mid-slide.
 */
export function restRect(visual: Rect, slide: { x: number; y: number }): Rect {
  return {
    x: Math.round(visual.x - slide.x),
    y: Math.round(visual.y - slide.y),
    width: Math.max(0, Math.round(visual.width)),
    height: Math.max(0, Math.round(visual.height))
  }
}

export const sameRect = (a: Rect | null, b: Rect | null): boolean =>
  !!a && !!b && a.x === b.x && a.y === b.y && a.width === b.width && a.height === b.height

/** A Chromium zoom level (0 is 100%, each step 1.2 times) as the percentage people know. */
export const zoomPercent = (level: number): number => Math.round(100 * Math.pow(1.2, level))

/** How many recent tabs the preview's header offers to switch to. */
export const RECENT_IN_PREVIEW = 3
/** And the board's tab strip, where no page is open. */
export const RECENT_ON_BOARD = 5

/** A tab as the recent rows see it: when it was last on screen, and when it was opened (0: restored, or unknown). */
export interface RecentTab {
  id: number
  usedAt: number
  openedAt?: number
}

/** How recent a tab is: last used, or opened if that is later (a tab opened in the background is new, not old). */
const recency = (t: RecentTab): number => Math.max(t.usedAt, t.openedAt ?? 0)

/**
 * The tabs used last, other than the one open in the preview, for the preview's header: only those with a card on
 * the board (the preview opens cards), most recent first.
 */
export function recentOthers(
  tabs: readonly RecentTab[],
  open: number,
  onBoard: (id: number) => boolean,
  n = RECENT_IN_PREVIEW
): number[] {
  return tabs
    .filter((t) => t.id !== open && onBoard(t.id))
    .sort((a, b) => recency(b) - recency(a))
    .slice(0, n)
    .map((t) => t.id)
}

/**
 * The preview's recent tabs, strictly by when they were last used: the open tab first, the tab it was reached from
 * (`from`) always right after it, then the others, most recent first. One rule the person can learn: the tab you came
 * from is always the one next to where you are, so going back is the second tab, every time. (`from`'s own time may
 * reach the window a beat after the switch: it is placed by name, not by its time.) Only tabs with a card on the board;
 * at most `n`, the board row's size.
 */
export function mruRow(
  tabs: readonly RecentTab[],
  open: number,
  onBoard: (id: number) => boolean,
  from?: number | null,
  n = RECENT_ON_BOARD
): number[] {
  const known = new Set(tabs.map((t) => t.id))
  const shown = (id: number): boolean => known.has(id) && onBoard(id)
  const out: number[] = []
  if (shown(open)) out.push(open)
  if (from !== undefined && from !== null && from !== open && shown(from)) out.push(from)
  for (const id of recentOthers(tabs, open, onBoard, n)) {
    if (out.length >= n) break
    if (!out.includes(id)) out.push(id)
  }
  return out.slice(0, n)
}

/**
 * Whether a tab is a page the recent tabs may offer: it has an address and a name. A tab that never got past its first
 * load (one opened only for a download) has neither and is left out, or it showed as an empty "?". A Tor tab waiting
 * for Tor has its address but no name until Tor is up: it is offered meanwhile (named by its site), or a Tor tab
 * opened from the preview was nowhere to be found until its page loaded.
 */
export function offeredPage(t: {
  url: string
  title: string
  tor: boolean
  loading: boolean
}): boolean {
  if (!t.url || t.url === 'about:blank') return false
  return !!t.title.trim() || (t.tor && t.loading)
}

/** A tab as the stable row sees it: its recency, and the tab it was opened from (while main remembers it). */
export interface RowTab extends RecentTab {
  opener?: number
  /** Pinned: always in the row, first, in the tabs' order (as Chrome's pinned tabs), never the one to leave. */
  pinned?: boolean
}

/**
 * The recent tabs row, one for the board and the preview, that holds still as Chrome's tab strip does: switching never
 * reorders it, so where a tab is is learned once. `prev` is the row as shown, `open` the tab in the preview (null on
 * the board).
 *
 * - A tab in the row keeps its seat, whatever is used.
 * - A tab opened from one in the row (a link, a page's own window such as a call) sits right after it, after the
 *   siblings opened from it before (Chrome's rule); any other new or picked tab takes the end.
 * - Past `n`, the tab used longest ago leaves; never the open one, nor one placed just now.
 * - A seat freed (a tab closed) goes to the next most recent tab, at the end.
 * - Pinned tabs come first, in the tabs' order, and stay; the rest share the seats left (the open tab always has one).
 * - A split (`split`, its panes in order) takes one seat, as recent as its most recent tab, and comes back as all its
 *   tabs together: the row may run past `n` by the split's extra tabs, but never keeps one of its tabs without the
 *   others (counted one by one, the split's older tab was the one to leave, and its partner stayed alone).
 */
export function stableRow(
  prev: readonly number[],
  tabs: readonly RowTab[],
  open: number | null,
  onBoard: (id: number) => boolean,
  n = RECENT_ON_BOARD,
  split: readonly number[] = []
): number[] {
  const members = split.filter((id) => onBoard(id) && tabs.some((t) => t.id === id))
  if (members.length < 2) return seatRow(prev, tabs, open, onBoard, n)
  const head = members[0]
  const folded = new Set(members.slice(1))
  const mine = tabs.filter((t) => members.includes(t.id))
  const seat: RowTab = {
    ...tabs.find((t) => t.id === head)!,
    usedAt: Math.max(...mine.map((t) => t.usedAt)),
    openedAt: Math.max(...mine.map((t) => t.openedAt ?? 0)),
    pinned: mine.some((t) => t.pinned)
  }
  const fold = (id: number): number => (folded.has(id) ? head : id)
  const row = seatRow(
    [...new Set(prev.map(fold))],
    tabs.filter((t) => !folded.has(t.id)).map((t) => (t.id === head ? seat : t)),
    open === null ? null : fold(open),
    onBoard,
    n
  )
  return row.flatMap((id) => (id === head ? members : [id]))
}

function seatRow(
  prev: readonly number[],
  tabs: readonly RowTab[],
  open: number | null,
  onBoard: (id: number) => boolean,
  n: number
): number[] {
  const pins = tabs.filter((t) => t.pinned && onBoard(t.id)).map((t) => t.id)
  if (pins.length > 0) {
    const pinned = new Set(pins)
    const openRest = open !== null && !pinned.has(open) ? open : null
    const rest = seatRow(
      prev.filter((id) => !pinned.has(id)),
      tabs.filter((t) => !t.pinned),
      openRest,
      onBoard,
      Math.max(openRest !== null ? 1 : 0, n - pins.length)
    )
    return [...pins, ...rest]
  }
  const byId = new Map(tabs.map((t) => [t.id, t]))
  const ok = (id: number): boolean => byId.has(id) && onBoard(id)
  const row = prev.filter(ok)
  const placed = new Set<number>()
  if (row.length === 0) {
    if (open !== null && ok(open)) row.push(open)
    for (const id of recentOthers(tabs, open ?? -1, onBoard, n - row.length)) row.push(id)
    return row
  }
  // what is new came after everything in the row; the open tab by when it opened, as its use time keeps moving while it
  // is on screen (a link opened from it in the background was older than that, and never joined)
  const newest = Math.max(
    0,
    ...row.map((id) => (id === open ? (byId.get(id)!.openedAt ?? 0) : recency(byId.get(id)!)))
  )
  const put = (id: number): void => {
    if (row.includes(id) || !ok(id)) return
    const op = byId.get(id)?.opener
    let at = row.length
    if (op !== undefined && row.includes(op)) {
      at = row.indexOf(op) + 1
      while (at < row.length && byId.get(row[at])?.opener === op) at++
    }
    row.splice(at, 0, id)
    placed.add(id)
  }
  // opened since the row was last drawn (a link opened in the background too), oldest first so siblings keep order
  for (const t of [...tabs]
    .filter((t) => (t.openedAt ?? 0) > newest)
    .sort((a, b) => (a.openedAt ?? 0) - (b.openedAt ?? 0)))
    put(t.id)
  if (open !== null) put(open)
  while (row.length > n) {
    const out = row
      .filter((id) => id !== open && !placed.has(id))
      .sort((a, b) => recency(byId.get(a)!) - recency(byId.get(b)!))[0]
    // only the open tab and ones placed just now: the oldest of those placed goes
    row.splice(row.indexOf(out ?? row.find((id) => id !== open)!), 1)
  }
  if (row.length < n)
    for (const id of recentOthers(
      tabs,
      open ?? -1,
      (id) => onBoard(id) && !row.includes(id),
      n - row.length
    ))
      row.push(id)
  return row
}

/**
 * The preview's strip as drawn: a split's tabs (`pair`, its panes in order) as one group where the first of them is
 * in the row, the rest of the row as it is. Fewer than two of the split's tabs in the row: no group (one tab alone is
 * just a tab).
 */
export function stripItems<T extends { id: number }>(
  row: readonly T[],
  pair: readonly number[]
): Array<T | T[]> {
  const members = pair
    .map((id) => row.find((r) => r.id === id))
    .filter((r): r is T => r !== undefined)
  if (members.length < 2) return [...row]
  const out: Array<T | T[]> = []
  let placed = false
  for (const r of row) {
    if (!pair.includes(r.id)) out.push(r)
    else if (!placed) {
      out.push(members)
      placed = true
    }
  }
  return out
}

/**
 * Tabs that just came into the preview's recent row because a page opened them (a link opened in the background): they
 * are announced there, as nothing else shows a tab opened behind the page. `before` is the row as it was; a tab
 * already in it, the open one, or one nothing opened (switched to, restored) is not.
 */
export function arrivals(
  before: ReadonlySet<number>,
  row: readonly number[],
  openId: number,
  openerOf: (id: number) => number | undefined
): number[] {
  return row.filter((id) => id !== openId && !before.has(id) && openerOf(id) !== undefined)
}
