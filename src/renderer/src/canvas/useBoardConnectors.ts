// The board's refs reach this hook as parameters, where the React Compiler's checks cannot tell they are refs: they
// flag writes to `.current` (and what hangs off it) as render-time mutation. These checks never ran on this code
// while it was inside the Canvas component, so turning them off here keeps the lint as it was.
/* eslint-disable react-hooks/immutability */
import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useRef,
  type PointerEvent as ReactPointerEvent,
  type Dispatch,
  type SetStateAction,
  type RefObject
} from 'react'
import {
  boundsOf,
  cardBox,
  deleteFrame,
  frameAt,
  isVirtual,
  placeCard,
  setCardView,
  setFrameColor,
  type Box,
  type CanvasState,
  type Viewport
} from '@shared/ai/canvas'
import { objectAt, patchConnector } from '@shared/ai/connectors'
import { snapBox, type Snap } from '@shared/ai/snap'
import type { TabInfo, SharePerson } from '@shared/types'
import { alreadyOpen, type FindItem } from '@shared/ai/quickFind'
import { anchorAt, askSearchKind } from './askSearch'
import { type ConnectorsHandle, type Style } from './Connectors'
import type { CardModel } from './model'
import { markBox, marksOf } from '@shared/ai/canvasMarks'
import { type Tool } from './Toolbar'
import type { PendingConfirm } from './useFinder'
import { CHROME, type Phase, type Pos, type Gesture, type NewAt, hit } from './boardShared'
import { useStableCallback } from '@renderer/hooks/useStableCallback'

/** Connectors. */
export function useBoardConnectors({
  setEditing,
  edit,
  linkStyleRef,
  setLinkStyle,
  sharedRef,
  world,
  presence,
  root,
  gesture,
  vp,
  lastPointer,
  phaseRef,
  expandedRef,
  toolRef,
  spaceHeld,
  conn,
  hovFrame,
  stRef,
  guides,
  finder,
  modelForRef,
  byId,
  closeCards,
  setSel,
  newAt,
  activeId,
  setNewAt,
  showTab,
  findItems,
  reveal,
  pulse,
  toastNow,
  placeNext
}: {
  setEditing: Dispatch<SetStateAction<string | null>>
  edit: (
    fn: (s: CanvasState) => CanvasState,
    o?: { flip?: boolean; stagger?: boolean; off?: Pos; undo?: string; merge?: boolean }
  ) => boolean
  linkStyleRef: RefObject<Style>
  setLinkStyle: Dispatch<SetStateAction<Style>>
  sharedRef: RefObject<boolean>
  world: (cx: number, cy: number) => { x: number; y: number; sx: number; sy: number }
  presence: {
    people: SharePerson[]
    me: { name: string; color: string } | null
    liveTab: number | null
    point: (at: { x: number; y: number } | null) => void
  }
  root: RefObject<HTMLDivElement | null>
  gesture: RefObject<Gesture | null>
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
  lastPointer: RefObject<{ x: number; y: number } | null>
  phaseRef: RefObject<Phase>
  expandedRef: RefObject<boolean>
  toolRef: RefObject<Tool>
  spaceHeld: RefObject<boolean>
  conn: RefObject<ConnectorsHandle | null>
  hovFrame: RefObject<string | undefined>
  stRef: RefObject<CanvasState | null>
  guides: RefObject<SVGSVGElement | null>
  finder: {
    run: (query: string) => void
    busy: boolean
    confirm: PendingConfirm | null
    answerConfirm: (ok: boolean) => void
    openLink: (href: string) => number | null
    firstMs: number | null
    pinAnswer: (
      query: string,
      text: string,
      sources: Array<{ url: string; title: string; tab?: number }>
    ) => void
  }
  modelForRef: RefObject<(card: { id: number }) => CardModel | null>
  byId: Map<number, TabInfo>
  closeCards: (all: number[]) => void
  setSel: (s: Set<string>) => void
  newAt: NewAt | null
  activeId: number | null
  setNewAt: Dispatch<SetStateAction<NewAt | null>>
  showTab: RefObject<{ id: number; at: number } | null>
  findItems: (model: (card: { id: number }) => CardModel | null) => FindItem[]
  reveal: (b: Box) => Viewport
  pulse: (el: Element | null) => void
  toastNow: (text: string, undo?: () => void, label?: string) => void
  placeNext: RefObject<{ x: number; y: number; t: number } | null>
}): {
  snapMarks: (s0: CanvasState, ids: string[], dx: number, dy: number, k: number) => Snap | null
  drawGuides: (sn: Snap | null) => void
  snapMove: (
    s0: CanvasState,
    g: Extract<Gesture, { kind: 'item' }>,
    dx: number,
    dy: number,
    k: number
  ) => Snap | null
  onCardView: (id: number) => void
  onFrameColor: (id: string, c: number | null) => void
  onFrameDelete: (id: string) => void
  onHover: (e: ReactPointerEvent<HTMLDivElement>) => void
  onCardLink: (href: string) => void
  onLinkLabel: (id: string, text: string | null) => void
  onLinkPatch: (id: string, patch: Partial<Style>) => void
} {
  const onLinkLabel = useCallback(
    (id: string, text: string | null): void => {
      setEditing((cur) => (cur === id ? null : cur))
      if (text !== null)
        edit((s0) => patchConnector(s0, id, { label: text }), { undo: 'Labelled an arrow' })
    },
    [edit, setEditing]
  )
  const onLinkPatch = useCallback(
    (id: string, patch: Partial<Style>): void => {
      // the next connector is drawn the way the last one was styled
      linkStyleRef.current = { ...linkStyleRef.current, ...patch }
      setLinkStyle(linkStyleRef.current)
      edit((s0) => patchConnector(s0, id, patch), { undo: 'Restyled an arrow' })
    },
    [edit, linkStyleRef, setLinkStyle]
  )
  // the dots for drawing a connector show on the object under the pointer (and a little around it)
  const onHover = (e: ReactPointerEvent<HTMLDivElement>): void => {
    if (sharedRef.current) {
      const w = world(e.clientX, e.clientY)
      presence.point({ x: Math.round(w.x), y: Math.round(w.y) })
    }
    if (root.current && !gesture.current) {
      const r = root.current.getBoundingClientRect()
      const v = vp.get()
      lastPointer.current = {
        x: (e.clientX - r.left - v.x) / v.k,
        y: (e.clientY - r.top - v.y) / v.k
      }
    }
    if (gesture.current || phaseRef.current !== 'open' || expandedRef.current) return
    const tl = toolRef.current
    if ((tl !== 'select' && tl !== 'connector') || spaceHeld.current || e.buttons !== 0) return
    const t = e.target as Element
    if (t.closest?.('[data-handle]')) return
    if (t.closest?.(CHROME)) {
      // over the board's own bars: nothing under them is hovered, and what was stays lit no longer
      conn.current?.hover(null)
      root.current?.classList.remove('over-frame')
      if (hovFrame.current) {
        root.current?.querySelector(`[data-fid="${hovFrame.current}"]`)?.classList.remove('hov')
        hovFrame.current = undefined
      }
      return
    }
    const s0 = stRef.current
    if (!s0) return
    const w = world(e.clientX, e.clientY)
    lastPointer.current = { x: w.x, y: w.y }
    const overFill =
      tl === 'select' &&
      !e.shiftKey &&
      !t.closest?.('[data-cid],[data-nid],[data-fhead],[data-kid],[data-rz]') &&
      !!frameAt(s0, w.x, w.y)
    root.current?.classList.toggle('over-frame', overFill)
    const hf =
      tl === 'select' && !t.closest?.('[data-cid],[data-nid]')
        ? frameAt(s0, w.x, w.y)?.id
        : undefined
    if (hf !== hovFrame.current) {
      if (hovFrame.current)
        root.current?.querySelector(`[data-fid="${hovFrame.current}"]`)?.classList.remove('hov')
      if (hf) root.current?.querySelector(`[data-fid="${hf}"]`)?.classList.add('hov')
      hovFrame.current = hf
    }
    const k = vp.get().k
    const pad = 26 * Math.min(2.6, Math.max(1, 0.62 / k))
    conn.current?.hover(objectAt(s0, w, { pad, edgeOnly: true }))
  }
  /** Shift-dragging drawings: their box snaps to what is around them, as cards and notes do. */
  const snapMarks = (
    s0: CanvasState,
    ids: string[],
    dx: number,
    dy: number,
    k: number
  ): Snap | null => {
    const mine = new Set(ids)
    const b = boundsOf(
      marksOf(s0)
        .filter((m) => mine.has(m.id))
        .map(markBox)
    )
    if (!b) return null
    const box = { ...b, x: b.x + dx, y: b.y + dy }
    const reach = { x: box.x - 1600, y: box.y - 1600, w: box.w + 3200, h: box.h + 3200 }
    const others = [
      ...s0.frames,
      ...s0.notes,
      ...s0.cards.map(cardBox),
      ...marksOf(s0)
        .filter((m) => !mine.has(m.id))
        .map(markBox)
    ].filter((o) => hit(reach, o))
    return snapBox(box, others, { threshold: 8 / k })
  }
  /** The snap of a drag in progress: the moving things' box against what is around them. */
  const snapMove = (
    s0: CanvasState,
    g: Extract<Gesture, { kind: 'item' }>,
    dx: number,
    dy: number,
    k: number
  ): Snap | null => {
    const moving: Box[] = []
    const skipCards = new Set<number>(g.cards)
    if (g.what === 'card')
      for (const c of s0.cards) if (skipCards.has(c.id)) moving.push(cardBox(c))
    if (g.what === 'frame') {
      const f = s0.frames.find((x) => x.id === g.id)
      if (f) moving.push(f)
      for (const c of s0.cards) if (c.frame === g.id) skipCards.add(c.id)
    }
    if (g.what === 'note') {
      const n = s0.notes.find((x) => x.id === g.id)
      if (n) moving.push(n)
    }
    const b = boundsOf(moving)
    if (!b) return null
    const box = { ...b, x: b.x + dx, y: b.y + dy }
    const reach = { x: box.x - 1600, y: box.y - 1600, w: box.w + 3200, h: box.h + 3200 }
    const others: Box[] = []
    for (const f of s0.frames) if (f.id !== g.id && hit(reach, f)) others.push(f)
    for (const n of s0.notes) if (n.id !== g.id && hit(reach, n)) others.push(n)
    for (const m of marksOf(s0)) if (hit(reach, markBox(m))) others.push(markBox(m))
    for (const c of s0.cards) {
      if (skipCards.has(c.id)) continue
      const cb = cardBox(c)
      if (hit(reach, cb)) others.push(cb)
    }
    return snapBox(box, others, { threshold: 8 / k })
  }
  const drawGuides = (sn: Snap | null): void => {
    const el = guides.current
    if (!el) return
    if (!sn || (sn.guides.length === 0 && sn.gaps.length === 0)) {
      if (el.childElementCount) el.replaceChildren()
      return
    }
    const ns = 'http://www.w3.org/2000/svg'
    const parts: Element[] = []
    for (const gd of sn.guides) {
      const l = document.createElementNS(ns, 'line')
      const [x1, y1, x2, y2] =
        gd.axis === 'x' ? [gd.at, gd.from, gd.at, gd.to] : [gd.from, gd.at, gd.to, gd.at]
      l.setAttribute('x1', String(x1))
      l.setAttribute('y1', String(y1))
      l.setAttribute('x2', String(x2))
      l.setAttribute('y2', String(y2))
      parts.push(l)
    }
    for (const gp of sn.gaps) {
      const g0 = document.createElementNS(ns, 'g')
      g0.setAttribute('class', gp.even ? 'gap even' : 'gap')
      const l = document.createElementNS(ns, 'line')
      const [x1, y1, x2, y2] =
        gp.axis === 'y' ? [gp.at, gp.from, gp.at, gp.to] : [gp.from, gp.at, gp.to, gp.at]
      l.setAttribute('x1', String(x1))
      l.setAttribute('y1', String(y1))
      l.setAttribute('x2', String(x2))
      l.setAttribute('y2', String(y2))
      const tx = document.createElementNS(ns, 'text')
      tx.setAttribute('x', String((x1 + x2) / 2 + (gp.axis === 'y' ? 8 : 0)))
      tx.setAttribute('y', String((y1 + y2) / 2 + (gp.axis === 'x' ? -8 : 4)))
      tx.textContent = String(Math.round(gp.to - gp.from))
      g0.append(l, tx)
      parts.push(g0)
    }
    el.replaceChildren(...parts)
  }
  const linkRef = useRef<(href: string) => void>(() => undefined)
  useLayoutEffect(() => {
    linkRef.current = finder.openLink
  })
  const onCardLink = useCallback((href: string): void => linkRef.current(href), [])
  // stable (byId is a new map every render): it is in every card's memo (see onClose in useBoardRenderBits)
  const onCardView = useStableCallback((id: number): void => {
    const m = modelForRef.current({ id })
    const s0 = stRef.current
    const url = isVirtual(id) ? s0?.items[String(id)]?.url : byId.get(id)?.url
    if (!m || !url) return
    edit((cur) => setCardView(cur, url, m.reader ? 'snapshot' : 'reader'))
  })
  const onFrameColor = useCallback(
    (id: string, c: number | null): void =>
      void edit((s0) => setFrameColor(s0, id, c), { undo: 'Recoloured a section' }),
    [edit]
  )
  // a section goes with what is in it: its tabs close (the toast's Undo opens them again)
  const onFrameDelete = useCallback(
    (id: string): void => {
      const inside = (stRef.current?.cards ?? []).filter((c) => c.frame === id).map((c) => c.id)
      edit((s0) => deleteFrame(s0, id), { undo: 'Deleted a section' })
      if (inside.length) closeCards(inside)
      else setSel(new Set())
    },
    [edit, setSel, closeCards, stRef]
  )
  const openNew = (text: string, again = false): void => {
    const at = newAt
    // A blank private or Tor tab (Ctrl+Shift+N on the board, or its card clicked) loads what was typed in itself and
    // stays private. It was left out of every path below, so the address opened as a new normal tab (out of private)
    // and the private tab stayed blank for good; nor is it sent to a normal card that has the same address.
    const target =
      (at?.fill !== undefined ? byId.get(at.fill) : undefined) ??
      (activeId !== null ? byId.get(activeId) : undefined)
    if (target && !target.url && (target.private || target.tor)) {
      setNewAt(null)
      void window.api.canvas.navigate(target.id, text)
      showTab.current = { id: target.id, at: Date.now() }
      return
    }
    if (!again) {
      const dup = alreadyOpen(findItems(modelForRef.current), text)
      const card = dup !== null ? stRef.current?.cards.find((c) => c.id === dup) : undefined
      if (card) {
        setNewAt(null)
        reveal(cardBox(card))
        setSel(new Set([`c:${card.id}`]))
        window.setTimeout(
          () => pulse(root.current?.querySelector(`[data-cid="${card.id}"]`) ?? null),
          380
        )
        toastNow(
          'Already on your board',
          () => {
            setNewAt(at)
            openNewRef.current(text, true)
          },
          'Open a new one'
        )
        return
      }
    }
    setNewAt(null)
    if (!at) return
    // a blank tab's card that was clicked, when it is not the tab on screen: a new tab takes its place
    if (at.fill !== undefined && at.fill !== activeId && byId.has(at.fill)) {
      placeNext.current = { x: at.wx, y: at.wy, t: Date.now() }
      window.api.createTab(text)
      window.api.closeTab(at.fill)
      return
    }
    // the blank tab just made (the sidebar's New tab) takes the address rather than leaving an empty card
    const blank = activeId !== null ? byId.get(activeId) : undefined
    if (blank && !blank.url && !blank.private && !blank.tor && stRef.current) {
      const id = blank.id
      // with no card of its own yet (the window's only, empty tab), it is placed when its card comes
      if (!stRef.current.cards.some((c) => c.id === id))
        placeNext.current = { x: at.wx, y: at.wy, t: Date.now() }
      edit((s0) => placeCard(s0, id, { x: at.wx, y: at.wy }))
      setSel(new Set([`c:${id}`]))
      window.api.navigate(text)
      // and it opens in the preview straight away, as a new tab from the popover does (main shows that one)
      showTab.current = { id, at: Date.now() }
      return
    }
    // Ctrl+T from a page in the preview: opened from that tab, its card goes beside that tab's (useBoardTabSync)
    if (at.from !== undefined && stRef.current?.cards.some((c) => c.id === at.from))
      return window.api.createTab(text, at.from)
    placeNext.current = { x: at.wx, y: at.wy, t: Date.now() }
    window.api.createTab(text)
  }
  // asking what to open: the address bar's own search popover, where the new card will go
  const openNewRef = useRef(openNew)
  useLayoutEffect(() => {
    openNewRef.current = openNew
  })
  useEffect(() => {
    if (!newAt) return
    const r = root.current?.getBoundingClientRect()
    let current = true
    void askSearchKind(
      anchorAt((r?.left ?? 0) + newAt.sx, (r?.top ?? 0) + newAt.sy),
      '',
      undefined,
      newAt.kind,
      true
    ).then((got) => {
      if (!current) return
      if (!got) return setNewAt(null)
      if (got.kind === 'normal') return openNewRef.current(got.text)
      // private or Tor (the popover's mode, Shift or Alt+Enter): that kind of tab with the page in it, straight into
      // the preview. Never a blank tab first, and so never a second popover on it or a blank card in the preview.
      const from = newAt.from
      setNewAt(null)
      void window.api.canvas.openKind(got.text, got.kind, from).then((id) => {
        if (id !== null)
          window.dispatchEvent(new CustomEvent('panes:canvas-show', { detail: { id } }))
      })
    })
    return () => {
      current = false
    }
  }, [newAt, root, setNewAt])
  return {
    snapMarks,
    drawGuides,
    snapMove,
    onCardView,
    onFrameColor,
    onFrameDelete,
    onHover,
    onCardLink,
    onLinkLabel,
    onLinkPatch
  }
}
