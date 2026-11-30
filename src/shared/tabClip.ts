import {
  boundsOf,
  cardBox,
  CARD_H,
  CARD_W,
  deleteFrame,
  deleteNote,
  dropCards,
  dropMarks,
  dropNote,
  GAP,
  removeVirtual,
  translateFrame,
  type Box,
  type CanvasCard,
  type CanvasFrame,
  type CanvasNote,
  type CanvasState,
  type FrameKind
} from './ai/canvas'
import { itemFor, keepItem, type CanvasItem } from './ai/canvasItems'
import { classifyPaste } from './ai/canvasPaste'
import {
  deleteMarks,
  marksOf,
  MARKS_MAX,
  MARK_TEXT_MAX,
  sanitizeMarks,
  withGroups,
  type CanvasMark
} from './ai/canvasMarks'
import {
  connectorsOf,
  deleteConnectors,
  sanitizeConnectors,
  type CanvasConnector,
  type End
} from './ai/connectors'
import { cleanWidget, reset, type Widget } from './widgets'

/**
 * Cut, copy and paste of tabs (sidebar and board) and of everything on a board: cards, notes, drawings (text, shapes,
 * blocks, pen lines), sections with what is in them, and the arrows between copied things. Pure: the renderer keeps
 * one `Clip`, writes it to the system clipboard (`boardPayload`, with `clipText` for other apps), and asks here what a
 * paste means and where things land.
 *
 * What is on the system clipboard decides a paste, never a comparison of texts: Panes' own copies carry a payload
 * (a custom clipboard format, and the same inside the HTML so a paste event can read it at once). Anything else on the
 * clipboard is something copied elsewhere since.
 */

export type TabEntry = {
  kind: 'tab'
  id: number
  url: string
  title: string
  box?: Box
  /** The section it was in (copied with it, it goes into the copy of that section). */
  frame?: string | null
}
/** A board card that is not a tab (negative id): a link, a document, an answer. */
export type ItemEntry = {
  kind: 'item'
  id: number
  item: CanvasItem
  box: Box
  frame?: string | null
}
export type ClipEntry =
  | TabEntry
  | ItemEntry
  | { kind: 'note'; note: CanvasNote }
  /** A drawing: text, a shape, a block (table, checklist, code), a pen or marker line. */
  | { kind: 'mark'; mark: CanvasMark }
  /** A section; what is in it comes as entries of their own, naming it as their `frame`. */
  | { kind: 'frame'; frame: CanvasFrame }
  /** An arrow; only copied when what it joins is copied too (or an end is a free point). */
  | { kind: 'connector'; connector: CanvasConnector }

export interface Clip {
  /** Names this copy on the system clipboard: a paste of the same id is the held one (and may be a cut). */
  id: string
  mode: 'copy' | 'cut'
  /** The space it was taken in: its notes and items belong to that space's board, its tabs to that space. */
  space: number
  entries: ClipEntry[]
  /** The plain text that went to the system clipboard, for other apps. */
  text: string
}

export type ClipAction =
  | { type: 'copy' | 'cut'; space: number; entries: ClipEntry[]; id?: string }
  | { type: 'pasted' }
  | { type: 'escape' }

/** Copy or cut replaces what was held; a paste uses up a cut (the things have moved) but a copy pastes again; Esc
 * forgets a cut only. Copying nothing keeps what was held. */
export function nextClip(clip: Clip | null, a: ClipAction): Clip | null {
  if (a.type === 'copy' || a.type === 'cut') {
    if (a.entries.length === 0) return clip
    return {
      id: a.id ?? '',
      mode: a.type,
      space: a.space,
      entries: a.entries,
      text: clipText(a.entries).text
    }
  }
  return clip?.mode === 'cut' ? null : clip
}

const esc = (s: string): string =>
  s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;')
const unesc = (s: string): string =>
  s
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&amp;/g, '&')

/** What other apps get: addresses one per line, a note's or a text drawing's text as it is, and the same as HTML. */
export function clipText(entries: ClipEntry[]): { text: string; html: string } {
  const text: string[] = []
  const html: string[] = []
  const words = (t: string): void => {
    if (!t.trim()) return
    text.push(t)
    html.push(`<p>${esc(t).replace(/\n/g, '<br>')}</p>`)
  }
  for (const e of entries) {
    if (e.kind === 'note') words(e.note.text)
    else if (e.kind === 'mark') words(e.mark.text ?? '')
    else if (e.kind === 'frame') words(e.frame.name)
    else if (e.kind === 'tab' || e.kind === 'item') {
      const url = e.kind === 'tab' ? e.url : e.item.url
      if (!url) continue
      const title = (e.kind === 'tab' ? e.title : e.item.title) || url
      text.push(url)
      html.push(`<a href="${esc(url)}">${esc(title)}</a>`)
    }
  }
  return { text: text.join('\n'), html: html.join('<br>') }
}

// ---- what is copied ----

const markKey = (id: string): string => `m:${id}`
/** The selection key of what an arrow's end is tied to; null for a free point. */
export function endKey(e: End): string | null {
  if (e.kind === 'card') return `c:${e.id}`
  if (e.kind === 'note') return `n:${e.id}`
  if (e.kind === 'frame') return `f:${e.id}`
  if (e.kind === 'mark') return markKey(e.id)
  return null
}

/**
 * The entries for a board selection (keys `c:`, `n:`, `m:`, `f:`, `k:`): sections first, with everything in them,
 * then the rest, then the arrows whose ends are all copied (the selected ones, and the ones between copied things).
 * Grouped drawings come as their whole group. `tab` gives a tab card's address and title.
 */
export function selectionEntries(
  s: CanvasState,
  keys: Iterable<string>,
  tab: (id: number) => { url: string; title: string } | undefined
): ClipEntry[] {
  const want = new Set(keys)
  const frames = s.frames.filter((f) => want.has(`f:${f.id}`))
  const inFrame = new Set(frames.map((f) => f.id))
  const marks = marksOf(s)
  const markIds = withGroups(
    s,
    marks
      .filter((m) => want.has(markKey(m.id)) || (m.frame && inFrame.has(m.frame)))
      .map((m) => m.id)
  )
  const copied = new Set<string>(frames.map((f) => `f:${f.id}`))
  const out: ClipEntry[] = frames.map((f) => ({ kind: 'frame', frame: f }))
  for (const card of s.cards) {
    if (!want.has(`c:${card.id}`) && !(card.frame && inFrame.has(card.frame))) continue
    const box = cardBox(card)
    const frame = card.frame && inFrame.has(card.frame) ? card.frame : null
    if (card.id >= 0) {
      const t = tab(card.id)
      out.push({
        kind: 'tab',
        id: card.id,
        url: t?.url ?? card.url,
        title: t?.title ?? '',
        box,
        frame
      })
    } else {
      const item = s.items[String(card.id)]
      if (!item) continue
      out.push({ kind: 'item', id: card.id, item, box, frame })
    }
    copied.add(`c:${card.id}`)
  }
  for (const n of s.notes) {
    if (!want.has(`n:${n.id}`) && !(n.frame && inFrame.has(n.frame))) continue
    out.push({ kind: 'note', note: n.frame && inFrame.has(n.frame) ? n : { ...n, frame: null } })
    copied.add(`n:${n.id}`)
  }
  for (const m of marks) {
    if (!markIds.includes(m.id)) continue
    out.push({
      kind: 'mark',
      mark: m.frame && !inFrame.has(m.frame) ? { ...m, frame: undefined } : m
    })
    copied.add(markKey(m.id))
  }
  const ends = (k: CanvasConnector): boolean =>
    [k.from, k.to].every((e) => {
      const key = endKey(e)
      return key === null || copied.has(key)
    })
  for (const k of connectorsOf(s)) {
    const tied = [k.from, k.to].filter((e) => endKey(e) !== null).length
    // a selected arrow comes if what it joins is copied; an arrow between copied things always comes
    if ((want.has(`k:${k.id}`) || tied === 2) && ends(k))
      out.push({ kind: 'connector', connector: k })
  }
  return out
}

// ---- the payload on the system clipboard ----

/** The custom clipboard format (Chromium's web custom formats) that carries a board copy. */
export const BOARD_FORMAT = 'web application/x-panes-board+json'
const PAYLOAD_MAX = 4_000_000
const ENTRIES_MAX = 2000
const NOTE_TEXT_MAX = 20_000

/** The clip as written to the system clipboard. */
export function boardPayload(c: Clip): string {
  return JSON.stringify({
    panes: 'board',
    v: 1,
    id: c.id,
    mode: c.mode,
    space: c.space,
    entries: c.entries
  })
}

/** The HTML for the system clipboard: what other apps show, carrying the payload for a paste event to read at once. */
export function payloadHtml(html: string, payload: string): string {
  return `<div data-panes-board="${esc(payload)}">${html}</div>`
}

/** The payload inside clipboard HTML, if it carries one. */
export function payloadFromHtml(html: string | null | undefined): string | null {
  if (!html || html.length > PAYLOAD_MAX * 2) return null
  const m = /data-panes-board="([^"]*)"/.exec(html)
  return m ? unesc(m[1]) : null
}

const num = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v)
const box = (v: unknown): Box | null => {
  const b = v as Partial<Box> | null
  return b && num(b.x) && num(b.y) && num(b.w) && num(b.h) && b.w >= 0 && b.h >= 0
    ? { x: b.x, y: b.y, w: Math.min(b.w, 20000), h: Math.min(b.h, 20000) }
    : null
}
const FRAME_KINDS: readonly FrameKind[] = ['topic', 'other', 'private', 'user', 'result']
const frameOf = (v: unknown): string | null => (typeof v === 'string' && v.length < 80 ? v : null)

function cleanEntry(v: unknown, trusted: boolean): ClipEntry | null {
  const e = v as { kind?: unknown } & Record<string, unknown>
  if (!e || typeof e !== 'object') return null
  if (e.kind === 'tab') {
    const url = typeof e.url === 'string' ? e.url : ''
    const title = typeof e.title === 'string' ? e.title.slice(0, 500) : ''
    const b = e.box === undefined ? undefined : (box(e.box) ?? undefined)
    if (trusted && Number.isInteger(e.id) && (e.id as number) >= 0)
      return { kind: 'tab', id: e.id as number, url, title, box: b, frame: frameOf(e.frame) }
    // from elsewhere (another window, before a reload, or a web page): a tab id there means nothing (or someone
    // else's tab) here, so the address comes as a link card
    if (!/^https?:\/\//i.test(url)) return null
    return {
      kind: 'item',
      id: 0,
      item: itemFor(url, title, { source: 'web' }),
      box: b ?? { x: 0, y: 0, w: CARD_W, h: CARD_H },
      frame: frameOf(e.frame)
    }
  }
  if (e.kind === 'item') {
    const it = e.item as Partial<CanvasItem> | null
    const b = box(e.box)
    if (!it || typeof it !== 'object' || typeof it.url !== 'string' || !b) return null
    if (typeof it.title !== 'string' || typeof it.kind !== 'string') return null
    const item: CanvasItem = keepItem({ ...(it as CanvasItem) })
    // what ties a card to this person's tabs or to a room is never taken from a clipboard
    delete item.tab
    delete item.owner
    delete item.sealed
    return {
      kind: 'item',
      id: Number.isInteger(e.id) ? (e.id as number) : 0,
      item,
      box: b,
      frame: frameOf(e.frame)
    }
  }
  if (e.kind === 'note') {
    const n = e.note as Partial<CanvasNote> | null
    const b = box(n)
    if (!n || typeof n.id !== 'string' || typeof n.text !== 'string' || !b) return null
    const widget = n.widget === undefined ? undefined : cleanWidget(n.widget)
    return {
      kind: 'note',
      note: {
        id: n.id.slice(0, 80),
        text: n.text.slice(0, NOTE_TEXT_MAX),
        color: Number.isInteger(n.color) ? (n.color as number) : 0,
        ...b,
        frame: frameOf(n.frame),
        ...(num(n.minH) ? { minH: n.minH } : {}),
        ...(widget ? { widget } : {})
      }
    }
  }
  if (e.kind === 'mark') {
    const m = sanitizeMarks([e.mark])[0]
    return m ? { kind: 'mark', mark: m } : null
  }
  if (e.kind === 'frame') {
    const f = e.frame as Partial<CanvasFrame> | null
    const b = box(f)
    if (!f || typeof f.id !== 'string' || typeof f.name !== 'string' || !b) return null
    const kind = FRAME_KINDS.includes(f.kind as FrameKind) ? (f.kind as FrameKind) : 'user'
    return {
      kind: 'frame',
      frame: {
        id: f.id.slice(0, 80),
        name: f.name.slice(0, 200),
        kind: kind === 'private' ? 'user' : kind,
        pinned: true,
        ...b,
        ...(Number.isInteger(f.color) ? { color: f.color } : {}),
        ...(f.sized ? { sized: true } : {}),
        ...(f.free ? { free: true } : {})
      }
    }
  }
  if (e.kind === 'connector') {
    const k = sanitizeConnectors([e.connector])[0]
    return k ? { kind: 'connector', connector: k } : null
  }
  return null
}

/**
 * The clip a payload on the system clipboard stands for. The one held here (same id) as it is, a cut included;
 * anything else (another window, before a reload, or written by a web page) is checked entry by entry and pastes as a
 * copy, its tabs as link cards. Null when it is not a board payload.
 */
export function readPayload(json: string | null | undefined, held: Clip | null): Clip | null {
  if (!json || json.length > PAYLOAD_MAX) return null
  let p: { panes?: unknown; v?: unknown; id?: unknown; space?: unknown; entries?: unknown }
  try {
    p = JSON.parse(json)
  } catch {
    return null
  }
  if (!p || p.panes !== 'board' || p.v !== 1 || !Array.isArray(p.entries)) return null
  const id = typeof p.id === 'string' ? p.id : ''
  if (held && id && held.id === id) return held
  const entries = p.entries
    .slice(0, ENTRIES_MAX)
    .map((e) => cleanEntry(e, false))
    .filter((e): e is ClipEntry => !!e)
  if (entries.length === 0) return null
  return {
    id,
    mode: 'copy',
    space: Number.isInteger(p.space) ? (p.space as number) : -1,
    entries,
    text: clipText(entries).text
  }
}

/** A list of addresses, one per line (as copied from another browser or a text file); null when any line is not one. */
export function parseUrls(text: string, max = 20): string[] | null {
  const lines = text
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter(Boolean)
  if (lines.length === 0 || lines.length > max) return null
  const urls: string[] = []
  for (const l of lines) {
    const p = classifyPaste(l)
    if (p.kind !== 'link') return null
    urls.push(p.url)
  }
  return urls
}

export type PasteWhat =
  { kind: 'clip'; clip: Clip } | { kind: 'urls'; urls: string[] } | { kind: 'none' }

/**
 * What Ctrl+V means: a board payload on the system clipboard (see `readPayload`); else, when the clipboard could not
 * be read (`system` null), what is held here; else addresses copied elsewhere; else nothing of ours.
 */
export function resolvePaste(
  clip: Clip | null,
  system: string | null,
  board: Clip | null = null
): PasteWhat {
  if (board) return { kind: 'clip', clip: board }
  if (clip && system === null) return { kind: 'clip', clip }
  const urls = system ? parseUrls(system) : null
  return urls ? { kind: 'urls', urls } : { kind: 'none' }
}

// ---- where things land ----

/** Entries that have a place on the board (all but arrows, which follow what they join). */
export type PlacedEntry = Exclude<ClipEntry, { kind: 'connector' }>
export const isPlaced = (e: ClipEntry): e is PlacedEntry => e.kind !== 'connector'

/** Boxes for everything pasted: what came without a place (tabs from the sidebar) goes in a row to the right. */
export function layoutBoxes(boxes: Array<Box | undefined>): Box[] {
  const known = boundsOf(boxes.filter((b): b is Box => !!b))
  let x = known ? known.x + known.w + GAP : 0
  const y = known ? known.y : 0
  return boxes.map((b) => {
    if (b) return b
    const r = { x, y, w: CARD_W, h: CARD_H }
    x += CARD_W + GAP
    return r
  })
}

/** How far to shift the boxes so they sit centred on the point, keeping their layout. */
export function pasteOffset(
  boxes: Box[],
  at: { x: number; y: number }
): { dx: number; dy: number } {
  const b = boundsOf(boxes)
  if (!b) return { dx: 0, dy: 0 }
  return { dx: Math.round(at.x - (b.x + b.w / 2)), dy: Math.round(at.y - (b.y + b.h / 2)) }
}

const withPos = (s: CanvasState, id: number, x: number, y: number): CanvasState => ({
  ...s,
  cards: s.cards.map((c) => (c.id === id ? { ...c, x, y } : c))
})

/**
 * Cards already on the board put at these places, then dropped as a drag would: into the section under `at` (its free
 * slots), or loose and clear of what is there.
 */
export function placeCards(
  s: CanvasState,
  targets: Array<{ id: number; x: number; y: number }>,
  at: { x: number; y: number }
): CanvasState {
  const here = targets.filter((t) => s.cards.some((c) => c.id === t.id))
  if (here.length === 0) return s
  const moved = here.reduce((n, t) => withPos(n, t.id, t.x, t.y), s)
  return dropCards(
    moved,
    here.map((t) => t.id),
    0,
    0,
    at
  )
}

/** A copied stopwatch or timer starts stopped and from zero, a reminder not ticked off: a copy never goes off twice. */
export function freshWidget(w: Widget): Widget {
  if (w.kind === 'reminder') return { ...w, done: false }
  return reset(w)
}

/** An arrow whose end is a tab copy: added once that tab's card is here (see `linkTabs`). */
export interface PendingConnector {
  connector: CanvasConnector
}

export interface BoardPaste {
  state: CanvasState
  /** Selection keys of what was pasted (`c:<id>`, `n:<id>`, `m:<id>`, `f:<id>`). */
  keys: string[]
  /** Tabs the board cannot paste by itself (a duplicate to open, a tab of another space to bring here), and where. */
  tabs: Array<{ entry: TabEntry; x: number; y: number }>
  /** Arrows to or from those tabs, ends still naming the original tab ids. */
  pending: PendingConnector[]
}

const shiftEnd = (e: End, dx: number, dy: number): End =>
  e.kind === 'point' ? { ...e, x: e.x + dx, y: e.y + dy } : e

/**
 * Paste onto a board. `placed` are the entries that have a place (`isPlaced`), `boxes` their boxes, shifted by `d`;
 * arrows come from `entries`. `move` (a cut taken from this same board) moves what is here; otherwise everything is
 * copied in as new (sections, notes, drawings, items, arrows between copies) and tabs are handed back for the caller
 * to open or move.
 */
export function pasteOnBoard(
  s: CanvasState,
  entries: ClipEntry[],
  boxes: Box[],
  d: { dx: number; dy: number },
  at: { x: number; y: number },
  move: boolean
): BoardPaste {
  let next = s
  const keys: string[] = []
  const tabs: BoardPaste['tabs'] = []
  const drop: Array<{ id: number; x: number; y: number }> = []
  const placed = entries.filter(isPlaced)
  // old id -> new id, per kind (a move keeps them)
  const frames = new Map<string, string>()
  const notes = new Map<string, string>()
  const marks = new Map<string, string>()
  const cards = new Map<number, number>()
  const groups = new Map<string, string>()
  // a moved section carries what is in it: those do not move again
  const carried = new Set<string>()
  const fresh = (prefix: string, taken: (id: string) => boolean): string => {
    let seq = next.seq + 1
    while (taken(`${prefix}${seq}`)) seq++
    next = { ...next, seq }
    return `${prefix}${seq}`
  }
  // sections first, so what is in them can be seated in the copy
  const order = placed
    .map((e, i) => ({ e, b: boxes[i] }))
    .sort((a, b) => Number(b.e.kind === 'frame') - Number(a.e.kind === 'frame'))
  for (const { e, b } of order) {
    const x = b.x + d.dx
    const y = b.y + d.dy
    if (e.kind === 'frame') {
      const have = move ? next.frames.find((f) => f.id === e.frame.id) : undefined
      if (have) {
        next = translateFrame(next, have.id, x - have.x, y - have.y)
        next = {
          ...next,
          frames: next.frames.map((f) => (f.id === have.id ? { ...f, pinned: true } : f))
        }
        frames.set(have.id, have.id)
        carried.add(have.id)
        keys.push(`f:${have.id}`)
        continue
      }
      const id = fresh('f', (i) => next.frames.some((f) => f.id === i))
      const frame: CanvasFrame = { ...e.frame, id, x, y, pinned: true, free: true, sized: true }
      delete frame.stack
      delete frame.fan
      next = { ...next, frames: [...next.frames, frame] }
      frames.set(e.frame.id, id)
      keys.push(`f:${id}`)
      continue
    }
    const inner = (old: string | null | undefined): string | null =>
      old ? (frames.get(old) ?? null) : null
    if (e.kind === 'note') {
      const have = move ? next.notes.find((n) => n.id === e.note.id) : undefined
      if (have) {
        if (!(have.frame && carried.has(have.frame)))
          next = dropNote(next, have.id, x - have.x, y - have.y)
        notes.set(have.id, have.id)
        keys.push(`n:${have.id}`)
        continue
      }
      const id = fresh('n', (i) => next.notes.some((n) => n.id === i))
      const frame = inner(e.note.frame)
      const widget = e.note.widget ? freshWidget(e.note.widget) : undefined
      next = {
        ...next,
        notes: [...next.notes, { ...e.note, id, x, y, frame, ...(widget ? { widget } : {}) }]
      }
      if (!frame) next = dropNote(next, id, 0, 0) // seats it in a section under it
      notes.set(e.note.id, id)
      keys.push(`n:${id}`)
      continue
    }
    if (e.kind === 'mark') {
      const m = e.mark
      const have = move ? marksOf(next).find((x0) => x0.id === m.id) : undefined
      if (have) {
        // moved as a drag would: it joins the section it lands in, or is loose
        if (!(have.frame && carried.has(have.frame)))
          next = dropMarks(next, [have.id], x - have.x, y - have.y)
        marks.set(have.id, have.id)
        keys.push(`m:${have.id}`)
        continue
      }
      if (marksOf(next).length >= MARKS_MAX) continue
      const id = fresh('m', (i) => marksOf(next).some((x0) => x0.id === i))
      let group: string | undefined
      if (m.group) {
        if (!groups.has(m.group))
          groups.set(
            m.group,
            fresh('g', () => false)
          )
        group = groups.get(m.group)
      }
      const frame = inner(m.frame) ?? undefined
      const made: CanvasMark = {
        ...m,
        id,
        x,
        y,
        pts: m.pts?.map((v, i) => v + (i % 2 === 0 ? x - m.x : y - m.y)),
        text: m.text === undefined ? undefined : m.text.slice(0, MARK_TEXT_MAX),
        locked: undefined,
        group,
        frame
      }
      next = { ...next, marks: [...marksOf(next), made] }
      if (!frame) next = dropMarks(next, [id], 0, 0) // seats it in a section under it
      marks.set(m.id, id)
      keys.push(`m:${id}`)
      continue
    }
    const frame = inner(e.frame)
    const card = move ? next.cards.find((c) => c.id === e.id) : undefined
    if (card) {
      if (!(card.frame && carried.has(card.frame))) drop.push({ id: card.id, x, y })
      cards.set(card.id, card.id)
      keys.push(`c:${card.id}`)
      continue
    }
    if (e.kind === 'tab') {
      tabs.push({ entry: { ...e, frame }, x, y })
      continue
    }
    const id = -(next.seq + 2) // as addLoose numbers cards that are not tabs
    next = { ...next, seq: next.seq + 1 }
    const item: CanvasItem = { ...e.item }
    delete item.tab // the copy is not shown by the original's tab
    const made: CanvasCard = { id, url: item.url, x, y, frame, manual: true, private: false }
    next = {
      ...next,
      cards: [...next.cards, made],
      items: { ...next.items, [String(id)]: keepItem(item) }
    }
    if (!frame) drop.push({ id, x, y })
    cards.set(e.id, id)
    keys.push(`c:${id}`)
  }
  // arrows between copies, ends moved to the copies; on a move they are where they were
  const pending: PendingConnector[] = []
  if (!move) {
    const map = (e: End): End | null => {
      if (e.kind === 'point') return shiftEnd(e, d.dx, d.dy)
      if (e.kind === 'note') return notes.has(e.id) ? { kind: 'note', id: notes.get(e.id)! } : null
      if (e.kind === 'mark') return marks.has(e.id) ? { kind: 'mark', id: marks.get(e.id)! } : null
      if (e.kind === 'frame')
        return frames.has(e.id) ? { kind: 'frame', id: frames.get(e.id)! } : null
      return cards.has(e.id) ? { kind: 'card', id: cards.get(e.id)! } : null
    }
    const tabIds = new Set(tabs.map((t) => t.entry.id))
    const toTab = (e: End): boolean => e.kind === 'card' && tabIds.has(e.id)
    const add: CanvasConnector[] = []
    for (const en of entries) {
      if (en.kind !== 'connector') continue
      const k = en.connector
      if (toTab(k.from) || toTab(k.to)) {
        // the other end now, the tab end once its card is here
        const from = toTab(k.from) ? k.from : map(k.from)
        const to = toTab(k.to) ? k.to : map(k.to)
        if (from && to) pending.push({ connector: { ...k, from, to } })
        continue
      }
      const from = map(k.from)
      const to = map(k.to)
      if (!from || !to) continue
      add.push({
        ...k,
        id: fresh('k', (i) => connectorsOf(next).some((c) => c.id === i)),
        from,
        to
      })
    }
    if (add.length) next = { ...next, connectors: [...connectorsOf(next), ...add] }
  }
  return { state: placeCards(next, drop, at), keys, tabs, pending }
}

/** The arrows that were waiting for tab copies, now that they have cards: `ids` maps each original tab to its copy. */
export function linkTabs(
  s: CanvasState,
  pending: PendingConnector[],
  ids: ReadonlyMap<number, number>
): CanvasState {
  const here = (e: End): End | null => {
    if (e.kind !== 'card' || e.id < 0) return e
    const id = ids.get(e.id)
    return id !== undefined && s.cards.some((c) => c.id === id) ? { kind: 'card', id } : null
  }
  let seq = s.seq
  const add: CanvasConnector[] = []
  for (const p of pending) {
    const from = here(p.connector.from)
    const to = here(p.connector.to)
    if (!from || !to) continue
    seq++
    while (connectorsOf(s).some((c) => c.id === `k${seq}`) || add.some((c) => c.id === `k${seq}`))
      seq++
    const id = `k${seq}`
    add.push({ ...p.connector, id, from, to })
  }
  return add.length ? { ...s, seq, connectors: [...connectorsOf(s), ...add] } : s
}

/** The cut things taken off the board they were cut from (when pasted on another space's board). */
export function removeFromBoard(s: CanvasState, entries: ClipEntry[]): CanvasState {
  let next = s
  for (const e of entries) if (e.kind === 'note') next = deleteNote(next, e.note.id)
  for (const e of entries) if (e.kind === 'frame') next = deleteFrame(next, e.frame.id)
  const markIds = entries.flatMap((e) => (e.kind === 'mark' ? [e.mark.id] : []))
  if (markIds.length) next = deleteMarks(next, markIds)
  const arrows = entries.flatMap((e) => (e.kind === 'connector' ? [e.connector.id] : []))
  if (arrows.length) next = deleteConnectors(next, arrows)
  const items = entries.flatMap((e) => (e.kind === 'item' ? [e.id] : []))
  return removeVirtual(next, items)
}

/** Undo of `removeFromBoard`: what it took is put back from the board as it was (`before`), if it is not there. */
export function restoreOnBoard(
  cur: CanvasState,
  before: CanvasState,
  entries: ClipEntry[]
): CanvasState {
  const ids = (kind: ClipEntry['kind']): Set<string> =>
    new Set(
      entries.flatMap((e) =>
        e.kind !== kind
          ? []
          : e.kind === 'note'
            ? [e.note.id]
            : e.kind === 'mark'
              ? [e.mark.id]
              : e.kind === 'frame'
                ? [e.frame.id]
                : e.kind === 'connector'
                  ? [e.connector.id]
                  : [String(e.id)]
      )
    )
  const noteIds = ids('note')
  const cardIds = ids('item')
  const markIds = ids('mark')
  const frameIds = ids('frame')
  const arrowIds = ids('connector')
  const backFrames = before.frames.filter(
    (f) => frameIds.has(f.id) && !cur.frames.some((x) => x.id === f.id)
  )
  const frames = new Set([...cur.frames, ...backFrames].map((f) => f.id))
  const notes = before.notes.filter(
    (n) => noteIds.has(n.id) && !cur.notes.some((x) => x.id === n.id)
  )
  const cards = before.cards.filter(
    (c) => cardIds.has(String(c.id)) && !cur.cards.some((x) => x.id === c.id)
  )
  const backMarks = marksOf(before).filter(
    (m) => markIds.has(m.id) && !marksOf(cur).some((x) => x.id === m.id)
  )
  const backArrows = connectorsOf(before).filter(
    (k) => arrowIds.has(k.id) && !connectorsOf(cur).some((x) => x.id === k.id)
  )
  if (
    !notes.length &&
    !cards.length &&
    !backMarks.length &&
    !backFrames.length &&
    !backArrows.length
  )
    return cur
  const items = { ...cur.items }
  for (const c of cards)
    if (before.items[String(c.id)]) items[String(c.id)] = before.items[String(c.id)]
  const home = <T extends { frame?: string | null }>(x: T): T =>
    x.frame && !frames.has(x.frame) ? { ...x, frame: null } : x
  // a section put back takes back what it held, as it was before the cut
  const regained = (frame: string | null | undefined): boolean =>
    !!frame && backFrames.some((f) => f.id === frame)
  return {
    ...cur,
    frames: [...cur.frames, ...backFrames],
    notes: [...cur.notes, ...notes.map(home)],
    cards: [
      ...cur.cards.map((c) => {
        const was = before.cards.find((b) => b.id === c.id)
        return was && regained(was.frame) && !c.frame ? { ...c, frame: was.frame } : c
      }),
      ...cards.map(home)
    ],
    ...(backMarks.length || cur.marks
      ? {
          marks: [
            ...marksOf(cur),
            ...backMarks.map((m) =>
              m.frame && !frames.has(m.frame) ? { ...m, frame: undefined } : m
            )
          ]
        }
      : {}),
    ...(backArrows.length ? { connectors: [...connectorsOf(cur), ...backArrows] } : {}),
    items
  }
}
