import { cloneElement, useEffect, useMemo, useState, type ReactElement } from 'react'
import { dropLeft, startPresence, stepPresence, type PresenceState } from '@shared/presence'

/** What an item of the list accepts: it animates in when `appear`, out when `exiting` (then it is removed). */
export interface PresenceProps {
  appear?: boolean
  exiting?: boolean
}

interface Item {
  key: string
  node: ReactElement<PresenceProps>
}

interface Seen {
  /** The keys this was worked out for, in order. */
  sig: string
  /** The list it was for (see `list`). */
  list: string | number
  presence: PresenceState<string>
  /** The last element of each leaving key (it is gone from the items). */
  gone: Map<string, ReactElement<PresenceProps>>
  /**
   * The items as of the last change of keys: where a key that leaves takes its last look from. (Kept per change of
   * keys, not per render: an item changing its content in between would leave looking as it did then, for the tenth
   * of a second it takes to fade.)
   */
  items: Map<string, ReactElement<PresenceProps>>
}

/**
 * A light AnimatePresence for long lists (shared/presence.ts): current items are drawn as they are, so memoised
 * items skip a render of the list; only an item leaving (cloned with `exiting`) or just added (`appear`) is touched.
 * Items present on the first render do not animate in, as AnimatePresence with initial={false}. A leaving item is
 * removed `exitMs` after it started leaving. A new `list` (another space's tabs) starts over: nothing leaves or
 * enters, as a list remounted under AnimatePresence did. An item stops being new `exitMs` after it came: a windowed
 * list (the sidebar) that unmounts it and mounts it again, scrolled back to, does not play its entrance twice. Pass
 * the same `items` array while nothing changed (memoised): the keys are worked out per array, not per render.
 */
export function useKeyedPresence(
  items: Item[],
  exitMs: number,
  list: string | number = ''
): ReactElement[] {
  const keys = useMemo(() => items.map((i) => i.key), [items])
  const sig = useMemo(() => keys.join('\n'), [keys])
  // worked out again only when the keys change (React's "previous render" pattern)
  const [seen, setSeen] = useState<Seen>(() => ({
    sig,
    list,
    presence: startPresence(keys),
    gone: new Map(),
    items: new Map(items.map((i) => [i.key, i.node]))
  }))
  let cur = seen
  if (seen.list !== list) {
    cur = {
      sig,
      list,
      presence: startPresence(keys),
      gone: new Map(),
      items: new Map(items.map((i) => [i.key, i.node]))
    }
    setSeen(cur)
  } else if (seen.sig !== sig) {
    const presence = stepPresence(seen.presence, keys)
    const gone = new Map<string, ReactElement<PresenceProps>>()
    for (const k of presence.leaving) {
      // a key leaving now: its element from the items it was last drawn with (kept until it is dropped)
      const last = seen.gone.get(k) ?? seen.items.get(k)
      if (last) gone.set(k, last)
    }
    cur = { sig, list, presence, gone, items: new Map(items.map((i) => [i.key, i.node])) }
    setSeen(cur)
  }

  const leavingSig = cur.presence.leaving.join('\n')
  useEffect(() => {
    if (!leavingSig) return
    const done = leavingSig.split('\n')
    const timer = window.setTimeout(
      () =>
        setSeen((s) => {
          const presence = dropLeft(s.presence, done)
          if (presence === s.presence) return s
          const gone = new Map(s.gone)
          for (const k of done) gone.delete(k)
          return { ...s, presence, gone }
        }),
      exitMs
    )
    return () => window.clearTimeout(timer)
  }, [leavingSig, exitMs])

  // done entering: no longer marked to animate in (see above)
  const enteringSig = cur.presence.entering.join('\n')
  useEffect(() => {
    if (!enteringSig) return
    const timer = window.setTimeout(
      () =>
        setSeen((s) =>
          s.presence.entering.join('\n') !== enteringSig
            ? s
            : { ...s, presence: { ...s.presence, entering: [] } }
        ),
      exitMs
    )
    return () => window.clearTimeout(timer)
  }, [enteringSig, exitMs])

  return useMemo(() => {
    const byKey = new Map(items.map((i) => [i.key, i.node]))
    const leaving = new Set(cur.presence.leaving)
    const entering = new Set(cur.presence.entering)
    const out: ReactElement[] = []
    for (const k of cur.presence.order) {
      if (leaving.has(k)) {
        const last = cur.gone.get(k)
        if (last) out.push(cloneElement(last, { key: k, exiting: true }))
        continue
      }
      const node = byKey.get(k)
      if (!node) continue
      out.push(entering.has(k) ? cloneElement(node, { appear: true }) : node)
    }
    return out
  }, [items, cur])
}
