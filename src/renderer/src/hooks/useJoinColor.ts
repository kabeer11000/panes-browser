import { useEffect, useRef, type RefObject } from 'react'
import { colorAt, inkOn, type EdgeRun } from '@shared/edgeColor'

/**
 * The colour of the page at the active tab's height, as `--join` on the tab list: the tab (and a split's rows as
 * one block) is painted in it and flows into the page with no rim between (redesign.css, .tabs-join). Main samples
 * the pages' left edge (shared/edgeColor.ts) and pushes the runs; this picks the run at the tab's middle whenever
 * the runs, the tab you are on, the list's scroll or the window change. Until a colour is known the CSS falls back
 * to the page background.
 */
export function useJoinColor(
  listRef: RefObject<HTMLElement | null>,
  /** Changes whenever the active tab or the rows move (the same key the glider uses). */
  key: string,
  enabled: boolean
): void {
  const runs = useRef<EdgeRun[]>([])
  useEffect(() => {
    const list = listRef.current
    if (!enabled || !list) return
    const paint = (): void => {
      // a split with the tab you are on in it joins as one block: its middle; else the tab you are on
      const block = [...list.querySelectorAll<HTMLElement>('.tab-row.pair-active')]
      const rows =
        block.length > 0 ? block : [...list.querySelectorAll<HTMLElement>('.tab-row.active')]
      if (rows.length === 0) return
      const top = rows[0].getBoundingClientRect().top
      const bottom = rows[rows.length - 1].getBoundingClientRect().bottom
      const c = colorAt(runs.current, (top + bottom) / 2)
      if (!c) {
        // no page colour there (a blank tab, the window's own page): the page background stands in (CSS)
        list.style.removeProperty('--join')
        delete list.dataset.joinInk
        return
      }
      list.style.setProperty('--join', c)
      list.dataset.joinInk = inkOn(c) // the title stays readable on the page's colour, whatever the theme
    }
    let alive = true
    void window.api.getEdges().then((r) => {
      if (!alive) return
      runs.current = r
      paint()
    })
    const off = window.api.onEdges((r) => {
      runs.current = r
      paint()
    })
    list.addEventListener('scroll', paint, { passive: true })
    window.addEventListener('resize', paint)
    paint()
    return () => {
      alive = false
      off()
      list.removeEventListener('scroll', paint)
      window.removeEventListener('resize', paint)
    }
  }, [listRef, key, enabled])
}
