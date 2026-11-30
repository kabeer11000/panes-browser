import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useRef,
  type RefObject,
  type Dispatch,
  type SetStateAction
} from 'react'
import { isVirtual, setItem, addLoose, type CanvasState } from '@shared/ai/canvas'
import { placeItem, noteOf } from '@shared/ai/canvasPlace'
import { itemFor, type Placement } from '@shared/ai/canvasItems'
import type { TabInfo } from '@shared/types'
import { tabTitle } from '@renderer/tabTitle'
import type { Pos } from './boardShared'

/** How a card is placed: note, document or live page. */
export function useBoardPlace({
  byId,
  stRef,
  edit,
  markFresh,
  flyRef,
  toastNow,
  st,
  setChips
}: {
  byId: Map<number, TabInfo>
  stRef: RefObject<CanvasState | null>
  edit: (
    fn: (s: CanvasState) => CanvasState,
    o?: { flip?: boolean; stagger?: boolean; off?: Pos; undo?: string; merge?: boolean }
  ) => boolean
  markFresh: (ids: number[]) => void
  flyRef: RefObject<number[] | null>
  toastNow: (text: string, undo?: () => void, label?: string) => void
  st: CanvasState | null
  setChips: Dispatch<SetStateAction<Set<number>>>
}): {
  byIdRef: RefObject<Map<number, TabInfo>>
  placeAs: (id: number, to: Placement) => Promise<void>
} {
  const seenPlacement = useRef(new Map<number, string>())
  const byIdRef = useRef(byId)
  useLayoutEffect(() => {
    byIdRef.current = byId
  })
  const placeAs = useCallback(
    async (id: number, to: Placement): Promise<void> => {
      const s0 = stRef.current
      if (!s0) return
      const virtual = isVirtual(id)
      const item = virtual ? s0.items[String(id)] : undefined
      const tab = virtual
        ? item?.tab !== undefined
          ? byIdRef.current.get(item.tab)
          : undefined
        : byIdRef.current.get(id)
      if (tab && (tab.private || tab.tor)) return
      const url = item?.url ?? tab?.url ?? ''
      if (item && (to !== 'note' || item.kind === 'answer')) {
        edit((s1) => setItem(s1, id, placeItem(item, to)), { flip: true })
        markFresh([id])
        return
      }
      if (to !== 'note') return
      const src = item ?? (tab ? itemFor(url, tabTitle(tab), { tab: tab.id, source: 'tab' }) : null)
      if (!src) return
      // a pending note card appears beside the page right away; its text arrives when the summary is done
      let noteId = id
      if (!item) {
        const made = addLoose(stRef.current ?? s0, noteOf(src, undefined, true), { cards: [id] })
        noteId = made.id
        edit(() => made.state, { flip: true, undo: 'Made a note' })
        flyRef.current = [noteId]
      } else {
        edit((s1) => setItem(s1, id, noteOf(src, undefined, true)), {
          flip: true,
          undo: 'Made a note'
        })
        markFresh([id])
      }
      const summary =
        (await window.api.canvas.summarize(
          item?.tab !== undefined || !virtual ? { tab: item?.tab ?? id } : { url }
        )) ?? undefined
      edit((s1) => setItem(s1, noteId, noteOf(src, summary)))
      markFresh([noteId])
    },
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [edit, markFresh, toastNow]
  )

  // a new card the prompt made gets the quiet chip for a while
  useEffect(() => {
    const items = st?.items
    if (!items) return
    for (const [k, it] of Object.entries(items)) {
      const id = Number(k)
      const key = `${it.placement ?? ''}|${it.kind}`
      if (!it.placement || seenPlacement.current.get(id) === key) continue
      seenPlacement.current.set(id, key)
      setChips((p) => new Set(p).add(id))
      window.setTimeout(
        () =>
          setChips((p) => {
            const n = new Set(p)
            n.delete(id)
            return n
          }),
        9000
      )
    }
  }, [st?.items, setChips])
  return { byIdRef, placeAs }
}
