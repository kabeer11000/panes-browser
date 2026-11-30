import { useCallback, useRef } from 'react'

/**
 * A ref callback that keeps an element's own width in its `--self-w`, for CSS that places it by its size (see
 * .cv.docked in ask.css: a centred bar that slides aside only as far as it must to clear the side panel). A callback,
 * so an element that comes and goes (the tab strip) is measured each time it is put on screen.
 *
 * The width comes from the ResizeObserver only, never read on the spot: reading offsetWidth while React commits
 * forced a layout of the whole board, 20-60 ms each time the preview opened or closed. The observer reports once
 * after layout and before paint, so the first frame already has the value.
 */
export function useSelfWidth<T extends HTMLElement>(): (el: T | null) => void {
  const ro = useRef<ResizeObserver | null>(null)
  return useCallback((el: T | null) => {
    ro.current?.disconnect()
    ro.current = null
    if (!el) return
    ro.current = new ResizeObserver((entries) => {
      const e = entries[entries.length - 1]
      const w = e.borderBoxSize?.[0]?.inlineSize ?? e.contentRect.width
      el.style.setProperty('--self-w', `${Math.round(w)}px`)
    })
    ro.current.observe(el)
  }, [])
}
