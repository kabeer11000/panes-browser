import {
  useEffect,
  useLayoutEffect,
  useMemo,
  type RefObject,
  type Dispatch,
  type SetStateAction
} from 'react'
import { cardBox, type Box, type CanvasState, type Viewport } from '@shared/ai/canvas'
import { type CanvasPageContent } from '@shared/ai/canvasItems'
import type { TabInfo } from '@shared/types'
import { quickFind, type FindItem } from '@shared/ai/quickFind'
import type { CardModel } from './model'
import { QUICK_OPEN_MS } from './boardShared'

/** The instant find (Ctrl+F). */
export function useBoardQuickFind({
  quick,
  findItems,
  modelFor,
  st,
  allTabs,
  contents,
  quickAt,
  root,
  vis,
  stRef,
  reveal,
  setSel,
  setQuick,
  expandRef,
  modelForRef
}: {
  quick: string | null
  findItems: (model: (card: { id: number }) => CardModel | null) => FindItem[]
  modelFor: (card: {
    id: number
    url?: string
    shared?: boolean
    sharedSite?: string
  }) => CardModel | null
  st: CanvasState | null
  allTabs: TabInfo[]
  contents: Record<number, CanvasPageContent>
  quickAt: number
  root: RefObject<HTMLDivElement | null>
  vis: Set<number>
  stRef: RefObject<CanvasState | null>
  reveal: (b: Box) => Viewport
  setSel: (s: Set<string>) => void
  setQuick: Dispatch<SetStateAction<string | null>>
  expandRef: RefObject<(id: number, live?: boolean) => void>
  modelForRef: RefObject<(card: { id: number }) => CardModel | null>
}): { quickHits: number[]; quickPick: number | null } {
  const quickHits = useMemo(
    () => (quick ? quickFind(findItems(modelFor), quick) : []),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [quick, st, allTabs, contents]
  )
  const quickPick = quickHits.length ? quickHits[Math.min(quickAt, quickHits.length - 1)] : null
  useEffect(() => {
    const el = root.current
    if (!el) return
    const on = !!quick
    el.classList.toggle('quick', on)
    const hits = new Set(quickHits)
    for (const c of el.querySelectorAll<HTMLElement>('[data-cid]'))
      c.classList.toggle('hit', on && hits.has(Number(c.dataset.cid)))
  }, [quick, quickHits, vis])
  useEffect(() => {
    if (quickPick === null) return
    const card = stRef.current?.cards.find((c) => c.id === quickPick)
    if (!card) return
    reveal(cardBox(card))
    setSel(new Set([`c:${card.id}`]))
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [quickPick])
  // what you typed found just one card: it opens once you pause, no Enter needed
  const onlyHit = quick && quickHits.length === 1 ? quickHits[0] : null
  useEffect(() => {
    if (onlyHit === null) return
    const t = window.setTimeout(() => {
      setQuick(null)
      expandRef.current(onlyHit)
    }, QUICK_OPEN_MS)
    return () => window.clearTimeout(t)
  }, [onlyHit, quick, expandRef, setQuick])
  useLayoutEffect(() => {
    modelForRef.current = modelFor
  })
  return { quickHits, quickPick }
}
