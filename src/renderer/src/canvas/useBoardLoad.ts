// The board's refs reach this hook as parameters, where the React Compiler's checks cannot tell they are refs: they
// flag writes to `.current` (and what hangs off it) as render-time mutation. These checks never ran on this code
// while it was inside the Canvas component, so turning them off here keeps the lint as it was.
/* eslint-disable react-hooks/immutability */
import {
  useEffect,
  useLayoutEffect,
  type RefObject,
  type Dispatch,
  type SetStateAction
} from 'react'
import {
  boundsOf,
  CARD_H,
  CARD_W,
  cardBox,
  emptyState,
  fitView,
  fitVideoCards,
  reconcileSaved,
  syncTabs,
  tidy,
  type Box,
  type CanvasState,
  type TabLite,
  type Viewport,
  liftSections
} from '@shared/ai/canvas'
import { pagesNotDocuments } from '@shared/ai/canvasPlace'
import { pruneConnectors } from '@shared/ai/connectors'
import { contentBoxes } from '@shared/ai/canvasMarks'
import { type Phase, boardSwap, slideSwap, EASE, BAR_ROOM, px } from './boardShared'

/** Load, reconcile, first layout, then open. */
export function useBoardLoad({
  spaceId,
  reopen,
  bootRef,
  lite,
  videoAspectOf,
  stRef,
  setStState,
  size,
  activeId,
  vp,
  updateVisible,
  setRanks,
  markFresh,
  setPhase,
  nameFrames,
  saveTimer,
  phaseRef,
  expandedNow,
  phase,
  ghost,
  swap,
  reduced,
  layer,
  swapDir,
  quiet
}: {
  spaceId: number
  reopen: RefObject<number | null>
  bootRef: RefObject<string>
  lite: () => TabLite[]
  videoAspectOf: (c: { id: number; url: string }) => number | null
  stRef: RefObject<CanvasState | null>
  setStState: Dispatch<SetStateAction<CanvasState | null>>
  size: () => { w: number; h: number }
  activeId: number | null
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
  updateVisible: (v: Viewport) => void
  setRanks: Dispatch<SetStateAction<Map<number, number>>>
  markFresh: (ids: number[]) => void
  setPhase: (p: Phase) => void
  nameFrames: (ids: string[]) => Promise<void>
  saveTimer: RefObject<number | undefined>
  phaseRef: RefObject<Phase>
  expandedNow: RefObject<number | null>
  phase: Phase
  ghost: RefObject<HTMLDivElement | null>
  swap: boolean
  reduced: boolean
  layer: RefObject<HTMLDivElement | null>
  swapDir: number
  quiet: boolean
}): void {
  useEffect(() => {
    let alive = true
    boardSwap.boardSpace = spaceId
    window.api.canvas.open(spaceId)
    void (async () => {
      const saved = await window.api.canvas.load(spaceId)
      if (!alive) return
      reopen.current = saved?.state?.open ?? null
      const boot = saved?.boot ?? ''
      bootRef.current = boot
      const tabsNow = lite()
      let s = saved?.state
        ? reconcileSaved(pagesNotDocuments(liftSections(saved.state)), tabsNow, boot)
        : emptyState(boot)
      const had = s.frames.length > 0
      const synced = syncTabs(s, tabsNow)
      s = fitVideoCards(pruneConnectors(synced.state), videoAspectOf)
      let firstNames: string[] = []
      if (!had) {
        const res = await window.api.canvas.cluster(spaceId)
        if (!alive) return
        s = tidy(s, tabsNow, res.groups)
        firstNames = s.frames.filter((f) => f.kind === 'topic').map((f) => f.id)
      }
      stRef.current = s
      setStState(s)
      window.api.share?.took(spaceId, 0) // a shared space: saves from here on are made from the board on disk
      const { w, h } = size()
      const everything = contentBoxes(s)
      const all = boundsOf(everything)
      const active = s.cards.find((c) => c.id === activeId)
      let v = s.view
      const onScreen = (b: Box | undefined, vv: Viewport): boolean =>
        !!b &&
        b.x * vv.k + vv.x > 0 &&
        b.y * vv.k + vv.y > 0 &&
        (b.x + b.w) * vv.k + vv.x < w &&
        (b.y + b.h) * vv.k + vv.y < h
      // a saved view that shows none of the board (another window size, everything moved) is not kept
      const inSight = (vv: Viewport): boolean =>
        everything.some(
          (b) =>
            (b.x + b.w) * vv.k + vv.x > 0 &&
            (b.y + b.h) * vv.k + vv.y > 0 &&
            b.x * vv.k + vv.x < w &&
            b.y * vv.k + vv.y < h
        )
      // opened from the tab view, the tab you were on is brought into sight; Panes coming back onto the board after
      // a restart keeps exactly where you were
      const fromTabs = !(boardSwap.firstBoardOfRun && (await window.api.getState()).canvas)
      boardSwap.firstBoardOfRun = false
      if (!alive) return
      if (!v || !inSight(v) || (fromTabs && active && !onScreen(cardBox(active), v))) {
        const fit = fitView(all, w, h - BAR_ROOM, 72, 1)
        v =
          fit.k >= 0.42 || !active
            ? fit
            : {
                k: 0.7,
                x: w / 2 - (active.x + CARD_W / 2) * 0.7,
                y: h / 2 - (active.y + CARD_H / 2) * 0.7
              }
      }
      vp.set(v)
      updateVisible(v)
      if (active) {
        const ax = active.x + CARD_W / 2
        const ay = active.y + CARD_H / 2
        const order = [...s.cards].sort(
          (a, b) => Math.hypot(a.x - ax, a.y - ay) - Math.hypot(b.x - ax, b.y - ay)
        )
        setRanks(new Map(order.map((c, i) => [c.id, i])))
      }
      markFresh(synced.added)
      setPhase('entering')
      void nameFrames(firstNames)
    })()
    return () => {
      alive = false
      window.clearTimeout(saveTimer.current)
      const s = stRef.current
      if (s && phaseRef.current !== 'loading') {
        window.api.canvas.save(spaceId, {
          ...s,
          boot: bootRef.current,
          view: vp.get(),
          open: expandedNow.current
        })
      }
      if (boardSwap.boardSpace === spaceId) boardSwap.boardSpace = null
      window.api.canvas.close(spaceId)
    }
    // once per space: the component is keyed by it
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])

  // The entrance: the page you were on shrinks into its card while the rest of the board comes in around it.
  useLayoutEffect(() => {
    if (phase !== 'entering') return
    const g = ghost.current
    const s = stRef.current
    const card = s?.cards.find((c) => c.id === activeId)
    const { w, h } = size()
    if (swap && !reduced) {
      // a space switch: the old board slides away as this one slides in
      slideSwap(layer.current, swapDir, h)
      boardSwap.swapping = null
      const t = window.setTimeout(() => setPhase('open'), 460)
      return () => window.clearTimeout(t)
    }
    if (!g || !card || reduced || quiet) {
      setPhase('open')
      return
    }
    const v = vp.get()
    const to = {
      left: card.x * v.k + v.x,
      top: card.y * v.k + v.y,
      width: (card.w ?? CARD_W) * v.k,
      height: (card.h ?? CARD_H) * v.k
    }
    const a = g.animate(
      [
        {
          left: '0px',
          top: '0px',
          width: `${w}px`,
          height: `${h}px`,
          borderRadius: '12px',
          opacity: 1
        },
        { ...px(to), borderRadius: '8px', opacity: 1, offset: 0.82 },
        { ...px(to), borderRadius: '8px', opacity: 0 }
      ],
      { duration: 260, easing: EASE, fill: 'forwards' }
    )
    const t = window.setTimeout(() => setPhase('open'), 220)
    a.onfinish = () => setPhase('open')
    return () => window.clearTimeout(t)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [phase === 'entering'])
}
