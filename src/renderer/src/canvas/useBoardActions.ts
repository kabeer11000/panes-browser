import { useCallback, useEffect, type Dispatch, type SetStateAction, type RefObject } from 'react'
import {
  boundsOf,
  deleteFrame,
  deleteNote,
  emptyState,
  fitView,
  freeSpot,
  isVirtual,
  NOTE_COLORS,
  noteHeight,
  patchNote,
  removeVirtual,
  renameFrame,
  type Box,
  type CanvasState,
  type Viewport
} from '@shared/ai/canvas'
import { connectorsOf, deleteConnectors, endBox, type CanvasConnector } from '@shared/ai/connectors'
import type { TabInfo } from '@shared/types'
import { type Widget } from '@shared/widgets'
import { useBoardClip, type BoardClip } from './useBoardClip'
import {
  addBlock,
  addShape,
  contentBoxes,
  deleteMarks,
  duplicateMarks,
  groupMarks,
  isBlock,
  marksOf,
  patchMark,
  TEXT_SIZES,
  ungroupMarks,
  withGroups,
  type BlockKind,
  type MarkPatch
} from '@shared/ai/canvasMarks'
import { type Tool } from './Toolbar'
import { MAX_K, MIN_K } from './useViewport'
import { type Phase, type Pos, BAR_ROOM, clamp, parseKey, CLOSE_HOLD_MS } from './boardShared'

/** Actions, and what the selection bar and the keys do to the selected drawings. */
export function useBoardActions({
  setToast,
  toast,
  spaceId,
  root,
  st,
  stRef,
  edit,
  record,
  selRef,
  setSel,
  byId,
  setClosing,
  size,
  vp,
  setEditing,
  phaseRef,
  setMarkEdit,
  setToolBoth,
  setFirstKey
}: {
  setToast: Dispatch<
    SetStateAction<{ text: string; undo?: () => void; label?: string; key: number } | null>
  >
  toast: { text: string; undo?: () => void; label?: string; key: number } | null
  spaceId: number
  root: RefObject<HTMLDivElement | null>
  st: CanvasState | null
  stRef: RefObject<CanvasState | null>
  edit: (
    fn: (s: CanvasState) => CanvasState,
    o?: { flip?: boolean; stagger?: boolean; off?: Pos; undo?: string; merge?: boolean }
  ) => boolean
  record: (label: string, state: CanvasState, merge?: boolean, revert?: () => void) => void
  selRef: RefObject<Set<string>>
  setSel: (s: Set<string>) => void
  byId: Map<number, TabInfo>
  setClosing: Dispatch<SetStateAction<ReadonlySet<number>>>
  size: () => { w: number; h: number }
  vp: {
    root: React.RefObject<HTMLDivElement | null>
    grid: React.RefObject<HTMLDivElement | null>
    layer: React.RefObject<HTMLDivElement | null>
    get: () => Viewport
    set: (v: Viewport) => void
    panBy: (dx: number, dy: number) => void
    zoomAt: (factor: number, cx: number, cy: number) => void
    wheelPan: (dx: number, dy: number, smooth: boolean) => void
    wheelZoom: (dl: number, cx: number, cy: number, pinch: boolean) => void
    animateTo: (v: Viewport, ms?: number) => void
    fling: (vx: number, vy: number, tau?: number) => void
    pinchLift: () => void
    stop: () => void
    warm: () => void
  }
  setEditing: Dispatch<SetStateAction<string | null>>
  phaseRef: RefObject<Phase>
  setMarkEdit: Dispatch<SetStateAction<string | null>>
  setToolBoth: (t: Tool) => void
  setFirstKey: Dispatch<SetStateAction<string | null>>
}): {
  reveal: (b: Box) => Viewport
  closeCards: (all: number[]) => void
  typeInto: (key: string | null) => boolean
  startRename: (id: string) => void
  deleteSelected: () => void
  stepZoom: (f: number) => void
  fitAll: () => void
  fitSelection: () => void
  groupSel: (on: boolean) => void
  boardClip: BoardClip
  toastNow: (text: string, undo?: () => void, label?: string) => void
  duplicateSel: () => void
  addBlockAt: (kind: BlockKind | 'heading' | 'body', where?: { x: number; y: number }) => void
  onNoteText: (id: string, text: string | null) => void
  onWidget: (id: string, fn: (w: Widget) => Widget) => void
  onNoteColor: (ids: string[], c: number) => void
  onNoteSize: (id: string, textH: number) => void
  onRename: (id: string, name: string | null) => void
  deleteLinks: (ids: string[]) => void
  patchSel: (p: MarkPatch, label?: string) => void
  selMarkIds: () => string[]
} {
  const toastNow = useCallback(
    (text: string, undo?: () => void, label = 'Undo'): void => {
      setToast({ text, undo, label, key: Date.now() })
    },
    [setToast]
  )
  useEffect(() => {
    if (!toast) return
    const t = window.setTimeout(() => setToast(null), 6500)
    return () => window.clearTimeout(t)
  }, [toast, setToast])
  // cut, copy, duplicate, paste (keys below; pasteAt and canPaste are also for the board menu)
  const boardClip = useBoardClip({
    spaceId,
    root,
    st,
    stRef,
    edit,
    record,
    selRef,
    setSel,
    byId,
    toastNow
  })

  const closeCards = useCallback(
    (all: number[]): void => {
      if (all.length === 0) return
      const ids = all.filter((i) => !isVirtual(i))
      const gone = all.filter(isVirtual)
      if (gone.length) edit((s) => removeVirtual(s, gone), { flip: true })
      if (ids.length === 0) {
        setSel(new Set())
        return
      }
      const undoable = ids.filter((i) => {
        const t = byId.get(i)
        return t && !t.private && !t.tor
      }).length
      setClosing((cur) => new Set([...cur, ...ids]))
      window.setTimeout(
        () => setClosing((cur) => new Set([...cur].filter((id) => !ids.includes(id)))),
        CLOSE_HOLD_MS
      )
      window.api.closeTabs(ids)
      setSel(new Set())
      toastNow(
        ids.length === 1 ? 'Closed 1 tab' : `Closed ${ids.length} tabs`,
        undoable > 0 ? () => window.api.canvas.reopen(undoable) : undefined
      )
    },
    [byId, edit, setSel, toastNow, setClosing]
  )

  const deleteLinks = useCallback(
    (ids: string[]): void => {
      const s = stRef.current
      if (!s || ids.length === 0) return
      const gone = connectorsOf(s).filter((c) => ids.includes(c.id))
      if (!edit((cur) => deleteConnectors(cur, ids))) return
      setSel(
        new Set([...selRef.current].filter((k) => !(k[0] === 'k' && ids.includes(k.slice(2)))))
      )
      toastNow(gone.length === 1 ? 'Deleted connector' : `Deleted ${gone.length} connectors`, () =>
        edit((cur) => {
          const have = new Set(connectorsOf(cur).map((c) => c.id))
          const back: CanvasConnector[] = gone.filter((c) => !have.has(c.id))
          return back.length ? { ...cur, connectors: [...connectorsOf(cur), ...back] } : cur
        })
      )
    },
    [edit, setSel, toastNow, selRef, stRef]
  )

  const deleteSelected = useCallback((): void => {
    const keys = [...selRef.current]
    const links = keys.filter((k) => k[0] === 'k').map((k) => k.slice(2))
    if (links.length) deleteLinks(links)
    const s0 = stRef.current
    // a deleted section takes its cards with it (their tabs close, as a deleted card's does)
    const frames = new Set(keys.filter((k) => k[0] === 'f').map((k) => k.slice(2)))
    const cards = [
      ...new Set([
        ...keys.filter((k) => k[0] === 'c').map((k) => Number(k.slice(2))),
        ...(s0?.cards ?? []).filter((c) => c.frame !== null && frames.has(c.frame)).map((c) => c.id)
      ])
    ]
    // frames, notes and drawings go as one step (locked drawings stay)
    const marks = keys
      .filter((k) => k[0] === 'm')
      .map((k) => k.slice(2))
      .filter((id) => !marksOf(s0 ?? emptyState()).find((m) => m.id === id)?.locked)
    const n = keys.filter((k) => k[0] === 'f' || k[0] === 'n').length + marks.length
    // a deleted section's cards leave with it, in the same step: left to their tabs closing (in main, a moment later)
    // they hung loose on the board where the section had been, then popped off
    const leaving = new Set(
      (s0?.cards ?? []).filter((c) => c.frame !== null && frames.has(c.frame)).map((c) => c.id)
    )
    if (n > 0)
      edit(
        (s) => {
          let next = deleteMarks(s, marks)
          for (const k of keys) {
            if (k[0] === 'f') next = deleteFrame(next, k.slice(2))
            else if (k[0] === 'n') next = deleteNote(next, k.slice(2))
          }
          if (leaving.size) next = { ...next, cards: next.cards.filter((c) => !leaving.has(c.id)) }
          return next
        },
        { undo: n === 1 ? 'Deleted 1 item' : `Deleted ${n} items` }
      )
    if (cards.length) closeCards(cards)
    else setSel(new Set())
  }, [closeCards, deleteLinks, edit, setSel, selRef, stRef])

  const centerOn = (b: Box, k?: number): Viewport => {
    const { w, h } = size()
    const kk = k ?? vp.get().k
    return { k: kk, x: w / 2 - (b.x + b.w / 2) * kk, y: h / 2 - (b.y + b.h / 2) * kk }
  }
  const fitAll = (): void => {
    const s = stRef.current
    const { w, h } = size()
    if (s) vp.animateTo(fitView(boundsOf(contentBoxes(s)), w, h - BAR_ROOM, 80, 1))
  }
  const fitSelection = (): void => {
    const s = stRef.current
    if (!s) return
    const boxes = [...selRef.current].flatMap((k) => {
      const r = parseKey(k)
      const b = r ? endBox(s, r.kind === 'card' ? r : { kind: r.kind, id: r.id }) : null
      return b ? [b] : []
    })
    const { w, h } = size()
    if (boxes.length) vp.animateTo(fitView(boundsOf(boxes), w, h - BAR_ROOM, 120, 1.2))
  }
  /** Bring `b` into sight if it is not; returns the view the board ends at (it glides there). */
  const reveal = (b: Box): Viewport => {
    const { w, h } = size()
    const v = vp.get()
    const x = b.x * v.k + v.x
    const y = b.y * v.k + v.y
    if (x < 40 || y < 40 || x + b.w * v.k > w - 40 || y + b.h * v.k > h - 120) {
      const to = centerOn(b)
      vp.animateTo(to, 320)
      return to
    }
    return v
  }
  const stepZoom = (f: number): void => {
    const { w, h } = size()
    const v = vp.get()
    const k = clamp(v.k * f, MIN_K, MAX_K)
    const r = k / v.k
    vp.animateTo({ k, x: w / 2 - (w / 2 - v.x) * r, y: h / 2 - (h / 2 - v.y) * r }, 220)
  }

  const startRename = useCallback((id: string): void => setEditing(id), [setEditing])
  const onRename = useCallback(
    (id: string, name: string | null): void => {
      setEditing((cur) => (cur === id ? null : cur))
      if (name !== null) edit((s) => renameFrame(s, id, name), { undo: 'Renamed a section' })
    },
    [edit, setEditing]
  )
  const onNoteSize = useCallback(
    (id: string, textH: number): void =>
      void edit((s0) => {
        const n = s0.notes.find((x) => x.id === id)
        if (!n) return s0
        const h = noteHeight(textH, n.minH)
        return Math.abs(h - n.h) < 1 ? s0 : patchNote(s0, id, { h })
      }),
    [edit]
  )
  const onNoteText = useCallback(
    (id: string, text: string | null): void => {
      setEditing((cur) => (cur === id ? null : cur))
      if (text !== null)
        edit((s) => patchNote(s, id, { text: text.slice(0, 600) }), { undo: 'Edited a note' })
    },
    [edit, setEditing]
  )
  const onWidget = useCallback(
    (id: string, fn: (w: Widget) => Widget): void =>
      void edit((s) => ({
        ...s,
        notes: s.notes.map((n) => (n.id === id && n.widget ? { ...n, widget: fn(n.widget) } : n))
      })),
    [edit]
  )
  /** The notes' bar: these notes take colour `c`. */
  const onNoteColor = useCallback(
    (ids: string[], c: number): void =>
      void edit(
        (s) => ({
          ...s,
          notes: s.notes.map((n) =>
            ids.includes(n.id)
              ? { ...n, color: ((c % NOTE_COLORS) + NOTE_COLORS) % NOTE_COLORS }
              : n
          )
        }),
        { undo: ids.length === 1 ? 'Recoloured a note' : `Recoloured ${ids.length} notes` }
      ),
    [edit]
  )

  // ---- drawings: what the selection bar and the keys do to the selected marks ----
  const selMarkIds = useCallback((): string[] => {
    const s0 = stRef.current
    const ids = [...selRef.current].filter((k) => k[0] === 'm').map((k) => k.slice(2))
    return s0 ? withGroups(s0, ids) : ids
  }, [stRef, selRef])
  const groupSel = useCallback(
    (on: boolean): void => {
      const ids = selMarkIds()
      if (on) edit((s0) => groupMarks(s0, ids)?.state ?? s0, { undo: 'Grouped' })
      else edit((s0) => ungroupMarks(s0, ids), { undo: 'Ungrouped' })
    },
    [edit, selMarkIds]
  )
  const duplicateSel = useCallback((): void => {
    const s0 = stRef.current
    if (!s0) return
    const dup = duplicateMarks(s0, selMarkIds())
    if (edit(() => dup.state, { undo: 'Duplicated' })) setSel(new Set(dup.ids.map((i) => `m:${i}`)))
  }, [edit, setSel, stRef, selMarkIds])
  const patchSel = useCallback(
    (p: MarkPatch, label = 'Restyled'): void => {
      const ids = selMarkIds()
      edit((s0) => ids.reduce((n, id) => patchMark(n, id, p), s0), { undo: label })
    },
    [edit, selMarkIds]
  )
  /** A block, a heading or a body text in the middle of what is on screen, selected and (for text) being typed. */
  const addBlockAt = (
    kind: BlockKind | 'heading' | 'body',
    where?: { x: number; y: number }
  ): void => {
    const s0 = stRef.current
    if (!s0 || phaseRef.current !== 'open') return
    const v = vp.get()
    const at = where ?? {
      x: (size().w / 2 - v.x) / v.k - 150,
      y: (size().h * 0.42 - v.y) / v.k - 60
    }
    const made =
      kind === 'heading' || kind === 'body' ? addShape(s0, 'text', at, at) : addBlock(s0, kind, at)
    if (!made) return toastNow('The board has as many drawings as it can hold')
    let next = made.state
    if (kind === 'heading' || kind === 'body')
      next = patchMark(next, made.id, {
        size: TEXT_SIZES[kind],
        w: kind === 'heading' ? 360 : 280,
        h: kind === 'heading' ? 48 : 36
      })
    // into free space near the middle, never on top of what is there
    const m = marksOf(next).find((x) => x.id === made.id)!
    const spot = freeSpot({ w: m.w, h: m.h }, contentBoxes(s0), at, 24)
    next = patchMark(next, made.id, spot)
    edit(() => next, { undo: 'Added a block' })
    setSel(new Set([`m:${made.id}`]))
    if (kind !== 'table' && kind !== 'checklist') setMarkEdit(made.id)
    setToolBoth('select')
  }

  /** Start typing into the one selected shape, label or note (`key`: what was typed first). False when that is not what is selected. */
  const typeInto = (key: string | null): boolean => {
    const keys = [...selRef.current]
    const s0 = stRef.current
    if (keys.length !== 1 || !s0) return false
    const [k] = keys
    if (k[0] === 'n') {
      if (s0.notes.find((n) => n.id === k.slice(2))?.widget) return false // its own inputs take typing
      setFirstKey(key)
      setEditing(k.slice(2))
      return true
    }
    if (k[0] !== 'm') return false
    const m = marksOf(s0).find((x) => x.id === k.slice(2))
    if (!m || m.pts || m.locked || isBlock(m.kind)) return false
    setFirstKey(key)
    setMarkEdit(m.id)
    return true
  }
  return {
    reveal,
    closeCards,
    typeInto,
    startRename,
    deleteSelected,
    stepZoom,
    fitAll,
    fitSelection,
    groupSel,
    boardClip,
    toastNow,
    duplicateSel,
    addBlockAt,
    onNoteText,
    onWidget,
    onNoteColor,
    onNoteSize,
    onRename,
    deleteLinks,
    patchSel,
    selMarkIds
  }
}
