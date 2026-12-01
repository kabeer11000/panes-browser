import { describe, expect, test } from 'bun:test'
import { contains, cullArea, cullItems, grow, Nearest, overlaps, type Rect } from './boardCull'

const r = (x: number, y: number, w: number, h: number): Rect => ({ x, y, w, h })

describe('rects', () => {
  test('overlaps: touching edges do not count', () => {
    expect(overlaps(r(0, 0, 10, 10), r(5, 5, 10, 10))).toBe(true)
    expect(overlaps(r(0, 0, 10, 10), r(10, 0, 10, 10))).toBe(false)
    expect(overlaps(r(0, 0, 10, 10), r(0, 10, 10, 10))).toBe(false)
    expect(overlaps(r(0, 0, 10, 10), r(-5, -5, 30, 30))).toBe(true)
  })
  test('contains: edges included', () => {
    expect(contains(r(0, 0, 10, 10), r(0, 0, 10, 10))).toBe(true)
    expect(contains(r(0, 0, 10, 10), r(1, 1, 2, 2))).toBe(true)
    expect(contains(r(0, 0, 10, 10), r(5, 5, 10, 2))).toBe(false)
  })
  test('grow', () => {
    expect(grow(r(10, 10, 5, 5), 2)).toEqual(r(8, 8, 9, 9))
  })
})

describe('cullArea', () => {
  const need = r(0, 0, 100, 50)
  test('first time: the need grown by its larger side times the slack', () => {
    expect(cullArea(null, need, 0.5, false)).toEqual(r(-50, -50, 200, 150))
  })
  test('the same area while the need stays inside it', () => {
    const a = cullArea(null, need, 0.5, false)
    expect(cullArea(a, r(20, 20, 100, 50), 0.5, false)).toBe(a)
    expect(cullArea(a, r(20, 20, 100, 50), 0.5, true)).toBe(a)
  })
  test('a new area once the need leaves it (a pan, a zoom out)', () => {
    const a = cullArea(null, need, 0.5, false)
    const b = cullArea(a, r(120, 0, 100, 50), 0.5, false)
    expect(b).not.toBe(a)
    expect(contains(b, r(120, 0, 100, 50))).toBe(true)
    const out = cullArea(a, r(-100, -100, 400, 300), 0.5, false)
    expect(contains(out, r(-100, -100, 400, 300))).toBe(true)
  })
  test('zoomed in a long way: kept while moving, shrunk at rest', () => {
    const big = cullArea(null, r(0, 0, 1000, 1000), 0.5, false)
    const small = r(400, 400, 10, 10)
    expect(cullArea(big, small, 0.5, false)).toBe(big)
    const rest = cullArea(big, small, 0.5, true)
    expect(rest).not.toBe(big)
    expect(contains(rest, small)).toBe(true)
    expect(rest.w).toBeLessThan(big.w)
  })
  test('at rest, an area only a little larger than needed stays', () => {
    const a = cullArea(null, need, 0.5, false)
    expect(cullArea(a, r(5, 5, 90, 45), 0.5, true)).toBe(a)
  })
})

describe('cullItems', () => {
  interface It {
    id: string
    box: Rect | null
    sel?: boolean
  }
  const items: It[] = [
    { id: 'a', box: r(0, 0, 10, 10) },
    { id: 'b', box: r(1000, 0, 10, 10) },
    { id: 'c', box: r(2000, 0, 10, 10), sel: true },
    { id: 'd', box: null }
  ]
  const run = (
    list: It[],
    area: Rect | null,
    before: Parameters<typeof cullItems<It>>[5] = null,
    min = 0
  ): ReturnType<typeof cullItems<It>> =>
    cullItems(
      list,
      (t) => t.id,
      (t) => t.box,
      area,
      (t) => !!t.sel,
      before,
      min
    )
  test('without an area, all of them (the same list)', () => {
    expect(run(items, null).list).toBe(items)
  })
  test('fewer than min: all of them, as a small board always was', () => {
    expect(run(items, r(0, 0, 50, 50), null, 10).list).toBe(items)
  })
  test('those in the area and those kept, in their order', () => {
    const got = run(items, r(-10, -10, 50, 50))
    expect(got.list.map((t) => t.id)).toEqual(['a', 'c'])
    expect([...got.culled.ids]).toEqual(['a', 'c'])
  })
  test('an item with no box is mounted only when kept', () => {
    expect(run(items, r(-1e9, -1e9, 2e9, 2e9)).list.map((t) => t.id)).toEqual(['a', 'b', 'c'])
  })
  test('the same area: what was mounted stays though it moved away', () => {
    const area = r(-10, -10, 50, 50)
    const first = run(items, area)
    const moved = items.map((t) => (t.id === 'a' ? { ...t, box: r(5000, 0, 10, 10) } : t))
    expect(run(moved, area, first.culled).list.map((t) => t.id)).toEqual(['a', 'c'])
  })
  test('a new area lets go of what left it', () => {
    const area = r(-10, -10, 50, 50)
    const first = run(items, area)
    const moved = items.map((t) => (t.id === 'a' ? { ...t, box: r(5000, 0, 10, 10) } : t))
    const next = run(moved, r(990, -10, 50, 50), first.culled)
    expect(next.list.map((t) => t.id)).toEqual(['b', 'c'])
  })
  test('an item gone from the list is gone, whatever was mounted', () => {
    const area = r(-10, -10, 50, 50)
    const first = run(items, area)
    expect(
      run(
        items.filter((t) => t.id !== 'a'),
        area,
        first.culled
      ).list.map((t) => t.id)
    ).toEqual(['c'])
  })
})

describe('Nearest', () => {
  test('keeps the n nearest, nearest first', () => {
    const n = new Nearest<string>(3)
    for (const [id, d] of [
      ['e', 50],
      ['a', 10],
      ['d', 40],
      ['b', 20],
      ['c', 30]
    ] as const)
      n.offer(id, d)
    expect(n.list).toEqual(['a', 'b', 'c'])
  })
  test('equal distances keep the order offered', () => {
    const n = new Nearest<string>(3)
    n.offer('large', 5)
    n.offer('small', 5)
    n.offer('far', 9)
    expect(n.list).toEqual(['large', 'small', 'far'])
  })
  test('one further than the n held is turned away', () => {
    const n = new Nearest<number>(2)
    n.offer(1, 1)
    n.offer(2, 2)
    n.offer(3, 3)
    expect(n.list).toEqual([1, 2])
  })
  test('room for none holds none', () => {
    const n = new Nearest<number>(0)
    n.offer(1, 1)
    expect(n.list).toEqual([])
  })
  test('clear', () => {
    const n = new Nearest<number>(2)
    n.offer(1, 1)
    n.clear()
    expect(n.list).toEqual([])
    n.offer(2, 2)
    expect(n.list).toEqual([2])
  })
})
