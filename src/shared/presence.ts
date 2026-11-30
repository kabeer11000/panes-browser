/**
 * Keyed presence for an animated list: which keys are drawn, in which order, while removed ones finish leaving.
 * A removed key stays where it was (after the key it followed) until its exit is done; a key that comes back stops
 * leaving. Pure, so the list (components/Sidebar.tsx, via hooks/useKeyedPresence.ts) renders only the items that
 * changed: motion's AnimatePresence went through every child on every render (200 ms for 100 tabs, dev build).
 */
export interface PresenceState<K> {
  /** Every key drawn, in order: the current ones and those still leaving. */
  order: K[]
  /** Keys drawn but gone from the list, finishing their exit. */
  leaving: K[]
  /** Keys that joined in the last step (they animate in). */
  entering: K[]
}

export const startPresence = <K>(keys: readonly K[]): PresenceState<K> => ({
  order: [...keys],
  leaving: [],
  entering: []
})

const sameList = <K>(a: readonly K[], b: readonly K[]): boolean =>
  a.length === b.length && a.every((k, i) => k === b[i])

/**
 * The current keys with the leaving ones put back where they were: each after the nearest key before it in `prev`
 * that is still drawn, or first if none is. Leaving keys keep their order among themselves.
 */
export function presenceOrder<K>(
  prev: readonly K[],
  current: readonly K[],
  leaving: ReadonlySet<K>
): K[] {
  const out = [...current]
  const seen = new Set(current)
  let last: K | undefined // the last key of prev already in `out`
  for (const k of prev) {
    if (leaving.has(k) && !seen.has(k)) {
      const at = last === undefined ? 0 : out.indexOf(last) + 1
      out.splice(at, 0, k)
      seen.add(k)
      last = k
    } else if (seen.has(k)) last = k
  }
  return out
}

/** The list has changed to `current`. Returns `state` itself when nothing about the drawing changed. */
export function stepPresence<K>(state: PresenceState<K>, current: readonly K[]): PresenceState<K> {
  const now = new Set(current)
  const drawn = new Set(state.order)
  const leaving = [
    ...state.leaving.filter((k) => !now.has(k)),
    ...state.order.filter((k) => !now.has(k) && !state.leaving.includes(k))
  ]
  const entering = current.filter((k) => !drawn.has(k) || state.leaving.includes(k))
  const order = presenceOrder(state.order, current, new Set(leaving))
  if (
    sameList(order, state.order) &&
    sameList(leaving, state.leaving) &&
    sameList(entering, state.entering)
  )
    return state
  return { order, leaving, entering }
}

/** `done` finished leaving: they are no longer drawn. */
export function dropLeft<K>(state: PresenceState<K>, done: readonly K[]): PresenceState<K> {
  const gone = new Set(done.filter((k) => state.leaving.includes(k)))
  if (gone.size === 0) return state
  return {
    order: state.order.filter((k) => !gone.has(k)),
    leaving: state.leaving.filter((k) => !gone.has(k)),
    entering: state.entering
  }
}
