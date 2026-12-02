import { describe, expect, test } from 'bun:test'
import {
  asideSize,
  innerRect,
  keptSize,
  mapRect,
  mostlyOnScreen,
  onScreen,
  resized
} from './geometry'

describe('innerRect', () => {
  test('whole pixels stay as they are', () => {
    expect(innerRect({ x: 10, y: 20, width: 300, height: 200 })).toEqual({
      x: 10,
      y: 20,
      width: 300,
      height: 200
    })
  })
  test('fractional edges snap inward, never past the box', () => {
    const r = { x: 9.6, y: 4.4, width: 400.8, height: 100.2 }
    const o = innerRect(r)
    expect(o).toEqual({ x: 10, y: 5, width: 400, height: 99 })
    expect(o.x).toBeGreaterThanOrEqual(r.x)
    expect(o.x + o.width).toBeLessThanOrEqual(r.x + r.width)
  })
  test('float noise just under a whole pixel is not lost', () => {
    expect(innerRect({ x: 9.999, y: 0, width: 100.002, height: 50 })).toEqual({
      x: 10,
      y: 0,
      width: 100,
      height: 50
    })
  })
  test('never negative', () => {
    expect(innerRect({ x: 5.5, y: 5.5, width: 0.2, height: 0.2 }).width).toBe(0)
  })
})

describe('mapRect', () => {
  // the reported case: a split's two panes measured while the preview was still its card's size (a 22% zoom)
  const now = { x: 757, y: 340, width: 9.5, height: 1.8 }
  const rest = { x: 8, y: 42, width: 1266, height: 623 }
  test('a pane measured mid-animation lands where it is at rest', () => {
    const left = mapRect({ x: 757, y: 340, width: 4.5, height: 1.8 }, now, rest)
    const right = mapRect({ x: 762, y: 340, width: 4.5, height: 1.8 }, now, rest)
    expect(left.x).toBeCloseTo(8, 6)
    expect(left.width).toBeCloseTo(599.7, 1)
    expect(left.height).toBeCloseTo(623, 6)
    expect(right.x).toBeCloseTo(8 + 5 * (1266 / 9.5), 6)
    expect(right.x).toBeGreaterThan(left.x + left.width)
  })
  test('at rest it changes nothing', () => {
    const r = { x: 20, y: 50, width: 600, height: 400 }
    expect(mapRect(r, rest, rest)).toEqual(r)
  })
})

describe('onScreen', () => {
  test('a view in the window, even in part', () => {
    expect(onScreen({ x: 10, y: 10, width: 100, height: 100 }, 800, 600)).toBe(true)
    expect(onScreen({ x: 750, y: 550, width: 200, height: 200 }, 800, 600)).toBe(true)
  })
  test('a view parked off screen, or empty', () => {
    expect(onScreen({ x: -20000, y: 0, width: 800, height: 600 }, 800, 600)).toBe(false)
    expect(onScreen({ x: 800, y: 0, width: 100, height: 100 }, 800, 600)).toBe(false)
    expect(onScreen({ x: 0, y: 0, width: 0, height: 100 }, 800, 600)).toBe(false)
  })
})

describe('mostlyOnScreen', () => {
  test('a page in its place, or sliding in with most of it showing', () => {
    expect(mostlyOnScreen({ x: 8, y: 72, width: 784, height: 520 }, 800, 600)).toBe(true)
    expect(mostlyOnScreen({ x: 300, y: 0, width: 800, height: 600 }, 800, 600)).toBe(true)
  })
  test('a page set aside at the far corner with a sliver inside, or parked off screen', () => {
    expect(mostlyOnScreen({ x: 797, y: 597, width: 800, height: 600 }, 800, 600)).toBe(false)
    expect(mostlyOnScreen({ x: -20000, y: 0, width: 800, height: 600 }, 800, 600)).toBe(false)
  })
})

describe('resized', () => {
  test('the same size, wherever it is, is not a new size', () => {
    expect(
      resized({ x: 0, y: 0, width: 640, height: 480 }, { x: 9, y: 9, width: 640, height: 480 })
    ).toBe(false)
  })
  test('another width or height is', () => {
    expect(resized({ width: 1280, height: 480 }, { width: 640, height: 480 })).toBe(true)
    expect(resized({ width: 640, height: 400 }, { width: 640, height: 480 })).toBe(true)
  })
  test('nothing known yet counts as a new size', () => {
    expect(resized(null, { width: 640, height: 480 })).toBe(true)
  })
})

describe('keptSize', () => {
  test('a page laid out keeps its size', () => {
    expect(keptSize({ width: 560, height: 780 }, { width: 800, height: 800 })).toEqual({
      width: 560,
      height: 780
    })
  })
  test('one never laid out (or a sliver) gets the fallback', () => {
    expect(keptSize(null, { width: 800, height: 600 })).toEqual({ width: 800, height: 600 })
    expect(keptSize({ width: 0, height: 0 }, { width: 800, height: 600 })).toEqual({
      width: 800,
      height: 600
    })
    expect(keptSize({ width: 120, height: 900 }, { width: 800, height: 600 })).toEqual({
      width: 800,
      height: 600
    })
  })
})

describe('asideSize', () => {
  const win = { width: 1400, height: 820 }
  test('a real place is the size', () => {
    expect(asideSize({ width: 682, height: 750 }, { width: 600, height: 700 }, win)).toEqual({
      width: 600,
      height: 700
    })
  })
  test('a card in flight: a page laid out keeps its size', () => {
    expect(asideSize({ width: 682, height: 750 }, { width: 180, height: 120 }, win)).toEqual({
      width: 682,
      height: 750
    })
  })
  test('a card in flight and a page never laid out: the least', () => {
    expect(asideSize(null, { width: 180, height: 120 }, win)).toEqual({ width: 320, height: 240 })
    expect(asideSize({ width: 0, height: 0 }, { width: 180, height: 300 }, win)).toEqual({
      width: 320,
      height: 300
    })
  })
  test('no place: a page laid out keeps its size, one never laid out gets the window', () => {
    expect(asideSize({ width: 1386, height: 766 }, null, win)).toEqual({ width: 1386, height: 766 })
    expect(asideSize(null, null, win)).toEqual(win)
  })
})
