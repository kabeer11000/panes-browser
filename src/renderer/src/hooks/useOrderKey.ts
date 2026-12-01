import { useMemo, useState } from 'react'
import { sameOrder } from '@shared/listOrder'

/** Counts the changes of order of the lists it is shown, one list after another. */
class OrderCounter {
  private prev: readonly { readonly id: number }[] | null = null
  private version = 0

  key(list: readonly { readonly id: number }[]): string {
    if (this.prev && !sameOrder(this.prev, list)) this.version++
    this.prev = list
    return `${list.length}:${this.version}`
  }
}

/**
 * A short key that changes whenever the items' ids or their order change: what the glider and the page colour of a
 * tab list follow. It replaced every id joined into a string on each render (a 30 kB string with 5000 tabs, compared
 * again by the effects using it); this compares the ids only when the list itself is a new one.
 */
export function useOrderKey(list: readonly { readonly id: number }[]): string {
  const [counter] = useState(() => new OrderCounter())
  return useMemo(() => counter.key(list), [counter, list])
}
