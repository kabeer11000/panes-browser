import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useRef,
  type RefObject,
  type Dispatch,
  type SetStateAction
} from 'react'
import { flushSync } from 'react-dom'
import { CARD_H, CARD_W, placeBeside, type CanvasState, type Viewport } from '@shared/ai/canvas'
import { leaves, type LayoutNode } from '@shared/layout'
import { addConnector } from '@shared/ai/connectors'
import {
  SHOW_CARD_WAIT,
  LINK_WAIT_MS,
  type LinkOpened,
  type Phase,
  type Pos,
  EASE,
  px,
  type BoardLate
} from './boardShared'

/** Leaving: the chosen card grows into the page. */
export function useBoardLeave({
  phaseRef,
  onExit,
  activeId,
  stRef,
  ghost,
  size,
  vp,
  reduced,
  setGhostId,
  setPhase,
  edit,
  setSel,
  layoutRef,
  expandedRef,
  expandedNow,
  late
}: {
  phaseRef: RefObject<Phase>
  onExit: (pick: number | null) => void
  activeId: number | null
  stRef: RefObject<CanvasState | null>
  ghost: RefObject<HTMLDivElement | null>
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
  reduced: boolean
  setGhostId: Dispatch<SetStateAction<number | null>>
  setPhase: (p: Phase) => void
  edit: (
    fn: (s: CanvasState) => CanvasState,
    o?: { flip?: boolean; stagger?: boolean; off?: Pos; undo?: string; merge?: boolean }
  ) => boolean
  setSel: (s: Set<string>) => void
  layoutRef: RefObject<LayoutNode | null>
  expandedRef: RefObject<boolean>
  expandedNow: RefObject<number | null>
  late: BoardLate
}): {
  openWaiting: (id: number) => void
  linkOpened: RefObject<Map<number, LinkOpened>>
  withLink: (s0: CanvasState, link: { from: number; id: number }) => CanvasState
  showTab: RefObject<{ id: number; at: number } | null>
  leaveRef: RefObject<(pick: number | null) => void>
  showNowRef: RefObject<() => void>
} {
  const leave = useCallback(
    (pick: number | null): void => {
      if (phaseRef.current === 'leaving' || phaseRef.current === 'loading') {
        if (phaseRef.current === 'loading') onExit(pick)
        return
      }
      const id = pick ?? activeId
      const s = stRef.current
      const card = id !== null ? s?.cards.find((c) => c.id === id) : undefined
      const g = ghost.current
      const { w, h } = size()
      const v = vp.get()
      const to = card
        ? {
            left: card.x * v.k + v.x,
            top: card.y * v.k + v.y,
            width: (card.w ?? CARD_W) * v.k,
            height: (card.h ?? CARD_H) * v.k
          }
        : null
      const seen =
        !!to && to.left < w && to.top < h && to.left + to.width > 0 && to.top + to.height > 0
      vp.stop()
      if (reduced || !g || !to || !seen) {
        onExit(pick)
        return
      }
      flushSync(() => setGhostId(id))
      setPhase('leaving')
      g.getAnimations().forEach((x) => x.cancel())
      const a = g.animate(
        [
          { ...px(to), borderRadius: '8px', opacity: 1 },
          {
            left: '0px',
            top: '0px',
            width: `${w}px`,
            height: `${h}px`,
            borderRadius: '12px',
            opacity: 1
          }
        ],
        { duration: 230, easing: EASE, fill: 'forwards' }
      )
      a.onfinish = () => onExit(pick)
    },
    [activeId, onExit, reduced, setPhase, vp, ghost, phaseRef, setGhostId, stRef]
  )
  const leaveRef = useRef(leave)
  useLayoutEffect(() => {
    leaveRef.current = leave
  }, [leave])

  // The assistant opened something the person asked for: its tab is behind the board, so as soon as its card is
  // on the board it is brought into view and opened in the preview, live (Pop out makes it a tab on screen).
  const showTab = useRef<{ id: number; at: number } | null>(null)
  const showNowRef = useRef<() => void>(() => undefined)
  useEffect(
    () =>
      window.api.canvas.onShowTab((id) => {
        showTab.current = { id, at: Date.now() }
        showNowRef.current()
        window.setTimeout(() => showNowRef.current(), SHOW_CARD_WAIT)
      }),
    []
  )
  // A page on the board opened a link in a new tab: its card goes beside the page's, joined by an arrow, and the
  // preview moves on to it (not for one meant for the background). Several opened quickly (middle-clicks) each get
  // theirs: one slot held only the last, and the rest landed anywhere, with no arrow.
  const linkOpened = useRef(new Map<number, LinkOpened>())
  /** The board with the new page's card beside the page it came from, and an arrow between them. */
  const withLink = useCallback(
    (s0: CanvasState, link: { from: number; id: number }): CanvasState => {
      if (!s0.cards.some((c) => c.id === link.from) || !s0.cards.some((c) => c.id === link.id))
        return s0
      // right beside the page's card, in its section (shared/ai/canvas placeBeside)
      const next = placeBeside(s0, link.id, link.from)
      return (
        addConnector(
          next,
          { kind: 'card', id: link.from },
          { kind: 'card', id: link.id },
          { trail: true }
        )?.state ?? next
      )
    },
    []
  )
  const linkNow = useCallback(
    (id: number): void => {
      const link = linkOpened.current.get(id)
      const s0 = stRef.current
      if (!link || !s0 || !s0.cards.some((c) => c.id === id)) return
      linkOpened.current.delete(id)
      edit((cur) => withLink(cur, { from: link.from, id }), { flip: true })
      if (!link.behind) setSel(new Set([`c:${id}`]))
      // eslint-disable-next-line react-hooks/exhaustive-deps
    },
    [withLink]
  )
  useEffect(
    () =>
      window.api.canvas.onLinkOpened((from, id, behind) => {
        const now = Date.now()
        for (const [k, l] of linkOpened.current)
          if (now - l.at > LINK_WAIT_MS) linkOpened.current.delete(k)
        linkOpened.current.set(id, { from, at: now, behind })
        if (!behind) showTab.current = { id, at: now }
        linkNow(id) // its card may be on the board already (the tabs' update came first)
      }),
    [linkNow]
  )
  // Ctrl+Shift+K again (main sends the command to App, which tells us)
  useEffect(() => {
    const off = (e: Event): void => {
      const pick = (e as CustomEvent<{ pick?: number }>).detail?.pick
      leaveRef.current(typeof pick === 'number' ? pick : null)
    }
    window.addEventListener('panes:canvas-exit', off)
    return () => window.removeEventListener('panes:canvas-exit', off)
  }, [])
  // a tab picked while on the board (sidebar, Ctrl+Tab, the command bar): its card opens in the preview
  useEffect(() => {
    const show = (e: Event): void => {
      const id = (e as CustomEvent<{ id?: number }>).detail?.id
      if (typeof id !== 'number') return
      // a pane of the split already in the preview (a link opened beside, a pane clicked): it is on screen, the
      // preview stays as it is instead of opening that pane's card afresh. The layout itself, not the board's
      // split cards: the new pane's card may not be on the board yet.
      const group = layoutRef.current ? leaves(layoutRef.current) : []
      const open = expandedRef.current ? expandedNow.current : null
      if (open !== null && group.includes(id) && group.includes(open)) return
      showTab.current = { id, at: Date.now() }
      showNowRef.current()
      window.setTimeout(() => showNowRef.current(), SHOW_CARD_WAIT)
    }
    window.addEventListener('panes:canvas-show', show)
    return () => window.removeEventListener('panes:canvas-show', show)
  }, [expandedNow, expandedRef, layoutRef])
  // A tab picked in the strip (a notification, a recent tab, what is playing). In the preview it takes the preview's
  // place; on the board it opens like a tab asked for (see showNow): its card may not be there yet (the board still
  // loading, the tab only just opened), and a click then did nothing.
  const openWaiting = (id: number): void => {
    if (expandedRef.current && stRef.current?.cards.some((x) => x.id === id))
      return late.switchPreview(id, true)
    window.dispatchEvent(new CustomEvent('panes:canvas-show', { detail: { id } }))
  }
  return { openWaiting, linkOpened, withLink, showTab, leaveRef, showNowRef }
}
