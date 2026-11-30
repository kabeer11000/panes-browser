/**
 * Pointer position during a drag, kept out of React state. The drag state (what would happen on a drop) changes a
 * few times per drag; the pointer changes every frame. Putting the pointer in state re-rendered the whole window
 * on every move (with 100 tabs, 100-500 ms per move in the sidebar alone). The chip that follows the pointer and
 * the row that rides it subscribe to this feed and move themselves.
 */
export interface PointerFeed {
  readonly x: number
  readonly y: number
  /** Called after every move; returns the unsubscribe. */
  subscribe(cb: () => void): () => void
}

export interface PointerFeedWriter extends PointerFeed {
  set(x: number, y: number): void
}

export function createPointerFeed(x: number, y: number): PointerFeedWriter {
  const subs = new Set<() => void>()
  const feed = {
    x,
    y,
    subscribe(cb: () => void): () => void {
      subs.add(cb)
      return () => {
        subs.delete(cb)
      }
    },
    set(nx: number, ny: number): void {
      if (nx === feed.x && ny === feed.y) return
      feed.x = nx
      feed.y = ny
      for (const s of [...subs]) s()
    }
  }
  return feed
}

type Flat = Record<string, string | number | boolean | null | undefined>

/** Two flat records (a drop target, a box) with the same fields and values; null and undefined count as absent. */
export function sameFlat(a: object | null | undefined, b: object | null | undefined): boolean {
  if (a === b) return true
  if (!a || !b) return false
  const fa = a as Flat
  const fb = b as Flat
  const keys = new Set([...Object.keys(fa), ...Object.keys(fb)])
  for (const k of keys) if (fa[k] !== fb[k]) return false
  return true
}
