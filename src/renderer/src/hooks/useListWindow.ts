import { useLayoutEffect, useState, type RefObject } from 'react'
import { snapView } from '@shared/windowing'

/** Pixels mounted beyond each end of the visible part of a list: room for a fast scroll and a drop hit-test. */
const MARGIN = 480
/** The mounted stretch moves in steps this long, so the list renders once per step of scrolling, not per pixel. */
const STEP = 240

export interface ListView {
  /** The stretch of the list's content worth mounting, in pixels from its scroll origin. */
  from: number
  to: number
  /** The list's flex gap and its padding before the first item, along its axis. */
  gap: number
  pad: number
}

const initial = (axis: 'x' | 'y'): ListView => ({
  from: 0,
  to: snapView(0, axis === 'y' ? window.innerHeight : window.innerWidth, MARGIN, STEP).to,
  gap: 0,
  pad: 0
})

/**
 * The part of a scrolling list (shared/windowing.ts) to mount: what is in view and a margin either side, read from
 * the list's scroll position and size. It changes only when that part moves by a step, not on every scroll event.
 * `reset` is anything that remounts the list (another space's tabs), so the new element is followed.
 */
export function useListWindow(
  ref: RefObject<HTMLElement | null>,
  axis: 'x' | 'y',
  reset?: unknown
): ListView {
  const [view, setView] = useState<ListView>(() => initial(axis))
  useLayoutEffect(() => {
    const el = ref.current
    if (!el) return
    let gap = 0
    let pad = 0
    const readStyle = (): void => {
      const cs = getComputedStyle(el)
      gap = parseFloat(axis === 'y' ? cs.rowGap : cs.columnGap) || 0
      pad = parseFloat(axis === 'y' ? cs.paddingTop : cs.paddingLeft) || 0
    }
    const update = (): void => {
      const start = axis === 'y' ? el.scrollTop : el.scrollLeft
      // a list not laid out (the sidebar hidden) has no size yet: the window's stands in
      const size =
        (axis === 'y' ? el.clientHeight : el.clientWidth) ||
        (axis === 'y' ? window.innerHeight : window.innerWidth)
      const { from, to } = snapView(start, size, MARGIN, STEP)
      setView((v) =>
        v.from === from && v.to === to && v.gap === gap && v.pad === pad
          ? v
          : { from, to, gap, pad }
      )
    }
    const measure = (): void => {
      readStyle()
      update()
    }
    measure()
    // a new size, or a new padding (side tabs joining the page pad the list)
    const ro = new ResizeObserver(measure)
    ro.observe(el)
    el.addEventListener('scroll', update, { passive: true })
    return () => {
      ro.disconnect()
      el.removeEventListener('scroll', update)
    }
  }, [ref, axis, reset])
  return view
}
