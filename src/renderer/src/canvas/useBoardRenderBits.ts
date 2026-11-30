import { useCallback, useMemo, type RefObject } from 'react'
import {
  boundsOf,
  setItem,
  type Box,
  shownCards,
  type CanvasState,
  type CanvasFrame
} from '@shared/ai/canvas'
import type { TabInfo } from '@shared/types'
import { boardLabels, type BoardLabel } from '@shared/ai/canvasLabels'
import { markBox, marksOf, type CanvasMark } from '@shared/ai/canvasMarks'
import { type Pos, benchThumbs } from './boardShared'
import { useStableCallback } from '@renderer/hooks/useStableCallback'

/** What the render needs worked out first: counts, map labels, the selection bars, the flying card. */
export function useBoardRenderBits({
  st,
  lod,
  closeCards,
  stRef,
  edit,
  sel,
  markEdit,
  ghostId,
  byId,
  thumbs
}: {
  st: CanvasState | null
  lod: boolean
  closeCards: (all: number[]) => void
  stRef: RefObject<CanvasState | null>
  edit: (
    fn: (s: CanvasState) => CanvasState,
    o?: { flip?: boolean; stagger?: boolean; off?: Pos; undo?: string; merge?: boolean }
  ) => boolean
  sel: Set<string>
  markEdit: string | null
  ghostId: number | null
  byId: Map<number, TabInfo>
  thumbs: Record<number, string>
}): {
  s: CanvasState | null
  counts: Map<string, number>
  onClose: (id: number) => void
  onPdf: (id: number, f: { pages: number }) => void
  labels: BoardLabel[]
  selMarkBar: { marks: CanvasMark[]; box: Box; units: number } | null
  selFrame: CanvasFrame | null
  ghostSrc: string | undefined
} {
  const s = st
  const counts = useMemo(() => {
    const m = new Map<string, number>()
    for (const c of st?.cards ?? []) if (c.frame) m.set(c.frame, (m.get(c.frame) ?? 0) + 1)
    return m
  }, [st])
  // zoomed far out, the board reads like a map: each section and each group of loose cards named in big type
  const labels = useMemo(
    () => (lod && st ? boardLabels(st.frames, shownCards(st), counts) : []),
    [lod, st, counts]
  )
  // stable (closeCards is not): a card's handlers are in its memo, and a new one redrew every card on the board on
  // every render of it (a preview opening or closing included)
  const onClose = useStableCallback((id: number) => closeCards([id]))
  const onPdf = useCallback(
    (id: number, f: { pages: number }): void => {
      const cur = stRef.current?.items[String(id)]
      if (cur && cur.pages !== f.pages) edit((s) => setItem(s, id, { ...cur, pages: f.pages }))
    },
    [edit, stRef]
  )
  /** Only drawings are selected and none is being typed in: their bar shows above them. */
  const selMarkBar = useMemo(() => {
    const keys = [...sel]
    if (!st || keys.length === 0 || keys.some((k) => k[0] !== 'm')) return null
    const ids = new Set(keys.map((k) => k.slice(2)))
    const marks = marksOf(st).filter((m) => ids.has(m.id))
    const box = boundsOf(marks.map(markBox))
    if (!box || marks.some((m) => m.id === markEdit)) return null
    const units = new Set(marks.map((m) => m.group ?? `#${m.id}`)).size
    return { marks, box, units }
  }, [sel, st, markEdit])
  const selFrame = useMemo(() => {
    const keys = [...sel]
    if (keys.length !== 1 || keys[0][0] !== 'f') return null
    return st?.frames.find((f) => f.id === keys[0].slice(2)) ?? null
  }, [sel, st])
  const flying = ghostId !== null ? byId.get(ghostId) : undefined
  const ghostSrc =
    ghostId !== null && flying && !flying.private && !flying.tor
      ? (thumbs[ghostId] ?? benchThumbs[ghostId])
      : undefined
  return { s, counts, onClose, onPdf, labels, selMarkBar, selFrame, ghostSrc }
}
