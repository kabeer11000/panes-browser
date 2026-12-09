import { Img } from './Img'
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { TabStream } from '@renderer/components/TabStream'
import { tabFrameSize } from '@shared/capture'
import { flushSync } from 'react-dom'
import type { PageMenuPick, Rect } from '@shared/types'
import { arrivals, pageCaps, stripItems, zoomPercent } from '@shared/ai/previewBar'
import type { CardModel } from './model'
import { displayHost } from '@shared/url'
import { READER } from './model'
import { LiveIcon, UnsplitIcon } from './icons'
import {
  BackIcon,
  ChevronDownIcon,
  ForwardIcon,
  MoreIcon,
  ReloadIcon,
  StarIcon,
  StopIcon
} from '@renderer/components/icons'
import { FindBar } from '@renderer/components/FindBar'
import { anchorAt, anchorOver, askSearchKind } from './askSearch'
import { kindOf, type TabKind } from '@shared/tabkind'
import { previewKindNow, setPreviewKind } from '@renderer/kindEase'
import { TorProgress } from '@renderer/components/TorProgress'
import { useTorReady } from '@renderer/torNow'
import { NowPlaying, StripInbox, StripTab } from './TabStrip'
import { useShareMenu } from './shareMenu'
import { isShareAct } from '@shared/ai/canvasMenu'
import { Panes } from '@renderer/components/Panes'
import { DragLayer, DropIndicator } from '@renderer/components/DragLayer'
import { useTabDrag } from '@renderer/hooks/useTabDrag'
import { applyDrop, leaves } from '@shared/layout'
import { siteOf } from '@shared/screenTime'
import { menuTook } from './useDismiss'
import { EdgeSwipe, SWIPE_ZONES } from '@shared/edgeSwipe'
import { Spring, reducedMotion } from '@renderer/motion'
import { SPRINGS, type SpringName } from '@shared/spring'
import './preview.css'
import { cardTarget, coverCard, deferred, panesAtRest, slotBox, type Flight } from './ExpandedParts'
import type { ExpandedProps as Props } from './ExpandedTypes'
import { siteBeside } from './boardShared'
import {
  AnswerText,
  CheckGlyph,
  HeadIcon,
  ImageViewer,
  LinkGlyph,
  NoteBody,
  PdfReader,
  ReaderView
} from './ExpandedViewers'
export { AnswerText }
export type { ExpandSource } from './ExpandedTypes'

// Another card's preview put in place of this one (Canvas mounts a new one): the page live in it stays on screen
// until the next one's page is ready to take its place, so the hide waits a tick for the next preview to take over.
let hideTimer = 0
/** Focus style: the board's margin round the page, px. */
const FOCUS_INSET = 14
/** How long the header keeps a strip tab's name after the pointer leaves it (the gap to the next tab takes less). */
const POINT_LEAVE_MS = 120
/** How long a tab opened behind the page is announced in the recent row (its wash and dot, preview.css). */
const ARRIVE_MS = 1900
/** A popover over the live page waits at most this for a fresh picture of it to stand in (see the aside effect). */
const ASIDE_FRESH_MS = 150
/** How long a card's preview waits for its page picture to decode before it flies anyway (about three frames). */
const PIC_WAIT_MS = 50
function hideLiveSoon(): void {
  window.clearTimeout(hideTimer)
  hideTimer = window.setTimeout(() => window.api.canvas.liveHide(), 0)
}
function keepLive(): void {
  window.clearTimeout(hideTimer)
}
/** The recent tabs' pill of the preview just replaced, as it was gliding: the next one carries on from there. */
let pillNow: { x: number; v: number; t: number } | null = null
/** Room kept under the panel for the canvas toolbar, which stays above it. */
/** PDF pages stop growing here: wider than this they read worse, and Ctrl+wheel zooms past it. */
const PDF_W = 940
/**
 * Panes' own PDF reader (pdf.js) in the preview. Off for now: a PDF opens live in the browser's own viewer, as in
 * tab view; pdf.js only draws the first page as the card's picture. Set true to bring the reader back.
 */
const OWN_PDF_VIEWER = false
const ownPdf = (kind: string): boolean => OWN_PDF_VIEWER && kind === 'pdf'

/**
 * A card opened to reading size, on the board. It grows out of the card with a spring (transform and opacity
 * only) and goes back into it. PDFs, pictures, articles and answers are drawn here; a full page can be shown live,
 * as the one real browser view placed exactly over the body (never scaled, never moved by a transform).
 */
export function Expanded({
  m,
  from,
  cardBox,
  stage,
  tab,
  url,
  file,
  reduced,
  answerLinks,
  onClose,
  onBack,
  bar = 'top',
  focus = false,
  onTab,
  onText,
  onStep,
  recent,
  onSwitch,
  swapped = false,
  fresh = false,
  swapFrom,
  page,
  startLive = false,
  onLive,
  onAsk,
  split,
  layout = null,
  allTabs = [],
  thumbs = {},
  island,
  onPlaying,
  peeks,
  waiting = [],
  onOpenTab,
  swipe = 'edge',
  onNewTab
}: Props): React.JSX.Element {
  const root = useRef<HTMLDivElement>(null)
  const panel = useRef<HTMLDivElement>(null)
  const scrim = useRef<HTMLDivElement>(null)
  const edge = useRef<HTMLDivElement>(null)
  const head = useRef<HTMLElement>(null)
  const body = useRef<HTMLDivElement>(null)
  const slot = useRef<HTMLDivElement>(null)
  const closing = useRef(false)
  /** Ends the close (once): set as it starts. */
  const finishClose = useRef<() => void>(() => undefined)
  /** At rest after the flight: the live page goes over its picture (it was readied out of sight meanwhile). */
  const afterRest = useRef<() => void>(() => undefined)
  const goLiveRef = useRef<(to?: number) => Promise<void>>(async () => undefined)
  const hideLive = useCallback((): void => {
    window.api.canvas.liveHide()
  }, [])
  /** Unmounting: a split's other panes stay up with its page until the next preview takes over (see hideLiveSoon). */
  const unmounting = useRef(false)
  // a card that opens live is live from its first frame (its header, its page's picture), never the reader first
  const [live, setLiveState] = useState<'off' | 'loading' | 'on'>(() =>
    startLive ||
    ((m.kind === 'video' ||
      (m.kind === 'page' && !READER) ||
      (m.kind === 'pdf' && !OWN_PDF_VIEWER)) &&
      (tab !== undefined || !!url))
      ? 'loading'
      : 'off'
  )
  // the same, for callbacks that outlive a render (IPC answers, observers, timers)
  const liveRef = useRef(live)
  const setLive = (v: 'off' | 'loading' | 'on'): void => {
    liveRef.current = v
    setLiveState(v)
  }
  const [articleEmpty, setArticleEmpty] = useState(false)
  // the address: the site name (or Ctrl+L) opens the address bar's search popover over the header
  const titleEl = useRef<HTMLDivElement>(null)
  const siteBtn = useRef<HTMLButtonElement>(null)
  const asking = useRef(false)
  const [addressOpen, setAddressOpen] = useState(false)
  // the strip's notifications are open: like the address popover, the page steps aside for its picture under them
  const [inboxOpen, setInboxOpen] = useState(false)
  /** The now-playing island's list is open over the page. */
  const [islandOpen, setIslandOpen] = useState(false)
  // a tab in the strip pointed at: its name stands in the header's title meanwhile (no tooltip over the strip)
  const [pointed, setPointedNow] = useState<Pick<
    CardModel,
    'id' | 'title' | 'site' | 'favicon'
  > | null>(null)
  // Leaving a tab waits a moment before this page's title comes back: crossing the gap between two tabs showed it for
  // a frame (tab, this page, next tab), a flicker. Pointing at a tab is shown at once.
  const pointLeave = useRef(0)
  const setPointed = useCallback(
    (p: Pick<CardModel, 'id' | 'title' | 'site' | 'favicon'> | null): void => {
      window.clearTimeout(pointLeave.current)
      if (p) setPointedNow(p)
      else pointLeave.current = window.setTimeout(() => setPointedNow(null), POINT_LEAVE_MS)
    },
    []
  )
  useEffect(() => () => window.clearTimeout(pointLeave.current), [])
  // a divider being dragged: the pages step aside for their pictures, as in the tab view
  const [splitHold, setSplitHold] = useState(false)
  // dragging a pane's head, or a strip tab onto the page: the tab view's own drag, its targets in this preview
  // A pane head pressed in the split: every pane is pictured now, full size, before the drag steps the pages aside.
  // The board's card pictures stood in before, small (480 px stretched over the pane) and as old as the card's.
  const [paneShots, setPaneShots] = useState<Record<number, string>>({})
  const pictureSplit = useCallback((): void => {
    if (!layout) return
    for (const id of leaves(layout))
      void window.api.canvas.liveShot(id, { thumb: false }).then((pic) => {
        if (pic) setPaneShots((s) => ({ ...s, [id]: pic })) // a later picture of a pane replaces its earlier one
      })
  }, [layout])
  // Each pane keeps the picture it opened with until its page covers it: pages loading in a split (most of all after
  // a cold start, on a slow laptop) were pictured again half-drawn, and the pane went from the card's picture to that
  // one and then to the page, two swaps that read as flashes. A picture asked for here (paneShots) still replaces it.
  const [pinned, setPinned] = useState<Record<number, string>>({})
  const unpinned = (layout ? leaves(layout) : []).filter((id) => !pinned[id] && thumbs[id])
  // (set while rendering, React's way of keeping what an earlier render saw: it renders again before painting)
  if (unpinned.length)
    setPinned((p) => {
      const next = { ...p }
      for (const id of unpinned) next[id] ??= thumbs[id]
      return next
    })
  const splitThumbs = useMemo(
    () => ({ ...thumbs, ...pinned, ...paneShots }),
    [thumbs, pinned, paneShots]
  )
  const { drag, start: startDrag } = useTabDrag(
    (id) => {
      if (id !== m.id) onSwitch?.(id)
    },
    () => ({
      order: allTabs.map((t) => t.id),
      groups: allTabs.map((t) => t.groupId),
      group: layout ? leaves(layout) : [],
      picked: [],
      tiled: !!split && split.length > 1,
      stage: '.cv-expand .cv-live-split'
    })
  )
  // A new tab asked for over this page (Ctrl+T): the page stays stepped aside, under its picture, from Enter until the
  // new tab takes this preview's place, so the old page never comes back up in between. Let go after a while if the
  // new tab never comes.
  const [newHold, setNewHold] = useState(false)
  useEffect(() => {
    if (!newHold) return
    const t = window.setTimeout(() => setNewHold(false), 4000)
    return () => window.clearTimeout(t)
  }, [newHold])
  // A Tor page waiting for Tor: its view has nothing to show yet, so it steps aside and the preview says how far Tor
  // has got there instead (TorProgress), as the top bar's chip does away from the board
  const torReady = useTorReady()
  const torWaiting = !!page?.tor && !torReady
  // something is over the page: it stays stepped aside
  const aside =
    addressOpen || inboxOpen || islandOpen || splitHold || drag !== null || newHold || torWaiting
  const asideRef = useRef(false)
  const tabRef = useRef<number | null>(tab ?? null)
  /** In a split: where each pane's page goes, as Panes reports it (null when this is no split). */
  const splitRects = useRef<Record<number, Rect> | null>(null)
  /**
   * In a split: the other panes of `own`'s split and where they go (null when this is no split, or the panes measured
   * are not `own`'s: then a page switched to from another would ready the old one's panes, at their old size).
   */
  const otherPanes = (own = tabRef.current): Array<{ id: number; rect: Rect }> | null => {
    if (!splitRects.current || own === null || !(own in splitRects.current)) return null
    return Object.entries(splitRects.current)
      .filter(([id]) => Number(id) !== own)
      .map(([id, rect]) => ({ id: Number(id), rect }))
  }
  /** Where this card's own page goes: its pane in a split, else the slot. */
  const ownRect = (): Rect | null => {
    const id = tabRef.current
    if (splitRects.current) return id !== null ? (splitRects.current[id] ?? null) : null
    return slotBox(slot.current)
  }
  // whether the live page was already shown once on its own (opened live, a video, an app with no article)
  const autoLive = useRef(false)
  // find in the live page: the browser's own find box, in the header (the page view would cover anything below)
  const [findKey, setFindKey] = useState<number | null>(null)
  const findKeyRef = useRef(findKey)
  // The live page as it was last seen: always under the native view, so whenever the view is away (a popover over
  // it, closing) the page is still there in picture, never an empty slot. Kept fresh while the page is live (see
  // below), so closing never waits for a capture: it moves on the frame of the key, with the last picture.
  // `box`: a full-size picture is drawn at its own size, a px to a screen px, so it is the page to the pixel and
  // nothing shifts as it stands in for it (stretched to the slot it was a hair smaller); a smaller one fills the slot
  const [shot, setShot] = useState<{ src: string; box?: { width: number; height: number } } | null>(
    null
  )
  const shotOf = (
    src: string,
    img: HTMLImageElement
  ): { src: string; box?: { width: number; height: number } } => {
    const r = slot.current?.getBoundingClientRect()
    const k = window.devicePixelRatio || 1
    const page = r && tabFrameSize(r.width, r.height, k).page
    const full = page && img.naturalWidth === page.width && img.naturalHeight === page.height
    return full
      ? { src, box: { width: img.naturalWidth / k, height: img.naturalHeight / k } }
      : { src }
  }
  const shotReq = useRef(0)
  const lastGrab = useRef(0)
  /** A fresh picture of the live page into the slot; settles once it is there (or could not be taken). */
  const grabShot = useCallback((thumb = false): Promise<void> => {
    const id = tabRef.current
    if (id === null || liveRef.current !== 'on' || !window.api.canvas.liveShot)
      return Promise.resolve()
    lastGrab.current = performance.now()
    const want = ++shotReq.current
    return window.api.canvas
      .liveShot(id, { thumb })
      .then(async (pic) => {
        if (!pic) return
        // decoded off the main thread first: the slot's picture then changes without a frame spent decoding it (in
        // the middle of a close, that would be a dropped frame)
        const img = new Image()
        img.src = pic
        await img.decode().catch(() => undefined)
        // a later picture (or another page) won: this one is out of date
        if (want === shotReq.current && tabRef.current === id) setShot(shotOf(pic, img))
      })
      .catch(() => undefined)
  }, [])
  // In a split, the pane with the keyboard (main says which when a pane is clicked or typed in): its ring, and the
  // header's address, title and buttons are that pane's. Back to the card's own page when the split or card changes.
  const [paneFocus, setPaneFocus] = useState<number | null>(null)
  useEffect(() => window.api.canvas.onPreviewFocus((id) => setPaneFocus(id)), [])
  const splitIds = layout ? leaves(layout) : []
  const inSplit = tab !== undefined && splitIds.includes(tab)
  const focusTab = inSplit && paneFocus !== null && splitIds.includes(paneFocus) ? paneFocus : tab
  const onPartner = focusTab !== undefined && focusTab !== tab
  const focusPage = onPartner ? allTabs.find((t) => t.id === focusTab) : page
  // the window's look follows the page in front here (in a split, the pane with the keyboard) the moment it changes,
  // not on main's next push (kindEase.ts); with the preview gone the board is never private
  // Switched in from another page, that page stays on screen until this one is ready (main holds it): the window keeps
  // its look until then too, so a private page's colours never frame the normal page still showing, or the reverse.
  // (read as this mounts, before the page it replaces lets the look go)
  const [heldKind] = useState(() => (swapped ? previewKindNow() : null))
  const frontKind = kindOf(focusPage)
  const shownKind = swapped && live === 'loading' && heldKind ? heldKind : frontKind
  useEffect(() => setPreviewKind(shownKind), [shownKind])
  useEffect(() => () => setPreviewKind(null), [])
  // the address the page is at now (it moves on as the person browses in it), else the card's. A tab waking up
  // passes through about:blank for a moment on its way back: the card's address stands in, so the header holds still.
  const href =
    (focusPage?.url && focusPage.url !== 'about:blank' ? focusPage.url : '') ||
    (onPartner ? '' : url)
  const caps = pageCaps(href, !!focusPage && (focusPage.private || focusPage.tor))
  const headTitle = onPartner ? focusPage?.title || href : m.title
  // nothing beside the title when it is the site itself (an untitled page): the address still edits from the title
  const headSite = siteBeside(headTitle, onPartner ? (siteOf(href ?? '') ?? '') : m.site)
  // any card with an address can change it: a local file (a PDF, a picture) too, not only pages and videos; an
  // assistant's answer has none
  const canEditUrl = m.kind !== 'answer' && (tab !== undefined || !!url)
  const editRef = useRef<() => void>(() => undefined)
  /** Ctrl+T over the preview (newHere). */
  const newRef = useRef<(asked: TabKind | null) => void>(() => undefined)
  const liveReq = useRef(0)
  const toReader = (): void => {
    autoLive.current = true
    liveReq.current++
    if (liveRef.current === 'off') return
    hideLive()
    liveRef.current = 'off'
    setLive('off')
    if (url) onLive?.(url, false)
  }
  // the whole board, edge to edge: the board's toolbars step away while it is open, and the reader keeps its own
  // column of text inside
  // focus style: the page lifted in a margin of the board's colour, clicking that margin goes back (the scrim)
  const inset = focus ? FOCUS_INSET : 0
  const w = Math.max(320, stage.w - 2 * inset)
  const top = inset
  const h = Math.max(320, stage.h - 2 * inset)
  const left = inset

  // ---- the recent tabs' highlight: under this card's tab, gliding there from the tab it replaced ----
  const strip = useRef<HTMLDivElement>(null)
  // the row's tabs, and the split's panes (the pill covers the joined pill while the split is open here)
  const rowKey =
    (recent?.map((r) => r.id).join(',') ?? '') + '|' + (split?.map((p) => p.tab).join(',') ?? '')
  const pillPlaced = useRef(false)
  useLayoutEffect(() => {
    const row = strip.current
    const pill = row?.querySelector<HTMLElement>('.cv-recent-pill')
    if (!row || !pill) return
    const at = (id: number | undefined): HTMLElement | null =>
      id === undefined ? null : row.querySelector<HTMLElement>(`[data-rid="${id}"]`)
    // in the open split, under the whole joined pill (both its panes are on screen)
    const pair = row.querySelector<HTMLElement>('.cv-recent-pair.open')
    const b = pair && pair.querySelector(`[data-rid="${m.id}"]`) ? pair : at(m.id)
    if (!b) return
    pill.style.width = `${b.offsetWidth}px`
    const to = b.offsetLeft
    if (pillPlaced.current) {
      // already shown: the row changed around it (a tab closed, one with news joined), it just moves there
      pill.style.transform = `translateX(${to}px)`
      return
    }
    pillPlaced.current = true
    // where the last preview's pill was this moment (it may still have been gliding): it carries on from there
    const prev = pillNow && performance.now() - pillNow.t < 600 ? pillNow : null
    const a = at(swapFrom)
    const from = reduced || !swapped ? to : (prev?.x ?? (a ? a.offsetLeft : to))
    pill.style.transform = `translateX(${from}px)`
    if (from === to) {
      pillNow = null
      return
    }
    const s = new Spring(
      from,
      'snappy',
      (x, sp) => {
        pill.style.transform = `translateX(${x}px)`
        pillNow = { x, v: sp.velocity, t: performance.now() }
      },
      0.25
    )
    void s.to(to, { velocity: prev?.v ?? 0 }).then(() => (pillNow = null))
    return () => s.stop()
    // when the row's tabs come in (they arrive a render after the preview opens: placed on mount only, the pill
    // found no tab and the open one was never marked) and when they change; the glide runs only the first time
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [rowKey])

  // ---- the flight: the card's picture grows into the page, and shrinks back into it ----
  /** 0: the card's picture, where it is on the board; 1: the page at rest, edge to edge. */
  const prog = useRef<Spring | null>(null)
  const flight = useRef<Flight | null>(null)
  const restRadius = useRef(12)
  const covered = useRef(false)
  const rest = useRef(deferred())
  /** A split's Panes measures and reports its panes now through this (see settle). */
  const splitMeasure = useRef<(() => void) | null>(null)
  const still = (): boolean => reduced || reducedMotion()
  /**
   * The board behind the preview at rest is put away (preview.css `data-covered`), by hand as data-closing is: as the
   * board's state it drew the whole board again when the preview came to rest and again when it closed.
   */
  const markCovered = (on: boolean): void => {
    root.current?.closest('.cv')?.toggleAttribute('data-covered', on)
  }
  /** Where the flight starts (and ends, closing): the card's picture as it is on the board now. */
  const measure = (): Flight | null => {
    const r = root.current
    const b = body.current
    const p = panel.current
    if (!r || !b || !p) return null
    restRadius.current = parseFloat(getComputedStyle(p).borderTopLeftRadius) || 12
    const card = cardTarget(m.id, r)
    const box = card?.box ?? (cardBox?.() || from)
    if (!box || box.w < 4 || box.h < 4) return null
    // the page's area in the panel (layout, so any transform on it now does not count)
    const bx = b.offsetLeft
    const by = b.offsetTop
    const bw = b.offsetWidth
    const bh = b.offsetHeight
    if (bw < 4 || bh < 4) return null
    // the picture in the slot and the one on the card are the same picture, each covering its box from the top left:
    // scaled so that one lies exactly on the other, the flight starts on the card's very pixels
    const slotImg = b.querySelector<HTMLImageElement>('.cv-live-slot > img')
    const cardImg = card?.img ?? null
    let s = Math.max(box.w / bw, box.h / bh)
    let matched = false
    const ib = card?.imgBox
    if (slotImg && cardImg && ib && slotImg.naturalWidth > 0 && cardImg.naturalWidth > 0) {
      const own = (iw: number, ih: number, cw: number, ch: number): number =>
        iw * Math.max(cw / iw, ch / ih)
      const k =
        own(cardImg.naturalWidth, cardImg.naturalHeight, ib.w, ib.h) /
        own(slotImg.naturalWidth, slotImg.naturalHeight, bw, bh)
      if (Number.isFinite(k) && k > 0 && box.w / k <= bw + 1 && ib.h / k <= bh + 1) {
        s = k
        matched = true
      }
    }
    const rw = Math.min(bw, box.w / s)
    const rh = Math.min(bh, box.h / s)
    return {
      s,
      // the transform starts where the panel is laid out (inset in focus style)
      tx: box.x - p.offsetLeft - s * bx,
      ty: box.y - p.offsetTop - s * by,
      t: by,
      l: bx,
      r: Math.max(0, p.offsetWidth - bx - rw),
      b: Math.max(0, p.offsetHeight - by - rh),
      pw: p.offsetWidth,
      ph: p.offsetHeight,
      r0: card?.radius ?? 14,
      // the same pixels: shown from the first frame (a short fade only hides the card's frame around them); other
      // content than the card's (a note, the reader) fades in over the first part of the flight
      fade: matched ? 0.1 : 0.24
    }
  }
  /** Draw the flight at `p` (transform, clip and opacity only: nothing is laid out again). */
  const draw = (p: number): void => {
    const el = panel.current
    const f = flight.current
    const sc = scrim.current
    if (sc) sc.style.opacity = String(Math.max(0, Math.min(1, p)) ** 2.2)
    const hd = head.current
    if (hd) hd.style.opacity = p >= 1 ? '' : String(Math.max(0, Math.min(1, (p - 0.9) / 0.08)))
    if (!el) return
    if (p >= 1 || !f) {
      // at rest: no transform at all (crisp text, the native page lines up with it exactly), and no layer of its own,
      // so the frosted menus in it blur what is behind them (see preview.css)
      el.style.transform = ''
      el.style.clipPath = ''
      el.style.opacity = ''
      el.style.willChange = ''
      if (edge.current) edge.current.style.opacity = '0'
      return
    }
    const q = 1 - p
    const s = f.s + (1 - f.s) * p
    const tx = f.tx * q
    const ty = f.ty * q
    const it = f.t * q
    const ir = f.r * q
    const ib = f.b * q
    const il = f.l * q
    // the corners keep their size on screen as it grows (the clip is in the panel's own, scaled, units)
    const rad = f.r0 + (restRadius.current - f.r0) * p
    const op = Math.max(0, Math.min(1, p / f.fade))
    el.style.willChange = 'transform, opacity' // its own layer only while it flies
    el.style.transform = `translate(${tx}px, ${ty}px) scale(${s})`
    el.style.clipPath = `inset(${it}px ${ir}px ${ib}px ${il}px round ${rad / s}px)`
    el.style.opacity = String(op)
    const ed = edge.current
    if (ed) {
      const { pw, ph } = f
      // the edge sits in the root, the panel at its inset (focus style): the inset added back
      ed.style.transform = `translate(${left + tx + s * il}px, ${top + ty + s * it}px)`
      ed.style.width = `${s * (pw - il - ir)}px`
      ed.style.height = `${s * (ph - it - ib)}px`
      ed.style.borderRadius = `${rad}px`
      // the shadow and rim are for the flight: at rest the page meets the board's own edges
      ed.style.opacity = String(op * Math.min(1, q * 6))
    }
  }
  const drawRef = useRef(draw)
  useLayoutEffect(() => {
    drawRef.current = draw
  })
  /** The spring that drives it, made once its distances are known (it rests within half a pixel). */
  const spring = (): Spring => {
    if (prog.current) return prog.current
    const f = flight.current
    const travel = f
      ? Math.max(Math.abs(f.tx), Math.abs(f.ty), (1 - f.s) * Math.max(w, h), f.t, f.b, f.l, f.r, 1)
      : 1
    prog.current = new Spring(
      0,
      'preview',
      (v) => {
        drawRef.current(v)
        // closing: done once it is all but there (the panel is invisible by then); the board is the person's again
        if (closing.current && v <= 0.004) finishClose.current()
      },
      // at rest within 2 px: the last of a critically damped glide is a slow creep the eye no longer sees, and the
      // live page only goes up at rest, so ending it there puts the page up a beat sooner (the final step to exact
      // rest is under 2 px)
      Math.min(0.004, 2 / travel)
    )
    return prog.current
  }
  const fxLow = (): boolean => document.documentElement.dataset['fx'] === 'low'
  const settle = (): void => {
    if (closing.current) return
    drawRef.current(1)
    rest.current.done = true
    rest.current.resolve()
    // a split's panes were not measured in flight (Panes' `paused`): their places now, before the pages go up
    splitMeasure.current?.()
    afterRest.current()
    // the card under it is hidden only now (the board draws again for that: never in flight, where it would cost
    // frames); back from a turned-around close, it is hidden again by hand (see uncoverCard)
    if (!covered.current) {
      covered.current = true
      coverCard(m.id, true)
      markCovered(true)
    }
  }
  // gone (closed, or another card's preview took its place): its card shows again, and the board is not covered
  // unless the next preview covers it (its layout effect runs after this cleanup)
  const cardId = useRef(m.id)
  useLayoutEffect(
    () => () => {
      markCovered(false)
      coverCard(cardId.current, false)
    },
    []
  )
  /**
   * The speed a flight starts at: the spring's own rate (2 pi / response), so a critically damped spring moves as
   * 1 - e^(-wt), all ease-out, most of the way in the first few frames. From rest it otherwise eased in too, and
   * opening and closing felt slow to start.
   */
  const kick = (name: SpringName): number => (2 * Math.PI) / SPRINGS[name].response
  const open = (velocity?: number): void => {
    const s = spring()
    const name: SpringName = fxLow() ? 'previewOut' : 'preview'
    void s
      .to(1, {
        spring: name,
        velocity: velocity ?? (Math.abs(s.velocity) < 0.5 ? kick(name) : undefined)
      })
      .then(() => {
        if (!closing.current && s.value >= 1) settle()
      })
  }
  // Put away mid-close by the next preview (Ctrl+T, an address and Enter typed at once: the new tab's preview comes
  // while this one still flies back). Its flight is stopped as it goes, which ends the close: that must not close the
  // preview now in its place. (Declared before the flight's own cleanup, so it is set first.)
  const gone = useRef(false)
  useLayoutEffect(() => {
    gone.current = false // (mounted again: StrictMode's second run)
    return () => {
      gone.current = true
    }
  }, [])
  useLayoutEffect(() => {
    // a preview opening: whatever the last one left on the board (its close) is gone
    root.current?.closest('.cv')?.removeAttribute('data-closing')
    if (swapped || still() || !panel.current) {
      // in place of the last card's preview (or no motion): at rest from its first frame, nothing flies or fades
      drawRef.current(1)
      covered.current = true
      coverCard(m.id, true)
      markCovered(true)
      rest.current.done = true
      rest.current.resolve()
      return
    }
    flight.current = measure()
    drawRef.current(0)
    // the page's picture in the slot is what flies: not decoded yet, the panel flew as an empty dark box for the
    // first frames. It waits for it, a few frames at most (it is the card's own picture, cached), unseen meanwhile
    const pic = body.current?.querySelector<HTMLImageElement>('.cv-live-slot > img')
    if (pic && !(pic.complete && pic.naturalWidth > 0)) {
      let started = false
      const go = (): void => {
        if (started) return
        started = true
        clearTimeout(cap)
        flight.current = measure() // lined up with the card's picture now that its size is known
        drawRef.current(0)
        open()
      }
      const cap = setTimeout(go, PIC_WAIT_MS)
      pic.decode().then(go, go)
      return () => {
        started = true
        clearTimeout(cap)
        prog.current?.stop()
      }
    }
    open()
    return () => prog.current?.stop()
    // runs once, on mount
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])
  // the outgoing preview's page stays on screen until this one's is ready (see hideLiveSoon): taken over here. A card
  // that shows no page hides it once its own body has been drawn. A new tab's preview hides it now: it stood for the
  // page the person just asked to leave, and stayed up (parked, then unparked here) until the new tab painted.
  // Before the aside effect below, so the old page is gone before anything could bring it back.
  useEffect(() => {
    if (!swapped) return
    keepLive()
    if (fresh) {
      hideLive()
      return
    }
    if (liveRef.current !== 'off') return
    const r = requestAnimationFrame(() => hideLive())
    return () => cancelAnimationFrame(r)
    // once, on mount
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])

  // A split's page stays up like any other, its other panes with it (main lets them go together): hidden at once, the
  // slot showed black for the frames until the next page painted.
  useEffect(
    () => () => {
      unmounting.current = true
      hideLiveSoon()
    },
    []
  )
  // main sends page shortcuts (Ctrl+F, Ctrl+L, Ctrl+D, zoom, back) to this card's page while it is open
  useEffect(() => {
    window.api.canvas.preview?.(true, tab ?? null)
  }, [tab])
  useEffect(() => () => window.api.canvas.preview?.(false, null), [])
  /**
   * Put the live page over the slot as it is now (unless something has it stepped aside, or it is in flight), and in a
   * split its other panes with it, in one step: sent apart, they moved a frame or more after the page.
   */
  const placeLive = useCallback((): void => {
    const r = ownRect()
    const id = tabRef.current
    if (
      !r ||
      id === null ||
      liveRef.current !== 'on' ||
      asideRef.current ||
      closing.current ||
      !rest.current.done
    )
      return
    const others = otherPanes()
    window.api.canvas.liveMove(id, r, others ?? undefined)
  }, [])

  const close = useCallback((): void => {
    if (closing.current) return
    // From rest the flight back is measured first, before anything below touches the board's style (data-closing,
    // the card shown again): measured after those, the reads forced a style and layout of the whole board at once.
    // Mid-flight it is the same card turned around (its flight kept).
    const fromRest = !prog.current || prog.current.value >= 0.999 || !flight.current
    const back = fromRest && !still() && panel.current ? measure() : null
    closing.current = true
    liveReq.current++ // a page still on its way in stays out
    rest.current = deferred()
    // the page steps out this very frame: its last picture is under it already, the same pixels
    hideLive()
    // (no capture now: one in flight costs frames. The picture under it is kept fresh while the page is used, and
    // main makes the last one the card's once the flight is over)
    root.current?.classList.add('closing') // clicks go to the board again (a card clicked now opens it back up)
    root.current?.closest('.cv')?.setAttribute('data-closing', '') // the board behind comes back (preview.css)
    // the card shows again under the panel as it lands, at once and without the board drawing again mid-flight (its
    // own state follows when the preview is gone)
    covered.current = false
    coverCard(m.id, false)
    let done = false
    finishClose.current = () => {
      if (done || !closing.current || gone.current) return
      done = true
      prog.current?.stop()
      onClose()
    }
    if (still() || !panel.current) {
      finishClose.current()
      return
    }
    // from rest: back to where the card is now (the board may have moved under it). Mid-flight: the same card,
    // turned around, its speed kept
    if (fromRest) {
      if (!back) {
        finishClose.current()
        return
      }
      flight.current = back
    }
    const s = spring()
    // from rest it starts at full speed; caught mid-flight it keeps the speed it has (no jolt)
    void s
      .to(0, {
        spring: 'previewOut',
        velocity: Math.abs(s.velocity) < 0.5 ? -kick('previewOut') : undefined
      })
      .then(() => finishClose.current())
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [hideLive, reduced, onClose, cardBox, from, grabShot])
  const closeRef = useRef(close)
  const onBackRef = useRef(onBack)
  useLayoutEffect(() => {
    closeRef.current = close
    onBackRef.current = onBack
  })
  // the card clicked again while it closes (Canvas gives it a new `from`): it turns around and grows back, its speed
  // kept, the live page coming back once it is at rest
  const firstFrom = useRef(from)
  useEffect(() => {
    if (from === firstFrom.current || !closing.current) return
    closing.current = false
    finishClose.current = () => undefined
    root.current?.classList.remove('closing')
    root.current?.closest('.cv')?.removeAttribute('data-closing')
    open()
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [from])
  useLayoutEffect(() => {
    afterRest.current = () => {
      if (liveRef.current === 'on') {
        placeLive() // (a split's other panes with it)
      } else if (liveRef.current === 'loading' && autoLive.current) void goLiveRef.current()
    }
  })
  const openFind = (): void => {
    if (liveRef.current === 'on') setFindKey((k) => (k ?? 0) + 1)
  }
  const openFindRef = useRef(openFind)
  useLayoutEffect(() => {
    openFindRef.current = openFind
  })
  const [zoom, setZoom] = useState<{ level: number; base: number } | null>(null)
  const readZoom = useCallback((): void => {
    if (liveRef.current !== 'on') return setZoom(null)
    void window.api
      .siteInfo()
      .then((i) => setZoom(i ? { level: i.zoom, base: i.defaultZoom } : null))
  }, [])
  // two fingers from the touchpad's top edge, sliding down: put the preview away (Windows; see shared/edgeSwipe)
  useEffect(() => {
    if (swipe === 'off') return
    const g = new EdgeSwipe()
    g.zone = SWIPE_ZONES[swipe]
    return window.api.canvas.onTouchpad((dx, dy, fingers, y) => {
      if (g.touch({ dx, dy, fingers, y })) closeRef.current()
    })
  }, [swipe])
  // the keys main routes here: pressed in the live page (which holds the keyboard) or caught before the board
  useEffect(
    () =>
      window.api.canvas.onPreviewKey?.((k) => {
        if (asking.current) return
        if (k === 'address') editRef.current()
        else if (k === 'new' || k === 'new-private' || k === 'new-tor')
          newRef.current(k === 'new' ? null : k === 'new-tor' ? 'tor' : 'private')
        else if (k === 'find') openFindRef.current()
        else if (k === 'zoom') readZoom()
        else if (k === 'back') {
          if (!onBackRef.current?.()) closeRef.current()
        } else if (findKeyRef.current !== null) {
          // Esc in the page with find open: find goes first
          window.api.stopFind()
          setFindKey(null)
        } else closeRef.current()
      }),
    [readZoom]
  )
  useEffect(() => {
    findKeyRef.current = findKey
  }, [findKey])

  useEffect(() => {
    const key = (e: KeyboardEvent): void => {
      const typing =
        e.target instanceof HTMLElement &&
        (e.target.isContentEditable || /^(INPUT|TEXTAREA|SELECT)$/.test(e.target.tagName))
      // the search popover, the find box and the dock have keys of their own (Esc closes them, not the preview)
      if (
        asking.current ||
        (e.target instanceof Element && e.target.closest('.pal, .findbar, .cv-dock'))
      )
        return
      if (e.key === 'Escape') {
        // a menu over the preview (the notifications, a bar's menu) took this Escape: it closes, the preview stays
        if (menuTook(e)) return
        e.preventDefault()
        e.stopPropagation()
        close()
        return
      }
      if (!typing && onStep && (e.key === 'ArrowLeft' || e.key === 'ArrowRight') && !e.altKey) {
        e.preventDefault()
        e.stopPropagation()
        // the page stays on screen until the next card's is ready (no hide here: see hideLiveSoon)
        onStep(e.key === 'ArrowLeft' ? -1 : 1)
      }
    }
    window.addEventListener('keydown', key, true)
    return () => window.removeEventListener('keydown', key, true)
  }, [close, onStep])

  const [copied, setCopied] = useState(false)
  const copy = (): void => {
    if (!href) return
    void navigator.clipboard.writeText(href).then(() => {
      setCopied(true)
      window.setTimeout(() => setCopied(false), 1400)
    })
  }

  const canLive =
    (m.kind === 'page' || m.kind === 'video' || (m.kind === 'pdf' && !OWN_PDF_VIEWER)) &&
    (tab !== undefined || !!url)
  // shown only in the page itself: a video, and a PDF while Panes' own reader is off
  const liveOnly =
    m.kind === 'video' || (m.kind === 'page' && !READER) || (m.kind === 'pdf' && !OWN_PDF_VIEWER)
  // the first page this preview shows, when it took another's place: that one stays up until this one is ready
  const firstLive = useRef(true)
  /**
   * Show the live page. It is readied at once, out of sight at the slot's size, while the panel grows (its picture
   * in the slot meanwhile), and goes over the picture once the panel is at rest and the page has painted: the same
   * pixels at the same place, so the change cannot be seen. `to`: a tab just made for this card, not yet in props.
   */
  const goLive = async (to?: number): Promise<void> => {
    autoLive.current = true
    if (liveRef.current === 'on' && to === undefined) return
    const req = ++liveReq.current
    if (liveRef.current !== 'on') {
      liveRef.current = 'loading'
      flushSync(() => setLive('loading'))
    }
    let r = ownRect()
    const inSplit =
      !!splitRects.current || (!!split && split.length > 1 && split.some((p) => p.tab === tab))
    if (inSplit && (!r || r.width <= 40 || r.height <= 40)) {
      // a split's panes not laid out yet (they are measured once the panel has its size): the page starts loading
      // now and is placed once the panel is at rest
      const ready = to ?? tabRef.current ?? tab
      if (ready !== undefined && ready !== null) window.api.canvas.livePrepare(ready)
      await rest.current.promise
      if (req !== liveReq.current || closing.current) return
      r = ownRect()
    }
    if (!r) {
      liveRef.current = 'off'
      setLive('off')
      if (swapped) hideLive()
      return
    }
    const hold = swapped && !fresh && firstLive.current ? (m.snap ? 450 : 2500) : 0
    firstLive.current = false
    const target = to ?? tabRef.current ?? tab
    const id = await window.api.canvas.liveOpen({
      tab: target,
      url: to === undefined ? url : undefined,
      rect: { x: r.x, y: r.y, width: r.width, height: r.height },
      defer: true,
      hold,
      // a split's other panes get ready meanwhile too, to go up with it
      companions: (target === undefined ? null : otherPanes(target)) ?? undefined
    })
    if (req !== liveReq.current || closing.current) return
    if (id === null) {
      liveRef.current = 'off'
      setLive('off')
      hideLive() // (a page kept up for the swap goes too)
      return
    }
    tabRef.current = id
    if (tab === undefined && to === undefined) onTab(id)
    // ready: shown once the panel is at rest (now, unless it is still growing)
    await rest.current.promise
    if (req !== liveReq.current || closing.current) return
    liveRef.current = 'on'
    setLive('on')
    if (asideRef.current)
      hideLive() // a popover opened while it loaded: it stays stepped aside
    else placeLive() // (a split's other panes with it)
    // "last looked at live" is kept by address in the board's file: never a private or Tor card's address
    if (url && m.kind !== 'private' && !page?.private) onLive?.(url, true)
  }
  const editAddress = async (): Promise<void> => {
    if (asking.current || !titleEl.current) return
    asking.current = true
    // the live page is a native view over the board and would hide the popover: it steps aside for its picture
    // (kept fresh, so there is no wait) while the popover is up, and comes back where it was
    grabShot()
    flushSync(() => setAddressOpen(true))
    const got = await askSearchKind(anchorOver(titleEl.current), href ?? '', focusTab)
    asking.current = false
    // Shift or Alt+Enter: a private or Tor tab beside this page, in this preview (this page is left as it is)
    if (got && got.kind !== 'normal' && onNewTab) {
      setNewHold(true)
      onNewTab(got.text, got.kind, focusTab)
    }
    setAddressOpen(false)
    if (got && got.kind === 'normal') void submitUrl(got.text)
  }
  /**
   * Ctrl+T over the preview: the address popover, over this page, for a new tab. Enter opens it beside this page and
   * puts it here in place; Esc leaves this page as it was. From a private or Tor page the new tab is the same kind, as
   * Ctrl+T in an incognito window; `asked` (Ctrl+Shift+N) sets the kind itself.
   */
  const newHere = async (asked: TabKind | null): Promise<void> => {
    if (asking.current) return
    const from = focusTab
    if (!onNewTab || !titleEl.current || from === undefined) {
      // nothing in front to open beside (a note, an answer): the preview goes and the board asks where, as before
      closeRef.current()
      window.dispatchEvent(
        new CustomEvent('panes:canvas-new', { detail: { kind: asked ?? 'normal' } })
      )
      return
    }
    asking.current = true
    grabShot()
    flushSync(() => setAddressOpen(true))
    // In the middle of the preview, over its page, as the board's own Ctrl+T: hung off the page's address it read as
    // changing this page's address, not opening a new one.
    const box = (panel.current ?? titleEl.current).getBoundingClientRect()
    const got = await askSearchKind(
      anchorAt(box.left + box.width / 2, box.top + box.height * 0.32, 640),
      '',
      from,
      asked ?? kindOf(focusPage),
      true
    )
    asking.current = false
    if (got) {
      setNewHold(true)
      onNewTab(got.text, got.kind, from)
    }
    setAddressOpen(false)
  }
  useLayoutEffect(() => {
    newRef.current = (asked) => void newHere(asked)
  })
  const submitUrl = async (input: string): Promise<void> => {
    const text = input.trim()
    if (!text || text === href) return
    // the split's other pane: it goes there, in its own pane (the card's page and its live state are not touched)
    if (onPartner && focusTab !== undefined) {
      void window.api.canvas.navigate(focusTab, text)
      return
    }
    const id = await window.api.canvas.navigate(tab ?? null, text)
    if (id === null) return
    if (tab === undefined) onTab(id)
    // the new page is shown as it loads; its words are read again when Reader is picked
    void goLive(id)
  }
  useLayoutEffect(() => {
    editRef.current = () => void editAddress()
  })
  // opened for the person by the assistant, or a video (it only plays in the page): its page is readied from the
  // first frame, while the panel grows, and shown once it is at rest
  useLayoutEffect(() => {
    goLiveRef.current = goLive
  })
  useEffect(() => {
    if (autoLive.current || (!startLive && !(liveOnly && canLive))) return
    // marked done only when it runs, so a change meanwhile (the card's details settling) re-arms it
    const t = window.setTimeout(() => {
      if (autoLive.current) return
      autoLive.current = true
      void goLiveRef.current()
    }, 0)
    return () => window.clearTimeout(t)
  }, [startLive, liveOnly, canLive])
  // a page with no article to read (an app, a map) is a snapshot in the reader: it opens live instead
  useEffect(() => {
    if (!articleEmpty || live !== 'off' || !canLive || autoLive.current) return
    autoLive.current = true
    void goLiveRef.current()
  }, [articleEmpty, live, canLive])
  // the page's picture is kept up to date while it is live (closing and popovers use it at once, never waiting):
  // soon after it shows, every few seconds, and when the pointer comes up to the header (on its way to close)
  useEffect(() => {
    if (live !== 'on' || aside) return
    const grab = (): void => {
      if (!document.hidden && !closing.current) grabShot()
    }
    const first = window.setTimeout(grab, 500)
    // for what moves on its own (a video, an animation); a page that is used or loads sends a fresh one by itself
    const every = window.setInterval(grab, 4000)
    const off = window.api.canvas.onLivePic?.((id, pic) => {
      if (id !== tabRef.current || closing.current) return
      ++shotReq.current
      const img = new Image()
      img.src = pic
      void img
        .decode()
        .catch(() => undefined)
        .then(() => {
          if (id === tabRef.current && !closing.current) setShot(shotOf(pic, img))
        })
    })
    return () => {
      window.clearTimeout(first)
      window.clearInterval(every)
      off?.()
    }
  }, [live, aside, grabShot])
  const onHeadEnter = (): void => {
    if (liveRef.current === 'on' && performance.now() - lastGrab.current > 400) grabShot()
  }
  const panes =
    split && split.length > 1 && tab !== undefined && split.some((p) => p.tab === tab)
      ? split
      : null
  const splitKey = panes ? panes.map((p) => p.tab).join(',') : ''
  // the recent strip: a tab of the split open here only moves the keyboard to its pane (the preview is not rebuilt,
  // nothing reloads); any other tab opens in the preview
  // Tabs opened behind this page (a link opened in the background) announce themselves in the recent row, as nothing
  // else shows them: each eases in and is marked for ARRIVE_MS. Only ones that come while this page is open.
  const [arrived, setArrived] = useState<ReadonlySet<number>>(() => new Set())
  const rowSeen = useRef<Set<number> | null>(null)
  const arriveTimers = useRef<number[]>([])
  const recentKey = recent?.map((r) => r.id).join(',') ?? ''
  useEffect(() => {
    const row = recentKey ? recentKey.split(',').map(Number) : []
    const before = rowSeen.current
    rowSeen.current = new Set(row)
    if (!before) return
    const fresh = arrivals(before, row, m.id, (id) => allTabs.find((t) => t.id === id)?.opener)
    if (fresh.length === 0) return
    setArrived((a) => new Set([...a, ...fresh]))
    arriveTimers.current.push(
      window.setTimeout(
        () => setArrived((a) => new Set([...a].filter((id) => !fresh.includes(id)))),
        ARRIVE_MS
      )
    )
  }, [recentKey, allTabs, m.id])
  useEffect(() => () => arriveTimers.current.forEach((t) => window.clearTimeout(t)), [])
  const pickRecent = (id: number): void => {
    if (panes?.some((p) => p.tab === id)) window.api.canvas.focusPane(id)
    else onSwitch?.(id)
  }
  const stripTab = (r: CardModel): React.JSX.Element => {
    const inOpenPair = !!panes && splitIds.includes(r.id)
    const here = inOpenPair || r.id === m.id
    return (
      <StripTab
        key={r.id}
        m={r}
        tab={allTabs.find((t) => t.id === r.id)}
        // in the open split, the pane with the keyboard (as its ring); elsewhere, this card's tab
        on={inOpenPair ? r.id === focusTab : r.id === m.id}
        // switched to from another tab here: that one (always next to this one) lights up briefly
        came={swapped && r.id === swapFrom && r.id !== m.id}
        arrived={arrived.has(r.id)}
        peek={peeks?.get(r.id)}
        // the page stays on screen until the next one is ready to take its place
        onPick={pickRecent}
        onHover={setPointed}
        // dragged onto the page: beside it, as a tab dragged onto a page in the tab view
        onDragStart={here ? undefined : (e) => startDrag(e, r.id, 'tab')}
      />
    )
  }
  // the live page follows the slot if the window is resized
  useEffect(() => {
    tabRef.current = tab ?? tabRef.current
  }, [tab])
  // the address popover over the header: the live page steps aside for its picture, and comes back where the slot
  // is. (The hover sidebar and top bar no longer move it aside: main slides the view with them, frame by frame.)
  useEffect(() => {
    asideRef.current = aside
    if (live === 'off') return
    // parked, not hidden (see setLiveAside): it comes back as it was, without laying itself out again. While it is
    // still loading too: main parks it as it opens, so it never shows over the popover
    if (!aside) {
      window.api.canvas.liveAside(false)
      placeLive()
      return
    }
    // The picture standing in under the popover (until its live stream is up) is the page as it is now: the one kept
    // was up to seconds old, and showed what had gone since (a site's toast, a menu). A fresh one first, waited for
    // at most ASIDE_FRESH_MS; a popover closed meanwhile steps nothing aside.
    let gone = false
    const step = (): void => {
      if (gone || !asideRef.current) return
      gone = true
      window.api.canvas.liveAside(true)
    }
    if (live !== 'on' || performance.now() - lastGrab.current < 300) return step()
    const timer = window.setTimeout(step, ASIDE_FRESH_MS)
    void grabShot().then(step)
    return () => window.clearTimeout(timer)
  }, [aside, live, placeLive, grabShot])
  // the zoom level shows in the bar while it is not the site's usual one
  useEffect(() => {
    if (live === 'on') readZoom()
  }, [live, readZoom])
  // (and when a split comes or goes: the slot is a new element then, at a new size)
  useEffect(() => {
    if (live !== 'on' || !slot.current) return
    const el = slot.current
    placeLive()
    // through placeLive: a resize while a popover is over the page must not bring the page back over it
    const ro = new ResizeObserver(placeLive)
    ro.observe(el)
    return () => ro.disconnect()
  }, [live, splitKey, placeLive])

  // ---- a split view: the other panes, live beside this card's page ----
  // (placed with the live page itself, in the same step: see placeLive)
  useEffect(() => {
    if (live !== 'on' || aside || !splitKey) return
    placeLive()
    return () => {
      if (!unmounting.current) window.api.canvas.liveCompanions?.([])
    }
  }, [live, aside, splitKey, placeLive])
  // Panes says where its panes are, every frame while they glide or a divider moves: the pages follow
  // nothing to measure while the preview flies (see Panes' `paused`): its live pages go up only at rest, and are
  // measured once at once then (settle), before they are put up
  const splitPaused = useCallback(() => !rest.current.done || closing.current, [])
  const reportSplit = useCallback(
    (rects: Record<number, Rect>): void => {
      // at rest, wherever the panel's opening animation has them now (see panesAtRest)
      splitRects.current = panesAtRest(root.current, rects)
      placeLive() // (its other panes with it)
    },
    [placeLive]
  )
  useLayoutEffect(() => {
    if (!splitKey) splitRects.current = null
  }, [splitKey])

  // sharing it to the space, from its More as from its card's menu (Canvas.tsx)
  const shareMenu = useShareMenu()
  /** What was picked in the page menu (the header's More button, or a right-click on the header). */
  const onPagePick = (what: PageMenuPick | null): void => {
    if (isShareAct(what)) shareMenu?.run(m.id, what)
    else if (what === 'ask') onAsk?.()
    else if (what === 'find') openFind()
    else if (what === 'site') openSite()
    else if (what === 'reader') toReader()
    else if (what === 'live') void goLive()
    else if (what === 'close') close()
  }
  const pageMenu = (x: number, y: number): void => {
    const id = tabRef.current
    if (id === null || !window.api.pageMenu) return
    void window.api
      .pageMenu(
        id,
        x,
        y,
        canLive && !liveOnly ? live === 'on' : undefined,
        shareMenu?.factsOf(m.id) ?? undefined
      )
      .then(onPagePick)
  }
  /** The site's settings (permissions, blocker, data): the address bar's own panel, a native view over the page. */
  const openSite = (): void => {
    const r = (siteBtn.current ?? titleEl.current)?.getBoundingClientRect()
    if (r) window.api.toggleSitePanel({ x: r.x, y: r.y, width: r.width, height: r.height })
  }
  const nav = (how: 'back' | 'forward' | 'reload' | 'stop'): void => {
    const id = onPartner && focusTab !== undefined ? focusTab : tabRef.current
    if (id !== null) window.api.canvas.liveNav(id, how)
  }
  const zoomLabel =
    live === 'on' && zoom && Math.abs(zoom.level - zoom.base) > 0.01
      ? `${zoomPercent(zoom.level)}%`
      : null

  const src = m.pdf ?? { url, file }
  const [pdfKey, setPdfKey] = useState(0)
  const [wasLoading, setWasLoading] = useState(!!page?.loading)
  if (!!page?.loading !== wasLoading) {
    setWasLoading(!!page?.loading)
    if (wasLoading && ownPdf(m.kind) && live === 'off') setPdfKey((k) => k + 1)
  }
  const bodyView = ownPdf(m.kind) ? (
    <PdfReader src={src} width={Math.min(PDF_W, w - 48)} reloadKey={pdfKey} />
  ) : m.kind === 'image' ? (
    m.image ? (
      <ImageViewer src={m.image} />
    ) : (
      <p className="cv-note-empty pad">No picture to show.</p>
    )
  ) : m.kind === 'answer' ? (
    <div className="cv-answer-full">
      <p className="cv-answer-q">{m.title}</p>
      {m.text !== undefined && m.placement === 'note' && onText ? (
        <NoteBody text={m.text} onText={onText} onLink={answerLinks} />
      ) : m.text ? (
        <AnswerText text={m.text} onLink={answerLinks} />
      ) : (
        <span className="cv-thinking">
          <i />
          <i />
          <i />
        </span>
      )}
    </div>
  ) : m.kind === 'video' ? (
    <div className="cv-video-full">
      {m.image && <Img src={m.image} />}
      <p>Videos play in the live page.</p>
    </div>
  ) : m.kind === 'pdf' ? (
    // shown for a moment, until the browser's own PDF viewer is up
    <div className="cv-video-full">
      <p>Opening the PDF...</p>
    </div>
  ) : (articleEmpty || !READER) && m.snap ? (
    // nothing to read on this page (an app, a map, a picture): how it looked is the next best thing
    <div className="cv-snap-full">
      <img src={m.snap} alt="" decoding="async" draggable={false} />
    </div>
  ) : (
    <ReaderView
      key={url ?? tab}
      tab={tab}
      url={tab === undefined ? url : undefined}
      stored={m.text}
      onEmpty={() => setArticleEmpty(true)}
    />
  )

  return (
    <div className="cv-expand" ref={root} role="dialog" aria-modal="false" aria-label={m.title}>
      <div className="cv-scrim" ref={scrim} onPointerDown={() => close()} />
      <div
        className={'cv-panel' + (bar === 'bottom' ? ' bar-bottom' : '') + (focus ? ' focus' : '')}
        ref={panel}
        style={{ left, top, width: w, height: h }}
      >
        {/* three zones: the page (nav, address) on the left, how to see it in the middle, what to do on the right.
            The rest (copy link, find, zoom) is in More and on a right-click of the bar. */}
        <header
          className="cv-panel-head"
          ref={head}
          onPointerEnter={onHeadEnter}
          onContextMenu={(e) => {
            // the board's own menu would sit under the live page: the page's menu is a native one, over it
            e.preventDefault()
            e.stopPropagation()
            pageMenu(e.clientX, e.clientY)
          }}
        >
          <div className="cv-hzone cv-hzone-l">
            {live !== 'off' && (
              <div className="cv-nav" role="group" aria-label="Page navigation">
                <button
                  type="button"
                  aria-label="Back"
                  title="Back (Alt+Left)"
                  disabled={!page?.canGoBack}
                  onClick={() => nav('back')}
                >
                  <BackIcon />
                </button>
                <button
                  type="button"
                  aria-label="Forward"
                  title="Forward (Alt+Right)"
                  disabled={!page?.canGoForward}
                  onClick={() => nav('forward')}
                >
                  <ForwardIcon />
                </button>
                {page?.loading ? (
                  <button
                    type="button"
                    aria-label="Stop"
                    title="Stop loading"
                    onClick={() => nav('stop')}
                  >
                    <StopIcon />
                  </button>
                ) : (
                  <button
                    type="button"
                    aria-label="Reload"
                    title="Reload (Ctrl+R)"
                    onClick={() => nav('reload')}
                  >
                    <ReloadIcon />
                  </button>
                )}
              </div>
            )}
            {pointed && pointed.id !== m.id && (
              <div className="cv-panel-title cv-pointed" aria-hidden="true">
                <span className="cv-panel-icon">
                  <HeadIcon m={pointed} />
                </span>
                <strong>{pointed.title || pointed.site}</strong>
                {siteBeside(pointed.title, pointed.site) && <span>{pointed.site}</span>}
              </div>
            )}
            <div
              className={'cv-panel-title' + (pointed && pointed.id !== m.id ? ' cv-hidden' : '')}
              title={m.title}
              ref={titleEl}
            >
              {/* the site icon doubles as its settings, as in the address bar */}
              {live !== 'off' && caps.site ? (
                <button
                  type="button"
                  ref={siteBtn}
                  className="cv-panel-icon cv-sitebtn"
                  aria-label="Site settings"
                  title="Site settings: permissions, blocker, data"
                  onClick={openSite}
                >
                  <HeadIcon m={m} />
                </button>
              ) : (
                <span className="cv-panel-icon" aria-hidden="true">
                  <HeadIcon m={m} />
                </span>
              )}
              <strong
                className={canEditUrl ? 'edit' : undefined}
                onClick={canEditUrl ? () => void editAddress() : undefined}
              >
                {headTitle}
              </strong>
              {canEditUrl
                ? (headSite || !headTitle) && (
                    <button
                      type="button"
                      className="cv-panel-site"
                      title={`${href || headSite} (Ctrl+L to change)`}
                      onClick={() => void editAddress()}
                    >
                      {headSite || href}
                    </button>
                  )
                : headSite && <span>{headSite}</span>}
            </div>
            {/* a recent tab pointed at shows its address here, but the star is this page's: it steps out of sight (its
                place kept, so nothing beside it moves) until the pointer leaves or that tab is switched to */}
            {live !== 'off' && caps.bookmark && page && (
              <button
                type="button"
                disabled={!!pointed}
                aria-hidden={pointed ? true : undefined}
                style={pointed ? { visibility: 'hidden' } : undefined}
                className={'cv-hbtn' + (page.bookmarked ? ' on' : '')}
                aria-label={page.bookmarked ? 'Remove bookmark' : 'Bookmark this page'}
                aria-pressed={page.bookmarked}
                title={page.bookmarked ? 'Remove bookmark (Ctrl+D)' : 'Bookmark this page (Ctrl+D)'}
                onClick={() => window.api.toggleBookmark()}
              >
                <StarIcon filled={page.bookmarked} />
              </button>
            )}
          </div>
          {/* what comes and goes (open live, unsplit, zoom): left of the tabs, so it never moves them */}
          <div className="cv-hzone cv-hvar">
            {/* no reader: a page that did not open live gets a way to try again, nothing else */}
            {canLive && live === 'off' && (
              <button type="button" className="cv-pill" onClick={() => void goLive()}>
                <LiveIcon />
                Open live
              </button>
            )}
            {panes && (
              <button
                type="button"
                className="cv-hbtn"
                aria-label="Unsplit"
                title="Unsplit: the tabs stay open, each on its own"
                onClick={() => window.api.unsplit()}
              >
                <UnsplitIcon />
              </button>
            )}
            {zoomLabel && (
              <button
                type="button"
                className="cv-hzoom"
                title="Page zoom (Ctrl+0 for the usual size)"
                onClick={(e) => {
                  const r = e.currentTarget.getBoundingClientRect()
                  pageMenu(r.left, bar === 'bottom' ? r.top - 4 : r.bottom + 4)
                }}
              >
                {zoomLabel}
              </button>
            )}
            {ownPdf(m.kind) && live === 'off' && (
              <button
                type="button"
                className="cv-hbtn"
                aria-label="Reload"
                title="Reload the PDF"
                onClick={() => setPdfKey((k) => k + 1)}
              >
                <ReloadIcon />
              </button>
            )}
          </div>
          <div className="cv-hzone cv-hzone-c">
            {/* everything playing, this page included: its pill pauses and mutes it (the header has no mute of its own) */}
            {island && island.items.length > 0 && (
              <NowPlaying
                items={island.items}
                spaces={island.spaces}
                activeSpaceId={island.activeSpaceId}
                here={tab}
                onGo={onPlaying}
                onHover={(t) =>
                  setPointed(
                    t && {
                      id: t.id,
                      title: t.private || t.tor ? 'Private tab' : t.aiTitle || t.title,
                      site: t.private || t.tor ? '' : displayHost(t.url),
                      favicon: t.private || t.tor ? undefined : (t.favicon ?? undefined)
                    }
                  )
                }
                onList={(open) => {
                  if (open) grabShot() // the page stands in as a picture while the list covers it
                  setIslandOpen(open)
                }}
              />
            )}
            {recent && recent.length > 1 && onSwitch && (
              <div className="cv-recent" role="tablist" aria-label="Recent tabs" ref={strip}>
                <i className="cv-recent-pill" aria-hidden="true" />
                {stripItems(recent, splitIds).map((item) =>
                  Array.isArray(item) ? (
                    // the split: one joined pill (as the tab view's strip joins a split's tabs)
                    <span key="pair" className={'cv-recent-pair' + (panes ? ' open' : '')}>
                      {item.map(stripTab)}
                    </span>
                  ) : (
                    stripTab(item)
                  )
                )}
              </div>
            )}
            {onOpenTab && (
              <StripInbox
                // the sites waiting, other than what is on screen in this preview
                waiting={waiting.filter(
                  (w) => !w.tabs.some((id) => id === tab || split?.some((p) => p.tab === id))
                )}
                open={inboxOpen}
                onOpen={() => {
                  grabShot() // the page stands in as a picture while the list covers it
                  setInboxOpen(true)
                }}
                onClose={() => setInboxOpen(false)}
                onPick={(id) => {
                  setInboxOpen(false)
                  onOpenTab(id)
                }}
              />
            )}
          </div>
          {/* Ask, More and the way back: always there, always in the same place */}
          <div className="cv-hzone cv-hzone-r cv-hacts">
            {onAsk && (
              <button
                type="button"
                className="cv-hbtn cv-hask"
                aria-label="Ask about this page"
                title="Ask about this page"
                onClick={onAsk}
              >
                Ask
              </button>
            )}
            {tab !== undefined ? (
              <button
                type="button"
                className="cv-hbtn"
                aria-label="More"
                aria-haspopup="menu"
                title="More: bookmark, copy link, find, zoom..."
                onClick={(e) => {
                  const r = e.currentTarget.getBoundingClientRect()
                  pageMenu(r.left, bar === 'bottom' ? r.top - 4 : r.bottom + 4)
                }}
              >
                <MoreIcon vertical />
              </button>
            ) : (
              // no tab yet, so no page menu: what it would offer that needs none
              <>
                {href && /^https?:/i.test(href) ? (
                  <button
                    type="button"
                    className={'cv-hbtn' + (copied ? ' on' : '')}
                    aria-label={copied ? 'Link copied' : 'Copy link'}
                    title={copied ? 'Copied' : 'Copy link'}
                    onClick={copy}
                  >
                    {copied ? <CheckGlyph /> : <LinkGlyph />}
                  </button>
                ) : null}
              </>
            )}
            {/* back down into its card on the board (the page stays open as a tab): an arrow down, not a close */}
            <button
              type="button"
              className="cv-hbtn"
              aria-label="Back to the board"
              title="Back to the board (Esc)"
              onClick={() => close()}
            >
              <ChevronDownIcon />
            </button>
          </div>
        </header>
        {findKey !== null && live === 'on' && (
          <div className="cv-findrow">
            <FindBar focusKey={findKey} onClose={() => setFindKey(null)} />
          </div>
        )}
        <div className="cv-panel-body" ref={body}>
          {live === 'off'
            ? bodyView
            : (() => {
                const own = (
                  <div className="cv-live-slot" data-native-view ref={slot} key={tab ?? 'own'}>
                    {/* always under the native view: whenever it is away (in flight, a popover over it, closing),
                      the page is still there in picture, never an empty slot. Decoded with the frame (sync): a
                      picture that came a frame late would be a blank frame */}
                    {((live === 'on' && shot) || m.snap) && (
                      <img
                        src={(live === 'on' && shot?.src) || m.snap}
                        style={(live === 'on' && shot?.box) || undefined}
                        alt=""
                        decoding="sync"
                        draggable={false}
                      />
                    )}
                    {/* under a popover the page goes on live, streamed over its picture (it would freeze otherwise) */}
                    {aside && !torWaiting && live === 'on' && tab !== undefined && tab !== null && (
                      <TabStream tab={tab} className="cv-live-stream" />
                    )}
                    {/* a Tor page waiting for Tor: how far it has got, where the page will be */}
                    {torWaiting && <TorProgress variant="page" />}
                    {/* a page drawn off screen (Settings, Draw pages inside the window) is drawn here itself, over its
                      picture, from the first frame of the flight: it moves with the panel instead of standing in
                      as a picture until the panel is at rest (preload/osr.ts finds it by its tab) */}
                    {tab !== null && <canvas className="cv-live-osr" data-osr-tab={tab} />}
                    {live === 'loading' && <span className="cv-live-bar" />}
                  </div>
                )
                if (!panes)
                  return (
                    <>
                      {own}
                      {/* a strip tab dragged over the page: the split it would make, as tab view shows it (the
                          pages' pictures at their new sizes; the live page is parked meanwhile), and the page's hit
                          area. Places nothing: the live pages follow once the split is made. */}
                      {drag && tab !== undefined && (
                        <div className="cv-live-split cv-drop-only">
                          <Panes
                            tabs={allTabs}
                            activeId={tab}
                            layout={null}
                            preview={
                              drag.target?.kind === 'pane'
                                ? applyDrop(null, drag.id, drag.target.tabId, drag.target.edge)
                                : undefined
                            }
                            thumbs={thumbs}
                            dragId={drag.id}
                            onHeaderPointerDown={() => undefined}
                            report={() => undefined}
                            onHold={() => undefined}
                          />
                        </div>
                      )}
                    </>
                  )
                return (
                  <div className="cv-live-split">
                    <Panes
                      tabs={allTabs}
                      activeId={focusTab ?? null}
                      layout={layout}
                      preview={
                        drag?.target?.kind === 'pane'
                          ? applyDrop(layout, drag.id, drag.target.tabId, drag.target.edge)
                          : undefined
                      }
                      thumbs={splitThumbs}
                      dragId={drag?.id ?? null}
                      onHeaderPointerDown={(e, id) => {
                        pictureSplit()
                        startDrag(e, id, 'pane')
                      }}
                      report={reportSplit}
                      paused={splitPaused}
                      measureNow={splitMeasure}
                      onHold={setSplitHold}
                    />
                  </div>
                )
              })()}
        </div>
      </div>
      {drag && <DropIndicator drag={drag} />}
      {/* the chip that rides the pointer, as in the tab view (the preview had none: a dragged head just vanished) */}
      {drag && <DragLayer drag={drag} tab={allTabs.find((t) => t.id === drag.id)} />}
      {/* the flight's soft shadow and light rim, over the panel's clipped edge (see draw) */}
      <div className="cv-fly-edge" ref={edge} aria-hidden="true" />
    </div>
  )
}
