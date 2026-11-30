import { useEffect, useRef, type RefObject } from 'react'
import { colorAt, inkOn, NO_EDGES, type PageEdges } from '@shared/edgeColor'

/** How long after a change the tab's colour keeps being read again while the rows settle (cf. useGlider). */
const FOLLOW_MS = 600

/** Where the tabs sit against the page: side tabs meet its left edge, top tabs its top edge. */
export type JoinEdge = 'left' | 'top'

const ROWS: Record<JoinEdge, { block: string; one: string }> = {
  left: { block: '.tab-row.pair-active', one: '.tab-row.active' },
  // a split joins the pane under the tab you are on, so the top tabs read the colour at that tab only
  top: { block: '.htab.active', one: '.htab.active' }
}

/**
 * The colour of the page beside the active tab, as `--join` on `scope` (the tab list, or what holds the top tabs and
 * the toolbar under them): the tab (and a split's rows as one block) is painted in it and flows into the page with no
 * rim between (redesign.css, .tabs-join and .tabs-join-top). Main samples the pages' edges (shared/edgeColor.ts) and
 * pushes the runs; this picks the run at the tab's middle whenever the runs, the tab you are on, the list's scroll or
 * the window change. Until a colour is known the CSS falls back to the page background.
 */
export function useJoinColor(
  listRef: RefObject<HTMLElement | null>,
  /** Changes whenever the active tab or the rows move (the same key the glider uses). */
  key: string,
  enabled: boolean,
  edge: JoinEdge = 'left',
  /** Where `--join` goes, found from the list (closest); the list itself when not given. */
  scope?: string
): void {
  const edges = useRef<PageEdges>(NO_EDGES)
  useEffect(() => {
    const list = listRef.current
    if (!enabled || !list) return
    const host = (scope && list.closest<HTMLElement>(scope)) || list
    const paint = (): void => {
      // a split with the tab you are on in it joins as one block: its middle; else the tab you are on
      const block = [...list.querySelectorAll<HTMLElement>(ROWS[edge].block)]
      const rows =
        block.length > 0 ? block : [...list.querySelectorAll<HTMLElement>(ROWS[edge].one)]
      if (rows.length === 0) return
      const a = rows[0].getBoundingClientRect()
      const b = rows[rows.length - 1].getBoundingClientRect()
      const c =
        edge === 'left'
          ? colorAt(edges.current.left, (a.top + b.bottom) / 2)
          : colorAt(edges.current.top, (a.left + b.right) / 2)
      if (!c) {
        // no page colour there (a blank tab, the window's own page): the page background stands in (CSS)
        host.style.removeProperty('--join')
        delete host.dataset.joinInk
        return
      }
      host.style.setProperty('--join', c)
      host.dataset.joinInk = inkOn(c) // the title stays readable on the page's colour, whatever the theme
    }
    // The rows are still moving when the key changes or the runs arrive: neighbours fold in or out, the sidebar slides
    // in after the tab layout changed. One look then reads the colour at a height the tab is about to leave, and it
    // stayed wrong until the next tab switch. So the tab is followed for a while, as the glider follows it.
    let raf = 0
    let until = 0
    const follow = (): void => {
      paint()
      raf = performance.now() < until ? requestAnimationFrame(follow) : 0
    }
    const settle = (): void => {
      until = performance.now() + FOLLOW_MS
      if (!raf) follow()
    }
    let alive = true
    void window.api.getEdges().then((e) => {
      if (!alive) return
      edges.current = e
      settle()
    })
    const off = window.api.onEdges((e) => {
      edges.current = e
      settle()
    })
    // the list resized (the sidebar opening, the window) or a row finished moving
    const ro = new ResizeObserver(settle)
    ro.observe(list, { box: 'border-box' })
    list.addEventListener('scroll', paint, { passive: true })
    list.addEventListener('transitionend', settle)
    list.addEventListener('animationend', settle)
    window.addEventListener('resize', settle)
    settle()
    return () => {
      alive = false
      cancelAnimationFrame(raf)
      off()
      ro.disconnect()
      list.removeEventListener('scroll', paint)
      list.removeEventListener('transitionend', settle)
      list.removeEventListener('animationend', settle)
      window.removeEventListener('resize', settle)
      host.style.removeProperty('--join')
      delete host.dataset.joinInk
    }
  }, [listRef, key, enabled, edge, scope])
}
