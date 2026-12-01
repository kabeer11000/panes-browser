import { describe, expect, test } from 'bun:test'
import { itemStarts, overlapping, snapView, spanWith, windowPieces } from './windowing'
import { sizedThumb } from './thumbSize'
import { sameOrder } from './listOrder'

describe('itemStarts', () => {
  test('pad before the first, gap between', () => {
    expect(itemStarts([10, 20, 5], 2, 3)).toEqual([3, 15, 37])
  })
  test('empty', () => {
    expect(itemStarts([], 2)).toEqual([])
  })
})

describe('overlapping', () => {
  const sizes = [10, 10, 10, 10, 10]
  const starts = itemStarts(sizes, 0)
  test('the items a view touches', () => {
    expect(overlapping(starts, sizes, 15, 35)).toEqual({ first: 1, last: 3 })
  })
  test('edges: an item ending at `from` or starting at `to` is out', () => {
    expect(overlapping(starts, sizes, 10, 20)).toEqual({ first: 1, last: 1 })
  })
  test('past the end, or an empty view: none', () => {
    expect(overlapping(starts, sizes, 60, 90)).toBeNull()
    expect(overlapping(starts, sizes, 20, 20)).toBeNull()
    expect(overlapping([], [], 0, 100)).toBeNull()
  })
  test('a view larger than the list takes all', () => {
    expect(overlapping(starts, sizes, -50, 500)).toEqual({ first: 0, last: 4 })
  })
  test('gaps: a view only on a gap touches nothing', () => {
    const s = itemStarts([10, 10], 10)
    expect(overlapping(s, [10, 10], 11, 19)).toBeNull()
  })
  test('agrees with a plain scan on mixed sizes', () => {
    const sz = Array.from({ length: 200 }, (_, i) => (i % 7 === 0 ? 30 : 38))
    const st = itemStarts(sz, 1, 4)
    for (let from = 0; from < 8000; from += 97) {
      const to = from + 333
      const scan = sz.map((_, i) => i).filter((i) => st[i] + sz[i] > from && st[i] < to)
      const r = overlapping(st, sz, from, to)
      expect(r).toEqual(scan.length ? { first: scan[0], last: scan[scan.length - 1] } : null)
    }
  })
})

describe('snapView', () => {
  test('widened by the margin and snapped out to steps', () => {
    expect(snapView(1000, 500, 300, 200)).toEqual({ from: 600, to: 1800 })
  })
  test('never before the start', () => {
    expect(snapView(0, 500, 300, 200)).toEqual({ from: 0, to: 800 })
  })
  test('a small scroll keeps the same stretch', () => {
    expect(snapView(1010, 500, 300, 200)).toEqual(snapView(1050, 500, 300, 200))
  })
})

describe('spanWith', () => {
  test('grows to take in the indices', () => {
    expect(spanWith({ first: 10, last: 20 }, [4, 15])).toEqual({ first: 4, last: 20 })
    expect(spanWith({ first: 10, last: 20 }, [30])).toEqual({ first: 10, last: 30 })
  })
  test('from nothing, and ignoring missing (-1) indices', () => {
    expect(spanWith(null, [7, -1])).toEqual({ first: 7, last: 7 })
    expect(spanWith(null, [])).toBeNull()
  })
})

describe('windowPieces', () => {
  const sizes = [10, 10, 10, 10, 10, 10]
  const starts = itemStarts(sizes, 2)
  test('the range drawn, runs either side as blocks the size of the run less a gap', () => {
    expect(windowPieces(starts, sizes, { first: 2, last: 3 })).toEqual([
      { kind: 'space', from: 0, to: 2, size: 22 },
      { kind: 'item', index: 2 },
      { kind: 'item', index: 3 },
      { kind: 'space', from: 4, to: 6, size: 22 }
    ])
  })
  test('kept items outside the range are drawn in their place', () => {
    expect(windowPieces(starts, sizes, { first: 3, last: 3 }, [0, 5, 99, -1])).toEqual([
      { kind: 'item', index: 0 },
      { kind: 'space', from: 1, to: 3, size: 22 },
      { kind: 'item', index: 3 },
      { kind: 'space', from: 4, to: 5, size: 10 },
      { kind: 'item', index: 5 }
    ])
  })
  test('the whole list in range: no blocks', () => {
    expect(windowPieces(starts, sizes, { first: 0, last: 5 }).every((p) => p.kind === 'item')).toBe(
      true
    )
  })
  test('nothing in range: one block for the whole list', () => {
    expect(windowPieces(starts, sizes, null)).toEqual([{ kind: 'space', from: 0, to: 6, size: 70 }])
  })
  test('blocks and gaps add up to the full list', () => {
    const sz = Array.from({ length: 50 }, (_, i) => 20 + (i % 3))
    const gap = 1
    const st = itemStarts(sz, gap)
    const full = st[49] + sz[49]
    const pieces = windowPieces(st, sz, { first: 20, last: 24 }, [3, 40])
    const total =
      pieces.reduce((s, p) => s + (p.kind === 'item' ? sz[p.index] : p.size), 0) +
      gap * (pieces.length - 1)
    expect(total).toBe(full)
  })
})

describe('sizedThumb', () => {
  test('adds w to a picture address', () => {
    expect(sizedThumb('panes-thumb://t/5/3', 96)).toBe('panes-thumb://t/5/3?w=96')
  })
  test('merges with a query, replacing an existing w, keeping a fragment', () => {
    expect(sizedThumb('panes-thumb://t/5/3?a=1&w=10#x', 95.2)).toBe(
      'panes-thumb://t/5/3?a=1&w=96#x'
    )
  })
  test('other addresses, and no width, are left alone', () => {
    expect(sizedThumb('data:image/jpeg;base64,AAAA', 96)).toBe('data:image/jpeg;base64,AAAA')
    expect(sizedThumb('panes-thumb://t/5/3', 0)).toBe('panes-thumb://t/5/3')
    expect(sizedThumb('panes-thumb://t/5/3', NaN)).toBe('panes-thumb://t/5/3')
  })
})

describe('sameOrder', () => {
  const a = [{ id: 1 }, { id: 2 }]
  test('same ids in the same order', () => {
    expect(sameOrder(a, [{ id: 1 }, { id: 2 }])).toBe(true)
    expect(sameOrder(a, a)).toBe(true)
  })
  test('moved, added or removed', () => {
    expect(sameOrder(a, [{ id: 2 }, { id: 1 }])).toBe(false)
    expect(sameOrder(a, [{ id: 1 }])).toBe(false)
  })
})
