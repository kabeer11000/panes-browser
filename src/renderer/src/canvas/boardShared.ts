// Constants, types and small helpers shared by the board (Canvas.tsx) and its hooks.
import { boundsOf, cardBox, type Box, type CanvasState } from '@shared/ai/canvas'
import { splitBox } from '@shared/ai/split'
import { type End } from '@shared/ai/connectors'
import { type Snap } from '@shared/ai/snap'
import type { CardModel } from './model'
import type { TabKind } from '@shared/tabkind'
import { READER } from './model'
import { markBox, marksOf, type CanvasMark, type ShapeKind } from '@shared/ai/canvasMarks'
import { type Ref } from '@shared/ai/canvasTools'
import { reducedMotion, springAnimate } from '@renderer/motion'

/** Room for a frame's title row, in screen px: a popover that has to go below the frame's top sits under it. */
/** The board's own bars and panels over it: pointer input there is theirs, never the board's (hover, press, double
 * click, the board's menu). One list, so no handler forgets one. */
export const CHROME =
  '.cv-bar,.cv-toast,.cv-sbar,.cv-confirm,.cv-expand,.cv-top,.cv-new,.cv-dock,.cv-dock-handle,.cv-strip-row,.cv-strip,.cv-ctx,.cv-quick,.cv-aioff'

export const FRAME_HEAD_PX = 44

/** Wheel px per mm of two-finger touchpad travel, as last measured (shared/freeScroll.ts). */
export const GAIN_KEY = 'panes.touchpadGain'

/** The board's "AI is off" note was dismissed (see aiOffSeen). */
export const AI_OFF_SEEN = 'panes.aiOffSeen'

/** Instant find with a single match opens it after this pause in typing (ms). */
export const QUICK_OPEN_MS = 400

/** How long a tab asked for on the board waits for its card before the board makes way for the tab itself. */
export const SHOW_CARD_WAIT = 1500

/** A link a page on the board opened, waiting for its tab's card (useBoardLeave, useBoardTabSync), by the new tab. */
export interface LinkOpened {
  from: number
  at: number
  /** Meant for the background (middle or Ctrl-click): placed with its arrow, the preview and selection stay. */
  behind: boolean
}
/** A link's card that has not come in this long is not waited for. */
export const LINK_WAIT_MS = 8000

/** A gesture held for the preview (see heldByPreview) with no touchpad frame for this long has ended unseen. */
export const HELD_STALE_MS = 400

export type Phase = 'loading' | 'entering' | 'open' | 'leaving'

/** The board's part in a space switch, shared by every board this run mounts. */
export const boardSwap: {
  /**
   * The space whose board is up. A board made while another space's is still up (the board is keyed by its space,
   * and a new one renders before the old one goes) is a swap: it holds the place opaque while it loads and fades in,
   * instead of showing the page behind it (the new space's blank tab) for a moment and then flying a page into a card.
   */
  boardSpace: number | null
  /** A board for another space is mounting in place of this one (when, and which way along the spaces it goes). */
  swapping: { at: number; dir: number } | null
  /** The board on screen (the newest mounted). */
  liveRoot: HTMLDivElement | null
  /** The board that left, held over the new one until the new one is ready, then sliding away. */
  swapOut: { wrap: HTMLDivElement; timer: number } | null
  /** No board has opened yet in this run (the first one may be Panes coming back onto the board after a restart). */
  firstBoardOfRun: boolean
} = { boardSpace: null, swapping: null, liveRoot: null, swapOut: null, firstBoardOfRun: true }

// ---- a space switch on the board: the whole board slides (spring `space`) ----

/** The old board, unmounted: its layer stays on screen over the new board (no blank frame) until `slideSwap`. */
export function holdLeaving(l: HTMLDivElement): void {
  const host = boardSwap.liveRoot
  if (
    !boardSwap.swapping ||
    performance.now() - boardSwap.swapping.at > 500 ||
    !host ||
    reducedMotion()
  )
    return
  // A layer still in the page is a board still mounted: StrictMode runs a new board's effect cleanup once as it mounts,
  // and taking that layer carried the new board's own surface off with the old one (a blank board after a switch).
  if (l.isConnected) return
  boardSwap.swapOut?.wrap.remove()
  const wrap = document.createElement('div')
  wrap.className = 'cv-swapout'
  wrap.setAttribute('aria-hidden', 'true')
  wrap.inert = true
  wrap.appendChild(l)
  const grid = host.querySelector(':scope > .cv-grid')
  if (grid) grid.after(wrap)
  else host.prepend(wrap)
  // the new board never came (an error): the old one goes anyway
  boardSwap.swapOut = { wrap, timer: window.setTimeout(() => slideSwap(null, 1, 0), 1500) }
}

/** The new board is ready: the old one leaves up (blurring, fading), the new one rises from below, as one move. */
export function slideSwap(layer: HTMLDivElement | null, dir: number, h: number): void {
  const out = boardSwap.swapOut
  boardSwap.swapOut = null
  const dist = Math.max(200, h || window.innerHeight) * 0.9 * dir
  const blur = document.documentElement.dataset.fx !== 'low'
  if (out) {
    window.clearTimeout(out.timer)
    const a = springAnimate(
      out.wrap,
      [
        { translate: '0 0', opacity: 1, filter: blur ? 'blur(0px)' : 'none' },
        { translate: `0 ${-dist}px`, opacity: 0, filter: blur ? 'blur(8px)' : 'none' }
      ],
      'space',
      { fill: 'forwards' }
    )
    const done = (): void => out.wrap.remove()
    a.finished.then(done, done)
  }
  if (layer)
    springAnimate(
      layer,
      [
        { translate: `0 ${dist}px`, opacity: 0 },
        { translate: '0 0', opacity: 1 }
      ],
      'space'
    )
}

/** A file on its way onto the board: what it is called, and how to keep a copy of it or read it as text. */
export interface Incoming {
  name: string
  mime: string
  /** A file with no card of its own still goes on as a link to it (a download), instead of being refused. */
  other?: boolean
  keep: () => Promise<{ file: string; name: string } | null>
  read: () => Promise<string>
}

export type Pos = Map<string, { x: number; y: number }>

/**
 * Something new asked for at a spot of the board: the screen point in the root, and where on the board. `fill`: a
 * blank tab's card that was clicked (what is typed goes into that tab, in that spot). `from`: the tab open in the
 * preview when Ctrl+T came (the new tab is opened from it, its card beside that tab's).
 */
export interface NewAt {
  sx: number
  sy: number
  wx: number
  wy: number
  fill?: number
  from?: number
  /** Private or Tor (Ctrl+Shift+N, the menus): the popover opens in that mode. */
  kind?: TabKind
}

export interface Item {
  key: string
  el: HTMLElement
}

export type Gesture =
  | { kind: 'pan'; samples: Array<{ t: number; x: number; y: number }>; lx: number; ly: number }
  | {
      kind: 'marquee'
      x0: number
      y0: number
      base: Set<string>
      /** Zoomed out, a box drawn from a card or a section's fill: what a plain click there picks (see onDown). */
      click?: { key: string; sx: number; sy: number }
      /** The pointer is held by the board (from the first move: see onGestureMove). */
      captured?: boolean
    }
  | { kind: 'draw'; wx: number; wy: number }
  | { kind: 'stroke'; pen: 'pen' | 'marker'; pts: number[] }
  | { kind: 'shape'; shape: ShapeKind; x0: number; y0: number }
  | {
      /** Moving drawn marks (with their groups); Alt leaves the originals and moves copies. */
      kind: 'marks'
      ids: string[]
      sx: number
      sy: number
      moved: boolean
      copy: boolean
      els: SVGElement[]
      ldx: number
      ldy: number
      /** The section they would join if let go here (lit). */
      target: string | null
    }
  | {
      /** Resizing or turning a drawn mark. */
      kind: 'markop'
      op: 'resize' | 'rotate'
      /** The side or corner pressed, for a resize ('n', 'se', ...). */
      dir: string
      id: string
      sx: number
      sy: number
      start: CanvasMark
      moved: boolean
    }
  | {
      /** Drawing a connector, or moving one end of one (`existing`). `fixed` is the end that stays. */
      kind: 'connect'
      fixed: End
      which: 'from' | 'to'
      existing: string | null
      sx: number
      sy: number
      moved: boolean
      end: End | null
      /** A plain line (the L tool): straight, no arrowheads, whatever the connector style is. */
      line: boolean
    }
  | {
      kind: 'item'
      what: 'card' | 'frame' | 'note'
      id: string
      cards: number[]
      sx: number
      sy: number
      shift: boolean
      moved: boolean
      items: Item[]
      target: string | null
      /** The move last shown (snapped while Shift is held): the drop uses the same. */
      ldx: number
      ldy: number
      /** Dropping here opens the dragged card beside this one (its left or right edge). */
      splitTo?: { id: number; edge: 'left' } | null
      /** The cards dragged are a split view: they stay side by side, loose. */
      split?: boolean
      /** The rest of the selection that goes along: its notes and drawings (cards are in `cards`). */
      notes?: string[]
      marks?: string[]
    }
  | {
      kind: 'nresize'
      id: string
      dir: string
      start: Box
      sx: number
      sy: number
      el: HTMLElement | null
      w: number
      h: number | null
    }
  | {
      kind: 'resize'
      id: string
      dir: string
      start: Box
      sx: number
      sy: number
      el: HTMLElement | null
      box: Box
    }
  | {
      kind: 'cresize'
      id: number
      dir: string
      start: Box
      sx: number
      sy: number
      el: HTMLElement | null
      box: Box
    }

export const EASE = 'cubic-bezier(0.22, 1, 0.36, 1)'

export const TIDY_GLIDE_MS = 760

/**
 * The most a tidy waits for its groups. However main is doing (a slow model, a huge board), the board is never left
 * "tidying" with no way out: past this it gives up and says so.
 */
export const TIDY_WAIT_MS = 10_000

/** How long a tidy waits for the model's section names before it moves without them (they follow). */
export const NAME_WAIT_MS = 2500

/** Section names from the model, by section, with the name each had when asked. */
export type Named = Map<string, { was: string; name: string }>

/** The model's names put on their sections; one the person renamed or pinned meanwhile keeps theirs. */
export const withNames = (s: CanvasState, named: Named): CanvasState => ({
  ...s,
  frames: s.frames.map((x) => {
    const n = named.get(x.id)
    return n && !x.pinned && x.name === n.was ? { ...x, name: n.name } : x
  })
})

export const UNDO_MAX = 60

export const DRAG_PX = 4

export const MARGIN = 360

/** While the board moves, cards coming into view are mounted at most this often (see updateVisible). */
export const VIS_MOVING_MS = 150

export const DOCK_W = 380

export const DOCK_MIN = 300

export const DOCK_MAX = 720

export const LOD_K = 0.22

/**
 * Below this zoom a card's words (its title beneath, a placeholder's name and address) are under 5 px on screen:
 * unreadable specks that shimmer as the board moves. They go from here; the pictures stay (LOD_K, further out, swaps
 * those for small copies). 12.5 px titles at 0.4 are 5 px.
 */
export const WORDS_K = 0.4

/** The board's height under the toolbar at the bottom (and its banners): fitting leaves it out, so nothing lands behind them. */
export const BAR_ROOM = 84

export const SAVE_MS = 700

/** A shared space's board goes to the others about this soon after a change (it is live for them). */
export const SAVE_SHARED_MS = 60

export const clamp = (v: number, lo: number, hi: number): number => Math.min(hi, Math.max(lo, v))

export const isEditable = (t: EventTarget | null): boolean =>
  t instanceof HTMLElement && (t.isContentEditable || /^(INPUT|TEXTAREA|SELECT)$/.test(t.tagName))

/**
 * A control that Enter and Space press (a button, a link) with the keyboard on it: reached from the keyboard
 * (:focus-visible), so a button merely clicked last keeps no hold on the board's own Enter and Space.
 */
export const isControl = (t: EventTarget | null): boolean =>
  t instanceof Element && t.matches(':focus-visible') && !!t.closest('button, a[href], summary')

/** Where every card and section is (and how big a section is): a tidy that would change none of it is not run. */
export const layoutKey = (s: CanvasState): string =>
  s.cards.map((c) => `${c.id}:${c.x},${c.y},${c.frame}`).join(';') +
  '|' +
  s.frames.map((f) => `${f.id}:${f.x},${f.y},${f.w},${f.h}`).join(';')

export const positionsOf = (s: CanvasState, off?: Pos): Pos => {
  const out: Pos = new Map()
  for (const c of s.cards) out.set(`c${c.id}`, { x: c.x, y: c.y })
  for (const f of s.frames) out.set(`f${f.id}`, { x: f.x, y: f.y })
  for (const n of s.notes) out.set(`n${n.id}`, { x: n.x, y: n.y })
  for (const m of marksOf(s)) {
    const b = markBox(m)
    out.set(`m${m.id}`, { x: b.x, y: b.y })
  }
  // the split view's box glides with its cards
  const box = s.split ? splitBox(s, s.split) : null
  if (box) out.set('split', { x: box.x, y: box.y })
  if (off) {
    for (const [k, d] of off) {
      const p = out.get(k)
      if (p) out.set(k, { x: p.x + d.x, y: p.y + d.y })
    }
  }
  return out
}

/**
 * How big every card, section and note is, and the split view's box, by key: what a glide needs to tell whether it
 * would be seen, read from the state rather than the elements (offsetWidth after the board changed laid out the whole
 * board, then and there).
 */
export const sizesOf = (s: CanvasState): Map<string, { w: number; h: number }> => {
  const out = new Map<string, { w: number; h: number }>()
  for (const c of s.cards) out.set(`c${c.id}`, cardBox(c))
  for (const f of s.frames) out.set(`f${f.id}`, f)
  for (const n of s.notes) out.set(`n${n.id}`, n)
  const box = s.split ? splitBox(s, s.split) : null
  if (box) out.set('split', box)
  return out
}

/** A selection key ('c:12', 'f:f2', 'n:n3', 'm:m4') as an object reference. */
export const parseKey = (k: string): Ref | null => {
  const id = k.slice(2)
  if (k[0] === 'c') return { kind: 'card', id: Number(id) }
  if (k[0] === 'f') return { kind: 'frame', id }
  if (k[0] === 'n') return { kind: 'note', id }
  if (k[0] === 'm') return { kind: 'mark', id }
  return null
}

export const keyOf = (el: HTMLElement | SVGElement): string | null =>
  el.dataset.cid
    ? `c${el.dataset.cid}`
    : el.dataset.fid
      ? `f${el.dataset.fid}`
      : el.dataset.splitbox !== undefined
        ? 'split'
        : el.dataset.nid
          ? `n${el.dataset.nid}`
          : el.dataset.mid !== undefined && el.dataset.mh === undefined
            ? `m${el.dataset.mid}`
            : null

/** Where a held thing is on the board (by its key), for the pivot a group turns about. */
export const boxOfKey = (s: CanvasState, key: string): Box | null => {
  const id = key.slice(1)
  if (key === 'split') return s.split ? splitBox(s, s.split) : null
  if (key[0] === 'c') {
    const c = s.cards.find((x) => x.id === Number(id))
    return c ? cardBox(c) : null
  }
  if (key[0] === 'n') return s.notes.find((x) => x.id === id) ?? null
  if (key[0] === 'f') return s.frames.find((x) => x.id === id) ?? null
  if (key[0] === 'm') {
    const m = marksOf(s).find((x) => x.id === id)
    return m ? markBox(m) : null
  }
  return null
}

/**
 * How a held set turns: one card or note about its own middle (null); several, or a drawing, together about the
 * middle of all of them, so they stay one rigid thing.
 */
export const groupOf = (
  s: CanvasState,
  items: Array<{ key: string; el: Element }>
): { origin: { x: number; y: number }; size: number } | null => {
  if (items.length === 1 && !(items[0].el instanceof SVGElement)) return null
  const b = boundsOf(items.flatMap((it) => boxOfKey(s, it.key) ?? []))
  return b ? { origin: { x: b.x + b.w / 2, y: b.y + b.h / 2 }, size: Math.hypot(b.w, b.h) } : null
}

/** Efficient mode (Settings): shorter motion, nothing optional. */
export const lowFx = (): boolean => document.documentElement.dataset.fx === 'low'

/** A web page's shape in its tab: the screen's, kept between 4:3 and 21:9 (a portrait or odd screen gives 16:10). */
export function pageAspect(): number {
  const ar = window.screen.availWidth / Math.max(1, window.screen.availHeight)
  return ar >= 4 / 3 && ar <= 21 / 9 ? Math.round(ar * 100) / 100 : 16 / 10
}

/** How long a tab closed from the board stays hidden while its page closes (see `closing`). */
export const CLOSE_HOLD_MS = 6000

export const benchThumbs: Record<number, string> = {}

export const EMPTY_MODEL: CardModel = {
  id: 0,
  kind: 'page',
  title: '',
  site: '',
  reader: false,
  toggle: false,
  tor: false,
  audible: false,
  muted: false,
  ringing: false,
  current: false,
  isTab: false,
  streaming: false
}

export const centerOf = (b: Box): { x: number; y: number } => ({
  x: b.x + b.w / 2,
  y: b.y + b.h / 2
})

/**
 * Whether a page card shows its words or its picture: what the person picked for it, else words for a document and
 * the picture for an app-like page. It can be switched when it has both.
 */
export function readerOf(
  page: boolean,
  documentLike: boolean,
  hasText: boolean,
  hasSnap: boolean,
  picked: 'reader' | 'snapshot' | undefined
): { reader: boolean; toggle: boolean } {
  if (!page || !READER) return { reader: false, toggle: false }
  const reader =
    picked === 'snapshot' && hasSnap ? false : picked === 'reader' && hasText ? true : documentLike
  return { reader, toggle: hasText && hasSnap }
}

export const hit = (a: Box, b: Box): boolean =>
  a.x < b.x + b.w && b.x < a.x + a.w && a.y < b.y + b.h && b.y < a.y + a.h

export const px = (r: { left: number; top: number; width: number; height: number }): Keyframe => ({
  left: `${r.left}px`,
  top: `${r.top}px`,
  width: `${r.width}px`,
  height: `${r.height}px`
})

/**
 * Functions a hook calls from its event handlers that the board makes only after that hook (later in the same
 * render). Filled by Canvas right after each is made; read only once the render is over.
 */
export interface BoardLate {
  openWaiting: (id: number) => void
  switchPreview: (next: number, live?: boolean, still?: boolean) => void
  snapMarks: (s0: CanvasState, ids: string[], dx: number, dy: number, k: number) => Snap | null
  drawGuides: (sn: Snap | null) => void
  snapMove: (
    s0: CanvasState,
    g: Extract<Gesture, { kind: 'item' }>,
    dx: number,
    dy: number,
    k: number
  ) => Snap | null
  canTab: (id: number) => boolean
  joinOnBoard: (id: number, onto: { id: number; edge: 'left' }) => Promise<void>
}

/** The site to show beside a page's title, or '' when it would only say the title again (an untitled page is named
 * by its site, "localhost:9399 localhost:9399"; Panes' own pages by their address, "Screen time screen-time"). */
export function siteBeside(title: string | undefined, site: string | undefined): string {
  if (!site) return ''
  const bare = (s: string): string =>
    s
      .trim()
      .toLowerCase()
      .replace(/^www\./, '')
      .replace(/[^\p{L}\p{N}]/gu, '')
  return title && bare(title) === bare(site) ? '' : site
}
