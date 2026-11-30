import { describe, expect, test } from 'bun:test'
import { landAfterClose } from './closeNext'
import { mruRow, recentOthers, type RecentTab } from './ai/previewBar'

describe('where closing the tab you are on lands', () => {
  test('the tab used just before it: the second of the most-recently-used order', () => {
    expect(landAfterClose(5, { recent: [5, 3, 8, 1] })).toBe(3)
    // the order without the closing tab in it works the same
    expect(landAfterClose(5, { recent: [3, 8, 1] })).toBe(3)
  })
  test('in the preview: the second item of the strip, the tab it was reached from', () => {
    const tabs: RecentTab[] = [
      { id: 1, usedAt: 100 },
      { id: 2, usedAt: 300 },
      { id: 3, usedAt: 200 },
      { id: 4, usedAt: 50 }
    ]
    // on 4, reached from 1 (whose own time is stale): the strip is [4, 1, 2, 3] and closing 4 lands on 1
    const strip = mruRow(tabs, 4, () => true, 1)
    expect(strip.slice(0, 2)).toEqual([4, 1])
    expect(landAfterClose(4, { recent: strip })).toBe(1)
  })
  test('opened from another and closed before leaving it: back to its opener', () => {
    // opened from 7; the tab used last before it is 3
    expect(landAfterClose(9, { recent: [9, 3, 7], opener: 7 })).toBe(7)
  })
  test('an opener that is gone, or cannot be landed on, falls back to the most recent', () => {
    expect(landAfterClose(9, { recent: [9, 3, 7], opener: 7, can: (id) => id !== 7 })).toBe(3)
    expect(landAfterClose(9, { recent: [9, 3], opener: null })).toBe(3)
    expect(landAfterClose(9, { recent: [9, 3], opener: 9 })).toBe(3) // never itself
  })
  test('one pane of a split: the other pane, before its opener or the most recent', () => {
    expect(landAfterClose(4, { recent: [4, 1, 2], opener: 1, split: [2, 4] })).toBe(2)
    expect(landAfterClose(2, { recent: [2, 1, 4], split: [2, 4] })).toBe(4)
  })
  test('a split of three: the other pane used last; one never used keeps the split order', () => {
    expect(landAfterClose(1, { recent: [1, 9, 3, 2], split: [1, 2, 3] })).toBe(3)
    expect(landAfterClose(1, { recent: [9], split: [1, 2, 3] })).toBe(2)
  })
  test('a split whose other panes cannot be landed on: the rest of the rule', () => {
    expect(
      landAfterClose(1, { recent: [1, 5, 2], opener: 5, split: [1, 2], can: (id) => id !== 2 })
    ).toBe(5)
  })
  test('the split does not count for a tab outside it', () => {
    expect(landAfterClose(6, { recent: [6, 8, 2], split: [2, 4] })).toBe(8)
  })
  test('only tabs that can be landed on (in the preview: with a card); none left: null', () => {
    expect(landAfterClose(5, { recent: [5, 3, 8], can: (id) => id === 8 })).toBe(8)
    expect(landAfterClose(5, { recent: [5], can: () => true })).toBeNull()
    expect(landAfterClose(5, { recent: [] })).toBeNull()
  })
  test('the tab view: recency over every tab (a tab opened in the background counts from its opening)', () => {
    const tabs: RecentTab[] = [
      { id: 1, usedAt: 500 }, // closing
      { id: 2, usedAt: 400 },
      { id: 3, usedAt: 100, openedAt: 450 },
      { id: 4, usedAt: 300 }
    ]
    const recent = recentOthers(tabs, 1, () => true, Infinity)
    expect(recent).toEqual([3, 2, 4])
    expect(landAfterClose(1, { recent })).toBe(3)
  })
})
