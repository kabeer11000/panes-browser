import { moveMarks } from '../canvasMarks'
import { newWidget, WIDGET_SIZE, type Widget, type WidgetKind } from '../../widgets'
import {
  type Box,
  type CanvasCard,
  type CanvasFrame,
  type CanvasNote,
  type CanvasState,
  CARD_H,
  CARD_MAX_H,
  CARD_MAX_W,
  CARD_MIN_H,
  CARD_MIN_W,
  CARD_UNDER,
  CARD_W,
  type CardView,
  FRAME_COLORS,
  FRAME_MIN,
  GAP,
  HEAD,
  NAME_MAX,
  NOTE_COLORS,
  NOTE_H,
  NOTE_MAX_H,
  NOTE_MAX_W,
  NOTE_MIN_H,
  NOTE_MIN_W,
  NOTE_W,
  PAD,
  PRIVATE_ID,
  ROW_GAP,
  VIEWS_MAX
} from './model'
import {
  boundsOf,
  cardBox,
  colsOf,
  contains,
  frameBox,
  freeSpot,
  intersects,
  slotAt
} from './geometry'
import {
  cardRoom,
  dropIfEmpty,
  frameObstacles,
  freeSlot,
  hugBox,
  looseNotes,
  makeRoom,
  markBoxes,
  memberMarks,
  memberNotes,
  members,
  regridFrame,
  seat,
  settleFrame,
  titled,
  translateFrame,
  withFrame
} from './arrange'

// ---- editing ----

/** The frame under a point (the smallest, if they nest). */
export function frameAt(s: CanvasState, px: number, py: number): CanvasFrame | null {
  let best: CanvasFrame | null = null
  for (const f of s.frames) {
    if (contains(f, px, py) && (!best || f.w * f.h < best.w * best.h)) best = f
  }
  return best
}

/**
 * Drop cards moved by (dx, dy) with the pointer at `at`. In a frame they snap to its nearest free slots (and the frame
 * grows if it must); elsewhere they stay loose where dropped, nudged clear of whatever is there. A private tab only
 * goes to the Private frame, and nothing else goes into it.
 */
export function dropCards(
  prev: CanvasState,
  ids: number[],
  dx: number,
  dy: number,
  at: { x: number; y: number }
): CanvasState {
  const pending = new Set(ids) // moving cards not yet seated: they do not count as occupying a slot
  let s = prev
  const target = frameAt(prev, at.x, at.y)
  const from = new Set<string | null>()
  const sorted = [...ids].sort((a, b) => {
    const ca = prev.cards.find((c) => c.id === a)
    const cb = prev.cards.find((c) => c.id === b)
    return (ca?.y ?? 0) - (cb?.y ?? 0) || (ca?.x ?? 0) - (cb?.x ?? 0) || a - b
  })
  for (const id of sorted) {
    const c = s.cards.find((x) => x.id === id)
    pending.delete(id)
    if (!c) continue
    const to = { x: c.x + dx, y: c.y + dy }
    if (c.private) {
      // stays in Private, snaps to the slot nearest the drop
      if (target?.id === PRIVATE_ID) {
        from.add(c.frame)
        s = seatAt(s, id, PRIVATE_ID, to, pending)
      }
      continue
    }
    if (target && target.kind !== 'private') {
      from.add(c.frame)
      s = seatAt(s, id, target.id, to, pending)
    } else if (!target) {
      from.add(c.frame)
      const others = [
        ...s.frames.map(titled),
        ...looseNotes(s),
        ...s.cards.filter((o) => o.id !== id && o.frame === null).map(cardBox),
        ...markBoxes(s)
      ]
      const spot = freeSpot({ w: c.w ?? CARD_W, h: c.h ?? CARD_H }, others, to, GAP)
      s = {
        ...s,
        cards: s.cards.map((x) => (x.id === id ? { ...x, ...spot, frame: null, manual: true } : x))
      }
    }
  }
  for (const f of from) s = dropIfEmpty(s, f)
  return s
}

function seatAt(
  s: CanvasState,
  id: number,
  frameId: string,
  near: { x: number; y: number },
  skip: Set<number>
): CanvasState {
  const f = s.frames.find((x) => x.id === frameId)
  if (!f) return s
  if (f.kind !== 'private') {
    // where it was dropped, as in FigJam: kept inside the section's edge and below its name, and the section, laid
    // out by hand from now on, grows to hold it (fitFrames)
    const at = { x: Math.max(f.x + PAD, near.x), y: Math.max(f.y + HEAD, near.y) }
    let next: CanvasState = {
      ...withFrame(s, { ...f, free: true, sized: true }),
      cards: s.cards.map((c) =>
        c.id === id ? { ...c, x: at.x, y: at.y, frame: frameId, manual: true } : c
      )
    }
    const hug = hugBox(next, frameId)
    const cur = next.frames.find((x) => x.id === frameId)!
    if (hug) next = withFrame(next, { ...cur, ...(boundsOf([cur, hug]) as Box) })
    next = settleFrame(next, frameId)
    return next
  }
  const slot = freeSlot(s, f, new Set([...skip, id]), near)
  let next: CanvasState = {
    ...withFrame(s, slot.frame),
    cards: s.cards.map((c) =>
      c.id === id ? { ...c, x: slot.x, y: slot.y, frame: frameId, manual: true } : c
    )
  }
  next = settleFrame(next, frameId)
  return next
}

/** Move a frame and its cards by (dx, dy); it is pinned from then on. */
export function moveFrame(s: CanvasState, id: string, dx: number, dy: number): CanvasState {
  const f = s.frames.find((x) => x.id === id)
  if (!f) return s
  let next = translateFrame(s, id, dx, dy)
  next = withFrame(next, { ...next.frames.find((x) => x.id === id)!, pinned: true })
  return settleFrame(next, id)
}

export function setFrameColor(s: CanvasState, id: string, color: number | null): CanvasState {
  const f = s.frames.find((x) => x.id === id)
  const c = color === null ? undefined : Math.max(0, Math.min(FRAME_COLORS - 1, Math.round(color)))
  if (!f || f.color === c) return s
  const next: CanvasFrame = { ...f, pinned: true }
  if (c === undefined) delete next.color
  else next.color = c
  return withFrame(s, next)
}

/**
 * Give a frame a new box (a resize by its handles). Cards whose middle is left outside fall out of it (loose, where
 * they are); loose cards whose middle is now inside join it. A private card never joins a frame that is not Private.
 */
export function resizeFrame(s: CanvasState, id: string, box: Box): CanvasState {
  const f = s.frames.find((x) => x.id === id)
  if (!f) return s
  const b = {
    x: Math.round(box.x),
    y: Math.round(box.y),
    w: Math.round(Math.max(FRAME_MIN.w, box.w)),
    h: Math.round(Math.max(FRAME_MIN.h, box.h))
  }
  if (b.x === f.x && b.y === f.y && b.w === f.w && b.h === f.h) return s
  const frame: CanvasFrame = { ...f, ...b, pinned: true, sized: true }
  const mid = (c: CanvasCard): boolean =>
    contains(frame, c.x + (c.w ?? CARD_W) / 2, c.y + (c.h ?? CARD_H) / 2)
  const nmid = (n: CanvasNote): boolean => contains(frame, n.x + n.w / 2, n.y + n.h / 2)
  return {
    ...withFrame(s, frame),
    cards: s.cards.map((c) => {
      if (c.frame === id && !mid(c)) return { ...c, frame: null, manual: true }
      if (c.frame === null && mid(c) && c.private === (f.kind === 'private'))
        return { ...c, frame: id, manual: true }
      return c
    }),
    notes: s.notes.map((n) => {
      if (n.frame === id && !nmid(n)) return { ...n, frame: null }
      if (!n.frame && nmid(n) && f.kind !== 'private') return { ...n, frame: id }
      return n
    })
  }
}

/** Resize a card by its handles; its section grows around it via `fitFrames`. */
export function resizeCard(s: CanvasState, id: number, box: Box): CanvasState {
  const c = s.cards.find((x) => x.id === id)
  if (!c) return s
  const x = Math.round(box.x)
  const y = Math.round(box.y)
  const w = Math.round(Math.min(CARD_MAX_W, Math.max(CARD_MIN_W, box.w)))
  const h = Math.round(Math.min(CARD_MAX_H, Math.max(CARD_MIN_H, box.h)))
  const cw = c.w ?? CARD_W
  const ch = c.h ?? CARD_H
  if (x === c.x && y === c.y && w === cw && h === ch) return s
  return fitFrames({
    ...s,
    cards: s.cards.map((item) => {
      if (item.id !== id) return item
      const next: CanvasCard = { ...item, x, y, w, h, manual: true, fit: false }
      if (w === CARD_W && h === CARD_H) {
        delete next.w
        delete next.h
      }
      return next
    })
  })
}

/**
 * Sections in an order that keeps linked ones together: the first stays first, then each next is the one with the
 * most links to those already placed (ties, and sections with no links, keep their order). `links` are pairs of
 * section ids, one per arrow between their cards.
 */
export function linkedSections(
  ids: readonly string[],
  links: ReadonlyArray<readonly [string, string]>
): string[] {
  if (ids.length < 3 || links.length === 0) return [...ids]
  const weight = new Map<string, number>()
  const key = (a: string, b: string): string => (a < b ? `${a}|${b}` : `${b}|${a}`)
  for (const [a, b] of links) weight.set(key(a, b), (weight.get(key(a, b)) ?? 0) + 1)
  const out = [ids[0]]
  const left = ids.slice(1)
  while (left.length > 0) {
    let best = 0
    let bestW = 0
    left.forEach((id, i) => {
      const w = out.reduce((sum, o) => sum + (weight.get(key(id, o)) ?? 0), 0)
      if (w > bestW) {
        best = i
        bestW = w
      }
    })
    out.push(left.splice(best, 1)[0])
  }
  return out
}

/**
 * The same cards with every card followed by those it is linked to (and theirs), so linked cards come out next to
 * each other in a grid; otherwise the order stays as it was.
 */
export function linkedOrder(
  ids: number[],
  links: ReadonlyArray<readonly [number, number]>
): number[] {
  const inHere = new Set(ids)
  const next = new Map<number, number[]>()
  for (const [a, b] of links) {
    if (!inHere.has(a) || !inHere.has(b) || a === b) continue
    next.set(a, [...(next.get(a) ?? []), b])
    next.set(b, [...(next.get(b) ?? []), a])
  }
  const pos = new Map(ids.map((id, i) => [id, i]))
  const out: number[] = []
  const seen = new Set<number>()
  const walk = (id: number): void => {
    if (seen.has(id)) return
    seen.add(id)
    out.push(id)
    for (const n of (next.get(id) ?? []).sort((x, y) => pos.get(x)! - pos.get(y)!)) walk(n)
  }
  for (const id of ids) walk(id)
  return out
}

/** Reset a card's size: the default `CARD_W x CARD_H`, and no longer held to a size set by hand. */
export function resetCardSize(s: CanvasState, id: number): CanvasState {
  const c = s.cards.find((x) => x.id === id)
  if (!c) return s
  const next = resizeCard(s, id, { x: c.x, y: c.y, w: CARD_W, h: CARD_H })
  return {
    ...next,
    cards: next.cards.map((x) => {
      if (x.id !== id) return x
      const out = { ...x }
      delete out.fit
      return out
    })
  }
}

/** A landscape card's width (a page, a video) and a portrait one's height: big enough to read the page at a glance. */
export const SHAPED_W = 384
export const SHAPED_H = 340

/**
 * A card's size for what it holds (a page, a video, an image) of aspect `ar`: SHAPED_W wide when landscape,
 * SHAPED_H tall when portrait. Where that would make it narrower or flatter than a card can be, the other side grows instead, so the
 * card keeps the picture's exact shape (a tall image was squared off a little, cropping it).
 */
export function videoCardSize(ar: number): { w: number; h: number } {
  if (!(ar > 0)) return { w: CARD_W, h: CARD_H }
  const clampW = (w: number): number => Math.max(CARD_MIN_W, Math.min(CARD_MAX_W, Math.round(w)))
  const clampH = (h: number): number => Math.max(CARD_MIN_H, Math.min(CARD_MAX_H, Math.round(h)))
  if (ar >= 1) {
    const h = SHAPED_W / ar
    return h >= CARD_MIN_H
      ? { w: SHAPED_W, h: clampH(h) }
      : { w: clampW(CARD_MIN_H * ar), h: CARD_MIN_H }
  }
  const w = SHAPED_H * ar
  return w >= CARD_MIN_W
    ? { w: clampW(w), h: SHAPED_H }
    : { w: CARD_MIN_W, h: clampH(CARD_MIN_W / ar) }
}

/** A card shaped to its content (see videoCardSize), with the title row under the picture added to its height. */
export function shapedCardSize(ar: number): { w: number; h: number } {
  const s = videoCardSize(ar)
  return { w: s.w, h: s.h + CARD_UNDER }
}

/**
 * Fit video cards to their video's shape (`aspect`: null for a card that is not a video). Never a card sized by hand.
 * Returns `s` itself when nothing changes.
 */
export function fitVideoCards(
  s: CanvasState,
  aspect: (c: CanvasCard) => number | null
): CanvasState {
  const touched = new Set<string>()
  const resized: number[] = []
  let changed = false
  const cards = s.cards.map((c) => {
    if (c.fit === false) return c
    const ar = aspect(c)
    if (ar === null) return c
    const want = shapedCardSize(ar)
    if (c.fit && c.w === want.w && c.h === want.h) return c
    changed = true
    if (c.frame) touched.add(c.frame)
    // only a card that grew can cover another
    if (want.w > (c.w ?? CARD_W) || want.h > (c.h ?? CARD_H)) resized.push(c.id)
    return { ...c, w: want.w, h: want.h, fit: true }
  })
  if (!changed) return s
  let next: CanvasState = { ...s, cards }
  for (const fid of touched) {
    const f = next.frames.find((x) => x.id === fid)
    if (f) next = regridFrame(next, fid, !!f.sized)
  }
  // outside a grid nothing lays the others out again: the resized cards push what they now cover aside
  for (const id of resized) next = cardRoom(next, id)
  return next
}

/** Remember how a page card shows (by its address). */
export function setCardView(s: CanvasState, url: string, view: CardView | null): CanvasState {
  if (!url) return s
  const cur = s.views ?? {}
  if ((cur[url] ?? null) === view) return s
  const next = { ...cur }
  delete next[url]
  if (view) next[url] = view
  const keys = Object.keys(next)
  for (const k of keys.slice(0, Math.max(0, keys.length - VIEWS_MAX))) delete next[k]
  return { ...s, views: next }
}

/** Remember whether a page was last looked at live (or as words) when opened from its card. */
export function setPreview(s: CanvasState, url: string, live: boolean): CanvasState {
  if (!url || !!s.previews?.[url] === live) return s
  const next = { ...(s.previews ?? {}) }
  delete next[url]
  if (live) next[url] = 'live'
  const keys = Object.keys(next)
  for (const k of keys.slice(0, Math.max(0, keys.length - VIEWS_MAX))) delete next[k]
  return { ...s, previews: next }
}

/**
 * A tab opened from another (a link on its page, Ctrl+T from its preview) gets its card right beside the card of the
 * tab it came from, never far away: in the same section, right of it, else below it. In a section laid out by hand,
 * the first of those two spots nothing covers (else the nearest free spot to its right); in a gridded section, the
 * slot right after it in its row (under it at the row's end), the cards after it moving on a slot. Beside a loose
 * card it is loose too, clear of what is there. Left as it is when either card is private or missing.
 */
export function placeBeside(s: CanvasState, id: number, opener: number): CanvasState {
  const c = s.cards.find((x) => x.id === id)
  const o = s.cards.find((x) => x.id === opener)
  if (!c || !o || id === opener || c.private || o.private) return s
  const size = { w: c.w ?? CARD_W, h: c.h ?? CARD_H }
  const right = { x: o.x + (o.w ?? CARD_W) + GAP, y: o.y }
  const below = { x: o.x, y: o.y + (o.h ?? CARD_H) + ROW_GAP }
  const f = o.frame !== null ? s.frames.find((x) => x.id === o.frame) : undefined
  /** The first of right and below that none of `others` covers, else the free spot nearest to the right. */
  const spot = (others: Box[]): { x: number; y: number } =>
    [right, below].find(
      (p) => !others.some((b) => intersects({ ...p, ...size }, b, GAP / 2 - 1))
    ) ?? freeSpot(size, others, right, GAP)
  const from = c.frame
  let next: CanvasState
  if (!f) {
    const others = [
      ...s.frames.map(titled),
      ...looseNotes(s),
      ...s.cards.filter((x) => x.id !== id && x.frame === null).map(cardBox),
      ...markBoxes(s)
    ]
    const at = spot(others)
    next = {
      ...s,
      cards: s.cards.map((x) => (x.id === id ? { ...x, ...at, frame: null, manual: true } : x))
    }
  } else if (f.free) {
    const others = [
      ...members(s, f.id)
        .filter((x) => x.id !== id)
        .map(cardBox),
      ...memberNotes(s, f.id),
      ...memberMarks(s, f.id)
    ]
    const at = spot(others)
    next = {
      ...s,
      cards: s.cards.map((x) => (x.id === id ? { ...x, ...at, frame: f.id, manual: true } : x))
    }
    const hug = hugBox(next, f.id)
    if (hug) next = withFrame(next, { ...f, ...(boundsOf([f, hug]) as Box) })
    next = settleFrame(next, f.id)
  } else {
    // the grid in reading order (as regridFrame reads it), the new card put in after the one it came from, or one
    // row on at the row's end; every card is given its slot in that order and the section is laid out again from it
    const order = members(s, f.id)
      .filter((x) => x.id !== id)
      .sort((a, b) => a.y - b.y || a.x - b.x || a.id - b.id)
      .map((x) => x.id)
    const cols = colsOf(f)
    const col = Math.max(0, Math.round((o.x - f.x - PAD) / (CARD_W + GAP)))
    const at = order.indexOf(opener) + (col < cols - 1 ? 1 : cols)
    order.splice(Math.min(at, order.length), 0, id)
    const slot = new Map(order.map((cid, i) => [cid, slotAt(f, i)]))
    next = {
      ...s,
      cards: s.cards.map((x) =>
        slot.has(x.id)
          ? { ...x, ...slot.get(x.id)!, ...(x.id === id ? { frame: f.id, manual: true } : {}) }
          : x
      )
    }
    next = settleFrame(regridFrame(next, f.id, true), f.id)
  }
  return from !== next.cards.find((x) => x.id === id)?.frame ? dropIfEmpty(next, from) : next
}

/** Put a card loose with its middle at a point (or into the frame there), as if dropped there. */
export function placeCard(s: CanvasState, id: number, at: { x: number; y: number }): CanvasState {
  const c = s.cards.find((x) => x.id === id)
  if (!c) return s
  return dropCards(s, [id], at.x - (c.w ?? CARD_W) / 2 - c.x, at.y - (c.h ?? CARD_H) / 2 - c.y, at)
}

export function renameFrame(s: CanvasState, id: string, name: string): CanvasState {
  const clean = name.replace(/\s+/g, ' ').trim().slice(0, NAME_MAX)
  const f = s.frames.find((x) => x.id === id)
  if (!f || !clean || clean === f.name) return s
  return withFrame(s, { ...f, name: clean, pinned: true })
}

/** A frame the person drew: it takes the loose cards inside it, and never sits on another frame. */
export function addFrame(
  s: CanvasState,
  box: Box,
  name = 'Frame',
  /** Drawn by hand: it keeps the size it was drawn at (only growing to hold what is in it), not hugging its cards. */
  drawn = false
): { state: CanvasState; id: string } {
  const min = frameBox(1)
  const size = { w: Math.max(box.w, min.w), h: Math.max(box.h, min.h) }
  const spot = freeSpot(size, frameObstacles(s), { x: box.x, y: box.y })
  const id = `f${s.seq + 1}`
  const frame: CanvasFrame = {
    id,
    name,
    kind: 'user',
    ...spot,
    ...size,
    pinned: true,
    ...(drawn ? { sized: true } : {})
  }
  let next: CanvasState = { ...s, seq: s.seq + 1, frames: [...s.frames, frame] }
  const inside = next.cards.filter(
    (c) =>
      c.frame === null &&
      !c.private &&
      contains(frame, c.x + (c.w ?? CARD_W) / 2, c.y + (c.h ?? CARD_H) / 2)
  )
  for (const c of inside) next = seat(next, c.id, id, c, true)
  for (const n of next.notes.filter(
    (x) => !x.frame && contains(frame, x.x + x.w / 2, x.y + x.h / 2)
  ))
    next = seatNote(next, n.id, id, n)
  return { state: next, id }
}

/** Remove a frame; its cards stay on the board, free of it, and are sorted again by the next tidy up. */
export function deleteFrame(s: CanvasState, id: string): CanvasState {
  return {
    ...s,
    frames: s.frames.filter((f) => f.id !== id),
    cards: s.cards.map((c) => (c.frame === id ? { ...c, frame: null, manual: false } : c)),
    notes: s.notes.map((n) => (n.frame === id ? { ...n, frame: null } : n)),
    ...(s.marks
      ? { marks: s.marks.map((m) => (m.frame === id ? { ...m, frame: undefined } : m)) }
      : {})
  }
}

export function addNote(
  s: CanvasState,
  at: { x: number; y: number },
  color = 0,
  o: { size?: { w: number; h: number }; widget?: Widget } = {}
): { state: CanvasState; id: string } {
  const id = `n${s.seq + 1}`
  const size = o.size ?? { w: NOTE_W, h: NOTE_H }
  // a plain new note keeps its square however little it says (its height is a minimum, see noteHeight)
  const extra = o.widget ? { widget: o.widget } : o.size ? {} : { minH: NOTE_H }
  const inside = frameAt(s, at.x + size.w / 2, at.y + size.h / 2)
  if (inside && inside.kind !== 'private') {
    const made: CanvasState = {
      ...s,
      seq: s.seq + 1,
      notes: [
        ...s.notes,
        { id, text: '', color: color % NOTE_COLORS, ...at, ...size, frame: null, ...extra }
      ]
    }
    return { state: seatNote(made, id, inside.id, at), id }
  }
  const spot = freeSpot(
    size,
    [...s.frames.map(titled), ...s.notes, ...s.cards.map(cardBox), ...markBoxes(s)],
    at,
    GAP
  )
  return {
    state: {
      ...s,
      seq: s.seq + 1,
      notes: [
        ...s.notes,
        { id, text: '', color: color % NOTE_COLORS, ...spot, ...size, frame: null, ...extra }
      ]
    },
    id
  }
}

/** A stopwatch, timer or reminder on the board, centred on `at`: a note that is that widget. */
export function addWidget(
  s: CanvasState,
  at: { x: number; y: number },
  kind: WidgetKind
): { state: CanvasState; id: string } {
  const size = WIDGET_SIZE[kind]
  return addNote(s, { x: at.x - size.w / 2, y: at.y - size.h / 2 }, 0, {
    size,
    widget: newWidget(kind)
  })
}

/** Put a note into a section's free slot nearest `near` (the section grows if it must). */
function seatNote(
  s: CanvasState,
  id: string,
  frameId: string,
  near?: { x: number; y: number }
): CanvasState {
  const f = s.frames.find((x) => x.id === frameId)
  if (!f) return s
  const slot = freeSlot(s, f, new Set(), near, new Set([id]))
  const next: CanvasState = {
    ...withFrame(s, slot.frame),
    notes: s.notes.map((n) => (n.id === id ? { ...n, x: slot.x, y: slot.y, frame: frameId } : n))
  }
  return settleFrame(next, frameId)
}

/**
 * Drop a note moved by (dx, dy): its middle inside a section makes it one of that section's, where it was let go;
 * anywhere else it is loose where it was let go. The section it left closes up.
 */
export function dropNote(s: CanvasState, id: string, dx: number, dy: number): CanvasState {
  const n = s.notes.find((x) => x.id === id)
  if (!n) return s
  const to = { x: n.x + dx, y: n.y + dy }
  const target = frameAt(
    { ...s, frames: s.frames.filter((f) => f.kind !== 'private') },
    to.x + n.w / 2,
    to.y + n.h / 2
  )
  const from = n.frame ?? null
  let next: CanvasState = {
    ...s,
    notes: s.notes.map((x) => (x.id === id ? { ...x, ...to, frame: null } : x))
  }
  if (target) {
    // where it was let go, as a card is (seatAt): inside the section's edge, the section laid out by hand from now on
    const at = { x: Math.max(target.x + PAD, to.x), y: Math.max(target.y + HEAD, to.y) }
    next = {
      ...withFrame(next, { ...target, free: true, sized: true }),
      notes: next.notes.map((x) => (x.id === id ? { ...x, ...at, frame: target.id } : x))
    }
    const hug = hugBox(next, target.id)
    const cur = next.frames.find((x) => x.id === target.id)!
    if (hug) next = withFrame(next, { ...cur, ...(boundsOf([cur, hug]) as Box) })
    next = settleFrame(next, target.id)
  }
  if (from && from !== target?.id) next = dropIfEmpty(next, from)
  return next
}

/**
 * Drop marks (tables, shapes, drawings) moved by (dx, dy). Each one whose middle lands inside a section (not Private)
 * becomes that section's and stays where it was let go, the section growing round it; elsewhere it is loose. A
 * section a mark left closes up. Locked marks do not move or change section.
 */
export function dropMarks(
  s: CanvasState,
  ids: readonly string[],
  dx: number,
  dy: number
): CanvasState {
  let next = moveMarks(s, ids, dx, dy)
  const open = { ...next, frames: next.frames.filter((f) => f.kind !== 'private') }
  const left = new Set<string>()
  const joined = new Set<string>()
  next = {
    ...next,
    marks: (next.marks ?? []).map((m) => {
      if (!ids.includes(m.id) || m.locked) return m
      const to = frameAt(open, m.x + m.w / 2, m.y + m.h / 2)?.id
      if (m.frame && m.frame !== to) left.add(m.frame)
      if (to) joined.add(to)
      if (to === m.frame) return m
      const out = { ...m }
      if (to) out.frame = to
      else delete out.frame
      return out
    })
  }
  for (const id of joined) {
    const f = next.frames.find((x) => x.id === id)!
    const ms = memberMarks(next, id)
    const right = Math.max(f.x + f.w, ...ms.map((m) => m.x + m.w + PAD))
    const bottom = Math.max(f.y + f.h, ...ms.map((m) => m.y + m.h + PAD))
    if (right > f.x + f.w || bottom > f.y + f.h)
      next = withFrame(next, { ...f, w: right - f.x, h: bottom - f.y, sized: true })
    next = settleFrame(next, id)
  }
  for (const id of left) if (!joined.has(id)) next = dropIfEmpty(next, id)
  return next
}

/** A note's height for its text: the measured text plus padding, never below its own minimum, within bounds. */
export function noteHeight(textH: number, minH?: number): number {
  const want = Math.ceil(textH + 24)
  return Math.round(Math.min(NOTE_MAX_H, Math.max(minH ?? NOTE_MIN_H, NOTE_MIN_H, want)))
}

/** Resize a note by hand: the width reflows its text; a height dragged to becomes its minimum. */
export function resizeNote(
  s: CanvasState,
  id: string,
  size: { w?: number; h?: number },
  /** The side or corner dragged ('se' when missing): from a west or north one the opposite side stays where it was. */
  dir = 'se'
): CanvasState {
  const n = s.notes.find((x) => x.id === id)
  if (!n) return s
  const w =
    size.w === undefined ? n.w : Math.round(Math.min(NOTE_MAX_W, Math.max(NOTE_MIN_W, size.w)))
  const minH =
    size.h === undefined ? n.minH : Math.round(Math.min(NOTE_MAX_H, Math.max(NOTE_MIN_H, size.h)))
  const h = Math.max(n.h, minH ?? 0)
  if (w === n.w && h === n.h && minH === n.minH) return s
  const next: Partial<CanvasNote> = { w, h }
  if (dir.includes('w')) next.x = n.x + n.w - w
  if (dir.includes('n')) next.y = n.y + n.h - h
  if (minH !== undefined) next.minH = minH
  return patchNote(s, id, next)
}

/**
 * Every section takes the size of what is in it (a section resized by hand only grows to keep its contents
 * inside), and a section that grew onto another pushes that one aside. The same state when nothing changes.
 */
export function fitFrames(s: CanvasState): CanvasState {
  let next = s
  const grew: string[] = []
  for (const f of s.frames) {
    const hug = hugBox(next, f.id)
    if (!hug) {
      // an empty section the person keeps: down to its smallest, unless they sized it
      if (!f.sized && (f.w > FRAME_MIN.w || f.h > FRAME_MIN.h)) {
        next = withFrame(next, { ...f, w: FRAME_MIN.w, h: FRAME_MIN.h })
      }
      continue
    }
    const box = f.sized
      ? (boundsOf([f, hug]) as Box)
      : { ...hug, w: Math.max(hug.w, FRAME_MIN.w), h: Math.max(hug.h, FRAME_MIN.h) }
    const cur = next.frames.find((x) => x.id === f.id)!
    if (
      Math.abs(box.x - cur.x) < 0.5 &&
      Math.abs(box.y - cur.y) < 0.5 &&
      Math.abs(box.w - cur.w) < 0.5 &&
      Math.abs(box.h - cur.h) < 0.5
    )
      continue
    next = withFrame(next, { ...cur, ...box })
    grew.push(f.id)
  }
  // a section that grew onto its neighbours moves them (and theirs) out of the way
  for (const id of grew) next = makeRoom(next, id)
  return next
}

/** Back to hugging its contents, in a tidy grid again (a double-click on a resize handle). */
export function unsizeFrame(s: CanvasState, id: string): CanvasState {
  const f = s.frames.find((x) => x.id === id)
  if (!f || (!f.sized && !f.free)) return s
  const next: CanvasFrame = { ...f }
  delete next.sized
  delete next.free
  return fitFrames(regridFrame(withFrame(s, next), id))
}

export const patchNote = (
  s: CanvasState,
  id: string,
  patch: Partial<Omit<CanvasNote, 'id'>>
): CanvasState => ({
  ...s,
  notes: s.notes.map((n) => (n.id === id ? { ...n, ...patch } : n))
})

export const deleteNote = (s: CanvasState, id: string): CanvasState => ({
  ...s,
  notes: s.notes.filter((n) => n.id !== id)
})

/** The card nearest to `from` in a direction (the one most in line with it wins ties), or null. */
export function nearestCard(
  boxes: Array<{ id: number } & Box>,
  from: number,
  dir: 'left' | 'right' | 'up' | 'down'
): number | null {
  const a = boxes.find((b) => b.id === from)
  if (!a) return boxes[0]?.id ?? null
  const ax = a.x + a.w / 2
  const ay = a.y + a.h / 2
  let best: number | null = null
  let bestScore = Infinity
  for (const b of boxes) {
    if (b.id === from) continue
    const dx = b.x + b.w / 2 - ax
    const dy = b.y + b.h / 2 - ay
    const along = dir === 'right' ? dx : dir === 'left' ? -dx : dir === 'down' ? dy : -dy
    const across = dir === 'left' || dir === 'right' ? dy : dx
    if (along <= 4) continue
    const score = along + Math.abs(across) * 2.2
    if (score < bestScore || (score === bestScore && best !== null && b.id < best)) {
      best = b.id
      bestScore = score
    }
  }
  return best
}
