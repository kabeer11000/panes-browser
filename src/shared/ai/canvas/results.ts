import { keepItem, type CanvasItem } from '../canvasItems'
import {
  type CanvasCard,
  type CanvasFrame,
  type CanvasState,
  CARD_H,
  CARD_W,
  GAP,
  HEAD,
  NAME_MAX,
  PAD
} from './model'
import { boundsOf, cardBox, frameBox, freeSpot, slotAt } from './geometry'
import {
  frameObstacles,
  markBoxes,
  members,
  regridFrame,
  seat,
  settleFrame,
  titled,
  withFrame
} from './arrange'
import { moveToFrame } from './tidy'
import { addFrame } from './edit'

// ---- cards that are not tabs: what the prompt finds and answers ----

/** Whether a card is one the prompt made (it has no tab): the ids of these are negative. */
export const isVirtual = (id: number): boolean => id < 0

/** The most cards one results frame holds. */
export const RESULT_MAX = 12

const ids = (s: CanvasState, frameId: string): number[] =>
  members(s, frameId)
    .sort((a, b) => a.y - b.y || a.x - b.x)
    .map((c) => c.id)

/**
 * A new labelled frame with `n` empty cards (placeholders) near a point, clear of everything. The cards wait for
 * `setItem`; `finishFrame` takes away those nothing came for.
 */
export function addResultFrame(
  s: CanvasState,
  name: string,
  n: number,
  near: { x: number; y: number }
): { state: CanvasState; frameId: string; ids: number[] } {
  const count = Math.max(1, Math.min(RESULT_MAX, n))
  const size = frameBox(count)
  const spot = freeSpot(size, frameObstacles(s), near)
  const frameId = `f${s.seq + 1}`
  const frame: CanvasFrame = {
    id: frameId,
    name: name.replace(/\s+/g, ' ').trim().slice(0, NAME_MAX) || 'Results',
    kind: 'result',
    ...spot,
    ...size,
    pinned: true
  }
  const made: CanvasCard[] = Array.from({ length: count }, (_, i) => ({
    id: -(s.seq + 2 + i),
    url: '',
    ...slotAt(frame, i),
    frame: frameId,
    manual: true,
    private: false
  }))
  return {
    state: {
      ...s,
      seq: s.seq + 1 + count,
      frames: [...s.frames, frame],
      cards: [...s.cards, ...made]
    },
    frameId,
    ids: made.map((c) => c.id)
  }
}

/** Fill a card of the prompt with what was found. */
export function setItem(s: CanvasState, id: number, item: CanvasItem): CanvasState {
  if (!isVirtual(id) || !s.cards.some((c) => c.id === id)) return s
  return {
    ...s,
    items: { ...s.items, [String(id)]: keepItem(item) },
    cards: s.cards.map((c) => (c.id === id ? { ...c, url: item.url } : c))
  }
}

/** The empty cards of a frame, in reading order. */
export const emptyCards = (s: CanvasState, frameId: string): number[] =>
  ids(s, frameId).filter((id) => isVirtual(id) && !s.items[String(id)])

/**
 * The frame's work is over: cards still empty go, the frame takes the shape its cards need, or goes if none came.
 */
export function finishFrame(s: CanvasState, frameId: string): CanvasState {
  const gone = new Set(emptyCards(s, frameId))
  let next: CanvasState = { ...s, cards: s.cards.filter((c) => !gone.has(c.id)) }
  if (members(next, frameId).length === 0) {
    return { ...next, frames: next.frames.filter((f) => f.id !== frameId) }
  }
  next = regridFrame(next, frameId)
  return settleFrame(next, frameId)
}

/** Take cards that are not tabs off the board (and what they held); a result frame left empty goes too. */
export function removeVirtual(s: CanvasState, drop: number[]): CanvasState {
  const set = new Set(drop.filter(isVirtual))
  if (set.size === 0) return s
  const from = new Set(s.cards.filter((c) => set.has(c.id)).map((c) => c.frame))
  const items = { ...s.items }
  for (const id of set) delete items[String(id)]
  let next: CanvasState = { ...s, items, cards: s.cards.filter((c) => !set.has(c.id)) }
  for (const f of from) {
    if (!f) continue
    const fr = next.frames.find((x) => x.id === f)
    if (fr?.kind === 'result' && members(next, f).length === 0) {
      next = { ...next, frames: next.frames.filter((x) => x.id !== f) }
    }
  }
  return next
}

/** Add one more card (of an answer, a link in it) to a result frame, in its first free slot. */
export function addVirtual(
  s: CanvasState,
  frameId: string,
  item: CanvasItem
): { state: CanvasState; id: number } {
  const id = -(s.seq + 2)
  const card: CanvasCard = {
    id,
    url: item.url,
    x: 0,
    y: 0,
    frame: null,
    manual: true,
    private: false
  }
  let next: CanvasState = {
    ...s,
    seq: s.seq + 1,
    cards: [...s.cards, card],
    items: { ...s.items, [String(id)]: keepItem(item) }
  }
  next = seat(next, id, frameId)
  return { state: next, id }
}

// ---- stacks: older results fold into a pile ----

/** The size of a folded frame: one card with a header. */
export const STACK_W = CARD_W + PAD * 2
export const STACK_H = CARD_H + HEAD + PAD

export const isStack = (f: CanvasFrame): boolean => !!f.stack

const frameNo = (f: CanvasFrame): number => Number(f.id.replace(/^\D+/, '')) || 0

/** Fold a results frame into a stack. Its cards stay where they are, out of sight, and come back when it is opened. */
export function collapseFrame(s: CanvasState, id: string): CanvasState {
  const f = s.frames.find((x) => x.id === id)
  if (!f || f.kind !== 'result' || f.stack || members(s, id).length === 0) return s
  return withFrame(s, { ...f, stack: { w: f.w, h: f.h }, fan: false, w: STACK_W, h: STACK_H })
}

/** Open a stack back into its frame (it stays open: the next fold-up leaves it alone). */
export function expandFrame(s: CanvasState, id: string): CanvasState {
  const f = s.frames.find((x) => x.id === id)
  if (!f?.stack) return s
  const { stack, ...rest } = f
  const next = withFrame(s, { ...rest, w: stack.w, h: stack.h, fan: true })
  return settleFrame(next, id)
}

/** Fold every results frame but the latest `keep` (and any the person opened) into stacks. */
export function collapseOld(s: CanvasState, keep = 2): CanvasState {
  const results = s.frames
    .filter((f) => f.kind === 'result')
    .sort((a, b) => frameNo(b) - frameNo(a))
  let next = s
  for (const f of results.slice(keep)) if (!f.fan) next = collapseFrame(next, f.id)
  return next
}

/** The cards that are on show: those in a folded frame are not. */
export const shownCards = (s: CanvasState): CanvasCard[] => {
  const folded = new Set(s.frames.filter((f) => f.stack).map((f) => f.id))
  return folded.size ? s.cards.filter((c) => !c.frame || !folded.has(c.frame)) : s.cards
}

// ---- new things in free space ----

/**
 * A card that is not a tab, put loose on the board next to the cards it came from (right of them, else below), clear
 * of everything. Nothing here makes a tab.
 */
export function addLoose(
  s: CanvasState,
  item: CanvasItem,
  near: { cards?: number[]; point?: { x: number; y: number } } = {}
): { state: CanvasState; id: number } {
  const id = -(s.seq + 2)
  const src = (near.cards ?? [])
    .map((i) => s.cards.find((c) => c.id === i))
    .filter((c): c is CanvasCard => !!c)
  const b = boundsOf(src.map(cardBox))
  const at = b ? { x: b.x + b.w + GAP * 2, y: b.y } : (near.point ?? { x: 0, y: 0 })
  const spot = freeSpot(
    { w: CARD_W, h: CARD_H },
    [...s.frames.map(titled), ...s.notes, ...s.cards.map(cardBox), ...markBoxes(s)],
    at,
    GAP
  )
  const card: CanvasCard = {
    id,
    url: item.url,
    x: spot.x,
    y: spot.y,
    frame: null,
    manual: true,
    private: false
  }
  return {
    state: {
      ...s,
      seq: s.seq + 1,
      cards: [...s.cards, card],
      items: { ...s.items, [String(id)]: keepItem(item) }
    },
    id
  }
}

/** A named frame holding these cards (private ones and unknown ids are left out); null when nothing is left to hold. */
export function groupInto(
  s: CanvasState,
  name: string,
  ids: number[]
): { state: CanvasState; frameId: string } | null {
  const cards = ids
    .map((i) => s.cards.find((c) => c.id === i))
    .filter((c): c is CanvasCard => !!c && !c.private)
  if (cards.length === 0) return null
  const b = boundsOf(cards.map(cardBox))!
  const made = addFrame(
    s,
    { x: b.x, y: b.y, w: 0, h: 0 },
    name.replace(/\s+/g, ' ').trim().slice(0, NAME_MAX) || 'Group'
  )
  let next = made.state
  for (const c of cards) next = moveToFrame(next, c.id, made.id, true)
  return { state: next, frameId: made.id }
}
