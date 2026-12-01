// The board's refs reach this hook as parameters, where the React Compiler's checks cannot tell they are refs: they
// flag writes to `.current` (and what hangs off it) as render-time mutation. These checks never ran on this code
// while it was inside the Canvas component, so turning them off here keeps the lint as it was.
/* eslint-disable react-hooks/immutability */
import {
  startTransition,
  useCallback,
  useEffect,
  useLayoutEffect,
  useRef,
  type RefObject,
  type Dispatch,
  type SetStateAction
} from 'react'
import { CARD_H, CARD_W, type CanvasState, type Viewport } from '@shared/ai/canvas'
import { cardsIn, sweptView, worldView } from '@shared/boardView'
import { SpatialIndex } from '@shared/farView'
import { cullArea, type Rect } from '@shared/boardCull'
import { farBridge } from './farBridge'
import { boardMoving, onBoardMotion } from './boardMotion'
import { isMirror } from '@shared/share/doc'
import { fullPic } from './pics'
import { setBoardLod } from './boardLod'
import { sharpWidth } from '@shared/sharpPicture'
import {
  type Phase,
  MARGIN,
  VIS_MOVING_MS,
  LOD_K,
  WORDS_K,
  SAVE_MS,
  SAVE_SHARED_MS
} from './boardShared'

/** Visibility: only cards near the screen are mounted. */
export function useBoardVisibility({
  stRef,
  size,
  setVis,
  lastView,
  inViewTimer,
  spaceIdRef,
  thumbsRef,
  setOnScreen,
  saveTimer,
  savePending,
  phaseRef,
  spaceId,
  bootRef,
  expandedNow,
  sharedRef,
  setStState,
  setZoomPct,
  setLod,
  setWordsOff,
  moveRef,
  prepareRef,
  wantDom,
  setCull
}: {
  stRef: RefObject<CanvasState | null>
  size: () => { w: number; h: number }
  setVis: Dispatch<SetStateAction<Set<number>>>
  lastView: RefObject<Viewport | null>
  inViewTimer: RefObject<number | undefined>
  spaceIdRef: RefObject<number>
  thumbsRef: RefObject<Record<number, string>>
  setOnScreen: Dispatch<SetStateAction<Set<number>>>
  saveTimer: RefObject<number | undefined>
  savePending: RefObject<boolean>
  phaseRef: RefObject<Phase>
  spaceId: number
  bootRef: RefObject<string>
  expandedNow: RefObject<number | null>
  sharedRef: RefObject<boolean>
  setStState: Dispatch<SetStateAction<CanvasState | null>>
  setZoomPct: Dispatch<SetStateAction<number>>
  setLod: Dispatch<SetStateAction<boolean>>
  /** The board too far out to read its cards' words (WORDS_K). */
  setWordsOff: Dispatch<SetStateAction<boolean>>
  moveRef: RefObject<(v: Viewport) => void>
  /** Set here: called with where a motion will come to rest (Camera.restingView), to mount the cards on its way. */
  prepareRef: RefObject<(rest: Viewport) => void>
  /** Whether a card in view should be an element (the GPU layer draws the others, see useFarView). */
  wantDom: RefObject<(id: number) => boolean>
  /** The area around the screen the board's sections, notes and drawings are mounted in (see boardCull). */
  setCull?: Dispatch<SetStateAction<Rect | null>>
}): {
  saveSoon: () => void
  updateVisible: (v: Viewport) => void
  /** Work the mounted cards out again now (what wantDom says changed). */
  refresh: () => void
  zoomText: RefObject<HTMLSpanElement | null>
} {
  /** Where the board was when the mounted cards were last worked out (see updateVisible). */
  /** The set of cards last asked to be mounted (vis, once the transition lands). */
  const visAsked = useRef<Set<number>>(new Set())
  const visAskedAt = useRef(0)
  const visLater = useRef<number | undefined>(undefined)
  const updateVisibleRef = useRef<(v: Viewport) => void>(() => undefined)
  /** Every card by where it is (full card boxes), and each one's place in the board's order: made once per cards. */
  const allIndex = useRef<{
    cards: CanvasState['cards']
    index: SpatialIndex<CanvasState['cards'][number] & { w: number; h: number }>
    order: Map<number, number>
  } | null>(null)
  const cardIndex = (cards: CanvasState['cards']): NonNullable<typeof allIndex.current> => {
    const have = allIndex.current
    if (have && have.cards === cards) return have
    const made = {
      cards,
      index: new SpatialIndex(cards.map((c) => ({ ...c, w: c.w ?? CARD_W, h: c.h ?? CARD_H }))),
      order: new Map(cards.map((c, i) => [c.id, i]))
    }
    allIndex.current = made
    return made
  }
  const cullNow = useRef<Rect | null>(null)
  const visAt = useRef<{
    x: number
    y: number
    k: number
    cards: CanvasState['cards']
    w: number
    h: number
  } | null>(null)
  const updateVisible = useCallback(
    (v: Viewport): void => {
      const s = stRef.current
      const { w, h } = size()
      if (!s || w === 0) return
      const view = worldView(v, w, h, MARGIN)
      // the cards to keep mounted change only once the board has moved a fair way (the margin is far wider than this):
      // not worked out again every frame of a pan
      const was = visAt.current
      const near =
        was !== null &&
        was.k === v.k &&
        Math.abs(was.x - v.x) < 64 &&
        Math.abs(was.y - v.y) < 64 &&
        was.cards === s.cards &&
        was.w === w &&
        was.h === h
      if (!near) visAt.current = { x: v.x, y: v.y, k: v.k, cards: s.cards, w, h }
      const next = new Set<number>()
      // with the GPU layer, only the cards it cannot draw and the ones in use can be elements: those alone are asked
      // about, not every card on the board each frame of a zoom
      for (const c of near ? [] : (farBridge.domCandidates?.(s) ?? s.cards)) {
        const cw = c.w ?? CARD_W
        const ch = c.h ?? CARD_H
        if (
          c.x < view.x + view.w &&
          c.x + cw > view.x &&
          c.y < view.y + view.h &&
          c.y + ch > view.y &&
          wantDom.current(c.id)
        )
          next.add(c.id)
      }
      // cards coming into view mount at low priority: rendering them yields to the pan's frames instead of stalling
      // one (a re-render of the board mid-pan was a visible hitch). Asked for only when the set really changes: a
      // zoom recomputes it every frame, and each request was a board render queued for nothing.
      const asked = visAsked.current
      // While the board moves, the set only grows: a card coming into view mounts, one leaving stays until the board
      // settles (then this runs again, exactly). A zoom changed the set nearly every step, and each change rendered the
      // whole board again: 28 renders in 30 wheel steps. Growth is asked for at most every VIS_MOVING_MS, the rest at rest.
      const moving = boardMoving()
      // the sections, notes and drawings mounted: around the screen, moved only once the view leaves that area
      if (setCull) {
        const area = cullArea(cullNow.current, view, 0.5, !moving)
        if (area !== cullNow.current) {
          cullNow.current = area
          startTransition(() => setCull(area))
        }
      }
      const want = moving ? new Set([...asked, ...next]) : next
      if (!near && !(asked.size === want.size && [...want].every((i) => asked.has(i)))) {
        const now = performance.now()
        if (!moving || now - visAskedAt.current >= VIS_MOVING_MS) {
          visAskedAt.current = now
          visAsked.current = want
          startTransition(() => setVis(want))
        } else {
          // the growth comes a moment later, all at once (still while it moves, so nothing new pops in late)
          window.clearTimeout(visLater.current)
          visLater.current = window.setTimeout(() => {
            visAt.current = null // worked out again, not skipped as near
            updateVisibleRef.current(lastView.current ?? v)
          }, VIS_MOVING_MS)
        }
      }
      // main takes fresh pictures only of the tabs on screen; told once the view has settled
      window.clearTimeout(inViewTimer.current)
      inViewTimer.current = window.setTimeout(() => {
        // from the index of where the cards are, in the board's order (the sharper pictures below go in that order)
        const all = cardIndex(stRef.current?.cards ?? [])
        const inSight = all.index
          .within(view)
          .filter((c) => c.id > 0 || isMirror(c.id))
          .sort((a, b) => (all.order.get(a.id) ?? 0) - (all.order.get(b.id) ?? 0))
        // this person's tabs (main pictures them); the others' tabs count as on screen here too (their live picture)
        const shown = new Set(inSight.filter((c) => c.id > 0).map((c) => c.id))
        const seen = new Set(inSight.map((c) => c.id))
        window.api.canvas.inView?.(spaceIdRef.current, [...shown])
        // cards zoomed in on, wider on screen than their pictures: sharper pictures of their pages (main takes them
        // one at a time, out of sight)
        const dpr = window.devicePixelRatio || 1
        const sharpen: Array<{ id: number; width: number }> = []
        for (const c of inSight) {
          if (!shown.has(c.id)) continue
          const src = thumbsRef.current[c.id]
          const have = src ? (fullPic(src)?.naturalWidth ?? 0) : 0
          // the picture sits inside the card's 8 px edge
          const width = sharpWidth(((c.w ?? CARD_W) - 16) * v.k * dpr, have)
          if (width) sharpen.push({ id: c.id, width })
        }
        if (sharpen.length) window.api.canvas.sharpen?.(sharpen.slice(0, 8))
        setOnScreen((prev) =>
          prev.size === seen.size && [...seen].every((i) => prev.has(i)) ? prev : seen
        )
      }, 300)
    },
    [inViewTimer, lastView, setOnScreen, setVis, spaceIdRef, stRef, thumbsRef, setCull]
  )

  const saveNow = useCallback((): void => {
    window.clearTimeout(saveTimer.current)
    savePending.current = false
    const s = stRef.current
    if (s && phaseRef.current !== 'loading') {
      window.api.canvas.save(spaceId, {
        ...s,
        boot: bootRef.current,
        view: lastView.current,
        open: expandedNow.current
      })
    }
  }, [spaceId, bootRef, expandedNow, lastView, phaseRef, savePending, saveTimer, stRef])
  const saveSoon = useCallback((): void => {
    window.clearTimeout(saveTimer.current)
    savePending.current = true
    saveTimer.current = window.setTimeout(saveNow, sharedRef.current ? SAVE_SHARED_MS : SAVE_MS)
  }, [saveNow, savePending, saveTimer, sharedRef])

  // A shared space's board changed elsewhere (main/share.ts). With an edit of its own not yet sent, this board sends
  // it first and lets the board from there go: main merges the two and sends them back. Otherwise it is taken as it
  // is (no undo step, no motion), and main is told which board this one now is.
  useEffect(
    () =>
      window.api.canvas.onRemote?.((id, next, n) => {
        if (id !== spaceId || phaseRef.current === 'loading') return
        if (savePending.current) return saveNow()
        const cur = stRef.current
        if (!cur) return
        const s = { ...next, view: cur.view }
        stRef.current = s
        setStState(s)
        window.api.share?.took(spaceId, n)
      }),
    [spaceId, saveNow, phaseRef, savePending, setStState, stRef]
  )

  useLayoutEffect(() => {
    updateVisibleRef.current = updateVisible
  })
  // A motion heading somewhere (a fling, a glide to a card): the cards on its way mount now, at its start, in one
  // low-priority render. Asked for in steps while it moved (VIS_MOVING_MS), each step mounted cards mid-glide (their
  // pictures decoding, React committing) and dropped frames right in the glide.
  useLayoutEffect(() => {
    prepareRef.current = (rest: Viewport): void => {
      const s = stRef.current
      const now = lastView.current
      const { w, h } = size()
      if (!s || !now || w === 0 || !boardMoving()) return
      const path = sweptView(worldView(now, w, h, MARGIN), worldView(rest, w, h, MARGIN))
      const asked = visAsked.current
      const add = cardsIn(farBridge.domCandidates?.(s) ?? s.cards, path, CARD_W, CARD_H).filter(
        (id) => !asked.has(id) && wantDom.current(id)
      )
      if (add.length === 0) return
      const want = new Set([...asked, ...add])
      visAskedAt.current = performance.now()
      visAsked.current = want
      startTransition(() => setVis(want))
    }
  })
  // The zoom as React state (the label, card detail, live video sizes) changes only once the board settles: set every
  // frame of a pinch it re-rendered the whole board each frame, and crossing LOD_K mid-pinch swapped every card's
  // pictures out and back in. While it moves only the board's transform changes, and the label is written directly.
  const zoomText = useRef<HTMLSpanElement>(null)
  const commitZoom = useCallback(
    (v: Viewport): void => {
      setZoomPct(Math.round(v.k * 100))
      // every card on the board renders again for it: at low priority, so the next touch or wheel is not held up by it
      // the parts of cards that change with it read it directly (boardLod): no card renders again for it
      setBoardLod(v.k < LOD_K)
      startTransition(() => {
        setLod(v.k < LOD_K)
        setWordsOff(v.k < WORDS_K)
      })
    },
    [setLod, setWordsOff, setZoomPct]
  )
  useEffect(
    () =>
      onBoardMotion((m) => {
        if (m || !lastView.current) return
        commitZoom(lastView.current)
        // at rest: the cards on screen exactly (while it moved, the set only grew)
        window.clearTimeout(visLater.current)
        visAt.current = null
        updateVisible(lastView.current)
      }),
    [commitZoom, updateVisible, lastView]
  )
  const onMove = useCallback(
    (v: Viewport): void => {
      lastView.current = v
      updateVisible(v)
      // only when the number changes, and into the text node it has: setting textContent each frame replaced the
      // node every frame of a pan, a layout and a :has() check of the toolbar and the board each time
      const zt = zoomText.current
      if (zt) {
        const pct = `${Math.round(v.k * 100)}%`
        const node = zt.firstChild
        if (node && node.nodeType === Node.TEXT_NODE) {
          if (node.nodeValue !== pct) node.nodeValue = pct
        } else if (zt.textContent !== pct) zt.textContent = pct
      }
      if (!boardMoving()) commitZoom(v)
      saveSoon()
    },
    [updateVisible, saveSoon, commitZoom, lastView]
  )
  useEffect(() => {
    moveRef.current = onMove
  }, [onMove, moveRef])
  const refresh = useCallback((): void => {
    const v = lastView.current
    if (!v) return
    visAt.current = null // worked out again, not skipped as near
    updateVisibleRef.current(v)
  }, [lastView])
  return { saveSoon, updateVisible, refresh, zoomText }
}
