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
 * A row of tabs that holds still (the user, again and again: nothing moves under the pointer). `prev` is the row as
 * shown; `want` the tabs it should hold now, most recent first. A tab still wanted keeps its seat; one that left frees
 * its seat and the next one coming in takes that seat, not the end (the others do not slide); a tab newly opened
 * (`isNew`) joins at the left, the newest thing being there. At most `n`: the last ones make room, never `keep`.
 */
export function seated(
  prev: readonly number[],
  want: readonly number[],
  isNew: (id: number) => boolean,
  n: number,
  keep?: number
): number[] {
  if (prev.length === 0) return want.slice(0, n)
  const wanted = new Set(want)
  const seats: (number | null)[] = prev.map((id) => (wanted.has(id) ? id : null))
  const incoming = want.filter((id) => !prev.includes(id))
  const fresh = incoming.filter(isNew)
  const rest = incoming.filter((id) => !isNew(id))
  for (let i = 0; i < seats.length && rest.length > 0; i++)
    if (seats[i] === null) seats[i] = rest.shift()!
  const row = [...fresh, ...seats.filter((id): id is number => id !== null), ...rest]
  while (row.length > n) {
    const last = row.findLastIndex((id) => id !== keep)
    if (last < 0) break
    row.splice(last, 1)
  }
  return row
}

/**
 * The preview's recent tabs row. It holds still while the preview is open: a tab in it keeps its seat for as long as it
 * is open, whatever the tabs' times say, so picking one (even the last on the right) moves nothing. It changes only
 * when it must, and then in place: a closed tab leaves (the others keep their order) and the next most recent tab
 * fills the end; a page opened from outside the row takes the rightmost seat that is not `left` (the page the preview
 * was just showing: the way back stays one click, as Ctrl+Tab's last tab). Never more than `n`, the board's row size,
 * so opening the preview from the board moves nothing either.
 */
export function keptRecent(
  row: readonly number[],
  tabs: readonly RecentTab[],
  open: number,
  onBoard: (id: number) => boolean,
  left?: number | null,
  n = RECENT_ON_BOARD
): number[] {
  const byId = new Map(tabs.map((t) => [t.id, t]))
  const shown = (id: number): boolean => byId.has(id) && onBoard(id)
  const out = row.filter(shown).slice(0, n)
  if (!out.includes(open) && shown(open)) {
    if (out.length < n) out.push(open)
    else {
      const i = out.findLastIndex((id) => id !== left)
      out[i < 0 ? out.length - 1 : i] = open
    }
  }
  for (const id of recentOthers(tabs, open, onBoard, n)) {
    if (out.length >= n) break
    if (!out.includes(id)) out.push(id)
  }
  return out
}

/** The board's row (no page open), held still the same way. */
export function keptBoardRow(
  row: readonly number[],
  tabs: readonly RecentTab[],
  onBoard: (id: number) => boolean
): number[] {
  const byId = new Map(tabs.map((t) => [t.id, t]))
  const newest = Math.max(
    0,
    ...row.filter((id) => byId.has(id)).map((id) => recency(byId.get(id)!))
  )
  const isNew = (id: number): boolean => (byId.get(id)?.openedAt ?? 0) > newest
  return seated(row, recentOthers(tabs, -1, onBoard, RECENT_ON_BOARD), isNew, RECENT_ON_BOARD)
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
