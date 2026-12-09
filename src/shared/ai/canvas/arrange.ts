import { FRAME_TITLE, moveMarks, type CanvasMark } from '../canvasMarks'
import {
  type Box,
  type CanvasCard,
  type CanvasFrame,
  type CanvasNote,
  type CanvasState,
  CARD_H,
  CARD_W,
  FRAME_GAP,
  GAP,
  HEAD,
  MAX_COLS,
  OTHER_ID,
  PAD,
  PRIVATE_ID,
  ROW_GAP,
  SPLIT_INSET,
  SPLIT_LIP,
  SPLIT_ROW_BELOW,
  SPLIT_ROW_EXTRA,
  SPLIT_SIDE,
  SPLIT_TOP_EXTRA
} from './model'
import {
  boundsOf,
  cardBox,
  colsOf,
  frameBox,
  freeSpot,
  gridCols,
  intersects,
  rowsHeight,
  slotAt
} from './geometry'

// ---- state helpers ----

export const members = (s: CanvasState, frameId: string): CanvasCard[] =>
  s.cards.filter((c) => c.frame === frameId)

export const memberNotes = (s: CanvasState, frameId: string): CanvasNote[] =>
  s.notes.filter((n) => n.frame === frameId)

/** Tables, shapes and drawings that belong to a section. */
export const memberMarks = (s: CanvasState, frameId: string): CanvasMark[] =>
  (s.marks ?? []).filter((m) => m.frame === frameId)

/** Notes that sit on the board, not in a section. */
export const looseNotes = (s: CanvasState): CanvasNote[] => s.notes.filter((n) => !n.frame)

/** Drawings (shapes, text, blocks, lines) as boxes: new frames, notes and cards keep clear of them. */
export const markBoxes = (s: CanvasState, except?: string): Box[] =>
  (s.marks ?? [])
    .filter((m) => !except || m.frame !== except) // a section's own drawings are no obstacle to it
    .map((m) => ({ x: m.x, y: m.y, w: m.w, h: m.h }))

/** A section's box with its name above it: the name is part of it, nothing may sit on it. */
export const titled = (f: Box): Box => ({
  x: f.x,
  y: f.y - FRAME_TITLE,
  w: f.w,
  h: f.h + FRAME_TITLE
})
export const frameObstacles = (s: CanvasState, except?: string): Box[] => [
  ...s.frames.filter((f) => f.id !== except).map(titled),
  ...looseNotes(s),
  ...markBoxes(s, except)
]

export function withFrame(s: CanvasState, f: CanvasFrame): CanvasState {
  return { ...s, frames: s.frames.map((x) => (x.id === f.id ? f : x)) }
}

export function translateFrame(s: CanvasState, id: string, dx: number, dy: number): CanvasState {
  if (dx === 0 && dy === 0) return s
  return {
    ...s,
    frames: s.frames.map((f) => (f.id === id ? { ...f, x: f.x + dx, y: f.y + dy } : f)),
    cards: s.cards.map((c) => (c.frame === id ? { ...c, x: c.x + dx, y: c.y + dy } : c)),
    notes: s.notes.map((n) => (n.frame === id ? { ...n, x: n.x + dx, y: n.y + dy } : n)),
    // its tables, shapes and drawings ride along (moveMarks carries a line's points)
    ...(s.marks
      ? {
          marks: moveMarks(
            s,
            memberMarks(s, id).map((m) => m.id),
            dx,
            dy
          ).marks
        }
      : {})
  }
}

/** Something on the board that can be moved out of a section's way: a section (with what is in it) or a loose item. */
interface Movable {
  key: string
  box: Box
  move: (s: CanvasState, dx: number, dy: number) => CanvasState
}

/** Everything on the board that moves by itself: sections, and notes, cards and drawings outside any section. */
function movables(s: CanvasState): Movable[] {
  return [
    ...s.frames.map((f) => ({
      key: `f:${f.id}`,
      box: titled(f),
      move: (t: CanvasState, dx: number, dy: number) => translateFrame(t, f.id, dx, dy)
    })),
    ...looseNotes(s).map((n) => ({
      key: `n:${n.id}`,
      box: n as Box,
      move: (t: CanvasState, dx: number, dy: number) => ({
        ...t,
        notes: t.notes.map((x) => (x.id === n.id ? { ...x, x: x.x + dx, y: x.y + dy } : x))
      })
    })),
    ...s.cards
      .filter((c) => !c.frame)
      .map((c) => ({
        key: `c:${c.id}`,
        box: cardBox(c),
        move: (t: CanvasState, dx: number, dy: number) => ({
          ...t,
          cards: t.cards.map((x) => (x.id === c.id ? { ...x, x: x.x + dx, y: x.y + dy } : x))
        })
      })),
    ...(s.marks ?? [])
      .filter((m) => !m.frame)
      .map((m) => ({
        key: `m:${m.id}`,
        box: { x: m.x, y: m.y, w: m.w, h: m.h },
        move: (t: CanvasState, dx: number, dy: number) => ({
          ...t,
          marks: moveMarks(t, [m.id], dx, dy).marks
        })
      }))
  ]
}

/**
 * Push whatever `origin` now covers out of its way: `origin` stays where it is (the thing being worked on never jumps
 * away), and each thing it overlaps moves the shortest way that leads away from it (judged by their middles), just far
 * enough to leave `clear` between them. What that pushes into moves on in turn; a cap on the rounds ends it.
 */
function pushApart(
  s: CanvasState,
  origin: string,
  list: (t: CanvasState) => Movable[],
  clear: { x: number; y: number },
  touch: number
): CanvasState {
  let next = s
  const queue = [origin]
  for (let guard = 0; queue.length > 0 && guard < 400; guard++) {
    const key = queue.shift()!
    let all = list(next)
    const me = all.find((m) => m.key === key)
    if (!me) continue
    for (const k of all.map((m) => m.key)) {
      if (k === key || k === origin) continue
      const cur = all.find((m) => m.key === k)
      if (!cur || !intersects(me.box, cur.box, touch)) continue
      const a = me.box
      const b = cur.box
      // each way out that leads away from the pusher (judged by the middles), with how far it is
      const ways: Array<[number, number]> = []
      const below = b.y + b.h / 2 >= a.y + a.h / 2
      const after = b.x + b.w / 2 >= a.x + a.w / 2
      ways.push(below ? [0, a.y + a.h + clear.y - b.y] : [0, a.y - clear.y - (b.y + b.h)])
      ways.push(after ? [a.x + a.w + clear.x - b.x, 0] : [a.x - clear.x - (b.x + b.w), 0])
      const [dx, dy] = ways.reduce((p, q) =>
        Math.abs(q[0] + q[1]) < Math.abs(p[0] + p[1]) ? q : p
      )
      next = cur.move(next, dx, dy)
      all = list(next)
      if (!queue.includes(k)) queue.push(k)
      // a push further down the chain may land back on the first one: look round it again
      if (key !== origin && !queue.includes(origin)) queue.push(origin)
    }
  }
  return next
}

/** Make room around a section that grew, was dropped or was made (see pushApart): other sections, loose notes. */
export function makeRoom(s: CanvasState, id: string): CanvasState {
  if (!s.frames.some((f) => f.id === id)) return s
  const clear = FRAME_GAP / 2
  return pushApart(s, `f:${id}`, movables, { x: clear, y: clear }, FRAME_GAP / 4)
}

/**
 * Make room around a card that changed size by itself (a page that became a video, a picture's shape arriving): the
 * cards it now covers, in a section laid out by hand or loose on the board, move out of its way as sections do (see
 * pushApart). A gridded section lays itself out again instead (regridFrame), so it is left to that.
 */
export function cardRoom(s: CanvasState, id: number): CanvasState {
  const c = s.cards.find((x) => x.id === id)
  if (!c) return s
  const f = c.frame ? s.frames.find((x) => x.id === c.frame) : undefined
  if (f && !f.free) return s
  const frame = c.frame
  const list = (t: CanvasState): Movable[] =>
    t.cards
      .filter((x) => x.frame === frame)
      .map((x) => ({
        key: `c:${x.id}`,
        box: cardBox(x),
        move: (t2: CanvasState, dx: number, dy: number) => ({
          ...t2,
          cards: t2.cards.map((y) => (y.id === x.id ? { ...y, x: y.x + dx, y: y.y + dy } : y))
        })
      }))
  return pushApart(s, `c:${id}`, list, { x: GAP, y: ROW_GAP }, 0)
}

/** A section that changed keeps its place and moves what it now covers out of the way (see makeRoom). */
export const settleFrame = makeRoom

/** Shrink a frame's height to its last row of cards (never below one row). */
function shrinkFrame(s: CanvasState, id: string): CanvasState {
  const f = s.frames.find((x) => x.id === id)
  if (!f) return s
  // down to what is in it, plus its padding (a split view's outline needs more room when it is the last row)
  const cs = members(s, id)
  const ns = memberNotes(s, id)
  const bottoms = [
    ...cs.map((c) => c.y + (c.h ?? CARD_H)),
    ...ns.map((n) => n.y + n.h),
    ...memberMarks(s, id).map((m) => m.y + m.h)
  ]
  if (!bottoms.length) return s
  const low = Math.max(...bottoms)
  const split = new Set(s.split ?? [])
  const splitLast =
    cs.some((c) => split.has(c.id) && c.y + (c.h ?? CARD_H) >= low - 0.5) && split.size >= 2
  const h = Math.max(rowsHeight(1), low - f.y + PAD + (splitLast ? SPLIT_SIDE : 0))
  return h < f.h ? withFrame(s, { ...f, h }) : s
}

export const dropIfEmpty = (s: CanvasState, id: string | null): CanvasState => {
  if (!id) return s
  const f = s.frames.find((x) => x.id === id)
  if (!f) return s
  const count = members(s, id).length + memberNotes(s, id).length + memberMarks(s, id).length
  if (count === 0 && !f.pinned && f.kind !== 'user') {
    return { ...s, frames: s.frames.filter((x) => x.id !== id) }
  }
  // what is left closes up into a tidy grid, in reading order (a section sized by hand keeps its shape). A new grid
  // can be wider than the old one (a tall column becoming two): what it now covers is pushed aside, or the next
  // section's cards end up under its own
  if (count > 0 && !f.sized) return makeRoom(regridFrame(s, id), id)
  return shrinkFrame(s, id)
}

/** A section lost a member: it closes up (or goes, if it was made by tidy and is now empty). */
export const closeUp = (s: CanvasState, id: string | null): CanvasState => dropIfEmpty(s, id)

/**
 * The board as this computer shows it, from what was saved or came from a shared space's room. A tab's card whose
 * section is gone (someone else tidied a shared space: their tidy replaced the sections, and this computer's tabs,
 * which never go to the room, were left pointing at none) goes into Other, not loose wherever it was. A section of
 * the room's that holds nothing here (made by a tidy elsewhere, over tabs of that computer that are not shared) is
 * not shown: it stays in the room, where it is the other computer's, and a tidy here never sees it to remove it.
 * Sections made or kept by hand (pinned, the person's own) show empty as before.
 */
export function forThisBoard(s: CanvasState): CanvasState {
  const had = new Set(s.frames.map((f) => f.id))
  const lost = s.cards.filter((c) => c.id >= 0 && !c.private && c.frame && !had.has(c.frame))
  let out = s
  if (lost.length) {
    const ids = new Set(lost.map((c) => c.id))
    out = ensureFrame(
      { ...s, cards: s.cards.map((c) => (ids.has(c.id) ? { ...c, frame: null } : c)) },
      'other'
    )
    for (const c of lost) out = seat(out, c.id, OTHER_ID)
  }
  const bare = out.frames.filter(
    (f) =>
      f.kind === 'topic' &&
      !f.pinned &&
      members(out, f.id).length + memberNotes(out, f.id).length + memberMarks(out, f.id).length ===
        0
  )
  if (!bare.length) return out
  const gone = new Set(bare.map((f) => f.id))
  return { ...out, frames: out.frames.filter((f) => !gone.has(f.id)) }
}

/** The first slot of a frame no card (other than `skip`) sits on, growing the frame when it is full. */
export function freeSlot(
  s: CanvasState,
  f: CanvasFrame,
  skip: Set<number>,
  near?: { x: number; y: number },
  skipNote: Set<string> = new Set()
): { frame: CanvasFrame; x: number; y: number } {
  const others = members(s, f.id).filter((c) => !skip.has(c.id))
  const notesIn = memberNotes(s, f.id).filter((n) => !skipNote.has(n.id))
  const item = skip.size === 1 ? s.cards.find((c) => skip.has(c.id)) : undefined
  const iw = item?.w ?? CARD_W
  const ih = item?.h ?? CARD_H
  const taken = (p: { x: number; y: number }): boolean =>
    others.some((c) => intersects(cardBox(c), { x: p.x, y: p.y, w: iw, h: ih }, -GAP / 2)) ||
    notesIn.some((n) => intersects(n, { x: p.x, y: p.y, w: iw, h: ih }, -GAP / 2))
  const cols = colsOf(f)
  const cap = Math.max(1, Math.round((f.h - HEAD - PAD + ROW_GAP) / (CARD_H + ROW_GAP))) * cols
  const total = Math.max(cap, others.length + notesIn.length + 1) + cols
  let best = -1
  let bestD = Infinity
  for (let i = 0; i < total; i++) {
    const p = slotAt(f, i)
    if (taken(p)) continue
    const d = near ? (p.x - near.x) ** 2 + (p.y - near.y) ** 2 : i
    if (d < bestD) {
      best = i
      bestD = d
    }
  }
  const p = slotAt(f, best)
  const rows = Math.floor(best / cols) + 1
  const needW = Math.max(f.w, p.x - f.x + iw + PAD)
  const needH = Math.max(rowsHeight(rows), p.y - f.y + ih + PAD)
  const nextFrame =
    needW > f.w || needH > f.h ? { ...f, w: Math.max(f.w, needW), h: Math.max(f.h, needH) } : f
  return { frame: nextFrame, x: p.x, y: p.y }
}

export function ensureFrame(s: CanvasState, kind: 'other' | 'private'): CanvasState {
  const id = kind === 'other' ? OTHER_ID : PRIVATE_ID
  if (s.frames.some((f) => f.id === id)) return s
  const { w, h } = frameBox(0)
  const b = boundsOf(s.frames)
  const spot = freeSpot({ w, h }, frameObstacles(s), {
    x: b ? b.x : 0,
    y: b ? b.y + b.h + FRAME_GAP : 0
  })
  const frame: CanvasFrame = {
    id,
    name: kind === 'other' ? 'Other' : 'Private',
    kind,
    x: spot.x,
    y: spot.y,
    w,
    h,
    pinned: false
  }
  return { ...s, frames: [...s.frames, frame] }
}

/**
 * Lay a frame's cards out again in reading order, in the grid its card count calls for. A split view in it is one
 * unit: its cards side by side in their split order, starting a new row rather than wrapping apart (the grid is
 * made wide enough for it). `keepCols`: keep the frame's own width (a section sized by hand) where it fits.
 */
export function regridFrame(s: CanvasState, id: string, keepCols = false): CanvasState {
  const f = s.frames.find((x) => x.id === id)
  if (!f || f.free) return s // laid out by hand: left as the person put it
  const cs = members(s, id).sort((a, b) => a.y - b.y || a.x - b.x || a.id - b.id)
  const ns = memberNotes(s, id).sort((a, b) => a.y - b.y || a.x - b.x || a.id.localeCompare(b.id))
  const inHere = new Set(cs.map((c) => c.id))
  const pair = (s.split ?? []).filter((c) => inHere.has(c))
  const units: number[][] = []
  const done = new Set<number>()
  for (const c of cs) {
    if (done.has(c.id)) continue
    const unit = pair.length >= 2 && pair.includes(c.id) ? pair : [c.id]
    for (const u of unit) done.add(u)
    units.push(unit)
  }
  const n = cs.length + ns.length
  const widest = Math.max(1, ...units.map((u) => u.length))
  const cols = Math.min(MAX_COLS, Math.max(widest, keepCols ? colsOf(f) : gridCols(n)))
  const side = pair.length >= 2 ? SPLIT_SIDE : 0
  const cellOf = new Map<number, number>()
  const splitRows = new Set<number>()
  let cell = 0
  for (const u of units) {
    // a split view has a row to itself (its lip needs room above it, its outline room around it)
    if (u.length > 1 && cell % cols !== 0) cell = Math.ceil(cell / cols) * cols
    if (u.length > 1) splitRows.add(Math.floor(cell / cols))
    u.forEach((cid, k) => cellOf.set(cid, cell + k))
    cell += u.length
    if (u.length > 1) cell = Math.ceil(cell / cols) * cols
  }
  const totalCells = cell + ns.length
  const rows = Math.max(1, Math.ceil(totalCells / cols))
  const colW = Array.from({ length: cols }, () => CARD_W)
  // a row is as tall as its tallest item (a row of short page cards left a card's default height of gap under it)
  const rowH = Array.from({ length: rows }, () => 0)
  const byId = new Map(cs.map((c) => [c.id, c]))
  for (const [cid, i] of cellOf) {
    const c = byId.get(cid)
    if (!c) continue
    const col = i % cols
    const row = Math.floor(i / cols)
    if ((c.w ?? CARD_W) > colW[col]) colW[col] = c.w ?? CARD_W
    if ((c.h ?? CARD_H) > rowH[row]) rowH[row] = c.h ?? CARD_H
  }
  ns.forEach((note, j) => {
    const i = cell + j
    const col = i % cols
    const row = Math.floor(i / cols)
    if (note.w > colW[col]) colW[col] = note.w
    if (note.h > rowH[row]) rowH[row] = note.h
  })
  const colX: number[] = []
  let cx = PAD
  for (let c = 0; c < cols; c++) {
    colX.push(cx)
    cx += colW[c] + GAP
  }
  for (let r = 0; r < rows; r++) if (rowH[r] === 0) rowH[r] = CARD_H
  const rowY: number[] = []
  let ry = HEAD
  for (let r = 0; r < rows; r++) {
    rowY.push(ry)
    ry += rowH[r] + ROW_GAP
  }
  // each row with a split in it is set lower, and every row below follows (lower again past the split's outline)
  const lower = (row: number): number =>
    [...splitRows].reduce(
      (a, r) =>
        a +
        (r <= row ? (r === 0 ? SPLIT_TOP_EXTRA : SPLIT_ROW_EXTRA) : 0) +
        (r < row ? SPLIT_ROW_BELOW : 0),
      0
    )
  const place = (i: number): { x: number; y: number } => {
    const col = i % cols
    const row = Math.floor(i / cols)
    return { x: f.x + colX[col] + side, y: f.y + rowY[row] + lower(row) }
  }
  const at = new Map([...cellOf].map(([cid, i]) => [cid, place(i)]))
  const nat = new Map(ns.map((note, i) => [note.id, place(cell + i)]))
  const grown = {
    ...f,
    w: PAD * 2 + colW.reduce((a, b) => a + b, 0) + (cols - 1) * GAP + side * 2,
    h:
      HEAD +
      rowH.reduce((a, b) => a + b, 0) +
      (rows - 1) * ROW_GAP +
      PAD +
      lower(rows - 1) +
      (splitRows.has(rows - 1) ? SPLIT_SIDE : 0)
  }
  return {
    ...withFrame(s, grown),
    cards: s.cards.map((c) => (at.has(c.id) ? { ...c, ...at.get(c.id)! } : c)),
    notes: s.notes.map((note) => (nat.has(note.id) ? { ...note, ...nat.get(note.id)! } : note))
  }
}

/**
 * Put a split view's cards into a section, together: they go in where they were dropped (`dx`, `dy` from where they
 * are), the section lays itself out again around them, and the sections they left close up.
 */
export function seatSplit(
  s: CanvasState,
  ids: number[],
  frameId: string,
  dx = 0,
  dy = 0
): CanvasState {
  const f = s.frames.find((x) => x.id === frameId)
  if (!f || f.kind === 'private' || ids.length < 2) return s
  const set = new Set(ids)
  const from = new Set(
    s.cards.filter((c) => set.has(c.id) && c.frame !== frameId).map((c) => c.frame)
  )
  let next: CanvasState = {
    ...s,
    split: ids,
    cards: s.cards.map((c) =>
      set.has(c.id) ? { ...c, x: c.x + dx, y: c.y + dy, frame: frameId, manual: true } : c
    )
  }
  next = f.free ? lineUpSplit(next, ids, frameId) : regridFrame(next, frameId, !!f.sized)
  next = settleFrame(next, frameId)
  for (const id of from) next = dropIfEmpty(next, id)
  return next
}

/**
 * A split view in a section laid out by hand (which regridFrame leaves alone): its cards side by side at their own
 * sizes, from where the first one is, with room for its lip and outline. What else in the section the row now covers
 * steps down below it, and the section grows to hold it all. (Cards were left where they were, so a member wider than
 * a default card lay over its neighbour.)
 */
function lineUpSplit(s: CanvasState, ids: number[], frameId: string): CanvasState {
  const f = s.frames.find((x) => x.id === frameId)
  const cs = ids.map((id) => s.cards.find((c) => c.id === id)).filter((c): c is CanvasCard => !!c)
  if (!f || cs.length < 2) return s
  const x0 = Math.max(f.x + PAD + SPLIT_SIDE, cs[0].x)
  const y0 = Math.max(f.y + HEAD + SPLIT_TOP_EXTRA, cs[0].y)
  const at = new Map<number, { x: number; y: number }>()
  let x = x0
  for (const c of cs) {
    at.set(c.id, { x, y: y0 })
    x += (c.w ?? CARD_W) + GAP
  }
  // the split's outline, with its lip above it, as the row nothing else may sit in
  const row: Box = {
    x: x0 - SPLIT_INSET,
    y: y0 - SPLIT_LIP,
    w: x - GAP - x0 + SPLIT_INSET * 2,
    h: Math.max(...cs.map((c) => c.h ?? CARD_H)) + SPLIT_LIP + SPLIT_INSET
  }
  const below = row.y + row.h + GAP
  const set = new Set(ids)
  const covered = (b: Box): boolean => intersects(b, row, GAP / 2)
  let next: CanvasState = {
    ...s,
    cards: s.cards.map((c) => {
      if (set.has(c.id)) return { ...c, ...at.get(c.id)! }
      return c.frame === frameId && covered(cardBox(c)) ? { ...c, y: Math.max(c.y, below) } : c
    }),
    notes: s.notes.map((n) =>
      n.frame === frameId && covered(n) ? { ...n, y: Math.max(n.y, below) } : n
    )
  }
  const hug = hugBox(next, frameId)
  const cur = next.frames.find((x) => x.id === frameId)!
  if (hug) next = withFrame(next, { ...cur, ...(boundsOf([cur, hug]) as Box) })
  return next
}

/** Put a card (already in `cards`) into a frame's first free slot. */
export function seat(
  s: CanvasState,
  cardId: number,
  frameId: string,
  near?: { x: number; y: number },
  manual?: boolean
): CanvasState {
  const f = s.frames.find((x) => x.id === frameId)
  const card = s.cards.find((c) => c.id === cardId)
  if (!f || !card) return s
  const slot = freeSlot(s, f, new Set([cardId]), near)
  let next: CanvasState = {
    ...withFrame(s, slot.frame),
    cards: s.cards.map((c) =>
      c.id === cardId
        ? {
            ...c,
            x: slot.x,
            y: slot.y,
            frame: frameId,
            manual: manual ?? (f.kind === 'user' ? true : c.manual)
          }
        : c
    )
  }
  // a frame that keeps taking cards in one column of rows is made wider instead
  const grown = next.frames.find((x) => x.id === frameId)
  const n = members(next, frameId).length
  if (grown && n > 4 && gridCols(n) > colsOf(grown)) next = regridFrame(next, frameId)
  next = settleFrame(next, frameId)
  return next
}

/** The box a section takes to hug what is in it: even padding, and the title row on top. */
export function hugBox(s: CanvasState, frameId: string): Box | null {
  const cs = members(s, frameId)
  const b = boundsOf([...cs.map(cardBox), ...memberNotes(s, frameId)])
  if (!b) return null
  // A split view in it keeps the room `regridFrame` gives it (the two must agree, or each change undoes the other):
  // the whole section wider by SPLIT_SIDE each side, the lip's room above the split when it is the top row, and
  // more below it when it is the last.
  const split = new Set(s.split ?? [])
  const sc = cs.filter((c) => split.has(c.id))
  if (split.size < 2 || sc.length < 2)
    return { x: b.x - PAD, y: b.y - HEAD, w: b.w + PAD * 2, h: b.h + HEAD + PAD }
  const sb = boundsOf(sc.map(cardBox))!
  const top = b.y - HEAD - (sb.y <= b.y + 0.5 ? SPLIT_TOP_EXTRA : 0)
  const bottom = b.y + b.h + PAD + (sb.y + sb.h >= b.y + b.h - 0.5 ? SPLIT_SIDE : 0)
  return { x: b.x - PAD - SPLIT_SIDE, y: top, w: b.w + (PAD + SPLIT_SIDE) * 2, h: bottom - top }
}
