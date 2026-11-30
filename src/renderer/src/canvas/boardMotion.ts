/**
 * Whether the board is moving (a pan, a fling, a zoom), for what is too heavy to keep updating while it does: the
 * videos playing live on cards hold their frame, so a pan moves still pictures and not a dozen streams being
 * composited into a moving board. Told once as movement starts and once as it settles.
 */
const SETTLE_MS = 250

const listeners = new Set<(moving: boolean) => void>()
let moving = false
let timer = 0

/** The board moved this frame (useViewport's paint). */
export function boardMoved(): void {
  if (!moving) {
    moving = true
    for (const f of listeners) f(true)
  }
  window.clearTimeout(timer)
  timer = window.setTimeout(() => {
    moving = false
    for (const f of listeners) f(false)
  }, SETTLE_MS)
}

/** Whether the board is moving now. */
export const boardMoving = (): boolean => moving

/** Hear when the board starts and stops moving; returns the way to stop listening. */
export function onBoardMotion(f: (moving: boolean) => void): () => void {
  listeners.add(f)
  return () => {
    listeners.delete(f)
  }
}

/** Main hears it too, again every this often while it moves (its word lapses unsaid, see shared/preloadQueue.ts). */
const RENEW_MS = 1000

/**
 * Tell main as the board starts and stops moving: it holds what would cost it frames meanwhile (pictures of pages,
 * hover loads, frequent state pushes). Returns the way to stop.
 */
export function tellMainOfMotion(): () => void {
  let renew = 0
  const off = onBoardMotion((on) => {
    window.clearInterval(renew)
    window.api.canvas.moving?.(on)
    if (on) renew = window.setInterval(() => window.api.canvas.moving?.(true), RENEW_MS)
  })
  return () => {
    off()
    window.clearInterval(renew)
    window.api.canvas.moving?.(false)
  }
}
