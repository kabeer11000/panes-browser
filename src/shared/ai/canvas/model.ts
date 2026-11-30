import { GROUP_THRESHOLD } from '../cluster'
import type { CanvasItem } from '../canvasItems'
import type { CanvasMark } from '../canvasMarks'
import type { CanvasConnector } from '../connectors'
import type { Widget } from '../../widgets'

/**
 * Canvas mode layout: every function here is pure (no Electron, no DOM) and deterministic, so the same tabs and
 * the same saved board always give the same board. Coordinates are board units; the renderer scales them.
 * Private and Tor tabs are never part of what is clustered (see `clusterable`) and live in their own frame.
 */

export const CARD_W = 240
export const CARD_H = 300
/** The row under a page's picture for its title (Cards.tsx, `.cv-under` in canvas.css): part of the card's height. */
export const CARD_UNDER = 26
export const CARD_MIN_W = 160
export const CARD_MAX_W = 960
export const CARD_MIN_H = 110
export const CARD_MAX_H = 900
export const GAP = 16
/**
 * Between rows of cards: more than between columns, since a page's title sits under its picture (CARD_UNDER) and
 * must read as that picture's, not as the next row's.
 */
export const ROW_GAP = 30
export const PAD = 24
/** The room a section keeps above its cards. Its title sits outside, above its top edge, so this is the padding. */
export const HEAD = PAD
/** The room above a section's cards in boards laid out before the title moved outside (see `liftSections`). */
const OLD_HEAD = 44
export const FRAME_GAP = 56
/**
 * A split view inside a section has a lip on top of it for its label. The row it sits in is set this much lower
 * (and each row below with it) so the lip has room and never runs over the card above.
 */
export const SPLIT_LIP = 32
/**
 * How far the outline of a split inside a section sits out from its cards (its padding), and the clear space kept
 * between that outline and anything else (other cards, the section's edges). Together they are the section's own
 * padding, so a section looks the same with a split in it as without: only the split's lip adds height.
 */
export const SPLIT_INSET = 12
export const SPLIT_CLEAR = PAD - SPLIT_INSET
/** The extra room above a split's row (its lip and the clear space), and below it (its padding and clear space). */
export const SPLIT_ROW_EXTRA = SPLIT_LIP + SPLIT_CLEAR - ROW_GAP
export const SPLIT_ROW_BELOW = SPLIT_INSET + SPLIT_CLEAR - ROW_GAP
/** The same above a split in a section's first row, which has the section's padding above it instead of a gap. */
export const SPLIT_TOP_EXTRA = SPLIT_LIP + SPLIT_CLEAR - HEAD
/** How much wider a section holding a split is on each side (and lower, when the split is its last row): none. */
export const SPLIT_SIDE = SPLIT_INSET + SPLIT_CLEAR - PAD
export const NOTE_W = 240
/** A sticky note is square, as paper ones are: it never shrinks below this, and grows only for long text. */
export const NOTE_H = 240
export const NOTE_MIN_W = 160
export const NOTE_MAX_W = 520
export const NOTE_MIN_H = 72
export const NOTE_MAX_H = 900
/** Sticky-note colours, by name (canvas.css .cv-note.c0 to .c5). */
export const NOTE_COLOR_NAMES = ['Yellow', 'Pink', 'Green', 'Blue', 'Purple', 'Orange'] as const
export const NOTE_COLORS = NOTE_COLOR_NAMES.length
export const OTHER_ID = 'other'
export const PRIVATE_ID = 'private'
export const MAX_COLS = 6
// A board wants looser groups than the suggestion row: measured with EmbeddingGemma, tabs on one topic average
// 0.4 to 0.75 against each other (short pages like "Mars" sit at the low end), so 0.4 keeps topics together.
export const CANVAS_THRESHOLD = GROUP_THRESHOLD - 0.1
export const NAME_MAX = 40
export const FRAME_COLORS = 7
export const VIEWS_MAX = 600

export interface Box {
  x: number
  y: number
  w: number
  h: number
}
/** `result`: made by the prompt (found pages, an answer); it holds cards that are not tabs. */
export type FrameKind = 'topic' | 'other' | 'private' | 'user' | 'result'
export interface CanvasFrame extends Box {
  id: string
  name: string
  kind: FrameKind
  /** The person named, moved or made it: Tidy up leaves its place alone. */
  pinned: boolean
  /** Folded into a stack: the size it has when open (its own w and h are the pile's). */
  stack?: { w: number; h: number }
  /** The person opened this results frame: it is not folded up again by itself. */
  fan?: boolean
  /** A colour the person picked (0 .. FRAME_COLORS - 1); none: the space's own. */
  color?: number
  /** The person resized it: it no longer hugs its contents, it only grows to keep them inside. */
  sized?: boolean
  /**
   * Laid out by hand (as in FigJam): what the person drops in stays exactly where it was dropped, nothing is put back
   * on a grid, and it only grows to keep its contents. A drop into a section makes it so; back to a grid when it is
   * fitted to its contents again (unsizeFrame).
   */
  free?: boolean
}
export interface CanvasCard {
  id: number
  url: string
  /** Top-left corner on the board. */
  x: number
  y: number
  /** Size when resized by hand (defaults to CARD_W by CARD_H). */
  w?: number
  h?: number
  frame: string | null
  /** The person put it here by hand: Tidy up leaves it in its frame. */
  manual: boolean
  private: boolean
  /** Size: true when fitted to its video's shape, false when set by hand; missing: never sized. */
  fit?: boolean
  /** A tab's card the person shared with their shared space: only these (and a tab shown live) reach the others. */
  shared?: boolean
  /** The site it was shared on: on another site the others keep the last of it (sharingPaused in canvasItems.ts). */
  sharedSite?: string
}
export interface CanvasNote extends Box {
  id: string
  text: string
  color: number
  /** The section it belongs to (moves with it, counts in its size); none or missing: loose on the board. */
  frame?: string | null
  /** A height the person dragged it to: the note grows past it for its text, never shrinks below it. */
  minH?: number
  /** A stopwatch, timer or reminder (shared/widgets.ts): the note is that widget, its text the widget's label. */
  widget?: Widget
}
export interface Viewport {
  x: number
  y: number
  k: number
}
export interface CanvasState {
  v: 1
  /** 2: sections keep their title outside (above them). Missing in boards laid out before that (see `liftSections`). */
  lay?: 2
  /** Which run of the app the tab ids belong to: ids of an earlier run only match by address. */
  boot: string
  seq: number
  frames: CanvasFrame[]
  cards: CanvasCard[]
  notes: CanvasNote[]
  /** What the cards that are not tabs (negative ids) hold. Keyed by the card id. */
  items: Record<string, CanvasItem>
  /** Arrows between cards, notes, frames and points (see connectors.ts). Missing in boards saved before them. */
  connectors?: CanvasConnector[]
  /** Freehand lines, shapes and labels (see canvasMarks.ts). */
  marks?: CanvasMark[]
  /** How a page card shows, as the person chose it (by address): its words, or the picture of the page. */
  views?: Record<string, CardView>
  /** Pages last looked at live when opened from their card (by address): they open live again. */
  previews?: Record<string, 'live'>
  view: Viewport | null
  /** The card whose preview was open when the board was last saved: it opens again when the board comes back. */
  open?: number | null
  /** When it was last saved (ms); set by main, missing in boards saved before it. */
  usedAt?: number
  /**
   * The cards shown side by side in split view, in the split's order (kept in step with the tabs by the board).
   * A section lays them out as one unit: next to each other in one row, never wrapped apart.
   */
  split?: number[]
  /** Other people's tabs (their card ids, see share/doc.ts mirrorId) this person took off their own board. */
  hiddenMirrors?: number[]
}
export type CardView = 'reader' | 'snapshot'
export interface TabLite {
  id: number
  url: string
  /** Private or Tor. */
  private: boolean
}
export interface Group {
  name: string
  ids: number[]
}

export const emptyState = (boot = ''): CanvasState => ({
  v: 1,
  lay: 2,
  boot,
  seq: 0,
  frames: [],
  cards: [],
  notes: [],
  items: {},
  connectors: [],
  view: null
})

/** Nothing on the board at all: no cards, notes, sections, arrows, drawings or labels (the empty hint shows). */
export const boardIsEmpty = (s: CanvasState): boolean =>
  s.cards.length === 0 &&
  s.notes.length === 0 &&
  s.frames.length === 0 &&
  !s.connectors?.length &&
  !s.marks?.length

/**
 * A board laid out while sections kept their title inside, on a 44px row above the cards: what is in each section
 * moves up into the room the title left, and the section is that much shorter. The same state for a current board.
 */
export function liftSections(s: CanvasState): CanvasState {
  if (s.lay === 2) return s
  const d = OLD_HEAD - HEAD
  return {
    ...s,
    lay: 2,
    frames: s.frames.map((f) => ({ ...f, h: Math.max(FRAME_MIN.h, f.h - d) })),
    cards: s.cards.map((c) => (c.frame ? { ...c, y: c.y - d } : c)),
    notes: s.notes.map((n) => (n.frame ? { ...n, y: n.y - d } : n))
  }
}

/** The smallest a frame may be drawn or resized to. */
export const FRAME_MIN = { w: 200, h: HEAD + 76 }
