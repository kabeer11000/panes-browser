import { describe, expect, test } from 'bun:test'
import {
  CARD_H,
  CARD_W,
  cardBox,
  emptyState,
  GAP,
  intersects,
  placeBeside,
  placeCard,
  ROW_GAP,
  syncTabs,
  tidy,
  type CanvasState,
  type TabLite
} from './canvas'

const tab = (id: number, priv = false): TabLite => ({
  id,
  url: priv ? '' : `https://site${id}.com/`,
  private: priv
})
const card = (s: CanvasState, id: number): CanvasState['cards'][number] =>
  s.cards.find((c) => c.id === id)!
/** No two cards of the board overlap. */
const apart = (s: CanvasState): boolean =>
  s.cards.every((a) =>
    s.cards.every((b) => a.id === b.id || !intersects(cardBox(a), cardBox(b), -1))
  )
/** A board with a section G of `n` cards (ids 1..n), then tab `id` opened (its card in Other, as syncTabs puts it). */
const board = (n: number, opened = 99): CanvasState => {
  const ids = Array.from({ length: n }, (_, i) => i + 1)
  const s0 = tidy(
    emptyState('b'),
    ids.map((i) => tab(i)),
    [{ name: 'G', ids }]
  )
  return syncTabs(s0, [...ids.map((i) => tab(i)), tab(opened)]).state
}

describe('a tab opened from another lands beside its card', () => {
  test('in a grid section: the slot right of it, the cards after it moving on a slot', () => {
    const s0 = board(4) // two columns: [1 2] [3 4]
    const g = card(s0, 1).frame
    const s = placeBeside(s0, 99, 1)
    const c = card(s, 99)
    const o = card(s, 1)
    expect(c.frame).toBe(g)
    expect(c.y).toBe(o.y)
    expect(c.x).toBe(o.x + CARD_W + GAP)
    expect(apart(s)).toBe(true)
    // Other held only the new card: it goes
    expect(s.frames.some((f) => f.id === s0.cards.find((x) => x.id === 99)!.frame)).toBe(false)
  })
  test('at the end of its row: the slot under it', () => {
    const s0 = board(4)
    const o0 = card(s0, 2) // the right column
    const s = placeBeside(s0, 99, 2)
    const c = card(s, 99)
    const o = card(s, 2)
    expect(o).toMatchObject({ x: o0.x, y: o0.y }) // the card it came from stays where it is
    expect(c.x).toBe(o.x)
    expect(c.y).toBeGreaterThan(o.y)
    expect(c.y).toBeLessThanOrEqual(o.y + CARD_H + ROW_GAP + 40)
    expect(apart(s)).toBe(true)
  })
  test('the last card of a section with room after it: right of it, nothing else moves', () => {
    const s0 = board(3) // [1 2] [3 .]
    const before = new Map(s0.cards.map((c) => [c.id, { x: c.x, y: c.y }]))
    const s = placeBeside(s0, 99, 3)
    expect(card(s, 99)).toMatchObject({ x: card(s, 3).x + CARD_W + GAP, y: card(s, 3).y })
    for (const id of [1, 2, 3]) expect(card(s, id)).toMatchObject(before.get(id)!)
  })
  test('in a section laid out by hand: right of it when free, else below it', () => {
    // dropping card 99 into the section makes it laid out by hand (free)
    const s0 = board(2)
    const o = card(s0, 1)
    const free = placeCard(s0, 99, { x: o.x + 2000, y: o.y + 2000 }) // somewhere off on its own
    const handLaid = placeCard(free, 2, { x: o.x + (CARD_W * 3) / 2 + GAP, y: o.y + CARD_H / 2 }) // right of 1
    expect(handLaid.frames.find((x) => x.id === o.frame)?.free).toBe(true)
    const s = placeBeside(handLaid, 99, 1)
    const c = card(s, 99)
    expect(c.frame).toBe(o.frame)
    // right of 1 is taken by 2: below 1
    expect(c.x).toBe(card(s, 1).x)
    expect(c.y).toBe(card(s, 1).y + CARD_H + ROW_GAP)
    expect(apart(s)).toBe(true)
  })
  test('beside a loose card: loose too, right of it', () => {
    const s0 = board(2)
    const loose = placeCard(s0, 1, { x: 5000, y: 5000 })
    expect(card(loose, 1).frame).toBeNull()
    const s = placeBeside(loose, 99, 1)
    expect(card(s, 99)).toMatchObject({
      frame: null,
      x: card(s, 1).x + CARD_W + GAP,
      y: card(s, 1).y
    })
  })
  test('a second tab from the same page goes beside too, never on the first', () => {
    const s1 = placeBeside(
      syncTabs(board(3), [tab(1), tab(2), tab(3), tab(99), tab(98)]).state,
      99,
      1
    )
    const s = placeBeside(s1, 98, 1)
    const o = card(s, 1)
    const c = card(s, 98)
    expect(c.frame).toBe(o.frame)
    expect(Math.abs(c.x - o.x) + Math.abs(c.y - o.y)).toBeLessThanOrEqual(
      CARD_W + GAP + CARD_H + ROW_GAP + 1
    )
    expect(apart(s)).toBe(true)
  })
  test('private cards, a missing opener, or itself: left as it is', () => {
    const s0 = syncTabs(board(2), [tab(1), tab(2), tab(99), tab(50, true)]).state
    expect(placeBeside(s0, 50, 1)).toBe(s0)
    expect(placeBeside(s0, 99, 50)).toBe(s0)
    expect(placeBeside(s0, 99, 12345)).toBe(s0)
    expect(placeBeside(s0, 99, 99)).toBe(s0)
  })
})
