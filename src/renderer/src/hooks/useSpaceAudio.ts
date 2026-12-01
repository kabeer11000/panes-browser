import { useEffect, useState } from 'react'
import type { TabsState } from '@shared/types'
import { GlobalsFollower } from '@shared/tabGlobals'

type SpaceMarks = Pick<TabsState, 'spaceAudio' | 'spaceAttention'>

/** What each space has going on, for the marks on their avatars: sound playing or muted, and what waits there. */
export function useSpaceMarks(): SpaceMarks {
  const [marks, setMarks] = useState<SpaceMarks>({ spaceAudio: {}, spaceAttention: {} })
  useEffect(() => {
    let alive = true
    // From the patches, not onState: a whole-state listener makes the preload keep and patch a copy of every tab
    const follow = new GlobalsFollower(['spaceAudio', 'spaceAttention'], {
      spaceAudio: {},
      spaceAttention: {}
    })
    const off = window.api.onTabsPatch((p) => {
      if (follow.patch(p)) setMarks(follow.get())
    })
    void window.api
      .getState()
      .then((d) => alive && follow.snapshot(d.state, d.v) && setMarks(follow.get()))
      .catch(() => undefined)
    return () => {
      alive = false
      off()
    }
  }, [])
  return marks
}
