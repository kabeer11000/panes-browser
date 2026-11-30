import {
  useCallback,
  useEffect,
  useMemo,
  useState,
  type Dispatch,
  type SetStateAction
} from 'react'
import type { TabInfo } from '@shared/types'
import { pickStreams, streamCap, STREAM_FPS } from '@shared/ai/tabStream'
import { liveBudget, type Strain } from '@shared/strain'
import { DEFAULT_SETTINGS } from '@shared/settings'

/** Which cards stream their live page, and the light on cards that just changed. */
export function useBoardStreams({
  strain,
  boardHidden,
  tabs,
  calls,
  onScreen,
  openTab,
  lod,
  cardPx,
  stage,
  setFresh
}: {
  strain: Strain
  boardHidden: boolean
  tabs: TabInfo[]
  calls: Set<number>
  onScreen: Set<number>
  openTab: number | null
  lod: boolean
  cardPx: Map<number, number>
  stage: { w: number; h: number }
  setFresh: Dispatch<SetStateAction<Set<number>>>
}): {
  markFresh: (ids: number[]) => void
  setLiveCards: Dispatch<SetStateAction<boolean>>
  streams: Set<number>
} {
  // Settings, Memory, "Live video on cards" off: no card streams at all (each is a capture, decoder and GPU work)
  const [liveCards, setLiveCards] = useState(DEFAULT_SETTINGS.liveCards)
  const budget = liveBudget(strain, liveCards ? streamCap(navigator) : 0, STREAM_FPS, boardHidden)
  const streamKey = pickStreams({
    // a video playing without sound (muted, or quiet) plays live on its card too
    tabs: tabs.map((t) => ({ ...t, audible: t.audible || !!t.playing, call: calls.has(t.id) })),
    onScreen,
    open: openTab,
    zoomedOut: lod,
    cap: budget.cap,
    cardPx,
    screenW: stage.w
  }).join(',')
  const streams = useMemo(
    () => new Set(streamKey ? streamKey.split(',').map(Number) : []),
    [streamKey]
  )
  useEffect(() => {
    window.api.canvas.streaming?.([...streams])
  }, [streams])
  useEffect(() => () => window.api.canvas.streaming?.([]), [])
  const markFresh = useCallback(
    (ids: number[]): void => {
      if (ids.length === 0) return
      setFresh((prev) => new Set([...prev, ...ids]))
      window.setTimeout(
        () =>
          setFresh((prev) => {
            const next = new Set(prev)
            for (const id of ids) next.delete(id)
            return next
          }),
        1600
      )
    },
    [setFresh]
  )
  return { markFresh, setLiveCards, streams }
}
