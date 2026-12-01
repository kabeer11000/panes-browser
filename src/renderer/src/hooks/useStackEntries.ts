import { useMemo, useState } from 'react'
import type { LayoutNode } from '@shared/layout'
import { reuse } from '@shared/reuse'
import { stackEntries, type StackEntry } from '@shared/stack'
import type { TabInfo } from '@shared/types'

const NONE: StackEntry[] = []

/** Keeps the entries last handed out, so unchanged ones keep their objects (shared/reuse.ts). */
class EntryKeeper {
  private last: StackEntry[] = NONE

  keep(next: StackEntry[]): StackEntry[] {
    this.last = reuse(this.last, next)
    return this.last
  }
}

/**
 * The cards of the panes view (shared/stack.ts), worked out only while it is open and only when the tabs, the split
 * or the tab you are on change. They were made anew on every render of App, each a new object, so every card and
 * every name on the rail drew again for anything at all. Unchanged entries keep their identity across changes, so
 * the memoised cards skip them.
 */
export function useStackEntries(
  tabs: TabInfo[],
  layout: LayoutNode | null,
  activeId: number | null,
  open: boolean
): StackEntry[] {
  const [keeper] = useState(() => new EntryKeeper())
  return useMemo(
    () => (open ? keeper.keep(stackEntries(tabs, layout, activeId)) : NONE),
    [keeper, open, tabs, layout, activeId]
  )
}
