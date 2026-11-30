import { startTransition, useEffect, useState } from 'react'
import type { Space, TabInfo, TabsState } from '@shared/types'
import { reuse } from '@shared/reuse'
import { loadOnly } from '@shared/tabPush'

export interface TabsView extends TabsState {
  thumbs: Record<number, string>
  active: TabInfo | null
  activeSpace: Space | null
}

export function useTabs(): TabsView {
  const [state, setState] = useState<TabsState>({
    tabs: [],
    activeId: null,
    layout: null,
    spaces: [],
    activeSpaceId: 0,
    tabGroups: [],
    spaceAudio: {},
    spaceAttention: {},
    nowPlaying: [],
    tor: { state: 'off', progress: 0, message: '', tabs: 0 },
    notice: null,
    screenKind: 'normal'
  })
  const [thumbs, setThumbs] = useState<Record<number, string>>({})

  useEffect(() => {
    let alive = true
    // The state as last taken, merged here once per push. Not in a setState updater: React runs those again for every
    // render that rebases them (each interrupted transition, and twice in StrictMode), and with 100 tabs reuse() was
    // most of the board's time while pages loaded (4.5 s of 13 s of long tasks in a hover sweep).
    let cur: TabsState | null = null
    window.api.getState().then((d) => {
      if (!alive) return
      if (!cur) {
        cur = d.state
        setState(d.state)
      }
      setThumbs((t) => ({ ...d.thumbs, ...t }))
    })
    // unchanged tabs keep their objects, and a push that changed nothing renders nothing (see shared/reuse.ts)
    let last: TabsState | null = null
    const offState = window.api.onState((s) => {
      const next = cur ? reuse(cur, s) : s
      if (next === cur) {
        last = s
        return
      }
      cur = next
      const take = (): void => setState(next)
      // a page loading (its address, title, icon, spinner...) is drawn when the window has a moment, in slices: the
      // board re-rendered whole for each of those pushes and stalled the preview opening on the new page
      if (loadOnly(last, s)) startTransition(take)
      else take()
      last = s
    })
    const offThumb = window.api.onThumb((id, url) => setThumbs((t) => ({ ...t, [id]: url })))
    return () => {
      alive = false
      offState()
      offThumb()
    }
  }, [])

  const active = state.tabs.find((t) => t.id === state.activeId) ?? null
  const activeSpace = state.spaces.find((sp) => sp.id === state.activeSpaceId) ?? null
  return { ...state, thumbs, active, activeSpace }
}
