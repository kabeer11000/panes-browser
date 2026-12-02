import type { Rect } from './types'

/**
 * A box measured in CSS pixels (fractional) as whole pixels for a native view, always inside it: the left and top edges
 * round up, the right and bottom down. Rounding the position and the size apart could leave the view a pixel past
 * the box on either side, over the focus ring drawn just outside a split pane (the view is an opaque rectangle).
 */
export function innerRect(r: Rect): Rect {
  const x = Math.ceil(r.x - 0.01) + 0 // + 0: never -0
  const y = Math.ceil(r.y - 0.01) + 0
  return {
    x,
    y,
    width: Math.max(0, Math.floor(r.x + r.width + 0.01) - x),
    height: Math.max(0, Math.floor(r.y + r.height + 0.01) - y)
  }
}

/**
 * `r`, measured inside `from`, at the same place inside `to`: a box measured inside something that is scaled and
 * moved (a panel mid-animation), where it will be once that thing is at rest.
 */
export function mapRect(r: Rect, from: Rect, to: Rect): Rect {
  const fx = to.width / from.width
  const fy = to.height / from.height
  return {
    x: to.x + (r.x - from.x) * fx,
    y: to.y + (r.y - from.y) * fy,
    width: r.width * fx,
    height: r.height * fy
  }
}

/**
 * A native view placed where it can be seen, at least in part, in a window of this content size. A view parked off
 * screen (the tab view's pages while an overlay is up) is not.
 */
export function onScreen(r: Rect, width: number, height: number): boolean {
  return (
    r.width > 0 &&
    r.height > 0 &&
    r.x < width &&
    r.y < height &&
    r.x + r.width > 0 &&
    r.y + r.height > 0
  )
}

/**
 * At least half of the view shows in the window. A page set aside to warm up or wait (parked at the window's far
 * corner with a sliver inside) is on screen by `onScreen` but is not where anyone sees it.
 */
export function mostlyOnScreen(r: Rect, width: number, height: number): boolean {
  if (!onScreen(r, width, height)) return false
  const w = Math.min(r.x + r.width, width) - Math.max(r.x, 0)
  const h = Math.min(r.y + r.height, height) - Math.max(r.y, 0)
  return w * h * 2 >= r.width * r.height
}

/**
 * Whether a page shown at `to` would be at another size than it was last laid out at (`from`): it lays itself out
 * again, and shown at once that relayout is seen (a split's pane coming back at another width). Such a page is readied
 * out of sight at its new size first.
 */
export function resized(
  from: { width: number; height: number } | null | undefined,
  to: { width: number; height: number }
): boolean {
  return !from || from.width !== to.width || from.height !== to.height
}
