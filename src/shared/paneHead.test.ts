import { describe, expect, test } from 'bun:test'
import {
  PANE_HEAD_DWELL_MS,
  PANE_HEAD_EDGE_PX,
  PANE_HEAD_HIDE_MS,
  PANE_HEAD_REACH_PX,
  paneHeadAt,
  stepPaneHead
} from './paneHead'

const pages = [
  { id: 1, rect: { x: 10, y: 20, width: 400, height: 600 } },
  { id: 2, rect: { x: 420, y: 20, width: 400, height: 600 } }
]

describe('paneHeadAt', () => {
  test('the top edge of a page asks for its header', () => {
    expect(paneHeadAt({ x: 100, y: 20 }, pages, null)).toBe(1)
    expect(paneHeadAt({ x: 600, y: 20 + PANE_HEAD_EDGE_PX }, pages, null)).toBe(2)
  })
  test('lower in the page does not', () => {
    expect(paneHeadAt({ x: 100, y: 20 + PANE_HEAD_EDGE_PX + 1 }, pages, null)).toBeNull()
  })
  test('the gap just above a page does; far above does not, unless its header is shown', () => {
    expect(paneHeadAt({ x: 100, y: 15 }, pages, null)).toBe(1)
    expect(paneHeadAt({ x: 100, y: 20 - PANE_HEAD_REACH_PX }, pages, null)).toBeNull()
    expect(paneHeadAt({ x: 100, y: 20 - PANE_HEAD_REACH_PX }, pages, 1)).toBe(1)
  })
  test('between two pages, or outside them, nothing', () => {
    expect(paneHeadAt({ x: 415, y: 20 }, pages, null)).toBeNull()
    expect(paneHeadAt({ x: 900, y: 20 }, pages, null)).toBeNull()
  })
  test('no split on screen, nothing', () => {
    expect(paneHeadAt({ x: 100, y: 20 }, [], null)).toBeNull()
  })
})

describe('stepPaneHead', () => {
  const idle = { shown: null, askedAt: 0, leftAt: 0, asked: null }

  test('a header comes after the pointer rests, not at once', () => {
    let s = stepPaneHead(idle, 1, 1000)
    expect(s.shown).toBeNull()
    s = stepPaneHead(s, 1, 1000 + PANE_HEAD_DWELL_MS - 1)
    expect(s.shown).toBeNull()
    s = stepPaneHead(s, 1, 1000 + PANE_HEAD_DWELL_MS)
    expect(s.shown).toBe(1)
  })

  test('passing over a page top does not bring it', () => {
    let s = stepPaneHead(idle, 1, 1000)
    s = stepPaneHead(s, null, 1050)
    s = stepPaneHead(s, 1, 1100)
    expect(stepPaneHead(s, 1, 1100 + PANE_HEAD_DWELL_MS - 1).shown).toBeNull()
  })

  test('a shown header stays a moment after the pointer leaves, then goes', () => {
    let s = { shown: 1, askedAt: 1, leftAt: 0, asked: 1 }
    s = stepPaneHead(s, null, 5000)
    expect(s.shown).toBe(1)
    s = stepPaneHead(s, null, 5000 + PANE_HEAD_HIDE_MS - 1)
    expect(s.shown).toBe(1)
    s = stepPaneHead(s, null, 5000 + PANE_HEAD_HIDE_MS)
    expect(s.shown).toBeNull()
  })

  test('coming back before it goes keeps it', () => {
    let s = { shown: 1, askedAt: 1, leftAt: 0, asked: 1 }
    s = stepPaneHead(s, null, 5000)
    s = stepPaneHead(s, 1, 5100)
    expect(s.shown).toBe(1)
    expect(stepPaneHead(s, null, 5100 + PANE_HEAD_HIDE_MS - 1).shown).toBe(1)
  })

  test("moving to the other pane's top switches after its dwell", () => {
    let s = { shown: 1, askedAt: 1, leftAt: 0, asked: 1 }
    s = stepPaneHead(s, 2, 5000)
    expect(s.shown).toBe(1)
    s = stepPaneHead(s, 2, 5000 + PANE_HEAD_DWELL_MS)
    expect(s.shown).toBe(2)
  })
})
