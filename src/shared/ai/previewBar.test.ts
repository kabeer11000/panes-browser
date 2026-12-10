import { describe, expect, test } from 'bun:test'
import {
  arrivals,
  mruRow,
  offeredPage,
  pageCaps,
  RECENT_ON_BOARD,
  recentOthers,
  restRect,
  sameRect,
  stableRow,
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

describe('stableRow (one row for the board and the preview, holding still)', () => {
  const all = (): boolean => true
  // used at 50, 40, 30, 20, 10, 5 (1 is the most recent)
  const base = [1, 2, 3, 4, 5, 6].map((id) => ({ id, usedAt: 60 - id * 10 || 5 }))
  const use = (tabs: typeof base, id: number, at: number): typeof base =>
    tabs.map((t) => (t.id === id ? { ...t, usedAt: at } : t))

  test('an empty row starts with the open tab, then the tabs used last', () => {
    expect(stableRow([], base, 3, all)).toEqual([3, 1, 2, 4, 5])
    expect(stableRow([], base, null, all)).toEqual([1, 2, 3, 4, 5])
  })
  test('a split takes one seat and never loses one of its tabs', () => {
    // 6 and 5 are the oldest; split, they rank as 5 (the more recent) and leave or stay together
    expect(stableRow([], base, null, all, 5, [6, 5])).toEqual([1, 2, 3, 4, 6, 5])
    let row = stableRow([], base, null, all, 5, [6, 5])
    // using others pushes the split out as one, not one of its tabs
    const t2 = base
      .map((t) => (t.id === 4 ? { ...t, usedAt: 1 } : t))
      .concat({ id: 7, usedAt: 100, openedAt: 100 })
    row = stableRow(row, t2, 7, all, 5, [6, 5])
    expect(row.includes(6)).toBe(row.includes(5))
    // a split used just now stays whole while the row fills past it
    const t3 = base.map((t) => (t.id === 6 ? { ...t, usedAt: 200 } : t))
    row = stableRow([1, 2, 3, 4, 5], t3, 6, all, 5, [6, 5])
    expect(row.filter((id) => id === 6 || id === 5)).toEqual([6, 5])
    expect(row.length).toBe(6)
    // a split with one tab not on the board is just that tab
    expect(stableRow([], base, null, (id) => id !== 6, 5, [6, 5])).toEqual([1, 2, 3, 4, 5])
  })
  test('pinned tabs come first, in tab order, and the rest share the seats left', () => {
    const tabs = base.map((t) => (t.id === 5 || t.id === 6 ? { ...t, pinned: true } : t))
    expect(stableRow([], tabs, 3, all)).toEqual([5, 6, 3, 1, 2])
    // a pinned tab is never the one to leave, however long ago it was used
    let row = stableRow([], tabs, 1, all)
    for (const id of [2, 3, 4]) row = stableRow(row, use(tabs, id, 300 + id), id, all)
    expect(row.slice(0, 2)).toEqual([5, 6])
    expect(row).toHaveLength(5)
  })
  test('pinning or unpinning a tab: it goes to the front, or back among the others', () => {
    const row = stableRow([], base, 1, all)
    const pinned = base.map((t) => (t.id === 4 ? { ...t, pinned: true } : t))
    const r1 = stableRow(row, pinned, 1, all)
    expect(r1[0]).toBe(4)
    expect(r1.slice(1)).toEqual(row.filter((id) => id !== 4).slice(0, 4))
    expect(stableRow(r1, base, 1, all)).toContain(4)
  })
  test('more pinned tabs than seats: the open tab still has one', () => {
    const tabs = base.map((t) => (t.id !== 6 ? { ...t, pinned: true } : t))
    expect(stableRow([], tabs, 6, all)).toEqual([1, 2, 3, 4, 5, 6])
    // a pinned tab open: no seat taken twice
    expect(stableRow([], tabs, 2, all)).toEqual([1, 2, 3, 4, 5])
  })
  test('going back and forth between two tabs moves nothing', () => {
    let tabs = base
    let row = stableRow([], tabs, 1, all)
    const first = [...row]
    for (let i = 0; i < 6; i++) {
      const open = i % 2 ? 1 : 2
      tabs = use(tabs, open, 100 + i)
      row = stableRow(row, tabs, open, all)
      expect(row).toEqual(first)
    }
  })
  test('a page opened from another (a call window, a link) sits right after it, after its earlier siblings', () => {
    const row = [1, 2, 3, 4]
    const t1 = [...base.slice(0, 4), { id: 9, usedAt: 0, openedAt: 100, opener: 2 }]
    const r1 = stableRow(row, t1, 9, all)
    expect(r1).toEqual([1, 2, 9, 3, 4])
    const t2 = [...t1, { id: 10, usedAt: 0, openedAt: 110, opener: 2 }]
    expect(stableRow(r1, t2, 10, all)).toEqual([1, 2, 9, 10, 3])
  })
  test('a tab picked from elsewhere takes the end; the tab used longest ago makes room', () => {
    const row = [1, 2, 3, 4, 5]
    expect(stableRow(row, use(base, 6, 200), 6, all)).toEqual([1, 2, 3, 4, 6])
  })
  test('the open tab never leaves, even if it is the oldest', () => {
    const row = [1, 2, 3, 4, 5]
    expect(stableRow(row, base, 5, all)).toEqual(row)
  })
  test('a tab opened in the background joins after its opener without being open', () => {
    const tabs = [...base.slice(0, 3), { id: 8, usedAt: 0, openedAt: 100, opener: 1 }]
    expect(stableRow([1, 2, 3], tabs, 1, all)).toEqual([1, 8, 2, 3])
  })
  test('a link opened in the background from the open tab joins, though the open tab was used after it opened', () => {
    // 1 is open and on screen: its use time (200) is later than the link's opening (150)
    const tabs = [
      { id: 1, usedAt: 200, openedAt: 10 },
      ...base.slice(1, 3),
      { id: 8, usedAt: 0, openedAt: 150, opener: 1 }
    ]
    expect(stableRow([1, 2, 3], tabs, 1, all)).toEqual([1, 8, 2, 3])
  })
  test('a closed tab frees its seat, the rest stay put and the next recent one fills the end', () => {
    const tabs = base.filter((t) => t.id !== 2)
    expect(stableRow([1, 2, 3, 4, 5], tabs, 1, all)).toEqual([1, 3, 4, 5, 6])
  })
  test('only tabs with a card; never longer than the row; asking again changes nothing', () => {
    const row = stableRow([], base, 1, (id) => id !== 2)
    expect(row).toEqual([1, 3, 4, 5, 6])
    expect(row).toHaveLength(RECENT_ON_BOARD)
    expect(stableRow(row, base, 1, (id) => id !== 2)).toEqual(row)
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
