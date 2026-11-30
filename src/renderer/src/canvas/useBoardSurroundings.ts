import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type RefObject,
  type Dispatch,
  type SetStateAction
} from 'react'
import { CARD_W, isVirtual, type CanvasState } from '@shared/ai/canvas'
import { kindOf, pdfSource } from '@shared/ai/canvasItems'
import type { PlayingTab, TabInfo } from '@shared/types'
import { useBoardHidden, useStrain } from './strain'
import { isCapturing } from '@shared/capture'
import { groupWaiting, type Grouped } from '@shared/attention'
import { usePeeks } from './usePeeks'
import { type ExpandSource } from './Expanded'
import type { Strain } from '@shared/strain'
import { pageAspect, type BoardLate } from './boardShared'

/** What the board knows about its tabs: what plays, peeks, video shapes, stills, what waits for the person, calls. */
export function useBoardSurroundings({
  tabs,
  nowPlaying,
  spaceId,
  expanded,
  st,
  onScreen,
  zoomPct,
  late
}: {
  tabs: TabInfo[]
  nowPlaying: PlayingTab[] | undefined
  spaceId: number
  expanded: { id: number; from: ExpandSource['from']; live?: boolean; swap?: number } | null
  st: CanvasState | null
  onScreen: Set<number>
  zoomPct: number
  late: BoardLate
}): {
  strain: Strain
  boardHidden: boolean
  calls: Set<number>
  openTab: number | null
  cardPx: Map<number, number>
  tabsRef: RefObject<TabInfo[]>
  videoAspectOf: (c: { id: number; url: string }) => number | null
  videoAspects: RefObject<Record<number, number>>
  allTabs: TabInfo[]
  byId: Map<number, TabInfo>
  stills: Record<number, { url: string; src: string }>
  setBench: Dispatch<SetStateAction<TabInfo[]>>
  island: PlayingTab[]
  waiting: Grouped<TabInfo>[]
  onStill: (id: number, src: string) => void
  goPlaying: (t: PlayingTab) => void
  peeks: ReadonlyMap<number, string>
  boardInbox: boolean
  setBoardInbox: Dispatch<SetStateAction<boolean>>
} {
  const [bench, setBench] = useState<TabInfo[]>([])
  const allTabs = useMemo(() => (bench.length ? [...tabs, ...bench] : tabs), [tabs, bench])
  // Now playing in every space (main keeps the list, shared/nowPlaying.ts): the island in the strip and the preview
  const island = useMemo(() => nowPlaying ?? [], [nowPlaying])
  const goPlaying = (t: PlayingTab): void =>
    t.spaceId === spaceId ? late.openWaiting(t.id) : window.api.activateTab(t.id)
  // a notification's words on its tab in the strip, for a few seconds (board and preview alike)
  const peeks = usePeeks(tabs)
  const tabsRef = useRef(allTabs)
  useLayoutEffect(() => {
    tabsRef.current = allTabs
  }, [allTabs])
  const byId = useMemo(() => new Map(allTabs.map((t) => [t.id, t])), [allTabs])
  // Cards take their content's own shape, never one sized by hand (see fitVideoCards): a video what its stream
  // reports (16:9 until then), a web page the screen's (how it looks in its tab), not a tall card that crops it.
  // Documents, pictures and saved items keep theirs. Applied with every change to the board, and when a stream
  // reports a new shape.
  const videoAspects = useRef<Record<number, number>>({})
  const videoAspectOf = useCallback((c: { id: number; url: string }): number | null => {
    const known = videoAspects.current[c.id]
    if (known) return known
    const kind = kindOf(c.url)
    if (kind === 'video') return 16 / 9
    if (kind !== 'page' || isVirtual(c.id) || pdfSource(c.url) !== c.url) return null
    return pageAspect()
  }, [])
  // the last frame each live card showed, by tab, with the address it was at (a page that moved on drops it)
  const [stills, setStills] = useState<Record<number, { url: string; src: string }>>({})
  const onStill = useCallback((id: number, src: string): void => {
    const url = tabsRef.current.find((t) => t.id === id)?.url ?? ''
    setStills((prev) => ({ ...prev, [id]: { url, src } }))
  }, [])
  // main's frame of a video as its tab left the screen (switching to the board, closing the preview)
  useEffect(() => window.api.canvas.onStill?.(onStill), [onStill])
  // Playing tabs play live on their cards (tab streams): on screen only, capped, never the tab open in the preview
  // (its real page shows there), none zoomed out. Main keeps exactly these pages painting. A paused one keeps the
  // last frame it streamed (stills).
  const openTab = expanded
    ? isVirtual(expanded.id)
      ? (st?.items[String(expanded.id)]?.tab ?? null)
      : expanded.id
    : null
  // tabs with something new waiting (messages, notifications, a call ringing), one entry per site (per account
  // where a site keeps several), most first: the board's inbox and the preview's
  const waiting = useMemo(
    () =>
      groupWaiting(
        tabs.filter(
          (t) =>
            !t.private &&
            !t.tor &&
            (t.attention.count > 0 || t.attention.unseen || t.attention.call === 'ringing')
        )
      ).sort((a, b) => b.attention.count - a.attention.count),
    [tabs]
  )
  /** The board's strip has its notifications list open. */
  const [boardInbox, setBoardInbox] = useState(false)
  /** A tab picked in the strip (recent, new or playing): its card, opened live. */
  const calls = useMemo(
    () => new Set(tabs.filter((t) => isCapturing(t.capture)).map((t) => t.id)),
    [tabs]
  )
  // how wide each card on screen is now, for the streams: too small a card is not worth one, larger ones go first
  const cardPx = useMemo(() => {
    const m = new Map<number, number>()
    for (const c of st?.cards ?? [])
      if (onScreen.has(c.id)) m.set(c.id, (c.w ?? CARD_W) * (zoomPct / 100))
    return m
  }, [st, onScreen, zoomPct])
  // what live cards may cost now: less as the computer strains, nothing while the window is hidden
  const strain = useStrain()
  const boardHidden = useBoardHidden()
  return {
    strain,
    boardHidden,
    calls,
    openTab,
    cardPx,
    tabsRef,
    videoAspectOf,
    videoAspects,
    allTabs,
    byId,
    stills,
    setBench,
    island,
    waiting,
    onStill,
    goPlaying,
    peeks,
    boardInbox,
    setBoardInbox
  }
}
