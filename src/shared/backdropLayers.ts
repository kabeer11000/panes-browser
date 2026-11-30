import type { Rect } from './types'

/** Something under a floating card, bottom first: the window's interface, then the views over it. */
export interface UnderLayer<T> {
  rect: Rect
  /** A web page fills its rect; Panes' own views (overlays, other floating cards) are see-through. */
  opaque: boolean
  value: T
}

const contains = (outer: Rect, inner: Rect): boolean =>
  outer.x <= inner.x &&
  outer.y <= inner.y &&
  outer.x + outer.width >= inner.x + inner.width &&
  outer.y + outer.height >= inner.y + inner.height

/**
 * The layers that can be seen through `area`: everything from the topmost opaque layer that covers the whole area
 * up. Below it nothing shows, so nothing there needs capturing: a menu over a page captured the window's interface
 * too, a second stream (and a second blurred video) for pixels that were never seen.
 */
export function visibleLayers<T>(layers: UnderLayer<T>[], area: Rect): T[] {
  let from = 0
  for (let i = layers.length - 1; i >= 0; i--) {
    if (layers[i].opaque && contains(layers[i].rect, area)) {
      from = i
      break
    }
  }
  return layers.slice(from).map((l) => l.value)
}
