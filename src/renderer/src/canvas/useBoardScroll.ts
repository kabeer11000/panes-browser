import {
  useEffect,
  useRef,
  useState,
  type Dispatch,
  type SetStateAction,
  type RefObject
} from 'react'
import { type Viewport } from '@shared/ai/canvas'
import type { Settings } from '@shared/types'
import {
  DEFAULT_GAIN,
  FreeScroll,
  PanResampler,
  SMOOTHING_DELAY_MS,
  foldIntoFling
} from '@shared/freeScroll'
import { DEFAULT_SETTINGS } from '@shared/settings'
import { GAIN_KEY, HELD_STALE_MS, type Phase, clamp } from './boardShared'

/** Free touchpad scrolling on Windows, and the wheel: pan, or zoom with Ctrl. */
export function useBoardScroll({
  setLiveCards,
  phase,
  vp,
  expandedRef,
  root,
  phaseRef,
  rootRect,
  measureRoot
}: {
  setLiveCards: Dispatch<SetStateAction<boolean>>
  phase: Phase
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
  expandedRef: RefObject<boolean>
  root: RefObject<HTMLDivElement | null>
  phaseRef: RefObject<Phase>
  rootRect: RefObject<{ left: number; top: number; w: number; h: number }>
  measureRoot: () => void
}): {
  previewSwipe: 'off' | 'edge' | 'easy'
  previewBar: 'top' | 'bottom'
  previewStyle: 'classic' | 'focus'
} {
  const free = useRef<FreeScroll | null>(null)
  /**
   * A two-finger gesture that began over the preview belongs to it to the end, even once the preview has gone (the
   * swipe that closes it): the board takes neither its frames nor the scroll Windows makes of it, until the fingers
   * lift and that scroll (with its coasting) has stopped. `quietAt`: the last wheel event let go by, for the gap.
   */
  const heldByPreview = useRef(false)
  const quietWheel = useRef(false)
  const quietAt = useRef(0)
  /** The last frame of a held gesture: a lift that never came (focus left mid-gesture) lets go after HELD_STALE_MS. */
  const heldAt = useRef(0)
  // how it feels (Settings, Touchpad on the board): read live, so a change applies to the next movement
  const feel = useRef({
    speed: DEFAULT_SETTINGS.touchpadSpeed,
    glide: DEFAULT_SETTINGS.touchpadGlide,
    smoothing: DEFAULT_SETTINGS.touchpadSmoothing
  })
  const [previewSwipe, setPreviewSwipe] = useState(DEFAULT_SETTINGS.previewSwipe)
  const [previewBar, setPreviewBar] = useState(DEFAULT_SETTINGS.previewBar)
  const [previewStyle, setPreviewStyle] = useState(DEFAULT_SETTINGS.previewStyle)
  useEffect(() => {
    const take = (s: Partial<Settings>): void => {
      setPreviewSwipe(s.previewSwipe ?? DEFAULT_SETTINGS.previewSwipe)
      setPreviewBar(s.previewBar ?? DEFAULT_SETTINGS.previewBar)
      setPreviewStyle(s.previewStyle ?? DEFAULT_SETTINGS.previewStyle)
      setLiveCards(s.liveCards ?? DEFAULT_SETTINGS.liveCards)
      feel.current = {
        speed: s.touchpadSpeed ?? DEFAULT_SETTINGS.touchpadSpeed,
        glide: s.touchpadGlide ?? DEFAULT_SETTINGS.touchpadGlide,
        smoothing: s.touchpadSmoothing ?? DEFAULT_SETTINGS.touchpadSmoothing
      }
    }
    void window.api.getSettings().then(take)
    return window.api.onSettings(take)
  }, [setLiveCards])
  useEffect(() => {
    if (phase !== 'open') return
    let stored = DEFAULT_GAIN
    try {
      stored = Number(localStorage.getItem(GAIN_KEY)) || DEFAULT_GAIN
    } catch {
      /* storage off: measure again */
    }
    // the motion goes on screen once a frame, resampled (see PanResampler), not report by report
    const smooth = new PanResampler()
    let frame = 0
    const tick = (frameAt: number): void => {
      const s = smooth.take(frameAt) // the frame's own time: steady, unlike when this callback got to run
      if (s.dx || s.dy) vp.panBy(s.dx, s.dy)
      frame = s.done ? 0 : requestAnimationFrame(tick)
    }
    const fs = new FreeScroll(
      {
        pan: (dx, dy, t) => {
          const { speed, smoothing } = feel.current
          smooth.minDelay = SMOOTHING_DELAY_MS[smoothing]
          smooth.push(t, dx * speed, dy * speed, performance.now())
          if (!frame) frame = requestAnimationFrame(tick)
        },
        fling: (vx, vy) => {
          // the fingers lifted: the glide starts where the board is drawn and carries the motion still to be shown
          // with it (shown at once, it was a jump right as the fingers left)
          cancelAnimationFrame(frame)
          frame = 0
          const { speed, glide } = feel.current
          const f = foldIntoFling({ x: vx * speed, y: vy * speed }, smooth.takeRemaining(), glide)
          if (f.pan.dx || f.pan.dy) vp.panBy(f.pan.dx, f.pan.dy)
          vp.fling(f.vx, f.vy, glide)
        },
        stop: () => vp.stop()
      },
      stored
    )
    let saved = fs.gain
    let live = true
    const ask = (): void =>
      void window.api.canvas.touchpad(true).then((ok) => {
        if (live) free.current = ok ? fs : null
      })
    ask()
    window.addEventListener('focus', ask) // another window's board may have taken the touchpad meanwhile
    let down = 0
    const off = window.api.canvas.onTouchpad((dx, dy, fingers, _y, at) => {
      // a preview covers the board: the fingers are for it (scrolling its page, or the swipe that closes it), to the
      // end of the gesture
      const now = performance.now()
      if (heldByPreview.current && now - heldAt.current > HELD_STALE_MS)
        heldByPreview.current = false
      if (expandedRef.current && fingers >= 2) heldByPreview.current = true
      if (heldByPreview.current) {
        heldAt.current = now
        if (fingers < 2) {
          heldByPreview.current = false
          quietWheel.current = true
          quietAt.current = performance.now()
        }
        return
      }
      // the board takes its layer as two fingers land, before it starts moving
      if (fingers >= 2 && down < 2) vp.warm()
      // the fingers came off: a pinch ends now, not after a pause in its steps
      if (fingers < 2 && down >= 2) vp.pinchLift()
      down = fingers
      // main's time for the report, on this page's clock (both count from the epoch)
      fs.touch({ dx, dy, fingers, t: at - performance.timeOrigin })
      if (fingers < 2 && fs.changed(saved)) {
        saved = fs.gain
        try {
          localStorage.setItem(GAIN_KEY, String(saved))
        } catch {
          /* fine: measured again next time */
        }
      }
    })
    return () => {
      live = false
      free.current = null
      cancelAnimationFrame(frame)
      off()
      window.removeEventListener('focus', ask)
      void window.api.canvas.touchpad(false)
    }
  }, [phase, vp, expandedRef])

  // ---- wheel: pan, or zoom with Ctrl (a pinch arrives as Ctrl + wheel) ----
  useEffect(() => {
    const el = root.current
    if (!el) return
    const wheel = (e: WheelEvent): void => {
      // what scrolls on its own: text boxes, the preview, the space editor, the board's menus and the side panels
      // (the assistant and the space chat)
      if ((e.target as HTMLElement).closest('textarea,.cv-expand,.space-popover,.cv-menu,.cv-dock'))
        return
      e.preventDefault()
      e.stopPropagation() // App turns Ctrl + wheel into the tab stack
      if (phaseRef.current !== 'open') return
      // the scroll of a gesture that was the preview's (see heldByPreview): let go by until it has stopped
      if (heldByPreview.current && performance.now() - heldAt.current < HELD_STALE_MS) return
      heldByPreview.current = false
      if (quietWheel.current) {
        const now = performance.now()
        const gap = now - quietAt.current
        quietAt.current = now
        if (gap < 150) return
        quietWheel.current = false
      }
      const unit = e.deltaMode === 1 ? 16 : 1
      if (
        free.current?.wheel(
          e.deltaX * unit,
          e.deltaY * unit,
          e.ctrlKey || e.metaKey,
          performance.now()
        )
      )
        return
      if (e.ctrlKey || e.metaKey) {
        if (rootRect.current.w === 0) measureRoot()
        const r = rootRect.current
        const d = e.deltaY * unit
        // a pinch reports fine fractional steps; a mouse wheel whole notches (chased on a spring either way, see
        // useViewport: smoothed toward the asked zoom about the cursor, giving a little past the limits)
        const pinch = e.deltaMode === 0 && (Math.abs(d) < 40 || !Number.isInteger(d))
        vp.wheelZoom(-clamp(d, -40, 40) * 0.0095, e.clientX - r.left, e.clientY - r.top, pinch)
      } else {
        const dx = e.shiftKey && e.deltaX === 0 ? e.deltaY : e.deltaX
        const dy = e.shiftKey && e.deltaX === 0 ? 0 : e.deltaY
        // a mouse's notch glides there; a touchpad's fine steps already come once a frame and move at once
        const notch =
          e.deltaMode !== 0 ||
          (Number.isInteger(dx) &&
            Number.isInteger(dy) &&
            Math.max(Math.abs(dx), Math.abs(dy)) >= 50)
        vp.wheelPan(-dx * unit, -dy * unit, notch)
      }
    }
    el.addEventListener('wheel', wheel, { passive: false })
    return () => el.removeEventListener('wheel', wheel)
  }, [vp, phaseRef, rootRect])
  return { previewSwipe, previewBar, previewStyle }
}
