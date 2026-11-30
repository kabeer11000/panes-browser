/**
 * Structural sharing for state that arrives whole (main pushes the full tab state on every change): every part of
 * `next` that equals the same part of `prev` is replaced by `prev`'s object. Unchanged tabs keep their identity, so
 * memoised rows skip them, and a push that changed nothing returns `prev` itself, so React does not render at all.
 * Before, each push handed every row a new object and all of them drew again (with 100 tabs, a push during a drag
 * cost a 100-row render).
 *
 * Plain objects and arrays only (what IPC delivers); anything else is compared with Object.is.
 */
export function reuse<T>(prev: T, next: T): T {
  if (Object.is(prev, next)) return prev
  if (Array.isArray(prev) && Array.isArray(next)) {
    let same = prev.length === next.length
    const out = next.map((v, i) => {
      const r = i < prev.length ? reuse(prev[i], v) : v
      if (r !== prev[i]) same = false
      return r
    })
    return (same ? prev : out) as T
  }
  if (isPlain(prev) && isPlain(next)) {
    const pk = Object.keys(prev)
    const nk = Object.keys(next)
    let same = pk.length === nk.length
    const out: Record<string, unknown> = {}
    for (const k of nk) {
      const r = k in prev ? reuse(prev[k], next[k]) : next[k]
      if (r !== prev[k] || !(k in prev)) same = false
      out[k] = r
    }
    return (same ? prev : out) as T
  }
  return next
}

function isPlain(v: unknown): v is Record<string, unknown> {
  if (v === null || typeof v !== 'object') return false
  const p = Object.getPrototypeOf(v)
  return p === Object.prototype || p === null
}
