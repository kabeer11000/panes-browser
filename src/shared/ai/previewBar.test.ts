import { describe, expect, test } from 'bun:test'
import {
  arrivals,
  keptBoardRow,
  mruRow,
  offeredPage,
  pageCaps,
  RECENT_ON_BOARD,
  recentOthers,
  restRect,
  sameRect,
  seated,
  stripItems,
  zoomPercent
} from './previewBar'

describe('stripItems', () => {
  const r = (...ids: number[]): Array<{ id: number }> => ids.map((id) => ({ id }))
  test('a split in the row is one group where its first tab was, its panes in order', () => {
    expect(stripItems(r(5, 2, 7, 1), [1, 2])).toEqual([
      { id: 5 },
      [{ id: 1 }, { id: 2 }],
      { id: 7 }
    ])
  })
  test('one tab of the split alone is just a tab', () => {
    expect(stripItems(r(5, 2, 7), [1, 2])).toEqual(r(5, 2, 7))
  })
  test('no split: the row as it is', () => {
    expect(stripItems(r(3, 4), [])).toEqual(r(3, 4))
  })
  test('three panes, all in the row', () => {
    expect(stripItems(r(9, 3, 1, 2), [1, 2, 3])).toEqual([{ id: 9 }, r(1, 2, 3)])
  })
})

describe('pageCaps', () => {
  test('a web page gets everything', () => {
    expect(pageCaps('https://example.com/a', false)).toEqual({
      web: true,
      bookmark: true,
      copy: true,
      site: true,
      source: true
    })
  })
  test('private tabs never bookmark, but keep the rest', () => {
    const c = pageCaps('http://example.com', true)
    expect(c.bookmark).toBe(false)
    expect(c.copy && c.site && c.source).toBe(true)
  })
  test('non-web pages get nothing', () => {
    for (const u of ['panes://settings', 'file:///C:/a.pdf', '', undefined, 'about:blank'])
      expect(pageCaps(u, false)).toEqual({
        web: false,
        bookmark: false,
        copy: false,
        site: false,
        source: false
      })
  })
})

describe('restRect', () => {
  test('takes the slide out and rounds', () => {
    expect(restRect({ x: 260.4, y: 52.6, width: 800.5, height: 600.2 }, { x: 240, y: 40 })).toEqual(
      { x: 20, y: 13, width: 801, height: 600 }
    )
  })
  test('no slide is the box itself', () => {
    expect(restRect({ x: 10, y: 20, width: 30, height: 40 }, { x: 0, y: 0 })).toEqual({
      x: 10,
      y: 20,
      width: 30,
      height: 40
    })
  })
  test('never a negative size', () => {
    expect(restRect({ x: 0, y: 0, width: -3, height: -1 }, { x: 0, y: 0 }).width).toBe(0)
  })
})

test('sameRect', () => {
  const a = { x: 1, y: 2, width: 3, height: 4 }
  expect(sameRect(a, { ...a })).toBe(true)
  expect(sameRect(a, { ...a, width: 5 })).toBe(false)
  expect(sameRect(null, a)).toBe(false)
})

test('zoomPercent', () => {
  expect(zoomPercent(0)).toBe(100)
  expect(zoomPercent(1)).toBe(120)
  expect(zoomPercent(-1)).toBe(83)
})

describe('recentOthers', () => {
  const tabs = [
    { id: 1, usedAt: 10 },
    { id: 2, usedAt: 50 },
    { id: 3, usedAt: 30 },
    { id: 4, usedAt: 40 },
    { id: 5, usedAt: 20 }
  ]
  test('the last used first, without the open one, three at most', () => {
    expect(recentOthers(tabs, 2, () => true)).toEqual([4, 3, 5])
  })
  test('only tabs with a card on the board', () => {
    expect(recentOthers(tabs, 2, (id) => id !== 4)).toEqual([3, 5, 1])
  })
  test('fewer tabs than asked for', () => {
    expect(recentOthers(tabs.slice(0, 2), 1, () => true)).toEqual([2])
  })
})

describe('mruRow (the preview row, most recently used first)', () => {
  const at = (...ids: number[]): { id: number; usedAt: number }[] =>
    ids.map((id, i) => ({ id, usedAt: 100 - i }))
  const all = (): boolean => true
  test('the open tab first, then the others by when they were used', () => {
    expect(mruRow(at(4, 5, 1, 2, 3), 4, all)).toEqual([4, 5, 1, 2, 3])
  })
  test('the tab you came from is right next to the open one, whatever its time says', () => {
    // its new time reaches the window a beat after the switch: 5 still looks old here
    expect(mruRow(at(2, 1, 8, 7, 5), 2, all, 5)).toEqual([2, 5, 1, 8, 7])
  })
  test('going back and forth swaps the first two, nothing else moves', () => {
    const tabs = at(1, 2, 3, 4, 5)
    expect(mruRow(tabs, 2, all, 1)).toEqual([2, 1, 3, 4, 5])
    expect(mruRow(tabs, 1, all, 2)).toEqual([1, 2, 3, 4, 5])
  })
  test('a new tab (opened, not yet used) counts as recent', () => {
    const tabs = [
      { id: 1, usedAt: 50 },
      { id: 2, usedAt: 40 },
      { id: 9, usedAt: 0, openedAt: 60 }
    ]
    expect(mruRow(tabs, 1, all)).toEqual([1, 9, 2])
  })
  test('never longer than the board row', () => {
    expect(mruRow(at(1, 2, 3, 4, 5, 6, 7, 8), 1, all)).toHaveLength(RECENT_ON_BOARD)
  })
  test('only tabs with a card on the board; a tab came from that is gone is skipped', () => {
    expect(mruRow(at(1, 2, 3, 4), 1, (id) => id !== 2)).toEqual([1, 3, 4])
    expect(mruRow(at(1, 2, 3), 1, all, 42)).toEqual([1, 2, 3])
    expect(mruRow(at(1, 2, 3), 1, (id) => id !== 3, 3)).toEqual([1, 2])
  })
  test('came from itself, or from nowhere: just the order of use', () => {
    expect(mruRow(at(3, 1, 2), 3, all, 3)).toEqual([3, 1, 2])
    expect(mruRow(at(3, 1, 2), 3, all, null)).toEqual([3, 1, 2])
  })
  test('no duplicates', () => {
    const row = mruRow(at(1, 2, 3, 4, 5, 6), 2, all, 5)
    expect(new Set(row).size).toBe(row.length)
  })
})

describe('recentOthers, opened tabs', () => {
  test('a tab opened in the background counts as recent from when it opened', () => {
    const tabs = [
      { id: 1, usedAt: 10 },
      { id: 2, usedAt: 30 },
      { id: 3, usedAt: 0, openedAt: 40 },
      { id: 4, usedAt: 0, openedAt: 0 }
    ]
    expect(recentOthers(tabs, -1, () => true, 4)).toEqual([3, 2, 1, 4])
  })
})

describe('seated', () => {
  const never = (): boolean => false
  test('tabs keep their seats whatever their recency now', () => {
    expect(seated([4, 2, 9], [9, 4, 2], never, 5)).toEqual([4, 2, 9])
  })
  test('a new arrival fills the seat of one that left, not the end', () => {
    expect(seated([4, 2, 9], [4, 9, 7], never, 5)).toEqual([4, 7, 9])
  })
  test('a newly opened tab joins at the left; the last makes room, never the kept one', () => {
    expect(seated([4, 2, 9], [8, 4, 2, 9], (id) => id === 8, 3, 9)).toEqual([8, 4, 9])
  })
  test('an empty row is the wanted order', () => {
    expect(seated([], [3, 1, 2], never, 2)).toEqual([3, 1])
  })
})

describe('keptBoardRow', () => {
  test('picking a tab from the board row does not move it to the front', () => {
    const before = [
      { id: 1, usedAt: 50 },
      { id: 2, usedAt: 40 },
      { id: 3, usedAt: 30 }
    ]
    const row = keptBoardRow([], before, () => true)
    expect(row).toEqual([1, 2, 3])
    // 3 picked: it is the most recent now
    const after = before.map((t) => (t.id === 3 ? { ...t, usedAt: 90 } : t))
    expect(keptBoardRow(row, after, () => true)).toEqual([1, 2, 3])
  })
  test('a tab opened since joins at the left', () => {
    const tabs = [
      { id: 1, usedAt: 50 },
      { id: 2, usedAt: 40 },
      { id: 7, usedAt: 0, openedAt: 99 }
    ]
    expect(keptBoardRow([1, 2], tabs, () => true)).toEqual([7, 1, 2])
  })
})

describe('offeredPage', () => {
  const tab = { url: 'https://example.com/', title: 'Example', tor: false, loading: false }
  test('a page with an address and a name', () => {
    expect(offeredPage(tab)).toBe(true)
  })
  test('no address, or a blank one: never', () => {
    expect(offeredPage({ ...tab, url: '' })).toBe(false)
    expect(offeredPage({ ...tab, url: 'about:blank' })).toBe(false)
    expect(offeredPage({ ...tab, url: 'about:blank', tor: true, loading: true })).toBe(false)
  })
  test('no name yet: left out (a download that never became a page)', () => {
    expect(offeredPage({ ...tab, title: '' })).toBe(false)
    expect(offeredPage({ ...tab, title: '   ', loading: true })).toBe(false)
  })
  test('a Tor tab waiting for Tor is offered before it has a name', () => {
    expect(offeredPage({ ...tab, title: '', tor: true, loading: true })).toBe(true)
  })
  test('a Tor tab done loading with no name is left out like any other', () => {
    expect(offeredPage({ ...tab, title: '', tor: true, loading: false })).toBe(false)
  })
})

describe('arrivals', () => {
  const openers = new Map<number, number | undefined>([
    [1, undefined],
    [2, 1],
    [3, 1],
    [4, undefined]
  ])
  const of = (id: number): number | undefined => openers.get(id)

  test('a tab a page opened, new to the row, is announced', () => {
    expect(arrivals(new Set([1, 4]), [1, 2, 4], 1, of)).toEqual([2])
  })

  test('tabs already in the row, the open one, and ones nothing opened are not', () => {
    expect(arrivals(new Set([1, 2]), [1, 2, 4], 1, of)).toEqual([])
    expect(arrivals(new Set(), [2], 2, of)).toEqual([])
  })

  test('several opened at once are all announced, in row order', () => {
    expect(arrivals(new Set([1]), [1, 3, 2], 1, of)).toEqual([3, 2])
  })
})
