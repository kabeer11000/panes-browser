/**
 * What the board's gestures and clicks need from the GPU layer (useFarView), without threading it through every hook:
 * the card drawn under a point (it has no element there), and mounting cards as elements at once, before a drag picks
 * up the elements it moves. Set by the board on screen; empty when there is no GPU layer.
 */
export const farBridge: {
  /** The card the GPU layer draws at a point in the window (clientX/Y), if any. */
  cardAt: ((x: number, y: number) => number | null) | null
  /** Mount these cards as elements now (synchronously), e.g. the cards a drag is about to move. */
  mountNow: ((ids: Iterable<number>) => void) | null
  /** Testing: every card an element, as without the layer (scripts compare the two pictures). */
  forceDom: boolean
  /** Work the mounted cards out again (after changing forceDom). */
  refresh: (() => void) | null
  /** Testing: what the layer holds now. */
  stats: (() => Record<string, number>) | null
  /**
   * Glide what the layer draws as the elements glide (useBoardEdits): from (dx, dy) board px away to its place, after
   * `delay` ms, over `dur` ms, on the glides' spring. Keys as positionsOf (`c12`, `f<id>`).
   */
  glide:
    | ((moves: Array<{ key: string; dx: number; dy: number; delay: number; dur: number }>) => void)
    | null
  /**
   * A drag of cards the layer draws (keys as positionsOf): they follow the pointer by (dx, dy) board px as the held
   * elements do (lift.ts moveHeld), and land where the board puts them once the drop is in its state.
   */
  dragStart: ((keys: string[]) => void) | null
  dragMove: ((dx: number, dy: number) => void) | null
  dragEnd: (() => void) | null
  /** Testing: the layer's mip bias. */
  setBias: ((b: number) => void) | null
} = {
  cardAt: null,
  mountNow: null,
  forceDom: false,
  refresh: null,
  stats: null,
  setBias: null,
  glide: null,
  dragStart: null,
  dragMove: null,
  dragEnd: null
}
// dev builds only: the test scripts reach it from DevTools
if (import.meta.env.DEV && typeof window !== 'undefined')
  (window as unknown as { __farBridge: typeof farBridge }).__farBridge = farBridge
