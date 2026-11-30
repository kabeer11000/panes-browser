import type { Box, Viewport } from './canvas'

/** The selection bar's height, its gap to the selection, and the room it keeps from the board's sides (screen px). */
export const BAR_H = 40
export const BAR_GAP = 12
export const BAR_EDGE = 8
/** The board's top bar: a selection bar above the selection must clear it, else it goes below. */
export const BAR_TOP = 56

/**
 * Where the selection bar goes for a selection `box` (board units): its anchor on the board (the middle of the box's
 * top edge, or of its bottom when it goes below), whether it goes below (no room above, under the board's top bar),
 * and how far it moves sideways (screen px) to stay `BAR_EDGE` inside a board `boardW` wide. `barW` is its width on
 * screen (0 before it is measured). `head` is room kept above the box at 100% (a section's name chip), which keeps
 * its size on screen from 95% down.
 */
export function barPlace(
  box: Box,
  view: Viewport,
  boardW: number,
  barW: number,
  head = 0
): { x: number; y: number; below: boolean; shift: number } {
  const k = view.k
  const top = box.y * k + view.y - head * Math.max(k, 0.95)
  const below = top - BAR_GAP - BAR_H < BAR_TOP
  const cx = (box.x + box.w / 2) * k + view.x
  let shift = 0
  if (barW > 0 && boardW > 0) {
    const half = barW / 2
    if (cx - half < BAR_EDGE) shift = BAR_EDGE - (cx - half)
    else if (cx + half > boardW - BAR_EDGE) shift = boardW - BAR_EDGE - (cx + half)
  }
  return { x: box.x + box.w / 2, y: below ? box.y + box.h : box.y, below, shift }
}
