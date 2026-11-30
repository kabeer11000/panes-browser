import { useMemo, useState } from 'react'
import type { TabInfo } from '@shared/types'
import { reuse } from '@shared/reuse'

const untimed = (tabs: TabInfo[]): TabInfo[] =>
  tabs.map((t) => (t.usedAt === 0 && t.openedAt === 0 ? t : { ...t, usedAt: 0, openedAt: 0 }))

/**
 * The tabs as the tab lists (sidebar, top strip) draw them: without the times main moves on whenever a tab is on
 * screen (usedAt, openedAt), which the lists never show. Main stamps usedAt on every visible tab each time the views
 * are put up (a drag starting and ending, an overlay), and each stamp handed the lists a new tab list: with 100 tabs
 * one list render is 200 ms in the dev build. Unchanged tabs keep their objects and an unchanged list its identity
 * (shared/reuse.ts), so the memoised lists skip such pushes entirely.
 */
export function useListTabs(tabs: TabInfo[]): TabInfo[] {
  // the list made from the last `tabs`, kept to be reused against the next (React's "previous render" pattern)
  const [seen, setSeen] = useState(() => ({ from: tabs, list: untimed(tabs) }))
  if (seen.from !== tabs) {
    const list = reuse(seen.list, untimed(tabs))
    setSeen({ from: tabs, list })
    return list
  }
  return seen.list
}

/** The tab with `id` from a list made by useListTabs (so it, too, keeps its identity), or null. */
export function useListTab(list: TabInfo[], id: number | null): TabInfo | null {
  return useMemo(() => list.find((t) => t.id === id) ?? null, [list, id])
}
