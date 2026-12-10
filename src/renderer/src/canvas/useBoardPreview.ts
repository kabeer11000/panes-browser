import {
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type Dispatch,
  type SetStateAction,
  type RefObject
} from 'react'
import {
  CARD_H,
  CARD_W,
  cardBox,
  isVirtual,
  type Box,
  type CanvasState,
  type Viewport
} from '@shared/ai/canvas'
import type { PlayingTab, TabInfo } from '@shared/types'
import { mruRow, offeredPage, RECENT_ON_BOARD, stableRow } from '@shared/ai/previewBar'
import { landAfterClose } from '@shared/closeNext'
import { leaves, type LayoutNode } from '@shared/layout'
import type { CardModel } from './model'
import { type ExpandSource } from './Expanded'
import type { Grouped } from '@shared/attention'

/** The preview: its neighbours in the same section, and opening it beside the page on screen. */
export function useBoardPreview({
  tabs,
  st,
  boardSeats,
  setBoardSeats,
  expanded,
  strip,
  setStrip,
  island,
  spaceId,
  waiting,
  expandedRef,
  expandedNow,
  stRef,
  reveal,
  setSel,
  setExpanded,
  byId,
  byIdRef,
  modelForRef,
  layout,
  viewNow
}: {
  tabs: TabInfo[]
  st: CanvasState | null
  boardSeats: number[]
  setBoardSeats: Dispatch<SetStateAction<number[]>>
  expanded: {
    id: number
    from: ExpandSource['from']
    live?: boolean
    swap?: number
    fresh?: boolean
  } | null
  strip: number[]
  setStrip: Dispatch<SetStateAction<number[]>>
  island: PlayingTab[]
  spaceId: number
  waiting: Grouped<TabInfo>[]
  expandedRef: RefObject<boolean>
  expandedNow: RefObject<number | null>
  stRef: RefObject<CanvasState | null>
  reveal: (b: Box) => Viewport
  setSel: (s: Set<string>) => void
  setExpanded: Dispatch<
    SetStateAction<{
      id: number
      from: ExpandSource['from']
      live?: boolean
      swap?: number
      fresh?: boolean
    } | null>
  >
  byId: Map<number, TabInfo>
  byIdRef: RefObject<Map<number, TabInfo>>
  modelForRef: RefObject<(card: { id: number }) => CardModel | null>
  layout: LayoutNode | null
  /** The board's view as it is (for a switch that leaves the board where it is). */
  viewNow: () => Viewport
}): {
  switchPreview: (next: number, live?: boolean, still?: boolean) => void
  closeTarget: (id: number) => number | null
  stepExpanded: (dir: -1 | 1) => void
  previewRow: number[]
  boardRow: number[]
} {
  const neighbours = (
    s0: CanvasState | null,
    id: number,
    model: (c: { id: number }) => CardModel | null
  ): number[] => {
    const c = s0?.cards.find((x) => x.id === id)
    if (!s0 || !c) return []
    return s0.cards
      .filter((x) => x.frame === c.frame && (c.frame !== null || Math.abs(x.y - c.y) < CARD_H))
      .filter((x) => {
        const m = model(x)
        return !!m && m.kind !== 'pending'
      })
      .sort((a, b) => a.y - b.y || a.x - b.x)
      .map((x) => x.id)
  }

  /**
   * Another card into the open preview, in place: the page changes inside the preview, which neither closes nor flies
   * out of the new card. The board glides to that card behind it, where the preview will shrink back to on close.
   */
  // A tab that closed meanwhile leaves the row at once (the others keep their places, the next recent tab fills the
  // end): one that only downloaded a file and closed stayed there as an empty "?". Only tabs that are pages with a name are offered: a tab that never
  // got past its first load (a download) has nothing to show.
  // (sets, made once per change of the tabs or cards: a scan of both per call ran for every tab, every render)
  const pageIds = useMemo(() => new Set(tabs.filter(offeredPage).map((t) => t.id)), [tabs])
  const cards = st?.cards
  const cardIds = useMemo(() => new Set(cards?.map((c) => c.id) ?? []), [cards])
  const named = (id: number): boolean => pageIds.has(id) && cardIds.has(id)
  // One row for the board and the preview that holds still (shared/ai/previewBar.ts stableRow): switching never
  // reorders it, a page opened from another sits right after it, the tab used longest ago makes room.
  // the split counts as one seat and keeps all its tabs in the row (never one of them alone)
  const row = stableRow(
    boardSeats,
    tabs,
    expanded?.id ?? null,
    named,
    RECENT_ON_BOARD,
    layout ? leaves(layout) : []
  )
  if (row.join(',') !== boardSeats.join(',')) setBoardSeats(row)
  // the board shows no private or Tor tab in its row (the preview, open on one, does)
  const boardWant = row.filter((id) => {
    const t = byId.get(id)
    return !!t && !t.private && !t.tor
  })
  // the page the preview showed before this one: where closing this one goes back to (closeTarget)
  const openId = expanded?.id ?? null
  const [trail, setTrail] = useState<{ open: number | null; left: number | null }>({
    open: null,
    left: null
  })
  if (trail.open !== openId) setTrail({ open: openId, left: openId === null ? null : trail.open })
  const stripWant = expanded ? row : []
  if (stripWant.join(',') !== strip.join(',')) setStrip(stripWant)
  // the tab strip, after the recent tabs: a tab with something new that is not among them yet (two at most)
  // what plays is first in the strip already: it is not listed again among the tabs
  const playingHere = island[0]?.spaceId === spaceId ? island[0].id : undefined
  // the board's row skips it; the preview's row is kept in place, so a tab never vanishes from it on switching away
  // never past the row's size: a waiting tab only takes a seat that is free (the deck lists them all anyway), so the
  // row is never longer than it is meant to be, nor does it grow and shrink as messages come and go
  const withWaiting = (row: number[], keep = false): number[] => {
    const kept = row.filter((id) => keep || id !== playingHere || id === expanded?.id)
    return [
      ...kept,
      ...waiting
        .map((w) => w.id)
        .filter((id) => !row.includes(id) && id !== playingHere && named(id))
        .slice(0, Math.max(0, Math.min(2, RECENT_ON_BOARD - kept.length)))
    ]
  }
  const previewRow = withWaiting(strip, true)
  // on the board, no page is open: the tabs used last, then what waits
  const boardRow = withWaiting(boardWant)
  // `still`: the board stays where it is behind (a new tab from the preview, its card put beside the page's)
  const switchPreview = (next: number, live?: boolean, still?: boolean): void => {
    const cur = expandedRef.current ? expandedNow.current : null
    const card = stRef.current?.cards.find((x) => x.id === next)
    if (!card || next === cur) return
    const v = still ? viewNow() : reveal(cardBox(card))
    setSel(new Set([`c:${next}`]))
    setExpanded({
      id: next,
      live,
      swap: cur ?? undefined,
      // a new tab: the page it replaces goes at once, not kept up until this one paints
      fresh: still || undefined,
      from: {
        x: card.x * v.k + v.x,
        y: card.y * v.k + v.y,
        w: (card.w ?? CARD_W) * v.k,
        h: (card.h ?? CARD_H) * v.k
      }
    })
  }
  // The preview's tab closed under it (a link opened only for a download: main closes that tab as the file starts, a
  // page closing itself): the preview goes back to the tab used before it, as Chrome goes back to the page the link
  // was on; with none, it closes. Never blank on a tab that is gone. A tab seen here and gone goes at once; one never
  // seen (opened and closed within moments, as a download's is) after a moment: a tab just opened may reach this list
  // a little after the preview asked for it (tab ids are never used again, so one still missing then is gone).
  const previewTabSeen = useRef<number | null>(null)
  const previewTab = expanded && !isVirtual(expanded.id) ? expanded.id : null
  const previewTabGone = previewTab !== null && !byId.has(previewTab)
  // what the rule needs of the open tab, kept from while it was open: once it is closed its tab info is gone
  const splitNow = layout ? leaves(layout) : []
  const known = useRef<{ id: number; opener?: number; split: number[] } | null>(null)
  const openerNow = previewTab === null ? undefined : byId.get(previewTab)?.opener
  const splitKey = splitNow.join(',')
  useLayoutEffect(() => {
    if (previewTab !== null && !previewTabGone)
      known.current = {
        id: previewTab,
        opener: openerNow,
        split: splitKey ? splitKey.split(',').map(Number) : []
      }
  }, [previewTab, previewTabGone, openerNow, splitKey])
  /**
   * Where the preview goes when its tab closes (shared/closeNext): the other pane of its split, the tab it was opened
   * from, else the tab used just before it (the strip's second). Only a tab with a card on the board.
   */
  const closeTarget = (id: number): number | null => {
    const was = known.current?.id === id ? known.current : null
    return landAfterClose(id, {
      // most recently used, the tab it was reached from first (the row on screen is not in that order)
      recent: mruRow(tabs, id, named, trail.left, Infinity),
      opener: was ? was.opener : byIdRef.current.get(id)?.opener,
      split: was ? was.split : splitNow,
      can: (x) => byIdRef.current.has(x) && !!stRef.current?.cards.some((c) => c.id === x)
    })
  }
  useEffect(() => {
    if (previewTab === null) return void (previewTabSeen.current = null)
    if (!previewTabGone) return void (previewTabSeen.current = previewTab)
    const back = (): void => {
      if (expandedNow.current !== previewTab) return
      const to = closeTarget(previewTab)
      if (to !== null) switchPreview(to, true)
      else setExpanded(null)
    }
    const t = window.setTimeout(back, previewTabSeen.current === previewTab ? 0 : 1500)
    return () => window.clearTimeout(t)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [previewTab, previewTabGone])
  const stepExpanded = (dir: -1 | 1): void => {
    const cur = expandedRef.current ? expandedNow.current : null
    if (cur === null) return
    const list = neighbours(stRef.current, cur, modelForRef.current)
    const next = list[list.indexOf(cur) + dir]
    if (next !== undefined) switchPreview(next)
  }
  return { switchPreview, closeTarget, stepExpanded, previewRow, boardRow }
}
