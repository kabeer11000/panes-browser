import type { Rect } from './types'

/**
 * Split view headers on hover (the paneHeadsOnHover setting): a hidden header takes no room, the page fills its
 * pane. The page is a native view, so the window's own page cannot see the pointer over it: main watches the real
 * cursor and asks for the header of the pane whose page top the pointer is at (main/index.ts, ui:pane-head).
 */

/** How far down into a page the pointer may be to ask for its header (px). */
export const PANE_HEAD_EDGE_PX = 8
/** Above a page: the gap over it, or its shown header and that gap (px). */
export const PANE_HEAD_REACH_PX = 40
/** The pointer rests a moment before a header comes: passing over a page's top on the way elsewhere does not. */
export const PANE_HEAD_DWELL_MS = 160
/** A shown header stays this long after the pointer has left it. */
export const PANE_HEAD_HIDE_MS = 350

/**
 * The pane whose header the pointer asks for, or null: within the pane's width, from a little above its page down
 * into the page's top edge. A shown header keeps its pane while the pointer is anywhere over it (it sits above the
 * page). Points and rects in the window's content coordinates.
 */
export function paneHeadAt(
  p: { x: number; y: number },
  pages: ReadonlyArray<{ id: number; rect: Rect }>,
  shown: number | null
): number | null {
  for (const { id, rect: r } of pages) {
    if (p.x < r.x || p.x > r.x + r.width) continue
    const top = r.y - (id === shown ? PANE_HEAD_REACH_PX : PANE_HEAD_REACH_PX / 4)
    if (p.y >= top && p.y <= r.y + PANE_HEAD_EDGE_PX) return id
  }
  return null
}

/**
 * The header to show after a tick of the watch, given what the pointer asks for now (`at`), when it started asking
 * for it, and when it stopped asking for the shown one. Pure, for the cursor watch in main.
 */
export function stepPaneHead(
  state: { shown: number | null; askedAt: number; leftAt: number; asked: number | null },
  at: number | null,
  now: number
): { shown: number | null; askedAt: number; leftAt: number; asked: number | null } {
  const askedAt = at === null ? 0 : at === state.asked && state.askedAt ? state.askedAt : now
  // the shown header keeps its pane while it is asked for; another pane's takes over after the dwell
  if (at !== null && at === state.shown) return { shown: at, askedAt, leftAt: 0, asked: at }
  if (at !== null && now - askedAt >= PANE_HEAD_DWELL_MS)
    return { shown: at, askedAt, leftAt: 0, asked: at }
  if (state.shown === null) return { shown: null, askedAt, leftAt: 0, asked: at }
  const leftAt = state.leftAt || now
  return {
    shown: now - leftAt >= PANE_HEAD_HIDE_MS ? null : state.shown,
    askedAt,
    leftAt: now - leftAt >= PANE_HEAD_HIDE_MS ? 0 : leftAt,
    asked: at
  }
}
