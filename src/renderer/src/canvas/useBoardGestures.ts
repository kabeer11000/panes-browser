// The board's refs reach this hook as parameters, where the React Compiler's checks cannot tell they are refs: they
// flag writes to `.current` (and what hangs off it) as render-time mutation. These checks never ran on this code
// while it was inside the Canvas component, so turning them off here keeps the lint as it was.
/* eslint-disable react-hooks/immutability */
import {
  useRef,
  type PointerEvent as ReactPointerEvent,
  type RefObject,
  type Dispatch,
  type SetStateAction
} from 'react'
import { flushSync } from 'react-dom'
import { farBridge } from './farBridge'
import {
  addFrame,
  addNote,
  CARD_MAX_H,
  CARD_MAX_W,
  CARD_MIN_H,
  CARD_MIN_W,
  cardBox,
  dropCards,
  frameAt,
  moveFrame,
  NOTE_MAX_W,
  NOTE_H,
  NOTE_MIN_H,
  NOTE_W,
  NOTE_MIN_W,
  dropMarks,
  dropNote,
  resizeCard,
  resizeNote,
  resizeFrame,
  type Box,
  type CanvasState,
  type Viewport,
  seatSplit
} from '@shared/ai/canvas'
import { arrangeSplit, splitEdge } from '@shared/ai/split'
import {
  addConnector,
  connectorsOf,
  endBox,
  endKey,
  objectAt,
  setConnectorEnd,
  type End
} from '@shared/ai/connectors'
import { keepAspect, snapAngle } from '@shared/ai/snap'
import type { TabInfo } from '@shared/types'
import { type ConnectorsHandle, type Style } from './Connectors'
import { isMirror } from '@shared/share/doc'
import {
  addShape,
  addStroke,
  duplicateMarks,
  isBlock,
  MIN_SHAPE,
  markAt,
  markBox,
  marksOf,
  patchMark,
  withGroups,
  type ShapeKind
} from '@shared/ai/canvasMarks'
import { type Tool } from './Toolbar'
import { drop, lift, moveHeld } from './lift'
import { sizeLabel } from './selectionGrips'
import { angleAbout, resizeTurned } from '@shared/ai/markResize'
import {
  atEdge,
  EDGE_PAN_REST,
  edgePanActive,
  stepEdgePan,
  type EdgePanState,
  type EdgeRect
} from '@shared/edgePan'
import {
  CHROME,
  type Phase,
  type Pos,
  type Gesture,
  DRAG_PX,
  LOD_K,
  keyOf,
  groupOf,
  centerOf,
  hit,
  type BoardLate
} from './boardShared'

/** Pointer gestures, and the board panning on its own while something is dragged to its edge. */
export function useBoardGestures({
  rootRect,
  measureRoot,
  vp,
  phaseRef,
  stRef,
  splitRef,
  root,
  toolRef,
  spaceHeld,
  selRef,
  conn,
  gesture,
  setSel,
  shapeKindRef,
  pushUndo,
  edit,
  setMarkEdit,
  setToolBoth,
  setEditing,
  draft,
  marquee,
  drawBox,
  shutBar,
  byId,
  fitCardSize,
  linkStyleRef,
  setFreshLink,
  late
}: {
  rootRect: RefObject<{ left: number; top: number; w: number; h: number }>
  measureRoot: () => void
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
  phaseRef: RefObject<Phase>
  stRef: RefObject<CanvasState | null>
  splitRef: RefObject<number[]>
  root: RefObject<HTMLDivElement | null>
  toolRef: RefObject<Tool>
  spaceHeld: RefObject<boolean>
  selRef: RefObject<Set<string>>
  conn: RefObject<ConnectorsHandle | null>
  gesture: RefObject<Gesture | null>
  setSel: (s: Set<string>) => void
  shapeKindRef: RefObject<ShapeKind>
  pushUndo: (label: string) => void
  edit: (
    fn: (s: CanvasState) => CanvasState,
    o?: { flip?: boolean; stagger?: boolean; off?: Pos; undo?: string; merge?: boolean }
  ) => boolean
  setMarkEdit: Dispatch<SetStateAction<string | null>>
  setToolBoth: (t: Tool) => void
  setEditing: Dispatch<SetStateAction<string | null>>
  draft: RefObject<SVGPathElement | null>
  marquee: RefObject<HTMLDivElement | null>
  drawBox: RefObject<HTMLDivElement | null>
  shutBar: () => void
  byId: Map<number, TabInfo>
  fitCardSize: (id: number) => void
  linkStyleRef: RefObject<Style>
  setFreshLink: Dispatch<SetStateAction<string | null>>
  late: BoardLate
}): {
  world: (cx: number, cy: number) => { x: number; y: number; sx: number; sy: number }
  onDown: (e: ReactPointerEvent<HTMLDivElement>) => void
  edgeClickAt: RefObject<number>
} {
  const world = (cx: number, cy: number): { x: number; y: number; sx: number; sy: number } => {
    if (rootRect.current.w === 0) measureRoot()
    const r = rootRect.current
    const v = vp.get()
    const sx = cx - r.left
    const sy = cy - r.top
    return { x: (sx - v.x) / v.k, y: (sy - v.y) / v.k, sx, sy }
  }

  /** The thing being resized shows its size label (selection.css .sizing) until the resize ends. */
  const sizingOn = (g: Gesture | null): void => {
    if (g && 'el' in g && g.el) g.el.classList.add('sizing')
  }

  /** When a card's edge was last clicked (it fits the card at once): the card shrinks from under the pointer, so
   * the second click of a double click lands on the board and must not count as a double click there. */
  const edgeClickAt = useRef(-Infinity)
  const onDown = (e: ReactPointerEvent<HTMLDivElement>): void => {
    if (phaseRef.current !== 'open' || e.button === 2) return
    // the board may have moved without resizing (top bar, sidebar): once per gesture, before anything moves
    measureRoot()
    const t = e.target as HTMLElement
    if (t.closest(`${CHROME},button,input,textarea,a[href]`)) return
    const s = stRef.current
    if (!s) return
    vp.stop()
    const w = world(e.clientX, e.clientY)
    // the split view's label is its handle: it lifts the split view's cards
    const cardEl =
      t.closest<HTMLElement>('[data-cid]') ??
      (t.closest('[data-splithead]') && splitRef.current.length
        ? root.current!.querySelector<HTMLElement>(`[data-cid="${splitRef.current[0]}"]`)
        : null)
    const headEl = t.closest<HTMLElement>('[data-fhead]')
    const noteEl = t.closest<HTMLElement>('[data-nid]')
    // zoomed out, the cards are drawn by the board's GPU layer, not elements: the one under the pointer is found in the
    // layer's own index, so a click picks the card (it picked the whole section, and a drag moved the section)
    const farCard =
      !cardEl && !headEl && !noteEl && toolRef.current === 'select'
        ? (farBridge.cardAt?.(e.clientX, e.clientY) ?? null)
        : null
    const handleEl = (t as Element).closest?.('[data-handle]') as SVGElement | null
    const kendEl = (t as Element).closest?.('[data-kend]') as SVGElement | null
    const linkEl = (t as Element).closest?.('[data-kid]') as HTMLElement | SVGElement | null
    const pan = e.button === 1 || toolRef.current === 'hand' || spaceHeld.current
    const base = e.shiftKey ? new Set(selRef.current) : new Set<string>()
    // a section moves by its fill as well as its title (Shift-drag inside one draws a selection box instead)
    const bodyFrame =
      !e.shiftKey &&
      !e.altKey &&
      toolRef.current === 'select' &&
      !cardEl &&
      farCard === null &&
      !noteEl &&
      !headEl
        ? frameAt(s, w.x, w.y)
        : null
    const connect = (
      fixed: End,
      which: 'from' | 'to',
      existing: string | null,
      line = false
    ): void => {
      e.preventDefault()
      conn.current?.hover(null)
      const gg: Gesture = {
        kind: 'connect',
        fixed,
        which,
        existing,
        sx: e.clientX,
        sy: e.clientY,
        moved: false,
        end: null,
        line
      }
      gesture.current = gg
      root.current!.setPointerCapture(e.pointerId)
      const move = (ev: PointerEvent): void => onGestureMove(ev)
      const end = (ev: PointerEvent): void => {
        window.removeEventListener('pointermove', move)
        window.removeEventListener('pointerup', end)
        window.removeEventListener('pointercancel', end)
        onGestureEnd(ev)
      }
      window.addEventListener('pointermove', move)
      window.addEventListener('pointerup', end)
      window.addEventListener('pointercancel', end)
    }
    const crzEl = t.closest<HTMLElement>('[data-crz]')
    if (!pan && crzEl) {
      const cid = Number(crzEl.dataset.crzc)
      const c = s.cards.find((x) => x.id === cid)
      if (c) {
        e.preventDefault()
        e.stopPropagation()
        const box = cardBox(c)
        gesture.current = {
          kind: 'cresize',
          id: c.id,
          dir: crzEl.dataset.crz ?? 'se',
          start: box,
          sx: e.clientX,
          sy: e.clientY,
          el: root.current!.querySelector<HTMLElement>(`[data-cid="${c.id}"]`),
          box
        }
        root.current!.setPointerCapture(e.pointerId)
        root.current!.classList.add('resizing')
        sizingOn(gesture.current)
        const move = (ev: PointerEvent): void => onGestureMove(ev)
        const end = (ev: PointerEvent): void => {
          window.removeEventListener('pointermove', move)
          window.removeEventListener('pointerup', end)
          window.removeEventListener('pointercancel', end)
          onGestureEnd(ev)
        }
        window.addEventListener('pointermove', move)
        window.addEventListener('pointerup', end)
        window.addEventListener('pointercancel', end)
        return
      }
    }
    const nrzEl = t.closest<HTMLElement>('[data-nrz]')
    if (!pan && nrzEl) {
      const n = s.notes.find((x) => x.id === nrzEl.dataset.nrzn)
      if (n) {
        e.preventDefault()
        e.stopPropagation()
        gesture.current = {
          kind: 'nresize',
          id: n.id,
          dir: nrzEl.dataset.nrz ?? 'se',
          start: { x: n.x, y: n.y, w: n.w, h: n.h },
          sx: e.clientX,
          sy: e.clientY,
          el: root.current!.querySelector<HTMLElement>(`[data-nid="${n.id}"]`),
          w: n.w,
          h: null
        }
        root.current!.setPointerCapture(e.pointerId)
        root.current!.classList.add('resizing')
        sizingOn(gesture.current)
        const move = (ev: PointerEvent): void => onGestureMove(ev)
        const end = (ev: PointerEvent): void => {
          window.removeEventListener('pointermove', move)
          window.removeEventListener('pointerup', end)
          window.removeEventListener('pointercancel', end)
          onGestureEnd(ev)
        }
        window.addEventListener('pointermove', move)
        window.addEventListener('pointerup', end)
        window.addEventListener('pointercancel', end)
        return
      }
    }
    const rzEl = t.closest<HTMLElement>('[data-rz]')
    if (!pan && rzEl) {
      const f = s.frames.find((x) => x.id === rzEl.dataset.rzf)
      if (f) {
        e.preventDefault()
        const box = { x: f.x, y: f.y, w: f.w, h: f.h }
        gesture.current = {
          kind: 'resize',
          id: f.id,
          dir: rzEl.dataset.rz ?? 'se',
          start: box,
          sx: e.clientX,
          sy: e.clientY,
          el: root.current!.querySelector<HTMLElement>(`[data-fid="${f.id}"]`),
          box
        }
        root.current!.setPointerCapture(e.pointerId)
        root.current!.classList.add('resizing')
        sizingOn(gesture.current)
        const move = (ev: PointerEvent): void => onGestureMove(ev)
        const end = (ev: PointerEvent): void => {
          window.removeEventListener('pointermove', move)
          window.removeEventListener('pointerup', end)
          window.removeEventListener('pointercancel', end)
          onGestureEnd(ev)
        }
        window.addEventListener('pointermove', move)
        window.addEventListener('pointerup', end)
        window.addEventListener('pointercancel', end)
        return
      }
    }
    if (!pan && handleEl) {
      const d = handleEl.dataset
      const from: End | null =
        d.hkind === 'card'
          ? { kind: 'card', id: Number(d.hid) }
          : d.hkind === 'note' || d.hkind === 'frame' || d.hkind === 'mark'
            ? { kind: d.hkind, id: d.hid ?? '' }
            : null
      if (from) return connect(from, 'to', null)
    }
    if (!pan && kendEl) {
      const id = kendEl.dataset.kid ?? ''
      const c = connectorsOf(s).find((x) => x.id === id)
      const which = kendEl.dataset.kend === 'from' ? 'from' : 'to'
      if (c) return connect(which === 'from' ? c.to : c.from, which, id)
    }
    if (!pan && (toolRef.current === 'connector' || toolRef.current === 'line')) {
      return connect(
        objectAt(s, w) ?? { kind: 'point', x: w.x, y: w.y },
        'to',
        null,
        toolRef.current === 'line'
      )
    }
    if (!pan && linkEl && !cardEl && !noteEl && !headEl) {
      const key = `k:${linkEl.dataset.kid}`
      if (e.shiftKey) {
        const next = new Set(selRef.current)
        if (!next.delete(key)) next.add(key)
        setSel(next)
      } else setSel(new Set([key]))
      return
    }
    // ---- drawing tools and drawn marks ----
    const beginG = (gg: Gesture): void => {
      gesture.current = gg
      root.current!.setPointerCapture(e.pointerId)
      const move = (ev: PointerEvent): void => onGestureMove(ev)
      const end = (ev: PointerEvent): void => {
        window.removeEventListener('pointermove', move)
        window.removeEventListener('pointerup', end)
        window.removeEventListener('pointercancel', end)
        onGestureEnd(ev)
      }
      window.addEventListener('pointermove', move)
      window.addEventListener('pointerup', end)
      window.addEventListener('pointercancel', end)
    }
    const tl = toolRef.current
    const grip = t.closest<SVGElement>('[data-mh]')
    if (!pan && grip) {
      const m = marksOf(s).find((x) => x.id === grip.dataset.mid)
      if (m && !m.locked) {
        beginG({
          kind: 'markop',
          op: grip.dataset.mh === 'rotate' ? 'rotate' : 'resize',
          dir: grip.dataset.dir ?? 'se',
          id: m.id,
          sx: e.clientX,
          sy: e.clientY,
          start: m,
          moved: false
        })
        return
      }
    }
    if (!pan && (tl === 'pen' || tl === 'marker')) {
      beginG({ kind: 'stroke', pen: tl, pts: [w.x, w.y] })
      return
    }
    if (!pan && tl === 'shape') {
      beginG({ kind: 'shape', shape: shapeKindRef.current, x0: w.x, y0: w.y })
      return
    }
    if (!pan && tl === 'text') {
      e.preventDefault()
      const made = addShape(s, 'text', { x: w.x, y: w.y }, { x: w.x, y: w.y })
      if (made) {
        pushUndo('Added text')
        edit(() => made.state)
        setSel(new Set([`m:${made.id}`]))
        setMarkEdit(made.id)
      }
      setToolBoth('select')
      return
    }
    // drawings are above cards and notes: one under the pointer is picked first, with its group
    if (!pan && tl === 'select' && !headEl && !linkEl) {
      const mk = markAt(s, w.x, w.y, 6 / vp.get().k)
      if (mk) {
        e.preventDefault()
        const mine = withGroups(s, [mk.id]).map((id) => `m:${id}`)
        const had = selRef.current.has(`m:${mk.id}`)
        let next: Set<string>
        if (e.shiftKey) {
          next = new Set(selRef.current)
          for (const k of mine)
            if (had) next.delete(k)
            else next.add(k)
        } else next = had ? new Set(selRef.current) : new Set(mine)
        setSel(next)
        if (mk.locked || (e.shiftKey && had)) return
        const ids = [...next].filter((k) => k[0] === 'm').map((k) => k.slice(2))
        const movable = ids.filter((id) => !marksOf(s).find((m) => m.id === id)?.locked)
        // drawings in a selection with cards or notes: the whole selection moves together, as from a card
        const selCards = [...next].filter((k) => k[0] === 'c').map((k) => Number(k.slice(2)))
        const selNotes = [...next].filter((k) => k[0] === 'n').map((k) => k.slice(2))
        if (!e.altKey && (selCards.length || selNotes.length)) {
          beginG({
            kind: 'item',
            what: selCards.length ? 'card' : 'note',
            id: selCards.length ? String(selCards[0]) : selNotes[0],
            cards: selCards,
            notes: selCards.length ? selNotes : selNotes.slice(1),
            marks: withGroups(s, movable),
            sx: e.clientX,
            sy: e.clientY,
            shift: false,
            moved: false,
            items: [],
            target: null,
            ldx: 0,
            ldy: 0
          })
          return
        }
        beginG({
          kind: 'marks',
          ids: movable,
          sx: e.clientX,
          sy: e.clientY,
          moved: false,
          copy: e.altKey,
          els: [],
          ldx: 0,
          ldy: 0,
          target: null
        })
        return
      }
    }
    // Zoomed out (an overview: cards a few pixels across), a drag from a card or a section's fill draws a selection
    // box, as from the empty board: there is barely any empty board there, so many cards could not be selected at
    // once, and a slip moved a card or a whole section. A plain click still picks that card or section; a selected
    // card still drags the selection, and a section still moves by its title.
    const overviewKey =
      !pan && toolRef.current === 'select' && !e.altKey && vp.get().k < LOD_K
        ? farCard !== null
          ? `c:${farCard}`
          : bodyFrame
            ? `f:${bodyFrame.id}`
            : null
        : null
    let g: Gesture
    if (overviewKey && !(overviewKey[0] === 'c' && selRef.current.has(overviewKey))) {
      g = {
        kind: 'marquee',
        x0: w.sx,
        y0: w.sy,
        base,
        click: { key: overviewKey, sx: e.clientX, sy: e.clientY }
      }
      if (!e.shiftKey) setSel(new Set())
    } else if (pan) {
      g = {
        kind: 'pan',
        samples: [{ t: e.timeStamp, x: e.clientX, y: e.clientY }],
        lx: e.clientX,
        ly: e.clientY
      }
      root.current!.classList.add('grabbing')
      root.current!.setPointerCapture(e.pointerId)
    } else if (cardEl || farCard !== null || headEl || noteEl || bodyFrame) {
      const what =
        cardEl || farCard !== null ? 'card' : headEl || (!noteEl && bodyFrame) ? 'frame' : 'note'
      const id =
        cardEl?.dataset.cid ??
        (farCard !== null ? String(farCard) : undefined) ??
        headEl?.dataset.fhead ??
        noteEl?.dataset.nid ??
        bodyFrame?.id ??
        ''
      const key = `${what[0]}:${id}`
      const inSplit = what === 'card' && splitRef.current.includes(Number(id))
      // a thing in a selection of several takes all of it along: cards, notes, drawings, moved as one
      const bulk =
        selRef.current.has(key) && selRef.current.size > 1 && !inSplit && what !== 'frame'
      const picked = (p: string): string[] =>
        [...selRef.current].filter((k) => k[0] === p).map((k) => k.slice(2))
      // someone else's tab is where they put it: a drag never moves it here (it would only snap back)
      const group = (
        bulk
          ? picked('c').map(Number)
          : inSplit
            ? [...splitRef.current]
            : what === 'card'
              ? [Number(id)]
              : []
      ).filter((c) => !isMirror(c))
      g = {
        kind: 'item',
        what,
        id,
        cards: group,
        notes: bulk ? picked('n').filter((n) => what !== 'note' || n !== id) : [],
        marks: bulk ? withGroups(s, picked('m')) : [],
        sx: e.clientX,
        sy: e.clientY,
        shift: e.shiftKey,
        moved: false,
        items: [],
        target: null,
        ldx: 0,
        ldy: 0
      }
    } else if (toolRef.current === 'frame' || e.altKey) {
      g = { kind: 'draw', wx: w.x, wy: w.y }
      root.current!.setPointerCapture(e.pointerId)
    } else if (toolRef.current === 'note') {
      e.preventDefault() // the click must not move focus off the note about to be written
      const r = addNote(
        stRef.current!,
        { x: w.x - NOTE_W / 2, y: w.y - NOTE_H / 2 },
        stRef.current!.notes.length
      )
      edit(() => r.state, { undo: 'Added a note' })
      setSel(new Set([`n:${r.id}`]))
      setEditing(r.id)
      setToolBoth('select')
      return
    } else {
      g = { kind: 'marquee', x0: w.sx, y0: w.sy, base }
      if (!e.shiftKey) setSel(new Set())
    }
    gesture.current = g
    const move = (ev: PointerEvent): void => onGestureMove(ev)
    const end = (ev: PointerEvent): void => {
      window.removeEventListener('pointermove', move)
      window.removeEventListener('pointerup', end)
      window.removeEventListener('pointercancel', end)
      onGestureEnd(ev)
    }
    window.addEventListener('pointermove', move)
    window.addEventListener('pointerup', end)
    window.addEventListener('pointercancel', end)
  }

  // ---- the board pans on its own while something is dragged to its edge (shared/edgePan), as Figma's does ----
  const edgePan = useRef<{
    s: EdgePanState
    /** The last pointer move of the drag: replayed after each pan, so what is held stays under the pointer. */
    last: PointerEvent | null
    /** Where the drag began: it pans only once the pointer has moved, not for a press near the edge. */
    x0: number
    y0: number
    armed: boolean
    raf: number
    t: number
  }>({ s: EDGE_PAN_REST, last: null, x0: 0, y0: 0, armed: false, raf: 0, t: 0 })
  const edgePanStop = (): void => {
    const ep = edgePan.current
    cancelAnimationFrame(ep.raf)
    edgePan.current = { s: EDGE_PAN_REST, last: null, x0: 0, y0: 0, armed: false, raf: 0, t: 0 }
  }
  /** Each drag keeps where it began in screen px: moved with the board, so the drag goes on from where it is now. */
  const shiftAnchors = (g: Gesture, dx: number, dy: number): void => {
    if ('sx' in g) {
      g.sx += dx
      g.sy += dy
    }
    if (g.kind === 'marquee') {
      g.x0 += dx
      g.y0 += dy
    }
  }
  const edgePanTick = (t: number): void => {
    const ep = edgePan.current
    ep.raf = 0
    const g = gesture.current
    const p = ep.last
    if (!g || !p) return edgePanStop()
    // a frame can be stamped a hair before the move that started the loop; a stall counts as a short frame
    const dt = Math.min(50, Math.max(0, t - ep.t))
    ep.t = t
    ep.s = stepEdgePan(ep.s, p.clientX, p.clientY, boardEdges(), dt)
    if (ep.s.vx !== 0 || ep.s.vy !== 0) {
      const before = vp.get()
      // the pointer at the right edge: the board moves left, to show what is to the right
      vp.panBy((-ep.s.vx * dt) / 1000, (-ep.s.vy * dt) / 1000)
      const after = vp.get()
      const mx = after.x - before.x
      const my = after.y - before.y
      if (mx !== 0 || my !== 0) {
        shiftAnchors(g, mx, my)
        onGestureMove(
          new PointerEvent('pointermove', {
            clientX: p.clientX,
            clientY: p.clientY,
            pointerId: p.pointerId,
            buttons: p.buttons,
            shiftKey: p.shiftKey,
            altKey: p.altKey,
            ctrlKey: p.ctrlKey,
            metaKey: p.metaKey
          }),
          true
        )
      }
    }
    if (edgePanActive(ep.s)) ep.raf = requestAnimationFrame(edgePanTick)
  }
  const boardEdges = (): EdgeRect => {
    const r = rootRect.current
    return { left: r.left, top: r.top, right: r.left + r.w, bottom: r.top + r.h }
  }
  /** Every move of a drag: kept for the frame loop, which starts once the pointer reaches an edge. */
  const edgePanFollow = (g: Gesture, e: PointerEvent): void => {
    // not the board's own pan, nor a turn (its angle is taken on screen), nor a drag still within its slop
    if (g.kind === 'pan' || (g.kind === 'markop' && g.op === 'rotate')) return
    if ('moved' in g && !g.moved) return
    const ep = edgePan.current
    if (!ep.last) {
      ep.x0 = e.clientX
      ep.y0 = e.clientY
    }
    ep.last = e
    // a drag that has a slop is past it already; a box or a line drawn waits for the same distance
    if (!ep.armed && ('moved' in g || Math.hypot(e.clientX - ep.x0, e.clientY - ep.y0) >= DRAG_PX))
      ep.armed = true
    if (!ep.armed || ep.raf || !atEdge(e.clientX, e.clientY, boardEdges())) return
    ep.t = e.timeStamp // the same clock as the frame times
    ep.raf = requestAnimationFrame(edgePanTick)
  }

  const onGestureMove = (e: PointerEvent, replay = false): void => {
    const g = gesture.current
    const s = stRef.current
    if (!g || !s) return
    if (!replay) edgePanFollow(g, e)
    const v = vp.get()
    if (g.kind === 'stroke') {
      const w = world(e.clientX, e.clientY)
      const last = g.pts.length
      if (Math.hypot(w.x - g.pts[last - 2], w.y - g.pts[last - 1]) >= 1.5 / v.k)
        g.pts.push(w.x, w.y)
      if (draft.current) {
        let d = `M${g.pts[0]} ${g.pts[1]}`
        for (let i = 2; i < g.pts.length; i += 2) d += `L${g.pts[i]} ${g.pts[i + 1]}`
        draft.current.setAttribute('d', d)
        draft.current.style.strokeWidth = g.pen === 'marker' ? '14' : '3'
      }
    } else if (g.kind === 'shape') {
      const w = world(e.clientX, e.clientY)
      if (draft.current) {
        draft.current.style.strokeWidth = '2'
        draft.current.setAttribute('d', `M${g.x0} ${g.y0}H${w.x}V${w.y}H${g.x0}Z`)
      }
    } else if (g.kind === 'marks') {
      if (!g.moved && Math.hypot(e.clientX - g.sx, e.clientY - g.sy) < DRAG_PX) return
      if (!g.moved) {
        g.moved = true
        const want = new Set(g.ids)
        g.els = [
          ...root.current!.querySelectorAll<SVGElement>('.cv-marks [data-mid]:not([data-mh])')
        ].filter((el) => want.has(el.dataset.mid ?? ''))
        root.current!.classList.add('dragging')
        // drawings lift and lean like everything else, together about their middle
        const items = g.els.map((el) => ({ key: `m${el.dataset.mid}`, el }))
        lift(items, groupOf(s, items))
      }
      let dx = (e.clientX - g.sx) / v.k
      let dy = (e.clientY - g.sy) / v.k
      // Shift: line up with what is around (edges and middles), else with the grid
      const sn = e.shiftKey ? late.snapMarks(s, g.ids, dx, dy, v.k) : null
      if (sn) {
        dx += sn.dx
        dy += sn.dy
      }
      late.drawGuides(sn)
      g.ldx = dx
      g.ldy = dy
      moveHeld(e.timeStamp, e.clientX, e.clientY, dx, dy, v.k)
      farBridge.dragMove?.(dx, dy)
      // the section they would join lights up (not the one they are already in, nor Private)
      const w = world(e.clientX, e.clientY)
      const f = frameAt(s, w.x, w.y)
      const home = (s.marks ?? []).every((m) => !g.ids.includes(m.id) || m.frame === f?.id)
      showDrop(g, f && f.kind !== 'private' && !home ? f.id : null)
    } else if (g.kind === 'markop') {
      if (!g.moved && Math.hypot(e.clientX - g.sx, e.clientY - g.sy) < DRAG_PX) return
      if (!g.moved) {
        g.moved = true
        pushUndo('Changed a drawing')
        // the size label shows while it is resized (selection.css)
        if (g.op === 'resize') root.current!.classList.add('resizing')
      }
      const dx = (e.clientX - g.sx) / v.k
      const dy = (e.clientY - g.sy) / v.k
      const m = g.start
      if (g.op === 'resize') {
        // text and blocks only take a new width (their sides); a shape any side or corner, Shift keeping its shape
        const widthOnly = isBlock(m.kind) || m.kind === 'text'
        const b = resizeTurned(m, widthOnly ? g.dir.replace(/[ns]/g, '') || 'e' : g.dir, dx, dy, {
          min: MIN_SHAPE,
          aspect: e.shiftKey && !widthOnly
        })
        // a text label resized by hand wraps at its new width from then on
        edit((st) =>
          patchMark(
            st,
            g.id,
            m.kind === 'text'
              ? { x: b.x, y: b.y, w: b.w, wrap: true }
              : widthOnly
                ? { x: b.x, y: b.y, w: b.w }
                : b
          )
        )
      } else {
        // turned by as much as the pointer went round its middle since the press (from a corner's rotate zone)
        const r = rootRect.current
        const cx = (m.x + m.w / 2) * v.k + v.x + r.left
        const cy = (m.y + m.h / 2) * v.k + v.y + r.top
        let deg =
          (m.rot ?? 0) + angleAbout(cx, cy, e.clientX, e.clientY) - angleAbout(cx, cy, g.sx, g.sy)
        if (e.shiftKey) deg = Math.round(deg / 15) * 15
        edit((st) => patchMark(st, g.id, { rot: deg }))
      }
    } else if (g.kind === 'pan') {
      vp.panBy(e.clientX - g.lx, e.clientY - g.ly)
      g.lx = e.clientX
      g.ly = e.clientY
      const now = e.timeStamp
      g.samples.push({ t: now, x: e.clientX, y: e.clientY })
      while (g.samples.length > 2 && now - g.samples[0].t > 90) g.samples.shift()
    } else if (g.kind === 'marquee') {
      // the pointer is held by the board once a box is drawn, not at the press: capturing it made the browser bring
      // the whole board's style and layout up to date in the press (~25 ms on a 500-card board), for every click
      if (!g.captured) {
        g.captured = true
        root.current?.setPointerCapture(e.pointerId)
      }
      const w = world(e.clientX, e.clientY)
      const x = Math.min(g.x0, w.sx)
      const y = Math.min(g.y0, w.sy)
      const el = marquee.current
      if (el) {
        el.style.display = 'block'
        el.style.transform = `translate(${x}px, ${y}px)`
        el.style.width = `${Math.abs(w.sx - g.x0)}px`
        el.style.height = `${Math.abs(w.sy - g.y0)}px`
      }
      const box: Box = {
        x: (x - v.x) / v.k,
        y: (y - v.y) / v.k,
        w: Math.abs(w.sx - g.x0) / v.k,
        h: Math.abs(w.sy - g.y0) / v.k
      }
      const next = new Set(g.base)
      for (const c of s.cards) if (hit(box, cardBox(c))) next.add(`c:${c.id}`)
      for (const n of s.notes) if (hit(box, n)) next.add(`n:${n.id}`)
      for (const m of marksOf(s)) if (hit(box, markBox(m))) next.add(`m:${m.id}`)
      const cur = selRef.current
      if (next.size !== cur.size || [...next].some((k) => !cur.has(k))) setSel(next)
    } else if (g.kind === 'connect') {
      if (!g.moved && Math.hypot(e.clientX - g.sx, e.clientY - g.sy) < DRAG_PX) return
      g.moved = true
      const w = world(e.clientX, e.clientY)
      const target = objectAt(s, w, { skip: endKey(g.fixed) })
      let p = { x: w.x, y: w.y }
      if (!target && e.shiftKey) {
        const fb = g.fixed.kind === 'point' ? null : endBox(s, g.fixed)
        const from = g.fixed.kind === 'point' ? g.fixed : fb ? centerOf(fb) : p
        p = snapAngle(from, p)
      }
      g.end = target ?? { kind: 'point', x: p.x, y: p.y }
      conn.current?.draft({
        from: g.which === 'to' ? g.fixed : g.end,
        to: g.which === 'to' ? g.end : g.fixed,
        target,
        hide: g.existing
      })
    } else if (g.kind === 'cresize') {
      const dx = (e.clientX - g.sx) / v.k
      const dy = (e.clientY - g.sy) / v.k
      const b = g.start
      let x0 = b.x
      let y0 = b.y
      let x1 = b.x + b.w
      let y1 = b.y + b.h
      if (g.dir.includes('w')) x0 = Math.max(x1 - CARD_MAX_W, Math.min(x1 - CARD_MIN_W, x0 + dx))
      if (g.dir.includes('e')) x1 = Math.min(x0 + CARD_MAX_W, Math.max(x0 + CARD_MIN_W, x1 + dx))
      if (g.dir.includes('n')) y0 = Math.max(y1 - CARD_MAX_H, Math.min(y1 - CARD_MIN_H, y0 + dy))
      if (g.dir.includes('s')) y1 = Math.min(y0 + CARD_MAX_H, Math.max(y0 + CARD_MIN_H, y1 + dy))
      let box: Box = { x: x0, y: y0, w: x1 - x0, h: y1 - y0 }
      if (e.shiftKey && g.dir.length === 2) {
        const anchor = {
          x: g.dir.includes('w') ? b.x + b.w : b.x,
          y: g.dir.includes('n') ? b.y + b.h : b.y
        }
        box = keepAspect(b, box, anchor)
      }
      g.box = box
      if (g.el) {
        g.el.style.transform = `translate3d(${box.x}px, ${box.y}px, 0)`
        g.el.style.width = `${box.w}px`
        g.el.style.height = `${box.h}px`
      }
      sizeLabel(g.el, box.w, box.h)
    } else if (g.kind === 'nresize') {
      const dx = (e.clientX - g.sx) / v.k
      const dy = (e.clientY - g.sy) / v.k
      const b = g.start
      const sign = (side: string, other: string): number =>
        g.dir.includes(side) ? 1 : g.dir.includes(other) ? -1 : 0
      const sx = sign('e', 'w')
      const sy = sign('s', 'n')
      if (sx) g.w = Math.min(NOTE_MAX_W, Math.max(NOTE_MIN_W, b.w + sx * dx))
      if (sy) g.h = Math.max(NOTE_MIN_H, b.h + sy * dy)
      if (e.shiftKey && sx && sy) g.h = (g.w * b.h) / b.w
      if (g.el) {
        g.el.style.width = `${g.w}px`
        if (g.h !== null) g.el.style.height = `${g.h}px`
        // a west or north side moves the note's corner: the opposite side stays put
        if (sx < 0 || sy < 0) {
          const x = sx < 0 ? b.x + b.w - g.w : b.x
          const y = sy < 0 ? b.y + b.h - (g.h ?? b.h) : b.y
          g.el.style.transform = `translate(${x}px, ${y}px)`
        }
      }
      sizeLabel(g.el, g.w, g.h ?? b.h)
    } else if (g.kind === 'resize') {
      const dx = (e.clientX - g.sx) / v.k
      const dy = (e.clientY - g.sy) / v.k
      const b = g.start
      let x0 = b.x
      let y0 = b.y
      let x1 = b.x + b.w
      let y1 = b.y + b.h
      if (g.dir.includes('w')) x0 = Math.min(x1 - 200, x0 + dx)
      if (g.dir.includes('e')) x1 = Math.max(x0 + 200, x1 + dx)
      if (g.dir.includes('n')) y0 = Math.min(y1 - 120, y0 + dy)
      if (g.dir.includes('s')) y1 = Math.max(y0 + 120, y1 + dy)
      let box: Box = { x: x0, y: y0, w: x1 - x0, h: y1 - y0 }
      if (e.shiftKey && g.dir.length === 2) {
        const anchor = {
          x: g.dir.includes('w') ? b.x + b.w : b.x,
          y: g.dir.includes('n') ? b.y + b.h : b.y
        }
        box = keepAspect(b, box, anchor)
      }
      g.box = box
      if (g.el) {
        g.el.style.transform = `translate3d(${box.x}px, ${box.y}px, 0)`
        g.el.style.width = `${box.w}px`
        g.el.style.height = `${box.h}px`
      }
      sizeLabel(g.el, box.w, box.h)
    } else if (g.kind === 'draw') {
      const w = world(e.clientX, e.clientY)
      const el = drawBox.current
      if (el) {
        const x0 = g.wx * v.k + v.x
        const y0 = g.wy * v.k + v.y
        el.style.display = 'block'
        el.style.transform = `translate(${Math.min(x0, w.sx)}px, ${Math.min(y0, w.sy)}px)`
        el.style.width = `${Math.abs(w.sx - x0)}px`
        el.style.height = `${Math.abs(w.sy - y0)}px`
      }
    } else {
      if (!g.moved && Math.hypot(e.clientX - g.sx, e.clientY - g.sy) < DRAG_PX) return
      if (!g.moved) {
        g.moved = true
        root.current!.setPointerCapture(e.pointerId)
        const key = `${g.what[0]}:${g.id}`
        const asGroup =
          g.what === 'card' &&
          g.cards.length > 1 &&
          g.cards.every((c) => splitRef.current.includes(c))
        if (asGroup) setSel(new Set(g.cards.map((c) => `c:${c}`)))
        else if (g.what === 'card' && !selRef.current.has(key)) {
          setSel(new Set([key]))
          g.cards = isMirror(Number(g.id)) ? [] : [Number(g.id)]
        } else if (g.what !== 'card' && !selRef.current.has(key)) setSel(new Set([key]))
        // cards the GPU layer draws have no element to move: the layer carries them with the pointer (useFarView);
        // without it, they become elements first
        const carried =
          g.what === 'frame'
            ? s.cards.filter((c) => c.frame === g.id).map((c) => c.id)
            : g.what === 'card' || g.what === 'note'
              ? g.cards.map(Number)
              : []
        if (farBridge.dragStart) farBridge.dragStart(carried.map((id) => `c${id}`))
        else farBridge.mountNow?.(carried)
        const want: string[] = []
        if (g.what === 'card') for (const id of g.cards) want.push(`[data-cid="${id}"]`)
        if (asGroup) want.push('[data-splitbox]')
        else if (g.what === 'frame') {
          want.push(`[data-fid="${g.id}"]`)
          for (const c of s.cards) if (c.frame === g.id) want.push(`[data-cid="${c.id}"]`)
          for (const n of s.notes) if (n.frame === g.id) want.push(`[data-nid="${n.id}"]`)
          for (const m of s.marks ?? [])
            if (m.frame === g.id) want.push(`.cv-marks [data-mid="${m.id}"]:not([data-mh])`)
        } else want.push(`[data-nid="${g.id}"]`)
        if (g.what === 'note') for (const id of g.cards) want.push(`[data-cid="${id}"]`)
        for (const n of g.notes ?? []) want.push(`[data-nid="${n}"]`)
        for (const m of g.marks ?? []) want.push(`.cv-marks [data-mid="${m}"]:not([data-mh])`)
        // a split view whose cards all move (a section dragged, or a selection taking them) goes with them
        const moving = new Set(
          g.what === 'frame' ? s.cards.filter((c) => c.frame === g.id).map((c) => c.id) : g.cards
        )
        if (
          !asGroup &&
          splitRef.current.length >= 2 &&
          splitRef.current.every((id) => moving.has(id))
        )
          want.push('[data-splitbox]')
        g.items = [...root.current!.querySelectorAll<HTMLElement>(want.join(','))].map((el) => ({
          key:
            keyOf(el) ??
            (el.dataset.splitbox !== undefined
              ? 'split'
              : el.dataset.mid !== undefined
                ? `m${el.dataset.mid}`
                : `n${el.dataset.nid}`),
          el
        }))
        // picked up: cards and notes on their own lean with the hand and lift; a section, a split view or a big
        // selection moves flat, as one
        lift(g.items, groupOf(s, g.items))
        root.current!.classList.add('dragging')
        shutBar()
      }
      let dx = (e.clientX - g.sx) / v.k
      let dy = (e.clientY - g.sy) / v.k
      // Shift: line up with what is around (edges and middles), else with the grid
      const sn = e.shiftKey ? late.snapMove(s, g, dx, dy, v.k) : null
      if (sn) {
        dx += sn.dx
        dy += sn.dy
      }
      late.drawGuides(sn)
      g.ldx = dx
      g.ldy = dy
      // the held things go exactly with the pointer; their connectors follow on the same frame (lift.ts)
      moveHeld(e.timeStamp, e.clientX, e.clientY, dx, dy, v.k)
      farBridge.dragMove?.(dx, dy)
      if (
        g.what === 'card' &&
        g.cards.length === 1 &&
        !g.notes?.length &&
        !g.marks?.length &&
        !splitRef.current.includes(g.cards[0])
      ) {
        // dropped on another page: the two join in split view, on that half of it
        const w0 = world(e.clientX, e.clientY)
        const over = objectAt(s, w0, { skip: `c${g.cards[0]}` })
        const oc = over?.kind === 'card' ? s.cards.find((c) => c.id === over.id) : undefined
        const edge =
          oc && !oc.private && late.canTab(g.cards[0]) && late.canTab(oc.id)
            ? splitEdge(oc, w0)
            : null
        const next = oc && edge ? { id: oc.id, edge } : null
        if (next?.id !== g.splitTo?.id || next?.edge !== g.splitTo?.edge) {
          root.current
            ?.querySelectorAll('.split-into')
            .forEach((n) => n.classList.remove('split-into'))
          if (next)
            root.current?.querySelector(`[data-cid="${next.id}"]`)?.classList.add('split-into')
          g.splitTo = next
        }
      }
      if (g.what === 'card' && !g.splitTo) {
        const w = world(e.clientX, e.clientY)
        const f = frameAt(s, w.x, w.y)
        const priv = byId.get(g.cards[0])?.private || byId.get(g.cards[0])?.tor
        // lit only when letting go here would move them in: not for the section they are already in
        const home = f && g.cards.every((id) => s.cards.find((c) => c.id === id)?.frame === f.id)
        showDrop(g, f && !home && (f.kind === 'private') === !!priv ? f.id : null)
      }
    }
  }

  /** Light the section a held thing would join, one at a time (null: none). */
  const showDrop = (g: { target: string | null }, id: string | null): void => {
    if (id === g.target) return
    if (g.target) root.current?.querySelector(`[data-fid="${g.target}"]`)?.classList.remove('drop')
    if (id) root.current?.querySelector(`[data-fid="${id}"]`)?.classList.add('drop')
    g.target = id
  }

  const onGestureEnd = (e: PointerEvent): void => {
    edgePanStop() // let go: the board stops where it is (nothing carries on under a drop)
    const g = gesture.current
    gesture.current = null
    const el = root.current
    if (!g || !el) return
    el.classList.remove('grabbing', 'dragging')
    if (g.kind === 'stroke') {
      draft.current?.setAttribute('d', '')
      const made = addStroke(stRef.current!, g.pen, g.pts, g.pen === 'marker' ? 4 : 0)
      if (made) {
        pushUndo(g.pen === 'marker' ? 'Highlighted' : 'Drew a line')
        edit(() => made.state)
      }
    } else if (g.kind === 'shape') {
      draft.current?.setAttribute('d', '')
      const w = world(e.clientX, e.clientY)
      const made = addShape(
        stRef.current!,
        g.shape,
        { x: g.x0, y: g.y0 },
        { x: w.x, y: w.y },
        { square: e.shiftKey }
      )
      if (made) {
        pushUndo('Drew a shape')
        edit(() => made.state)
        setSel(new Set([`m:${made.id}`]))
        setToolBoth('select')
      }
    } else if (g.kind === 'marks') {
      el.classList.remove('dragging')
      if (!g.moved) return
      late.drawGuides(null)
      farBridge.dragEnd?.()
      showDrop(g, null)
      drop()
      const dx = g.ldx
      const dy = g.ldy
      const off: Pos = new Map(g.ids.map((id) => [`m${id}`, { x: dx, y: dy }]))
      // let go inside a section, they join it (dropMarks); outside one, they are loose
      if (g.copy) {
        const dup = duplicateMarks(stRef.current!, g.ids, 0)
        if (edit(() => dropMarks(dup.state, dup.ids, dx, dy), { undo: 'Duplicated' }))
          setSel(new Set(dup.ids.map((i) => `m:${i}`)))
      } else
        edit((s0) => dropMarks(s0, g.ids, dx, dy), {
          flip: true,
          off,
          undo: g.ids.length === 1 ? 'Moved a drawing' : `Moved ${g.ids.length} drawings`
        })
    } else if (g.kind === 'markop') {
      // already applied while dragging
      el.classList.remove('resizing')
    } else if (g.kind === 'pan') {
      const a = g.samples[0]
      const b = g.samples[g.samples.length - 1]
      const dt = b.t - a.t
      if (dt > 8 && e.timeStamp - b.t < 80) vp.fling((b.x - a.x) / dt, (b.y - a.y) / dt)
    } else if (g.kind === 'marquee') {
      if (marquee.current) marquee.current.style.display = 'none'
      const c = g.click
      // no box drawn: the click picks what was under it (Shift adds it to the selection, or takes it out)
      if (c && Math.hypot(e.clientX - c.sx, e.clientY - c.sy) < DRAG_PX) {
        const next = new Set(g.base)
        if (e.shiftKey && next.has(c.key)) next.delete(c.key)
        else next.add(c.key)
        setSel(next)
      }
    } else if (g.kind === 'cresize') {
      el.classList.remove('resizing')
      g.el?.classList.remove('sizing')
      const box = g.box
      // a click on the edge, not a drag: the card takes its natural size (a video its video's shape)
      if (Math.hypot(e.clientX - g.sx, e.clientY - g.sy) < DRAG_PX) {
        edgeClickAt.current = e.timeStamp
        fitCardSize(g.id)
        setSel(new Set([`c:${g.id}`]))
      } else if (!edit((s) => resizeCard(s, g.id, box), { undo: 'Resized a card' }) && g.el) {
        const c = stRef.current?.cards.find((x) => x.id === g.id)
        if (c) {
          const cb = cardBox(c)
          g.el.style.transform = `translate3d(${cb.x}px, ${cb.y}px, 0)`
          g.el.style.width = `${cb.w}px`
          g.el.style.height = `${cb.h}px`
        }
      }
      setSel(new Set([`c:${g.id}`]))
    } else if (g.kind === 'nresize') {
      el.classList.remove('resizing')
      g.el?.classList.remove('sizing')
      const w = g.w
      const h = g.h
      edit((s) => resizeNote(s, g.id, h === null ? { w } : { w, h }, g.dir), {
        undo: 'Resized a note'
      })
      // the size the board now has, set here: clearing it and leaving it to React left a note with no width at all
      // (one character wide) whenever the size came out the same and React had nothing to change
      const n = stRef.current?.notes.find((x) => x.id === g.id)
      if (g.el && n) {
        g.el.style.width = `${n.w}px`
        g.el.style.height = `${n.h}px`
        g.el.style.transform = `translate(${n.x}px, ${n.y}px)`
      }
      setSel(new Set([`n:${g.id}`]))
    } else if (g.kind === 'resize') {
      el.classList.remove('resizing')
      g.el?.classList.remove('sizing')
      const box = g.box
      if (!edit((s) => resizeFrame(s, g.id, box), { undo: 'Resized a section' }) && g.el) {
        const f = stRef.current?.frames.find((x) => x.id === g.id)
        if (f) {
          g.el.style.transform = `translate3d(${f.x}px, ${f.y}px, 0)`
          g.el.style.width = `${f.w}px`
          g.el.style.height = `${f.h}px`
        }
      }
    } else if (g.kind === 'connect') {
      conn.current?.draft(null)
      if (g.existing) {
        const id = g.existing
        if (g.moved && g.end)
          edit((s) => setConnectorEnd(s, id, g.which, g.end!), { undo: 'Moved an arrow' })
        setSel(new Set([`k:${id}`]))
        return
      }
      if (!g.moved || !g.end) return
      const r = addConnector(
        stRef.current!,
        g.fixed,
        g.end,
        g.line ? { shape: 'straight', heads: 'none' } : linkStyleRef.current
      )
      if (r) {
        edit(() => r.state, { undo: g.line ? 'Drew a line' : 'Drew an arrow' })
        setFreshLink(r.id)
        setSel(new Set([`k:${r.id}`]))
      }
      if (toolRef.current === 'connector' || toolRef.current === 'line') setToolBoth('select')
    } else if (g.kind === 'draw') {
      if (drawBox.current) drawBox.current.style.display = 'none'
      const w = world(e.clientX, e.clientY)
      const box: Box = {
        x: Math.min(g.wx, w.x),
        y: Math.min(g.wy, w.y),
        w: Math.abs(w.x - g.wx),
        h: Math.abs(w.y - g.wy)
      }
      if (box.w > 60 && box.h > 60) {
        const r = addFrame(stRef.current!, box, 'Frame', true)
        flushSync(() => edit(() => r.state, { flip: true, undo: 'Made a section' }))
        setSel(new Set([`f:${r.id}`]))
        setEditing(r.id)
      }
      setToolBoth('select')
    } else {
      const key = `${g.what[0]}:${g.id}`
      if (!g.moved) {
        if (g.shift) {
          const next = new Set(selRef.current)
          if (!next.delete(key)) next.add(key)
          setSel(next)
        } else setSel(new Set([key]))
        return
      }
      late.drawGuides(null)
      farBridge.dragEnd?.()
      const dx = g.ldx
      const dy = g.ldy
      const w = world(e.clientX, e.clientY)
      const off: Pos = new Map(g.items.map((it) => [it.key, { x: dx, y: dy }]))
      // the rest of a selection dragged along: its notes and drawings move by the same
      const extraNotes = g.notes ?? []
      const extraMarks = g.marks ?? []
      const alsoMoved = (s: CanvasState): CanvasState =>
        dropMarks(
          extraNotes.reduce((acc, n) => dropNote(acc, n, dx, dy), s),
          extraMarks,
          dx,
          dy
        )
      const count =
        g.cards.length + extraNotes.length + extraMarks.length + (g.what === 'note' ? 1 : 0)
      const movedLabel =
        count > 1 ? `Moved ${count} things` : g.what === 'note' ? 'Moved a note' : 'Moved a card'
      // let go: everything held settles from where it is, carrying the throw (lift.ts); the edit below moves where
      // it settles to, and the board's layout effect keeps it in place on screen meanwhile
      drop()
      let changed: boolean
      root.current?.querySelectorAll('.split-into').forEach((n) => n.classList.remove('split-into'))
      const splitTo = g.splitTo
      const asSplit =
        g.what === 'card' &&
        splitRef.current.length >= 2 &&
        g.cards.length === splitRef.current.length &&
        g.cards.every((c) => splitRef.current.includes(c))
      if (g.what === 'card' && splitTo) {
        // the two become one split card here on the board; the canvas stays open
        changed = false
        void late.joinOnBoard(g.cards[0], splitTo)
      } else if (asSplit && (frameAt(stRef.current!, w.x, w.y)?.kind ?? 'private') !== 'private') {
        const into = frameAt(stRef.current!, w.x, w.y)!.id
        changed = edit((s) => seatSplit(s, splitRef.current, into, dx, dy), {
          flip: true,
          off,
          undo: 'Moved split view'
        })
      } else if (asSplit) {
        const first = stRef.current?.cards.find((c) => c.id === splitRef.current[0])
        changed = edit(
          (s) =>
            arrangeSplit(
              s,
              splitRef.current,
              first ? { x: first.x + dx, y: first.y + dy } : undefined
            ),
          { flip: true, off }
        )
      } else if (g.what === 'card')
        changed = edit((s) => alsoMoved(dropCards(s, g.cards, dx, dy, w)), {
          flip: true,
          off,
          undo: movedLabel
        })
      else if (g.what === 'frame')
        changed = edit((s) => moveFrame(s, g.id, dx, dy), {
          flip: true,
          off,
          undo: 'Moved a section'
        })
      else
        changed = edit(
          (s) =>
            alsoMoved(
              g.cards.length
                ? dropCards(dropNote(s, g.id, dx, dy), g.cards, dx, dy, w)
                : dropNote(s, g.id, dx, dy)
            ),
          { flip: true, off, undo: movedLabel }
        )
      // drawings were moved by translate, not by the board's own re-layout: let them go
      // (drawings held along settle like the rest: the layout effect moves their offset with their place)
      // nothing changed (or the drop was refused): what was held springs back home on its own
      if (!changed) el.querySelectorAll('.drop').forEach((n) => n.classList.remove('drop'))
    }
  }
  return { world, onDown, edgeClickAt }
}
