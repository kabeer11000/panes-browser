import { useEffect, useLayoutEffect, useMemo, useRef, type RefObject } from 'react'
import { isVirtual, setItem, type Box, type CanvasState } from '@shared/ai/canvas'
import { arrangeSplit, splitBox, splitMembers } from '@shared/ai/split'
import { leaves, type LayoutNode } from '@shared/layout'
import type { TabInfo } from '@shared/types'
import type { Phase, Pos } from './boardShared'

/** Split view: the tabs side by side are one joined card on the board. */
export function useBoardSplit({
  st,
  layout,
  splitRef,
  phaseRef,
  stRef,
  edit,
  phase,
  tabsRef,
  toastNow,
  setSel,
  expandRef,
  sel
}: {
  st: CanvasState | null
  layout: LayoutNode | null
  splitRef: RefObject<number[]>
  phaseRef: RefObject<Phase>
  stRef: RefObject<CanvasState | null>
  edit: (
    fn: (s: CanvasState) => CanvasState,
    o?: { flip?: boolean; stagger?: boolean; off?: Pos; undo?: string; merge?: boolean }
  ) => boolean
  phase: Phase
  tabsRef: RefObject<TabInfo[]>
  toastNow: (text: string, undo?: () => void, label?: string) => void
  setSel: (s: Set<string>) => void
  expandRef: RefObject<(id: number, live?: boolean) => void>
  sel: Set<string>
}): {
  canTab: (id: number) => boolean
  joinOnBoard: (id: number, onto: { id: number; edge: 'left' }) => Promise<void>
  splitFrame: (Box & { inFrame: boolean }) | null
  splitIds: number[]
  selLinks: string[]
} {
  const splitIds = useMemo(
    () => (st && layout ? splitMembers(leaves(layout), st) : []),
    [st, layout]
  )
  const splitKey = splitIds.join(',')
  const splitTries = useRef(0)
  // the board as the split's own layout last left it: any other change (a card resized, moved) earns fresh tries
  const splitLaid = useRef<CanvasState | null>(null)
  useLayoutEffect(() => {
    splitRef.current = splitIds
  }, [splitIds, splitRef])
  useEffect(() => {
    if (phaseRef.current === 'loading') return
    if (splitKey === '') {
      // no split any more (or a board saved with one from an earlier run): its cards are single cards again
      if (stRef.current?.split) edit((s0) => ({ ...s0, split: undefined }))
      return
    }
    // Checked on every change to the board, not only when the split changes: whatever laid its section out last
    // (a card added or taken out, a board from an older layout), the split keeps its room. Settles at once: an
    // arranged split comes back as the same state.
    const ids = splitKey.split(',').map(Number)
    const s0 = stRef.current
    if (s0 !== splitLaid.current) splitTries.current = 0
    if (!s0 || arrangeSplit(s0, ids) === s0) {
      splitTries.current = 0
      return
    }
    // never a loop: if arranging does not settle in a few goes, leave the board as it is (until it changes again)
    if (++splitTries.current > 3) return
    edit((s1) => arrangeSplit(s1, ids), { flip: true })
    splitLaid.current = stRef.current
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [splitKey, phase === 'loading', st])
  /** Real tab ids for cards (a found page or answer is opened as a tab first), in the same order. */
  const asTabs = async (ids: number[]): Promise<number[] | null> => {
    const out: number[] = []
    for (const id of ids) {
      if (!isVirtual(id)) {
        out.push(id)
        continue
      }
      const it = stRef.current?.items[String(id)]
      if (it?.tab !== undefined && tabsRef.current.some((t) => t.id === it.tab)) {
        out.push(it.tab)
        continue
      }
      if (!it?.url || !/^https?:/i.test(it.url)) return null
      const before = new Set(tabsRef.current.map((t) => t.id))
      window.api.createTab(it.url)
      let made: number | undefined
      for (let i = 0; i < 60 && made === undefined; i++) {
        await new Promise((r) => setTimeout(r, 100))
        made = tabsRef.current.find((t) => !before.has(t.id))?.id
      }
      if (made === undefined) return null
      const tabId = made
      edit((s0) => setItem(s0, id, { ...it, tab: tabId }))
      out.push(tabId)
    }
    return out
  }
  /** A card that is, or can become, a tab: an open tab or a page found on the web (not a note or an answer). */
  const canTab = (id: number): boolean => {
    if (!isVirtual(id)) return true
    const it = stRef.current?.items[String(id)]
    return !!it?.url && /^(https?|file):/i.test(it.url)
  }
  /**
   * Drop one page on another: they become a split view in the tabs and one joined card on the board, and the
   * canvas stays. Making the split activates the dragged tab, which would otherwise leave the canvas for it.
   */
  const joinOnBoard = async (id: number, onto: { id: number; edge: 'left' }): Promise<void> => {
    const real = await asTabs([id, onto.id])
    if (!real || real.length < 2) {
      toastNow('Those cannot be opened side by side')
      return
    }
    window.dispatchEvent(new CustomEvent('panes:canvas-expect', { detail: { id: real[0] } }))
    splitWanted.current = { ids: real, at: Date.now() }
    window.api.dropTab(real[0], real[1], onto.edge)
    setSel(new Set())
  }
  // a split just made on the board opens in the preview, side by side, once main has made it
  const splitWanted = useRef<{ ids: number[]; at: number } | null>(null)
  useEffect(() => {
    const want = splitWanted.current
    if (!want || Date.now() - want.at > 10_000) return
    if (!want.ids.every((id) => splitIds.includes(id))) return
    splitWanted.current = null
    expandRef.current(want.ids[0], true)
  }, [splitIds, expandRef])
  const splitFrame = useMemo(
    () => (st && splitIds.length >= 2 ? splitBox(st, splitIds) : null),
    [st, splitIds]
  )
  const selLinks = useMemo(() => [...sel].filter((x) => x[0] === 'k').map((x) => x.slice(2)), [sel])
  return { canTab, joinOnBoard, splitFrame, splitIds, selLinks }
}
