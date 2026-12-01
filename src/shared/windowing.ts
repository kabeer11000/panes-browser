/**
 * Windowed lists: with thousands of tabs only the items near the visible part of a list are mounted, and each run of
 * the others is stood in for by one empty block of the same size, so the list scrolls, measures and hit-tests as if
 * every item were there. Pure: sizes in, pieces out (the sidebar and the top tab row).
 *
 * Sizes and positions are along the list's axis, in pixels. `gap` is the list's flex gap: an empty block takes the
 * place of a run of items in the flex layout, so it is the run's size less one gap (it gets the gaps either side).
 */

/** Where each item starts: `pad` before the first, `gap` between neighbours. */
export function itemStarts(sizes: readonly number[], gap: number, pad = 0): number[] {
  const out = new Array<number>(sizes.length)
  let at = pad
  for (let i = 0; i < sizes.length; i++) {
    out[i] = at
    at += sizes[i] + gap
  }
  return out
}

export interface Range {
  first: number
  last: number
}

/** The first and last item overlapping [from, to), found by halving; null when none does. */
export function overlapping(
  starts: readonly number[],
  sizes: readonly number[],
  from: number,
  to: number
): Range | null {
  const n = starts.length
  if (n === 0 || to <= from) return null
  // the first item ending after `from`
  let lo = 0
  let hi = n
  while (lo < hi) {
    const m = (lo + hi) >> 1
    if (starts[m] + sizes[m] > from) hi = m
    else lo = m + 1
  }
  const first = lo
  if (first >= n || starts[first] >= to) return null
  // the last item starting before `to`
  hi = n
  while (lo < hi) {
    const m = (lo + hi) >> 1
    if (starts[m] < to) lo = m + 1
    else hi = m
  }
  return { first, last: lo - 1 }
}

/**
 * The stretch of a list worth mounting for a view of `size` pixels scrolled to `start`: `margin` more each side,
 * snapped out to steps of `step` pixels, so scrolling a little does not change it (and the list does not render again).
 */
export function snapView(
  start: number,
  size: number,
  margin: number,
  step: number
): { from: number; to: number } {
  const s = Math.max(1, step)
  return {
    from: Math.max(0, Math.floor((start - margin) / s) * s),
    to: Math.max(0, Math.ceil((start + size + margin) / s) * s)
  }
}

/** A range grown to take in every index of `with` (so nothing between them is left out). */
export function spanWith(range: Range | null, indices: Iterable<number>): Range | null {
  let out = range
  for (const i of indices) {
    if (i < 0) continue
    out = out
      ? { first: Math.min(out.first, i), last: Math.max(out.last, i) }
      : { first: i, last: i }
  }
  return out
}

export type Piece =
  | { kind: 'item'; index: number }
  /** Items `from` to `to - 1`, not mounted: an empty block `size` pixels long. */
  | { kind: 'space'; from: number; to: number; size: number }

/**
 * What to draw: the items of `range`, and those of `keep` wherever they are (the tab you are on, which the glider and
 * the page colour are measured from), in order, with every run between them as one empty block.
 */
export function windowPieces(
  starts: readonly number[],
  sizes: readonly number[],
  range: Range | null,
  keep: Iterable<number> = []
): Piece[] {
  const n = starts.length
  const drawn = new Set<number>()
  if (range)
    for (let i = Math.max(0, range.first); i <= Math.min(n - 1, range.last); i++) drawn.add(i)
  for (const i of keep) if (i >= 0 && i < n) drawn.add(i)
  const order = [...drawn].sort((a, b) => a - b)
  const out: Piece[] = []
  const space = (from: number, to: number): void => {
    if (to > from)
      out.push({ kind: 'space', from, to, size: starts[to - 1] + sizes[to - 1] - starts[from] })
  }
  let next = 0
  for (const i of order) {
    space(next, i)
    out.push({ kind: 'item', index: i })
    next = i + 1
  }
  space(next, n)
  return out
}
