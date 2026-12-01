/**
 * What of a large board is worth being an element now. A board of thousands of cards with hundreds of sections, notes
 * and drawings mounted every one of them, and each render of the board walked them all: here, the area around the
 * screen they are mounted in (moved only when the view leaves it, so a pan does not render the board), which of a
 * kind fall in it, and the few cards nearest the view to work on first.
 */

export interface Rect {
  x: number
  y: number
  w: number
  h: number
}

export const overlaps = (a: Rect, b: Rect): boolean =>
  a.x < b.x + b.w && a.x + a.w > b.x && a.y < b.y + b.h && a.y + a.h > b.y

export const contains = (outer: Rect, inner: Rect): boolean =>
  inner.x >= outer.x &&
  inner.y >= outer.y &&
  inner.x + inner.w <= outer.x + outer.w &&
  inner.y + inner.h <= outer.y + outer.h

/** The rect grown by `by` on every side. */
export const grow = (r: Rect, by: number): Rect => ({
  x: r.x - by,
  y: r.y - by,
  w: r.w + by * 2,
  h: r.h + by * 2
})

/**
 * The area things are mounted in, for a view that needs `need` (the screen and its margin, board units). The same
 * area while `need` is still inside it; else `need` grown by a `slack` share of its size on each side, so the next
 * stretch of a pan or zoom needs nothing new. At rest (`settled`), an area far larger than needed (zoomed in since)
 * shrinks to it again: its elements would cost every render for nothing.
 */
export function cullArea(cur: Rect | null, need: Rect, slack: number, settled: boolean): Rect {
  const fresh = (): Rect => {
    const by = Math.max(need.w, need.h) * slack
    return grow(need, by)
  }
  if (!cur || !contains(cur, need)) return fresh()
  if (settled) {
    const roomy = grow(need, Math.max(need.w, need.h) * slack * 2)
    if (cur.w * cur.h > roomy.w * roomy.h) return fresh()
  }
  return cur
}

/** What a culled list kept last time, for cullItems. */
export interface Culled {
  area: Rect | null
  ids: ReadonlySet<string>
}

/**
 * Which of `items` are mounted: all of them while there are fewer than `min` (a small board stays as it always was);
 * else those whose box overlaps `area`, those `keep` holds on to (selected, being edited), and, while the area is
 * the same one, those mounted before (a change to the board never unmounts what was just on screen, a section
 * gliding away say; the next move of the view does). Without an area, all of them.
 */
export function cullItems<T>(
  items: readonly T[],
  idOf: (t: T) => string,
  boxOf: (t: T) => Rect | null,
  area: Rect | null,
  keep: (t: T) => boolean,
  before: Culled | null,
  min: number
): { list: readonly T[]; culled: Culled } {
  if (!area || items.length < min) return { list: items, culled: { area, ids: new Set() } }
  const sticky = before && before.area === area ? before.ids : null
  const ids = new Set<string>()
  const list: T[] = []
  for (const it of items) {
    const id = idOf(it)
    const b = boxOf(it)
    if ((b && overlaps(b, area)) || keep(it) || sticky?.has(id)) {
      ids.add(id)
      list.push(it)
    }
  }
  return { list, culled: { area, ids } }
}

/**
 * The `n` entries with the least distance offered so far, nearest first: the next pictures to make among thousands
 * of cards, without sorting them all.
 */
export class Nearest<T> {
  private items: T[] = []
  private ds: number[] = []
  constructor(readonly n: number) {}
  offer(item: T, d: number): void {
    const len = this.ds.length
    if (len >= this.n && d >= this.ds[len - 1]) return
    let i = len
    while (i > 0 && this.ds[i - 1] > d) i--
    this.items.splice(i, 0, item)
    this.ds.splice(i, 0, d)
    if (this.ds.length > this.n) {
      this.items.pop()
      this.ds.pop()
    }
  }
  get list(): readonly T[] {
    return this.items
  }
  clear(): void {
    this.items.length = 0
    this.ds.length = 0
  }
}
