import { describe, expect, test } from 'bun:test'
import {
  addFrame,
  addNote,
  assignByCentroid,
  boundsOf,
  CARD_H,
  CARD_W,
  cardBox,
  clusterable,
  deleteFrame,
  dropCards,
  fitFrames,
  fitVideoCards,
  linkedOrder,
  videoCardSize,
  shapedCardSize,
  CARD_UNDER,
  emptyState,
  boardIsEmpty,
  linkedSections,
  ROW_GAP,
  regridFrame,
  unsizeFrame,
  fitFrames,
  fitView,
  forDisk,
  frameAt,
  freeSpot,
  groupInto,
  hostClusters,
  intersects,
  moveFrame,
  moveToFrame,
  nearestCard,
  OTHER_ID,
  packShelves,
  PRIVATE_ID,
  reconcileSaved,
  renameFrame,
  resetCardSize,
  resizeCard,
  syncTabs,
  tidy,
  type Box,
  type CanvasFrame,
  makeRoom,
  cardRoom,
  type CanvasState,
  type TabLite
} from './canvas'
import type { CanvasMark } from './canvasMarks'

const tab = (id: number, host = `site${id}.com`, priv = false): TabLite => ({
  id,
  url: `https://${host}/p${id}`,
  private: priv
})
const tabs = (n: number, from = 1): TabLite[] => Array.from({ length: n }, (_, i) => tab(from + i))
const range = (a: number, b: number): number[] => Array.from({ length: b - a + 1 }, (_, i) => a + i)

/** No two frames, notes or loose cards overlap, and every card of a frame sits inside it, none on another. */
function expectClean(s: CanvasState): void {
  const boxes: Box[] = [...s.frames, ...s.notes]
  for (let i = 0; i < boxes.length; i++) {
    for (let j = i + 1; j < boxes.length; j++) expect(intersects(boxes[i], boxes[j])).toBe(false)
  }
  for (const c of s.cards) {
    const f = s.frames.find((x) => x.id === c.frame)
    if (c.frame !== null) {
      expect(f).toBeDefined()
      const b = cardBox(c)
      expect(
        b.x >= f!.x && b.y >= f!.y && b.x + b.w <= f!.x + f!.w && b.y + b.h <= f!.y + f!.h
      ).toBe(true)
    }
  }
  for (let i = 0; i < s.cards.length; i++) {
    for (let j = i + 1; j < s.cards.length; j++) {
      expect(intersects(cardBox(s.cards[i]), cardBox(s.cards[j]))).toBe(false)
    }
  }
}

describe('packShelves / freeSpot', () => {
  test('packs without overlap and steps round obstacles', () => {
    const items = Array.from({ length: 12 }, (_, i) => ({ id: `a${i}`, w: 300 + i * 10, h: 200 }))
    const wall: Box = { x: 0, y: 0, w: 500, h: 400 }
    const spots = packShelves(items, [wall], { x: 0, y: 0 }, 1400)
    const boxes = items.map((it) => ({ ...spots.get(it.id)!, w: it.w, h: it.h }))
    for (const b of boxes) expect(intersects(b, wall)).toBe(false)
    for (let i = 0; i < boxes.length; i++) {
      for (let j = i + 1; j < boxes.length; j++) expect(intersects(boxes[i], boxes[j])).toBe(false)
    }
  })
  test('freeSpot returns the point itself when free and a clear spot otherwise', () => {
    expect(freeSpot({ w: 100, h: 100 }, [], { x: 5, y: 6 })).toEqual({ x: 5, y: 6 })
    const o: Box = { x: 0, y: 0, w: 400, h: 400 }
    const p = freeSpot({ w: 100, h: 100 }, [o], { x: 100, y: 100 })
    expect(intersects({ ...p, w: 100, h: 100 }, o)).toBe(false)
    expect(freeSpot({ w: 100, h: 100 }, [o], { x: 100, y: 100 })).toEqual(p)
  })
})

describe('clustering input', () => {
  test('private and Tor tabs and non-web pages are never clusterable', () => {
    const list = [tab(1), tab(2, 'x.com', true), { id: 3, url: 'panes://settings', private: false }]
    expect(clusterable(list).map((t) => t.id)).toEqual([1])
  })
  test('tidy never puts a private tab in a topic frame, even if a group names it', () => {
    const list = [tab(1), tab(2), tab(3), tab(4, 'secret.com', true)]
    const s = tidy(emptyState('b'), list, [{ name: 'Mixed', ids: [1, 2, 3, 4] }])
    const topic = s.frames.find((f) => f.kind === 'topic')!
    expect(s.cards.filter((c) => c.frame === topic.id).map((c) => c.id)).toEqual([1, 2, 3])
    const p = s.cards.find((c) => c.id === 4)!
    expect(p.frame).toBe(PRIVATE_ID)
    expect(p.url).toBe('')
  })
  test('host clusters group two or more tabs of a site and skip private ones', () => {
    const list = [tab(1, 'a.com'), tab(2, 'a.com'), tab(3, 'b.com'), tab(4, 'a.com', true)]
    const g = hostClusters(list)
    expect(g).toEqual([{ name: 'A', ids: [1, 2] }])
  })
})

describe('tidy', () => {
  const list = tabs(30)
  const groups = [
    { name: 'One', ids: range(1, 10) },
    { name: 'Two', ids: range(11, 18) },
    { name: 'Three', ids: range(19, 24) }
  ]
  test('lays out frames and cards without overlap, rest in Other', () => {
    const s = tidy(emptyState('b'), list, groups)
    expect(s.frames.map((f) => f.name)).toEqual(['One', 'Two', 'Three', 'Other'])
    expect(s.cards.length).toBe(30)
    expect(s.cards.filter((c) => c.frame === OTHER_ID).length).toBe(6)
    expectClean(s)
  })
  test('is deterministic', () => {
    expect(tidy(emptyState('b'), list, groups)).toEqual(tidy(emptyState('b'), list, groups))
  })
  test('unchanged clusters keep their exact positions on another tidy', () => {
    const a = tidy(emptyState('b'), list, groups)
    const b = tidy(a, list, groups)
    expect(b.frames).toEqual(a.frames)
    expect(b.cards).toEqual(a.cards)
  })
  test('a frame whose cards changed keeps its id and name; others stay put', () => {
    const a = tidy(emptyState('b'), list, groups)
    const g2 = [{ name: 'Renamed by AI', ids: range(1, 8) }, groups[1], groups[2]]
    const b = tidy(a, list, g2)
    expect(b.frames.find((f) => f.id === a.frames[0].id)?.name).toBe('One')
    expect(b.frames.find((f) => f.id === a.frames[1].id)).toEqual(a.frames[1])
    expectClean(b)
  })
  test('a frame the person moved stays at its corner when its cards change', () => {
    let a = tidy(emptyState('b'), list, groups)
    a = moveFrame(a, a.frames[0].id, 5000, 5000)
    const moved = a.frames[0]
    const b = tidy(a, list, [{ name: 'One', ids: range(1, 9) }, groups[1], groups[2]])
    const f = b.frames.find((x) => x.id === moved.id)!
    expect([f.x, f.y]).toEqual([moved.x, moved.y])
    expectClean(b)
  })
  test('hand-placed cards stay in their frame; rearrange forgets them', () => {
    let a = tidy(emptyState('b'), list, groups)
    a = dropCards(a, [25], 0, 0, { x: a.frames[0].x + 40, y: a.frames[0].y + 60 })
    expect(a.cards.find((c) => c.id === 25)?.frame).toBe(a.frames[0].id)
    const b = tidy(a, list, groups)
    expect(b.cards.find((c) => c.id === 25)?.frame).toBe(a.frames[0].id)
    const c = tidy(b, list, groups, true)
    expect(c.cards.find((x) => x.id === 25)?.frame).toBe(OTHER_ID)
    expectClean(b)
    expectClean(c)
  })
  test('notes stay and frames keep clear of them', () => {
    const a = addNote(emptyState('b'), { x: 100, y: 100 }).state
    const s = tidy(a, list, groups, true)
    expect(s.notes.length).toBe(1)
    expectClean(s)
  })
  test('user-created sections and their cards survive tidy and rearrange', () => {
    const a = tidy(emptyState('b'), list, groups)
    const g = groupInto(a, 'My Research', [1, 11, 25])!
    expect(g).not.toBeNull()
    const b = tidy(g.state, list, groups)
    expect(b.frames.some((f) => f.id === g.frameId && f.name === 'My Research')).toBe(true)
    expect(b.cards.filter((c) => c.frame === g.frameId).map((c) => c.id)).toEqual([1, 11, 25])
    const c = tidy(b, list, groups, true)
    expect(c.frames.some((f) => f.id === g.frameId && f.name === 'My Research')).toBe(true)
    expect(c.cards.filter((x) => x.frame === g.frameId).map((x) => x.id)).toEqual([1, 11, 25])
    expectClean(b)
    expectClean(c)
  })
  test('resized cards preserve custom dimensions across tidy without overlap', () => {
    const a = tidy(emptyState('b'), tabs(4), [{ name: 'Videos', ids: [1, 2, 3] }])
    const r = resizeCard(a, 1, { x: a.cards[0].x, y: a.cards[0].y, w: 420, h: 240 })
    const b = tidy(r, tabs(4), [{ name: 'Videos', ids: [1, 2, 3, 4] }])
    const c1 = b.cards.find((c) => c.id === 1)!
    expect([c1.w, c1.h]).toEqual([420, 240])
    expectClean(b)
  })
  test('150 tabs in 12 clusters pack without overlap', () => {
    const many = tabs(150)
    const gs = Array.from({ length: 12 }, (_, i) => ({
      name: `G${i}`,
      ids: range(i * 11 + 1, i * 11 + 11)
    }))
    expectClean(tidy(emptyState('b'), many, gs))
  })
})

describe('syncTabs / moveToFrame', () => {
  test('new tabs land in Other, closed ones vanish, empty Other is dropped', () => {
    const a = tidy(emptyState('b'), tabs(4), [{ name: 'T', ids: [1, 2, 3] }])
    const { state, added } = syncTabs(a, [...tabs(4), tab(9)])
    expect(added).toEqual([9])
    expect(state.cards.find((c) => c.id === 9)?.frame).toBe(OTHER_ID)
    expectClean(state)
    const moved = moveToFrame(state, 9, a.frames[0].id)
    expect(moved.cards.find((c) => c.id === 9)?.frame).toBe(a.frames[0].id)
    expectClean(moved)
    const closed = syncTabs(moved, tabs(3)).state
    expect(closed.cards.some((c) => c.id === 4 || c.id === 9)).toBe(false)
  })
  test('a private tab goes to the Private frame and cannot be moved to a topic frame', () => {
    const a = tidy(emptyState('b'), tabs(3), [{ name: 'T', ids: [1, 2, 3] }])
    const { state } = syncTabs(a, [...tabs(3), tab(7, 'p.com', true)])
    expect(state.cards.find((c) => c.id === 7)?.frame).toBe(PRIVATE_ID)
    expect(moveToFrame(state, 7, a.frames[0].id)).toBe(state)
    expect(moveToFrame(state, 1, PRIVATE_ID)).toBe(state)
    const dropped = dropCards(state, [1], 0, 0, {
      x: state.frames.find((f) => f.id === PRIVATE_ID)!.x + 50,
      y: state.frames.find((f) => f.id === PRIVATE_ID)!.y + 80
    })
    expect(dropped.cards.find((c) => c.id === 1)?.frame).toBe(a.frames[0].id)
  })
  test('many new tabs grow Other and never overlap', () => {
    let s = tidy(emptyState('b'), tabs(8), [{ name: 'T', ids: range(1, 5) }])
    s = syncTabs(s, tabs(40)).state
    expectClean(s)
    // taking cards one by one widens the frame rather than stacking one tall column
    const other = s.frames.find((f) => f.id === OTHER_ID)!
    expect(other.w).toBeGreaterThan(other.h / 3)
  })
})

describe('editing', () => {
  const base = tidy(emptyState('b'), tabs(12), [
    { name: 'A', ids: range(1, 5) },
    { name: 'B', ids: range(6, 10) }
  ])
  test('dropping on empty board leaves a card loose and clear of everything', () => {
    const b = boundsOf(base.frames)!
    const s = dropCards(base, [1], 0, 0, { x: b.x + b.w + 900, y: b.y })
    const c = s.cards.find((x) => x.id === 1)!
    expect(c.frame).toBe(null)
    expect(c.manual).toBe(true)
    expectClean(s)
  })
  test('dropping on a section puts the cards where they were dropped, as they were, and it holds them', () => {
    const f = base.frames[1]
    const c1 = base.cards.find((x) => x.id === 1)!
    const c2 = base.cards.find((x) => x.id === 2)!
    // the pointer carried card 1 to a spot inside the section
    const dx = f.x + 60 - c1.x
    const dy = f.y + 90 - c1.y
    const s = fitFrames(dropCards(base, [1, 2, 3], dx, dy, { x: f.x + 70, y: f.y + 100 }))
    const d1 = s.cards.find((x) => x.id === 1)!
    const d2 = s.cards.find((x) => x.id === 2)!
    expect([d1.x, d1.y]).toEqual([f.x + 60, f.y + 90])
    // the same arrangement as before the drop, nothing put back on a grid
    expect([d2.x - d1.x, d2.y - d1.y]).toEqual([c2.x - c1.x, c2.y - c1.y])
    expect(s.cards.filter((c) => c.frame === f.id).length).toBe(8)
    const g = s.frames.find((x) => x.id === f.id)!
    expect(g.free).toBe(true)
    // it grew to hold them
    for (const c of s.cards.filter((x) => x.frame === f.id)) {
      expect(c.x).toBeGreaterThanOrEqual(g.x)
      expect(c.y + (c.h ?? 0)).toBeLessThanOrEqual(g.y + g.h)
    }
  })
  test('a drop near a section edge is kept inside it, below its name', () => {
    const f = base.frames[1]
    const c1 = base.cards.find((x) => x.id === 1)!
    const s = dropCards(base, [1], f.x - 50 - c1.x, f.y - 50 - c1.y, { x: f.x + 5, y: f.y + 5 })
    const d = s.cards.find((x) => x.id === 1)!
    expect(d.x).toBeGreaterThanOrEqual(f.x)
    expect(d.y).toBeGreaterThan(f.y)
  })
  test('a section laid out by hand is not put back on a grid, until it is fitted again', () => {
    const f = base.frames[1]
    const c1 = base.cards.find((x) => x.id === 1)!
    const s = dropCards(base, [1], f.x + 333 - c1.x, f.y + 77 - c1.y, { x: f.x + 340, y: f.y + 80 })
    expect(regridFrame(s, f.id)).toBe(s)
    const back = unsizeFrame(s, f.id)
    const g = back.frames.find((x) => x.id === f.id)!
    expect(g.free).toBeUndefined()
    expectClean(back)
  })
  test('a card nudged within its section stays where it was put', () => {
    const f = base.frames[0]
    const c = base.cards.find((x) => x.id === 2)!
    const s = dropCards(base, [2], 3, 2, { x: f.x + 100, y: f.y + 100 })
    const d = s.cards.find((x) => x.id === 2)!
    expect([d.x, d.y]).toEqual([c.x + 3, c.y + 2])
  })
  test('moving a frame moves its cards and never lands on another frame', () => {
    const a = base.frames[0]
    const b = base.frames[1]
    const s = moveFrame(base, a.id, b.x - a.x, b.y - a.y)
    expectClean(s)
    expect(s.frames.find((f) => f.id === a.id)?.pinned).toBe(true)
  })
  test('rename trims, caps and pins; empty is refused', () => {
    const id = base.frames[0].id
    const s = renameFrame(base, id, '  Trip   to Tokyo  ')
    expect(s.frames[0].name).toBe('Trip to Tokyo')
    expect(s.frames[0].pinned).toBe(true)
    expect(renameFrame(base, id, '   ')).toBe(base)
    expect(renameFrame(base, id, 'x'.repeat(100)).frames[0].name.length).toBe(40)
  })
  test('a drawn frame takes loose cards inside it and keeps off others', () => {
    let s = dropCards(base, [1], 0, 0, { x: 4000, y: 4000 })
    const c = s.cards.find((x) => x.id === 1)!
    const r = addFrame(s, { x: c.x - 30, y: c.y - 60, w: 400, h: 300 }, 'Mine')
    s = r.state
    expect(s.cards.find((x) => x.id === 1)?.frame).toBe(r.id)
    expectClean(s)
    const on = addFrame(s, { ...base.frames[0], w: 300, h: 300 }).state
    expectClean(on)
  })
  test('a frame drawn by hand keeps the size it was drawn at', () => {
    const drawn = addFrame(base, { x: 9000, y: 9000, w: 700, h: 500 }, 'Frame', true)
    const f = fitFrames(drawn.state).frames.find((x) => x.id === drawn.id)!
    expect([f.w, f.h]).toEqual([700, 500])
    // one made around cards (not drawn) still hugs them
    const made = addFrame(base, { x: 9000, y: 9000, w: 700, h: 500 })
    const g = fitFrames(made.state).frames.find((x) => x.id === made.id)!
    expect(g.w < 700 || g.h < 500).toBe(true)
  })
  test('deleting a frame frees its cards for the next tidy', () => {
    const s = deleteFrame(base, base.frames[0].id)
    expect(s.cards.find((c) => c.id === 1)?.frame).toBe(null)
    expect(s.cards.find((c) => c.id === 1)?.manual).toBe(false)
  })
  test('frameAt picks the frame under a point', () => {
    const f = base.frames[1]
    expect(frameAt(base, f.x + 5, f.y + 5)?.id).toBe(f.id)
    expect(frameAt(base, -9999, -9999)).toBe(null)
  })
})

describe('assignByCentroid', () => {
  const v = (...n: number[]): number[] => n
  test('picks the nearest centroid above the threshold, else null', () => {
    const frames = [
      { id: 'a', vectors: [v(1, 0, 0), v(0.9, 0.1, 0)] },
      { id: 'b', vectors: [v(0, 1, 0)] }
    ]
    expect(assignByCentroid(v(0.95, 0.05, 0), frames, 0.5)).toBe('a')
    expect(assignByCentroid(v(0.1, 0.9, 0), frames, 0.5)).toBe('b')
    expect(assignByCentroid(v(0, 0, 1), frames, 0.5)).toBe(null)
    expect(assignByCentroid(v(1, 0, 0), [], 0.5)).toBe(null)
  })
})

describe('navigation and view', () => {
  const boxes = [
    { id: 1, x: 0, y: 0, w: CARD_W, h: CARD_H },
    { id: 2, x: 300, y: 0, w: CARD_W, h: CARD_H },
    { id: 3, x: 0, y: 300, w: CARD_W, h: CARD_H }
  ]
  test('arrows pick the card in that direction', () => {
    expect(nearestCard(boxes, 1, 'right')).toBe(2)
    expect(nearestCard(boxes, 1, 'down')).toBe(3)
    expect(nearestCard(boxes, 1, 'left')).toBe(null)
    expect(nearestCard(boxes, 3, 'up')).toBe(1)
  })
  test('fitView centres the box and caps the zoom', () => {
    const v = fitView({ x: 0, y: 0, w: 400, h: 200 }, 1000, 800, 50, 1)
    expect(v.k).toBe(1)
    expect(v.x + 200 * v.k).toBeCloseTo(500)
    expect(fitView({ x: 0, y: 0, w: 4000, h: 200 }, 1000, 800, 0).k).toBeCloseTo(0.25)
  })
})

describe('saving', () => {
  test('forDisk drops every private card and the Private frame', () => {
    const s = tidy(
      emptyState('b'),
      [tab(1), tab(2), tab(3, 'p.com', true)],
      [{ name: 'T', ids: [1, 2] }]
    )
    const d = forDisk(s)
    expect(d.cards.some((c) => c.private)).toBe(false)
    expect(d.frames.some((f) => f.kind === 'private')).toBe(false)
    expect(JSON.stringify(d)).not.toContain('p.com')
  })
  test("forDisk never writes an open private tab's address as a preview or view preference", () => {
    const s = tidy(emptyState('b'), [tab(1), tab(3, 'p.com', true)], [{ name: 'T', ids: [1] }])
    const secret = s.cards.find((c) => c.private)!.url
    const open = s.cards.find((c) => !c.private)!.url
    const d = forDisk({
      ...s,
      previews: { [secret]: 'live', [open]: 'live' },
      views: { [secret]: 'reader' }
    })
    expect(d.previews).toEqual({ [open]: 'live' })
    expect(d.views).toEqual({})
    expect(JSON.stringify(d)).not.toContain('p.com')
  })
  test('same run matches by id, a later run by address', () => {
    const s = tidy(emptyState('b1'), tabs(4), [{ name: 'T', ids: [1, 2, 3, 4] }])
    const same = reconcileSaved(s, tabs(4), 'b1')
    expect(same.cards.map((c) => c.id)).toEqual([1, 2, 3, 4])
    // after a restart the tabs have new ids but the same addresses
    const later = reconcileSaved(
      s,
      [10, 11, 12, 13].map((id, i) => ({ id, url: tab(i + 1).url, private: false })),
      'b2'
    )
    expect(later.cards.map((c) => c.id)).toEqual([10, 11, 12, 13])
    expect(later.cards.map((c) => [c.x, c.y])).toEqual(s.cards.map((c) => [c.x, c.y]))
    expect(later.boot).toBe('b2')
  })
  test('a card is about one tab: duplicates of an address are claimed once each', () => {
    const dup = [tab(1, 'same.com'), tab(2, 'same.com')].map((t) => ({
      ...t,
      url: 'https://same.com/'
    }))
    const s = tidy(emptyState('b1'), dup, [{ name: 'T', ids: [1, 2] }])
    const later = reconcileSaved(
      s,
      [
        { ...dup[0], id: 8 },
        { ...dup[1], id: 9 }
      ],
      'b2'
    )
    expect(new Set(later.cards.map((c) => c.id)).size).toBe(2)
    expect(CARD_H).toBeGreaterThan(0)
  })
  test('resizeCard and resetCardSize update card dimensions and expand enclosing section', () => {
    const s0 = tidy(emptyState('b1'), tabs(2), [{ name: 'Videos', ids: [1, 2] }])
    const f0 = s0.frames[0]
    const s1 = resizeCard(s0, 1, { x: s0.cards[0].x, y: s0.cards[0].y, w: 480, h: 270 })
    expect(cardBox(s1.cards[0])).toEqual({
      x: s0.cards[0].x,
      y: s0.cards[0].y,
      w: 480,
      h: 270
    })
    expect(s1.frames[0].w).toBeGreaterThanOrEqual(f0.w)
    const s2 = resetCardSize(s1, 1)
    expect(cardBox(s2.cards[0]).w).toBe(CARD_W)
    expect(cardBox(s2.cards[0]).h).toBe(CARD_H)
  })
  test('fitVideoCards fits videos to their shape, never a card sized by hand, and is stable', () => {
    const s0 = tidy(emptyState('b1'), tabs(3), [{ name: 'Videos', ids: [1, 2, 3] }])
    const aspect = ({ id }: { id: number }): number | null =>
      id === 1 ? 16 / 9 : id === 2 ? 9 / 16 : null
    const s1 = fitVideoCards(s0, aspect)
    expect(cardBox(s1.cards.find((c) => c.id === 1)!)).toMatchObject(shapedCardSize(16 / 9))
    expect(cardBox(s1.cards.find((c) => c.id === 2)!)).toMatchObject(shapedCardSize(9 / 16))
    expect(s1.cards.find((c) => c.id === 3)!.w).toBeUndefined()
    expect(fitVideoCards(s1, aspect)).toBe(s1)
    // sized by hand: kept, even when the video's shape changes
    const c1 = s1.cards.find((c) => c.id === 1)!
    const s2 = resizeCard(s1, 1, { x: c1.x, y: c1.y, w: 400, h: 260 })
    expect(fitVideoCards(s2, (c) => (c.id === 1 ? 4 / 3 : aspect(c)))).toBe(s2)
    // reset: fitted again
    const s3 = fitVideoCards(resetCardSize(s2, 1), aspect)
    expect(cardBox(s3.cards.find((c) => c.id === 1)!)).toMatchObject(shapedCardSize(16 / 9))
    // a size set by hand outlives Arrange
    const s4 = tidy(s2, tabs(3), [{ name: 'Videos', ids: [1, 2, 3] }])
    expect(s4.cards.find((c) => c.id === 1)!.fit).toBe(false)
  })
})

describe('linkedOrder (Arrange keeps arrows short)', () => {
  test('a card is followed by the cards it is linked to; the rest keep their order', () => {
    expect(linkedOrder([1, 2, 3, 4, 5], [[1, 4]])).toEqual([1, 4, 2, 3, 5])
    expect(
      linkedOrder(
        [1, 2, 3, 4, 5],
        [
          [5, 2],
          [2, 4]
        ]
      )
    ).toEqual([1, 2, 4, 5, 3])
    expect(linkedOrder([1, 2, 3], [])).toEqual([1, 2, 3])
    expect(linkedOrder([1, 2], [[1, 9]])).toEqual([1, 2])
  })
  test('Arrange seats two linked cards side by side', () => {
    const base = tidy(emptyState('b'), tabs(6), [{ name: 'G', ids: [1, 2, 3, 4, 5, 6] }])
    const linked = {
      ...base,
      connectors: [
        {
          id: 'k1',
          from: { kind: 'card' as const, id: 1 },
          to: { kind: 'card' as const, id: 6 },
          shape: 'curved' as const,
          heads: 'end' as const,
          label: ''
        }
      ]
    }
    const s = tidy(linked, tabs(6), [{ name: 'G', ids: [1, 2, 3, 4, 5, 6] }], true)
    const a = s.cards.find((c) => c.id === 1)!
    const b = s.cards.find((c) => c.id === 6)!
    expect(Math.abs(a.y - b.y) < 1 && b.x > a.x).toBe(true)
  })
})

describe('boardIsEmpty', () => {
  test('a new board is empty', () => expect(boardIsEmpty(emptyState('b'))).toBe(true))
  test('a text label alone is not empty (the hint overlapped it)', () => {
    const s = {
      ...emptyState('b'),
      marks: [{ id: 'm1', kind: 'text', x: 0, y: 0, w: 40, h: 26, text: 'Hi' }]
    }
    expect(boardIsEmpty(s as never)).toBe(false)
  })
  test('notes or sections count', () => {
    expect(boardIsEmpty({ ...emptyState('b'), notes: [{}] } as never)).toBe(false)
    expect(boardIsEmpty({ ...emptyState('b'), frames: [{}] } as never)).toBe(false)
  })
})

describe('regridFrame row heights', () => {
  test('a row of short page cards is as tall as they are, not the default card height', () => {
    const base = emptyState('b')
    const s = {
      ...base,
      frames: [{ id: 'f1', name: 'Other', x: 0, y: 0, w: 1200, h: 900 }],
      cards: [1, 2, 3, 4, 5, 6].map((id) => ({ id, x: id * 10, y: 0, w: 320, h: 170, frame: 'f1' }))
    } as never
    const out = regridFrame(s, 'f1')
    const ys = [...new Set(out.cards.map((c) => c.y))].sort((a, b) => a - b)
    expect(ys.length).toBeGreaterThan(1)
    expect(ys[1] - ys[0]).toBe(170 + ROW_GAP)
  })
})

describe('linkedSections', () => {
  test('a section linked to the first comes right after it, ahead of bigger unlinked ones', () => {
    expect(linkedSections(['a', 'b', 'c', 'd'], [['a', 'd']])).toEqual(['a', 'd', 'b', 'c'])
  })
  test('the most linked goes next; ties and unlinked keep their order', () => {
    const links: Array<[string, string]> = [
      ['a', 'c'],
      ['a', 'd'],
      ['a', 'd'],
      ['d', 'b']
    ]
    expect(linkedSections(['a', 'b', 'c', 'd'], links)).toEqual(['a', 'd', 'b', 'c'])
  })
  test('no links: unchanged', () => {
    expect(linkedSections(['a', 'b', 'c'], [])).toEqual(['a', 'b', 'c'])
  })
})

describe('tidy with arrows between sections', () => {
  test('a section joined by an arrow is laid out right after the one it is joined to', () => {
    const sites = ['a.com', 'b.com', 'c.com', 'd.com']
    const per = [6, 5, 4, 3]
    const list: ReturnType<typeof tab>[] = []
    const groups: Array<{ name: string; ids: number[] }> = []
    let id = 1
    sites.forEach((site, i) => {
      const ids: number[] = []
      for (let n = 0; n < per[i]; n++) {
        list.push(tab(id, site))
        ids.push(id++)
      }
      groups.push({ name: site, ids })
    })
    const first = groups[0].ids[0]
    const last = groups[3].ids[0]
    const prev = {
      ...emptyState('b'),
      connectors: [
        {
          id: 'k1',
          from: { kind: 'card', id: first },
          to: { kind: 'card', id: last },
          shape: 'curved',
          heads: 'end',
          label: ''
        }
      ]
    } as never
    const s = tidy(prev, list, groups, true)
    const frameOf = (cardId: number): { x: number; y: number } => {
      const c = s.cards.find((x) => x.id === cardId)!
      const f = s.frames.find((x) => x.id === c.frame)!
      return { x: f.x, y: f.y }
    }
    const order = [groups[0], groups[1], groups[2], groups[3]]
      .map((g) => ({ name: g.name, ...frameOf(g.ids[0]) }))
      .sort((p, q) => p.y - q.y || p.x - q.x)
      .map((p) => p.name)
    expect(order.indexOf('d.com')).toBe(order.indexOf('a.com') + 1)
  })
})

describe('videoCardSize keeps the shape', () => {
  test('landscape and portrait at their usual sizes', () => {
    expect(videoCardSize(16 / 9)).toEqual({ w: 384, h: 216 })
    expect(videoCardSize(3 / 4)).toEqual({ w: 255, h: 340 })
  })
  test('a tall image grows taller instead of being squared off', () => {
    const s = videoCardSize(0.5)
    expect(s.w / s.h).toBeCloseTo(0.5, 2)
    expect(s.w).toBeGreaterThanOrEqual(160)
  })
  test('a wide panorama grows wider instead of being made taller', () => {
    const s = videoCardSize(4)
    expect(s.w / s.h).toBeCloseTo(4, 1)
  })
  test('no shape: the default card', () => expect(videoCardSize(0).w).toBeGreaterThan(0))
  test('a fitted card adds the title row under its picture, so the picture keeps the shape', () => {
    for (const ar of [16 / 9, 3 / 4, 0.5, 4]) {
      const pic = videoCardSize(ar)
      expect(shapedCardSize(ar)).toEqual({ w: pic.w, h: pic.h + CARD_UNDER })
    }
  })
})

describe('makeRoom', () => {
  const frame = (id: string, x: number, y: number, w = 600, h = 400): CanvasFrame => ({
    id,
    name: id,
    kind: 'user',
    x,
    y,
    w,
    h,
    pinned: true
  })
  const board = (frames: CanvasFrame[], extra: Partial<CanvasState> = {}): CanvasState => ({
    ...emptyState('t'),
    frames,
    ...extra
  })
  const titledBox = (f: CanvasFrame): Box => ({ x: f.x, y: f.y - 36, w: f.w, h: f.h + 36 })
  const clear = (s: CanvasState): void => {
    const boxes = [
      ...s.frames.map(titledBox),
      ...s.notes.filter((n) => !n.frame),
      ...s.cards.filter((c) => !c.frame).map(cardBox)
    ]
    for (let i = 0; i < boxes.length; i++)
      for (let j = i + 1; j < boxes.length; j++) expect(intersects(boxes[i], boxes[j])).toBe(false)
  }

  test('the section that grew stays put; a neighbour it covers moves right, the short way out', () => {
    const s = makeRoom(board([frame('a', 0, 0, 900), frame('b', 700, 0)]), 'a')
    expect(s.frames.find((f) => f.id === 'a')).toMatchObject({ x: 0, y: 0 })
    const b = s.frames.find((f) => f.id === 'b')!
    expect(b.y).toBe(0)
    expect(b.x).toBeGreaterThanOrEqual(900)
    clear(s)
  })
  test('a neighbour below goes down, clear of the section and of its name', () => {
    const s = makeRoom(board([frame('a', 0, 0, 600, 500), frame('b', 0, 450)]), 'a')
    const b = s.frames.find((f) => f.id === 'b')!
    expect(b.x).toBe(0)
    expect(b.y - 36).toBeGreaterThanOrEqual(500)
    clear(s)
  })
  test('pushes cascade: what is pushed moves what it lands on', () => {
    const s = makeRoom(board([frame('a', 0, 0, 900), frame('b', 700, 0), frame('c', 1400, 0)]), 'a')
    expect(s.frames.find((f) => f.id === 'a')).toMatchObject({ x: 0, y: 0 })
    clear(s)
  })
  test('loose notes and cards under a grown section are moved out, and its own contents ride with nothing', () => {
    const note = { id: 'n1', text: '', color: 0, x: 300, y: 300, w: 200, h: 200, frame: null }
    const card = {
      id: 7,
      url: 'https://a.com',
      x: 100,
      y: 350,
      frame: null,
      manual: true,
      private: false
    }
    const inside = { id: 'n2', text: '', color: 0, x: 40, y: 80, w: 200, h: 200, frame: 'a' }
    const s = makeRoom(
      board([frame('a', 0, 0, 600, 500)], { notes: [note, inside], cards: [card] }),
      'a'
    )
    expect(s.notes.find((n) => n.id === 'n2')).toMatchObject({ x: 40, y: 80 })
    clear(s)
  })
  test('a section with a drawing inside it is not moved on account of its own drawing', () => {
    const mark = {
      id: 'm1',
      kind: 'rect',
      x: 50,
      y: 80,
      w: 100,
      h: 100,
      frame: 'a'
    } as unknown as CanvasMark
    const s0 = board([frame('a', 0, 0)], { marks: [mark] })
    const s = moveFrame(s0, 'a', 10, 0)
    expect(s.frames[0]).toMatchObject({ x: 10, y: 0 })
  })
  test('something just above, touching its name, steps up a little instead of being sent far off', () => {
    const s = makeRoom(board([frame('a', 0, 400, 900), frame('b', 0, 0, 600, 380)]), 'a')
    const b = s.frames.find((f) => f.id === 'b')!
    expect(b.x).toBe(0)
    expect(b.y).toBeLessThan(0)
    expect(b.y).toBeGreaterThan(-100)
    clear(s)
  })
  test('a crowded board ends with nothing overlapping', () => {
    const frames = [frame('a', 0, 0, 1200, 900)]
    for (let i = 0; i < 12; i++)
      frames.push(frame(`b${i}`, (i % 4) * 500, Math.floor(i / 4) * 450, 450, 380))
    const s = makeRoom(board(frames), 'a')
    expect(s.frames.find((f) => f.id === 'a')).toMatchObject({ x: 0, y: 0 })
    clear(s)
  })
  test('nothing to move: the same board back', () => {
    const s0 = board([frame('a', 0, 0), frame('b', 900, 0)])
    expect(makeRoom(s0, 'a')).toEqual(s0)
  })
})

describe('cardRoom (a card that grew by itself never covers another)', () => {
  const free: CanvasFrame = {
    id: 'other',
    name: 'Other',
    kind: 'other',
    x: 0,
    y: 0,
    w: 1200,
    h: 600,
    pinned: false,
    free: true
  }
  const card = (
    id: number,
    x: number,
    y: number,
    w = 300,
    h = 200,
    frame: string | null = 'other'
  ): CanvasState['cards'][number] =>
    ({
      id,
      url: `https://e${id}.com/`,
      x,
      y,
      w,
      h,
      frame,
      manual: true
    }) as CanvasState['cards'][number]
  const board = (cards: CanvasState['cards'], frames = [free]): CanvasState => ({
    ...emptyState('t'),
    frames,
    cards
  })
  const noOverlap = (s: CanvasState): void => {
    for (let i = 0; i < s.cards.length; i++)
      for (let j = i + 1; j < s.cards.length; j++)
        expect(intersects(cardBox(s.cards[i]), cardBox(s.cards[j]))).toBe(false)
  }

  test('the one that grew stays; the card it covers moves the short way out', () => {
    // the board seen in testing: a fitted card 384 wide at 24 ran over its neighbour at 327
    const s = cardRoom(board([card(2, 24, 24, 384, 230), card(1, 327, 44, 384, 230)]), 2)
    expect(s.cards.find((c) => c.id === 2)).toMatchObject({ x: 24, y: 24 })
    noOverlap(s)
    expect(s.cards.find((c) => c.id === 1)!.x).toBeGreaterThan(24 + 384)
  })
  test('pushes on down a chain', () => {
    const s = cardRoom(board([card(1, 0, 0, 500), card(2, 400, 0), card(3, 710, 0)]), 1)
    noOverlap(s)
  })
  test('loose cards too, but only among themselves', () => {
    const s = cardRoom(
      board([card(1, 0, 0, 500, 200, null), card(2, 400, 0, 300, 200, null)], []),
      1
    )
    noOverlap(s)
  })
  test('nothing to do: the same state back', () => {
    const s0 = board([card(1, 0, 0), card(2, 400, 0)])
    expect(cardRoom(s0, 1)).toEqual(s0)
  })
  test('a gridded section is left to lay itself out', () => {
    const s0 = board([card(1, 0, 0, 500), card(2, 400, 0)], [{ ...free, free: false }])
    expect(cardRoom(s0, 1)).toBe(s0)
  })
  test('fitVideoCards makes room in a hand-laid section', () => {
    const s0 = board([card(1, 0, 0, 300, 200), card(2, 330, 0, 300, 200)])
    const s1 = fitVideoCards(
      { ...s0, cards: s0.cards.map((c) => ({ ...c, w: undefined, h: undefined, manual: false })) },
      (c) => (c.id === 1 ? 16 / 9 : null)
    )
    noOverlap(s1)
  })
})
