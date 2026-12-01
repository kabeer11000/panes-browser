import { useSyncExternalStore } from 'react'
import type { TabsState } from '@shared/types'

type Tor = TabsState['tor']

/**
 * How Tor is doing, as the tabs' state last said (useTabs publishes it), for what shows it away from the top bar's
 * chip: the board's Tor cards, the preview over a waiting Tor page, the search popover's Tor mode. A store rather than
 * a prop, so the board is not rendered again for each percent.
 */
let now: Tor = { state: 'off', progress: 0, message: '', tabs: 0 }
const subs = new Set<() => void>()

export function publishTor(t: Tor): void {
  if (
    t.state === now.state &&
    t.progress === now.progress &&
    t.message === now.message &&
    t.tabs === now.tabs
  )
    return
  now = t
  for (const f of subs) f()
}

const subscribe = (f: () => void): (() => void) => {
  subs.add(f)
  return () => void subs.delete(f)
}

export function useTorNow(): Tor {
  return useSyncExternalStore(subscribe, () => now)
}

const readyNow = (): boolean => now.state === 'ready'

/** Whether Tor is up: for what only cares about that, so it is not rendered again for each percent. */
export function useTorReady(): boolean {
  return useSyncExternalStore(subscribe, readyNow)
}
