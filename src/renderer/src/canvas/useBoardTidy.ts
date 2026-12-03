import { useCallback, useRef, type Dispatch, type SetStateAction, type RefObject } from 'react'
import {
  boundsOf,
  fitView,
  tidy,
  type CanvasState,
  type TabLite,
  type Viewport
} from '@shared/ai/canvas'
import { contentBoxes } from '@shared/ai/canvasMarks'
import {
  type Pos,
  TIDY_GLIDE_MS,
  NAME_WAIT_MS,
  TIDY_WAIT_MS,
  type Named,
  withNames,
  BAR_ROOM,
  layoutKey
} from './boardShared'

/** Names from the model for frames the board just made, and tidying up. */
export function useBoardTidy({
  setNaming,
  spaceId,
  stRef,
  edit,
  setToast,
  setBusy,
  lite,
  size,
  vp
}: {
  setNaming: Dispatch<SetStateAction<number>>
  spaceId: number
  stRef: RefObject<CanvasState | null>
  edit: (
    fn: (s: CanvasState) => CanvasState,
    o?: { flip?: boolean; stagger?: boolean; off?: Pos; undo?: string; merge?: boolean }
  ) => boolean
  setToast: Dispatch<
    SetStateAction<{ text: string; undo?: () => void; label?: string; key: number } | null>
  >
  setBusy: Dispatch<SetStateAction<boolean>>
  lite: () => TabLite[]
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
}): {
  reopen: RefObject<number | null>
  nameFrames: (ids: string[]) => Promise<void>
  runTidy: (rearrange?: boolean) => Promise<void>
} {
  /** The model's names for these sections of `s` (one call names them all: a call each kept it busy for seconds). */
  const askNames = useCallback(
    async (s: CanvasState, ids: string[]): Promise<Named> => {
      const todo = s.frames.filter((f) => ids.includes(f.id) && !f.pinned && f.kind === 'topic')
      if (todo.length === 0) return new Map()
      setNaming((n) => n + 1)
      const names = await window.api.canvas
        .names(
          spaceId,
          todo.map((f) => s.cards.filter((c) => c.frame === f.id).map((c) => c.id))
        )
        .catch(() => [] as (string | null)[])
        .finally(() => setNaming((n) => n - 1))
      return new Map(
        todo.flatMap((f, i) =>
          names[i] ? [[f.id, { was: f.name, name: names[i]! }] as const] : []
        )
      )
    },
    [spaceId, setNaming]
  )
  const nameFrames = useCallback(
    async (ids: string[]): Promise<void> => {
      const s = stRef.current
      if (!s) return
      const named = await askNames(s, ids)
      if (named.size) edit((cur) => withNames(cur, named))
    },
    [askNames, edit, stRef]
  )

  // ---- tidy up ----
  const tidying = useRef(false)
  // where everything stood after the last tidy: pressed again with nothing moved since, there is nothing to do
  const tidied = useRef('')
  const runTidy = useCallback(
    async (rearrange = false): Promise<void> => {
      // a second press while it runs would cluster and move everything again
      if (!stRef.current || tidying.current) return
      // nothing moved since the last tidy: say so, rather than pressing the button and seeing nothing happen
      const already = (): void => setToast({ text: 'Already tidy', label: 'Undo', key: Date.now() })
      if (layoutKey(stRef.current) === tidied.current) return already()
      tidying.current = true
      setBusy(true)
      const t0 = performance.now()
      let moved = true
      try {
        const res = await Promise.race([
          window.api.canvas.cluster(spaceId),
          new Promise<null>((r) => setTimeout(() => r(null), TIDY_WAIT_MS))
        ])
        const s0 = stRef.current
        if (!res) {
          moved = false
          setToast({ text: 'Tidy took too long. Try again in a moment.', key: Date.now() })
          return
        }
        if (!s0) return
        const before = new Set(s0.frames.map((f) => f.id))
        let planned = tidy(s0, lite(), res.groups, rearrange)
        // the plan is the board as it stands: it is already tidy
        if (layoutKey(planned) === layoutKey(s0)) {
          moved = false
          tidied.current = layoutKey(s0)
          already()
          return
        }
        const fresh = planned.frames
          .filter((f) => !before.has(f.id) && f.kind === 'topic')
          .map((f) => f.id)
        // One move, names and all: the model names the new sections while the light is up, and the board moves once
        // they are in. A slow model does not hold the board: after NAME_WAIT_MS it moves, and the names follow.
        let late: Promise<Named> | null = null
        if (fresh.length) {
          const asking = askNames(planned, fresh)
          const got = await Promise.race([
            asking,
            new Promise<null>((r) => setTimeout(() => r(null), NAME_WAIT_MS))
          ])
          if (got) planned = withNames(planned, got)
          else late = asking
        }
        const opts = { flip: true, stagger: true, undo: 'Arranged the board' }
        // the board changed while the names were coming: arrange what it is now, and name its new sections after
        if (stRef.current !== s0) {
          const was = new Set(stRef.current?.frames.map((f) => f.id))
          edit((s) => tidy(s, lite(), res.groups, rearrange), opts)
          late = null
          const now = stRef.current?.frames.filter((f) => !was.has(f.id) && f.kind === 'topic')
          if (now?.length) void nameFrames(now.map((f) => f.id))
        } else edit(() => planned, opts)
        if (late) void late.then((named) => named.size && edit((cur) => withNames(cur, named)))
        const next = stRef.current
        if (next) {
          tidied.current = layoutKey(next)
          const { w, h } = size()
          const vv = vp.get()
          const boxes = contentBoxes(next)
          const anyInSight = boxes.some(
            (b) =>
              (b.x + b.w) * vv.k + vv.x > 0 &&
              (b.y + b.h) * vv.k + vv.y > 0 &&
              b.x * vv.k + vv.x < w &&
              b.y * vv.k + vv.y < h
          )
          // the board's view moves with the cards, over the same time: one motion
          if (rearrange || !anyInSight)
            vp.animateTo(fitView(boundsOf(boxes), w, h - BAR_ROOM, 80, 1), TIDY_GLIDE_MS - 120)
        }
      } finally {
        // the light stays up for the whole glide, so the move and the light read as one gesture (none if nothing moved)
        if (moved)
          await new Promise((r) =>
            setTimeout(r, Math.max(0, TIDY_GLIDE_MS - (performance.now() - t0)))
          )
        tidying.current = false
        setBusy(false)
      }
    },
    [spaceId, edit, lite, askNames, nameFrames, vp, setBusy, setToast, stRef]
  )

  // the preview that was open when the board was last saved: it opens again once the board is up
  const reopen = useRef<number | null>(null)
  return { reopen, nameFrames, runTidy }
}
