import { startTransition, useEffect, useState } from 'react'
import type { Space, TabInfo, TabsState } from '@shared/types'
import { TabsMirror } from '@shared/tabPatch'
import { publishTor } from '@renderer/torNow'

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
    // The state as patched so far (shared/tabPatch.ts): main sends only what changed, and unchanged tabs keep their
    // objects, so memoised rows skip them and a push that changed nothing renders nothing. Kept here, not in a
    // setState updater: React runs those again for every render that rebases them.
    const mirror = new TabsMirror()
    let fetching = false
    let firstThumbs = true
    // the whole state: at the start, and again after a missed patch
    const fetchWhole = (): void => {
      if (fetching) return
      fetching = true
      window.api
        .getState()
        .then((d) => {
          if (!alive) return
          if (mirror.take(d.state, d.v)) setState(mirror.state!)
          if (firstThumbs) setThumbs((t) => ({ ...d.thumbs, ...t }))
          firstThumbs = false
        })
        .catch(() => undefined)
        .finally(() => (fetching = false))
    }
    fetchWhole()
    const offPatch = window.api.onTabsPatch((p) => {
      const before = mirror.state
      const r = mirror.apply(p)
      if (r === 'gap') return fetchWhole()
      if (r !== 'applied' || mirror.state === before) return
      const next = mirror.state!
      const take = (): void => setState(next)
      // a page loading (its address, title, icon, spinner...) is drawn when the window has a moment, in slices: the
      // board re-rendered whole for each of those pushes and stalled the preview opening on the new page
      if (mirror.loadOnly) startTransition(take)
      else take()
    })
    // Pictures arrive one message each, often many at once (the board catching up): one state change a frame for
    // all of them, not a render of the whole interface for every picture.
    let pending: Record<number, string> | null = null
    let frame = 0
    const flushThumbs = (): void => {
      frame = 0
      const add = pending
      pending = null
      if (add) setThumbs((t) => ({ ...t, ...add }))
    }
    const offThumb = window.api.onThumb((id, url) => {
      ;(pending ??= {})[id] = url
      if (!frame) frame = requestAnimationFrame(flushThumbs)
    })
    return () => {
      alive = false
      offPatch()
      offThumb()
      if (frame) cancelAnimationFrame(frame)
    }
  }, [])

  // Tor's progress, for the board and the popover (renderer/torNow.ts)
  useEffect(() => publishTor(state.tor), [state.tor])

  const active = state.tabs.find((t) => t.id === state.activeId) ?? null
  const activeSpace = state.spaces.find((sp) => sp.id === state.activeSpaceId) ?? null
  return { ...state, thumbs, active, activeSpace }
}
