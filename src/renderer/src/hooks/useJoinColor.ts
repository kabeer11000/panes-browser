import { useEffect, useRef, type RefObject } from 'react'
import { colorAt, inkOn, NO_EDGES, type PageEdges } from '@shared/edgeColor'

/** The translation an element is drawn with (a list sliding in), which its layout box does not have. */
function ownShift(el: HTMLElement): { x: number; y: number } {
  const t = getComputedStyle(el).transform
  if (!t || t === 'none') return { x: 0, y: 0 }
  const m = new DOMMatrixReadOnly(t)
  return { x: m.m41, y: m.m42 }
}

/**
 * Where a row of the list sits on screen along `edge`'s axis once settled: its layout place, without the transforms
 * rows and the list are animated with (a fold, a reorder, a list sliding in), so one reading gives where it comes to
 * rest. The page and whatever holds the list are taken as they are.
 */
function settledSpan(
  list: HTMLElement,
  row: HTMLElement,
  edge: JoinEdge
): { start: number; end: number } {
  if (row.offsetParent !== list) {
    const r = row.getBoundingClientRect()
    return edge === 'left' ? { start: r.top, end: r.bottom } : { start: r.left, end: r.right }
  }
  const l = list.getBoundingClientRect()
  const shift = ownShift(list)
  const start =
    edge === 'left'
      ? l.top - shift.y + list.clientTop + row.offsetTop - list.scrollTop
      : l.left - shift.x + list.clientLeft + row.offsetLeft - list.scrollLeft
  return { start, end: start + (edge === 'left' ? row.offsetHeight : row.offsetWidth) }
}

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
  // where the colour is set, kept in a ref of its own: it is written to, the element handed in is only read
  const host = useRef<HTMLElement | null>(null)
  useEffect(() => {
    const list = listRef.current
    if (!enabled || !list) return
    host.current = (scope && list.closest<HTMLElement>(scope)) || list
    const join = (c: string | null): void => {
      const h = host.current
      if (!h) return
      if (c) {
        h.style.setProperty('--join', c)
        h.dataset.joinInk = inkOn(c) // the title stays readable on the page's colour, whatever the theme
      } else {
        h.style.removeProperty('--join')
        delete h.dataset.joinInk
      }
    }
    const paint = (): void => {
      // a split with the tab you are on in it joins as one block: its middle; else the tab you are on
      const block = [...list.querySelectorAll<HTMLElement>(ROWS[edge].block)]
      const rows =
        block.length > 0 ? block : [...list.querySelectorAll<HTMLElement>(ROWS[edge].one)]
      if (rows.length === 0) return
      const mid =
        (settledSpan(list, rows[0], edge).start +
          settledSpan(list, rows[rows.length - 1], edge).end) /
        2
      // none there (a blank tab, the window's own page): the page background stands in (CSS)
      join(colorAt(edge === 'left' ? edges.current.left : edges.current.top, mid))
    }
    // The rows may still be moving when the key changes or the runs arrive: neighbours fold in or out, the sidebar
    // slides in after the tab layout changed. The tab is read where it settles (settledSpan), and read again whenever
    // the list or a row changes size or rows come and go (as the glider follows it), not on every frame for a while.
    const settle = paint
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
    // the list resized (the sidebar opening, the window), or a row: one folding in or out moves those after it
    const ro = new ResizeObserver(settle)
    ro.observe(list, { box: 'border-box' })
    const watch = (): void => {
      for (const child of list.children) ro.observe(child)
    }
    watch()
    // rows mounted or unmounted (a tab opened, a windowed list scrolled)
    const mo = new MutationObserver(() => {
      watch()
      settle()
    })
    mo.observe(list, { childList: true })
    list.addEventListener('scroll', paint, { passive: true })
    list.addEventListener('transitionend', settle)
    list.addEventListener('animationend', settle)
    window.addEventListener('resize', settle)
    settle()
    return () => {
      alive = false
      off()
      ro.disconnect()
      mo.disconnect()
      list.removeEventListener('scroll', paint)
      list.removeEventListener('transitionend', settle)
      list.removeEventListener('animationend', settle)
      window.removeEventListener('resize', settle)
      join(null)
      host.current = null
    }
  }, [listRef, key, enabled, edge, scope])
}
