/**
 * Values worked out from a handful of inputs, kept per key until one of those inputs changes. The board's card models
 * are the main use: thousands of cards, each a few lookups to check against a model that took a URL parse and some
 * thirty fields to make. Inputs compare by identity (===), so objects that stay the same while unchanged (a tab push
 * keeps unchanged tabs' objects, see shared/reuse.ts) are what makes it work.
 */

/** Whether two lists hold the same values, in order (===, and NaN equal to itself). */
export function sameDeps(a: readonly unknown[], b: readonly unknown[]): boolean {
  if (a.length !== b.length) return false
  for (let i = 0; i < a.length; i++) if (!Object.is(a[i], b[i])) return false
  return true
}

export class DepsCache<K, V> {
  private entries = new Map<K, { deps: unknown[]; value: V }>()
  /**
   * The value for `key`, made again only when `deps` differ from the ones it was made from. `deps` may be a scratch
   * list the caller fills anew for each call: it is copied when kept.
   */
  get(key: K, deps: readonly unknown[], make: () => V): V {
    const e = this.entries.get(key)
    if (e && sameDeps(e.deps, deps)) return e.value
    const value = make()
    this.entries.set(key, { deps: deps.slice(), value })
    return value
  }
  /** Let go of the keys `keep` turns down (cards gone from the board). */
  prune(keep: (key: K) => boolean): void {
    for (const k of this.entries.keys()) if (!keep(k)) this.entries.delete(k)
  }
  clear(): void {
    this.entries.clear()
  }
  get size(): number {
    return this.entries.size
  }
}
