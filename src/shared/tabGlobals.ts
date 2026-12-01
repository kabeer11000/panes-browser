import type { TabsState } from './types'
import { deepEqual, type TabsGlobals, type TabsPatch } from './tabPatch'

/**
 * A few of the tab state's fields other than the tabs, followed from the patches alone (shared/tabPatch.ts). A
 * listener that wants only, say, the spaces' sound marks would otherwise subscribe to the whole state, and the preload
 * would then keep and patch a full copy of every tab just for it.
 *
 * A patch carries a field only when it changed, so each field remembers the patch number it was last taken at: the
 * whole state (tabs:get, the start) is taken field by field, and only over fields no newer patch has set.
 */
export class GlobalsFollower<K extends keyof TabsGlobals> {
  private at = new Map<K, number>()
  private value: Pick<TabsGlobals, K>

  constructor(
    private keys: readonly K[],
    initial: Pick<TabsGlobals, K>
  ) {
    this.value = initial
  }

  /** The followed fields. A new object only when one of them changed, so it can go straight into React state. */
  get(): Pick<TabsGlobals, K> {
    return this.value
  }

  /** A patch from main. True when a followed field changed. */
  patch(p: TabsPatch): boolean {
    const from = p.full ?? p.globals
    return from ? this.takeFrom(from, p.v) : false
  }

  /** The whole state and its number (tabs:get). True when a followed field changed. */
  snapshot(state: TabsState, v: number): boolean {
    return this.takeFrom(state, v)
  }

  private takeFrom(from: Partial<TabsGlobals>, v: number): boolean {
    let next: Pick<TabsGlobals, K> | null = null
    for (const k of this.keys) {
      if (!(k in from) || (this.at.get(k) ?? -1) >= v) continue
      this.at.set(k, v)
      const now = from[k] as TabsGlobals[K]
      if (deepEqual(this.value[k], now)) continue
      next ??= { ...this.value }
      next[k] = now
    }
    if (!next) return false
    this.value = next
    return true
  }
}
