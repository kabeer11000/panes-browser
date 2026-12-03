// The board's refs reach this hook as parameters, where the React Compiler's checks cannot tell they are refs: they
// flag writes to `.current` (and what hangs off it) as render-time mutation. These checks never ran on this code
// while it was inside the Canvas component, so turning them off here keeps the lint as it was.
/* eslint-disable react-hooks/immutability */
import {
  useCallback,
  useLayoutEffect,
  useRef,
  type RefObject,
  type Dispatch,
  type SetStateAction
} from 'react'
import {
  CARD_H,
  CARD_W,
  fitFrames,
  resetCardSize,
  fitVideoCards,
  syncTabs,
  type CanvasState,
  type TabLite,
  type Viewport
} from '@shared/ai/canvas'
import { pruneConnectors } from '@shared/ai/connectors'
import { glide, owned, rebase, settleMs } from './lift'
import { farBridge } from './farBridge'
import { springAnimate } from '@renderer/motion'
import { SPRINGS, springCurve } from '@shared/spring'
import { staggerDelay } from '@shared/boardPhysics'
import { type Phase, type Pos, UNDO_MAX, positionsOf, sizesOf, keyOf, lowFx } from './boardShared'

/** State edits: every change to the board goes through these, with undo. */
export function useBoardEdits({
  undoStack,
  setUndoDepth,
  stRef,
  videoAspectOf,
  pendingFlip,
  setStState,
  saveSoon,
  videoAspects,
  lite,
  root,
  layer,
  reduced,
  updateVisible,
  vp,
  st,
  phaseRef,
  flyRef,
  promptRef,
  size
}: {
  undoStack: RefObject<{ label: string; state: CanvasState; t: number; revert?: () => void }[]>
  setUndoDepth: Dispatch<SetStateAction<number>>
  stRef: RefObject<CanvasState | null>
  videoAspectOf: (c: { id: number; url: string }) => number | null
  pendingFlip: RefObject<{ before: Pos; stagger: boolean; off?: Pos } | null>
  setStState: Dispatch<SetStateAction<CanvasState | null>>
  saveSoon: () => void
  videoAspects: RefObject<Record<number, number>>
  lite: () => TabLite[]
  root: RefObject<HTMLDivElement | null>
  layer: RefObject<HTMLDivElement | null>
  reduced: boolean
  updateVisible: (v: Viewport) => void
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
  st: CanvasState | null
  phaseRef: RefObject<Phase>
  flyRef: RefObject<number[] | null>
  promptRef: RefObject<HTMLInputElement | null>
  size: () => { w: number; h: number }
}): {
  edit: (
    fn: (s: CanvasState) => CanvasState,
    o?: { flip?: boolean; stagger?: boolean; off?: Pos; undo?: string; merge?: boolean }
  ) => boolean
  record: (label: string, state: CanvasState, merge?: boolean, revert?: () => void) => void
  undo: (steps?: number) => string | null
  pushUndo: (label: string) => void
  fitCardSize: (id: number) => void
  onVideoAspect: (id: number, ar: number) => void
} {
  /** Keep `state` as the board before a step called `label`. `merge`: the same step again right away (a key held
   * down, nudging) adds to the last one instead of making another. */
  const record = useCallback(
    (label: string, state: CanvasState, merge = false, revert?: () => void): void => {
      const now = Date.now()
      const top = undoStack.current[undoStack.current.length - 1]
      if (merge && top && top.label === label && now - top.t < 1200) {
        top.t = now
        return
      }
      undoStack.current = [
        ...undoStack.current.slice(-(UNDO_MAX - 1)),
        { label, state, t: now, revert }
      ]
      setUndoDepth(undoStack.current.length)
    },
    [setUndoDepth, undoStack]
  )
  const edit = useCallback(
    (
      fn: (s: CanvasState) => CanvasState,
      o: { flip?: boolean; stagger?: boolean; off?: Pos; undo?: string; merge?: boolean } = {}
    ): boolean => {
      const cur = stRef.current
      if (!cur) return false
      // sections hug what is in them after every change; connectors to what went go too
      const next = pruneConnectors(fitFrames(fitVideoCards(fn(cur), videoAspectOf)))
      if (next === cur) return false
      if (o.undo) record(o.undo, cur, o.merge)
      if (o.flip)
        pendingFlip.current = { before: positionsOf(cur, o.off), stagger: !!o.stagger, off: o.off }
      stRef.current = next
      setStState(next)
      saveSoon()
      return true
    },
    [saveSoon, record, videoAspectOf, pendingFlip, setStState, stRef]
  )

  const onVideoAspect = useCallback(
    (id: number, ar: number): void => {
      const was = videoAspects.current[id]
      if (was !== undefined && Math.abs(was - ar) < 0.03) return
      videoAspects.current[id] = ar
      edit((s) => s) // the change itself is the fit, in edit
    },
    [edit, videoAspects]
  )
  /** A card back to its natural size: its video's shape for a video, else the default (a click on its edge). */
  const fitCardSize = useCallback(
    (id: number): void => {
      const s = stRef.current
      const c = s?.cards.find((x) => x.id === id)
      if (!s || !c) return
      // already at it (the second click of a double click): no step to undo
      const n = fitVideoCards(resetCardSize(s, id), videoAspectOf).cards.find((x) => x.id === id)
      if (n && n.w === c.w && n.h === c.h && n.fit === c.fit) return
      edit((s0) => resetCardSize(s0, id), {
        flip: true,
        undo: videoAspectOf(c) !== null ? 'Fitted card' : 'Reset card size'
      })
    },
    [edit, videoAspectOf, stRef]
  )

  const pushUndo = useCallback(
    (label: string): void => {
      if (stRef.current) record(label, stRef.current)
    },
    [record, stRef]
  )
  /**
   * Go back `steps` steps (1: the last one); returns what the last of them was, or null when there is nothing to
   * take back. The board that comes back is matched to the tabs open now: a tab closed since is not brought back as a
   * card, and one opened since keeps its card.
   */
  const undo = useCallback(
    (steps = 1): string | null => {
      const cur = stRef.current
      const at = undoStack.current.length - steps
      if (steps < 1 || at < 0 || !cur) return null
      const top = undoStack.current[at]
      undoStack.current
        .splice(at)
        .reverse()
        .forEach((x) => x.revert?.())
      setUndoDepth(undoStack.current.length)
      pendingFlip.current = { before: positionsOf(cur), stagger: false }
      const back = pruneConnectors(fitFrames(syncTabs(top.state, lite()).state))
      stRef.current = back
      setStState(back)
      saveSoon()
      return top.label
    },
    [saveSoon, lite, pendingFlip, setStState, setUndoDepth, stRef, undoStack]
  )

  const clearDrag = (): void => {
    root.current
      ?.querySelectorAll<HTMLElement>('[data-cid],[data-fid],[data-nid],[data-splitbox]')
      .forEach((el) => {
        // what was let go settles on its own (lift.ts) and lets go of its styles when it lands
        if (owned(el)) return
        el.style.translate = ''
        el.removeAttribute('data-lift')
      })
    root.current?.querySelectorAll('.drop').forEach((el) => el.classList.remove('drop'))
  }

  /** The board as last laid out, and its cards' and notes' elements then: what a change took away leaves from them. */
  const shownState = useRef<CanvasState | null>(null)
  const shownEls = useRef(new Map<string, HTMLElement>())

  /**
   * Cards and notes that left the board (closed, removed) go out where they were: their last element, put back for a
   * moment, shrinks a little and fades (spring `exit`), while what fills their place glides in.
   */
  const leaveGone = (was: CanvasState, now: CanvasState): void => {
    const l = layer.current
    if (!l || reduced) return
    const have = new Set([...now.cards.map((c) => `c${c.id}`), ...now.notes.map((n) => `n${n.id}`)])
    const gone = [...was.cards.map((c) => `c${c.id}`), ...was.notes.map((n) => `n${n.id}`)].filter(
      (k) => !have.has(k)
    )
    if (gone.length === 0 || gone.length > 24) return
    const before = l.querySelector('[data-cid],[data-nid]')
    const exit = springCurve(SPRINGS.exit)
    for (const key of gone) {
      const el = shownEls.current.get(key)
      if (!el || el.isConnected) continue
      // no longer the board's: nothing finds it, nothing hits it
      el.removeAttribute('data-cid')
      el.removeAttribute('data-nid')
      el.classList.remove('sel', 'fresh')
      el.removeAttribute('data-lift')
      el.removeAttribute('data-front')
      el.classList.add('cv-gone')
      el.setAttribute('aria-hidden', 'true')
      el.inert = true
      el.querySelectorAll('video,audio').forEach((m) => (m as HTMLMediaElement).pause())
      l.insertBefore(el, before)
      const a = el.animate(
        [
          { opacity: 1, scale: '1' },
          { opacity: 0, scale: '0.9' }
        ],
        { duration: lowFx() ? 140 : 200, easing: exit.easing, fill: 'forwards' }
      )
      const done = (): void => el.remove()
      a.finished.then(done, done)
    }
  }

  // After a state change: put dragged things back to rest, and glide everything that moved from where it was.
  useLayoutEffect(() => {
    updateVisible(vp.get())
    const was = shownState.current
    shownState.current = st
    if (was && st && was !== st && phaseRef.current === 'open') leaveGone(was, st)
    // the elements now, for the next change's leavers (no layout read: attributes only)
    const els = new Map<string, HTMLElement>()
    root.current?.querySelectorAll<HTMLElement>('[data-cid],[data-nid]').forEach((el) => {
      els.set(el.dataset.cid ? `c${el.dataset.cid}` : `n${el.dataset.nid}`, el)
    })
    shownEls.current = els
    const p: { before: Pos; stagger: boolean; off?: Pos } | null =
      pendingFlip.current ?? (flyRef.current ? { before: new Map(), stagger: false } : null)
    pendingFlip.current = null
    if (!p || !st) return
    clearDrag()
    if (!root.current) return
    const after = positionsOf(st)
    // what was let go (or is still settling) stays where it is on screen while its place changes under it
    for (const el of root.current.querySelectorAll<HTMLElement | SVGElement>(
      '[data-cid],[data-fid],[data-nid],[data-splitbox],.cv-marks [data-mid]:not([data-mh])'
    )) {
      if (!owned(el)) continue
      const key = keyOf(el)
      const from = key ? p.before.get(key) : undefined
      const to = key ? after.get(key) : undefined
      const held = key ? p.off?.get(key) : undefined
      if (from && to) rebase(el, from.x - (held?.x ?? 0) - to.x, from.y - (held?.y ?? 0) - to.y)
    }
    if (reduced) return
    const fly = flyRef.current
    flyRef.current = null
    const prompt = promptRef.current?.closest('.cv-prompt')?.getBoundingClientRect()
    // a stagger ripples in order, a frame apart: sections in turn with their cards, then top to bottom
    const turn = new Map(st.frames.map((f, i) => [f.id, i]))
    const frameOfCard = new Map(st.cards.map((c) => [c.id, c.frame]))
    const turnOf = (el: HTMLElement): number => {
      const fid = el.dataset.fid ?? frameOfCard.get(Number(el.dataset.cid))
      return fid ? (turn.get(fid) ?? 0) : 0
    }
    const moves: Array<{
      el: HTMLElement | null
      key: string
      dx: number
      dy: number
      order: number
      /** The GPU layer draws it (a section's fill, a card that is not an element): it glides there too. */
      gl: boolean
    }> = []
    /** Cards whose element draws its own picture now (not the GPU layer's, see useFarView). */
    const shownCards = new Set<string>()
    const born: HTMLElement[] = []
    // What is out of sight where it starts and where it lands is not animated: it moves unseen, and each animated
    // card is a layer of its own for the compositor to raster (Tidy moving 120 cards held frames of 100+ ms).
    const v = vp.get()
    const { w: vw, h: vh } = size()
    const margin = 160 / v.k
    const sight = {
      l: -v.x / v.k - margin,
      t: -v.y / v.k - margin,
      r: (vw - v.x) / v.k + margin,
      b: (vh - v.y) / v.k + margin
    }
    const seen = (x: number, y: number, w: number, h: number): boolean =>
      x < sight.r && x + w > sight.l && y < sight.b && y + h > sight.t
    const sizes = sizesOf(st)
    root.current
      .querySelectorAll<HTMLElement>('[data-cid],[data-fid],[data-nid],[data-splitbox]')
      .forEach((el) => {
        const key = keyOf(el)
        const to = key && after.get(key)
        if (!key || !to || owned(el)) return
        const from = p.before.get(key)
        const flyAt = fly ? fly.indexOf(Number(el.dataset.cid)) : -1
        if (!from && flyAt >= 0 && prompt && el.dataset.cid) {
          // a result flies out of the prompt: small and near it first, then springs to its place
          const r = el.getBoundingClientRect()
          const k = vp.get().k
          const dx = (prompt.left + prompt.width / 2 - (r.left + r.width / 2)) / k
          const dy = (prompt.top + prompt.height / 2 - (r.top + r.height / 2)) / k
          el.animate(
            [
              { translate: `${dx}px ${dy}px`, scale: '0.12', opacity: 0 },
              { opacity: 1, offset: 0.25 },
              { translate: '0px 0px', scale: '1', opacity: 1 }
            ],
            {
              duration: 720,
              easing: 'cubic-bezier(0.2, 1.18, 0.32, 1)',
              delay: 40 + flyAt * 70,
              fill: 'backwards'
            }
          )
          return
        }
        if (!from) {
          // a fresh card has its own entrance (.fresh); a section or a split box has none
          if (!el.classList.contains('fresh') && !el.dataset.fid) born.push(el)
          return
        }
        const dx = from.x - to.x
        const dy = from.y - to.y
        if (dx === 0 && dy === 0) return
        const { w, h } = sizes.get(key) ?? { w: CARD_W, h: CARD_H }
        if (!seen(to.x, to.y, w, h) && !seen(from.x, from.y, w, h)) return
        // its picture drawn by the GPU layer (useFarView): the layer glides that, the element its words and buttons
        const drawn = el.hasAttribute('data-pic')
        if (el.dataset.cid && !drawn) shownCards.add(key)
        moves.push({
          el,
          key,
          dx,
          dy,
          order: turnOf(el) * 1e7 + to.y * 1e3 + to.x / 1e3,
          // a section's fill, or a card whose picture the layer draws
          gl: !!el.dataset.fid || drawn
        })
      })
    // the cards the GPU layer draws have no element: they glide there alone, in the same order and time
    if (farBridge.glide) {
      const moving = new Set(moves.map((m) => m.key))
      for (const c of st.cards) {
        const key = `c${c.id}`
        if (shownCards.has(key) || moving.has(key)) continue
        const from = p.before.get(key)
        const to = after.get(key)
        if (!from || !to) continue
        const dx = from.x - to.x
        const dy = from.y - to.y
        if (dx === 0 && dy === 0) continue
        const w = c.w ?? CARD_W
        const h = c.h ?? CARD_H
        if (!seen(to.x, to.y, w, h) && !seen(from.x, from.y, w, h)) continue
        const t = c.frame ? (turn.get(c.frame) ?? 0) : 0
        moves.push({ el: null, key, dx, dy, order: t * 1e7 + to.y * 1e3 + to.x / 1e3, gl: true })
      }
      // so do sections far off screen, which have no element on a large board (BoardLayer mounts those near it)
      const framed = new Set<string>()
      for (const el of root.current.querySelectorAll<HTMLElement>('.cv-frame[data-fid]'))
        framed.add(el.dataset.fid ?? '')
      for (const f of st.frames) {
        const key = `f${f.id}`
        if (framed.has(f.id) || moving.has(key)) continue
        const from = p.before.get(key)
        const to = after.get(key)
        if (!from || !to) continue
        const dx = from.x - to.x
        const dy = from.y - to.y
        if (dx === 0 && dy === 0) continue
        if (!seen(to.x, to.y, f.w, f.h) && !seen(from.x, from.y, f.w, f.h)) continue
        const t = turn.get(f.id) ?? 0
        moves.push({ el: null, key, dx, dy, order: t * 1e7 + to.y * 1e3 + to.x / 1e3, gl: true })
      }
    }
    // a group moves without overshoot (smooth); staggered, the later ones are quicker so all land together
    const natural = settleMs(SPRINGS.smooth)
    if (p.stagger) moves.sort((a, b) => a.order - b.order)
    const last = p.stagger ? staggerDelay(moves.length - 1) : 0
    const glMoves: Array<{ key: string; dx: number; dy: number; delay: number; dur: number }> = []
    const fxScale = lowFx() ? 0.8 : 1
    moves.forEach((m, i) => {
      const delay = p.stagger ? staggerDelay(i) : 0
      const dur = natural + last - delay
      if (m.el) glide(m.el, m.key, m.dx, m.dy, { delay, dur })
      // the same time as glide() gives the element (its efficient-mode scale and floor)
      if (m.gl)
        glMoves.push({ key: m.key, dx: m.dx, dy: m.dy, delay, dur: Math.max(80, dur * fxScale) })
    })
    if (glMoves.length) farBridge.glide?.(glMoves)
    // something new on the board grows into place, a little bouncy
    born.forEach((el, i) => {
      const delay = p.stagger ? staggerDelay(i) : 0
      springAnimate(el, [{ scale: '0.85' }, { scale: '1' }], 'bouncy', { delay })
      el.animate([{ opacity: 0 }, { opacity: 1 }], {
        duration: 160,
        easing: 'ease-out',
        delay,
        fill: 'backwards'
      })
    })
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [st])
  return { edit, record, undo, pushUndo, fitCardSize, onVideoAspect }
}
