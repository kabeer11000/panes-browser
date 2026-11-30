import type { Box } from './ai/canvas'

/** The part of the board a viewport shows (board units), with `margin` screen px of slack round it. */
export function worldView(
  v: { x: number; y: number; k: number },
  w: number,
  h: number,
  margin: number
): Box {
  return {
    x: (-v.x - margin) / v.k,
    y: (-v.y - margin) / v.k,
    w: (w + margin * 2) / v.k,
    h: (h + margin * 2) / v.k
  }
}

/**
 * The board a motion passes over, from the view now to where it comes to rest: their bounding box. A long diagonal
 * fling would make that box far bigger than the path, so past `maxGrow` times the larger view it is just the two ends
 * (the middle mounts as it comes, as before).
 */
export function sweptView(from: Box, to: Box, maxGrow = 6): Box[] {
  const x = Math.min(from.x, to.x)
  const y = Math.min(from.y, to.y)
  const u = {
    x,
    y,
    w: Math.max(from.x + from.w, to.x + to.w) - x,
    h: Math.max(from.y + from.h, to.y + to.h) - y
  }
  const big = Math.max(from.w * from.h, to.w * to.h)
  return u.w * u.h <= big * maxGrow ? [u] : [from, to]
}

/** Ids of the cards that overlap any of the boxes. */
export function cardsIn(
  cards: ReadonlyArray<{ id: number; x: number; y: number; w?: number; h?: number }>,
  boxes: ReadonlyArray<Box>,
  defaultW: number,
  defaultH: number
): number[] {
  const out: number[] = []
  for (const c of cards) {
    const cw = c.w ?? defaultW
    const ch = c.h ?? defaultH
    if (boxes.some((b) => c.x < b.x + b.w && c.x + cw > b.x && c.y < b.y + b.h && c.y + ch > b.y))
      out.push(c.id)
  }
  return out
}
