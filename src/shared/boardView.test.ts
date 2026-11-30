import { describe, expect, test } from 'bun:test'
import { cardsIn, LABEL_EASE_MS, labelScale, labelScaleAt, sweptView, worldView } from './boardView'

describe('worldView', () => {
  test('a view at the origin, zoom 1, no margin', () => {
    const b = worldView({ x: 0, y: 0, k: 1 }, 800, 600, 0)
    expect([b.x + 0, b.y + 0, b.w, b.h]).toEqual([0, 0, 800, 600]) // (+ 0: -0 is the same place)
  })
  test('panned and zoomed out, with a margin', () => {
    expect(worldView({ x: -100, y: 50, k: 0.5 }, 800, 600, 20)).toEqual({
      x: 160,
      y: -140,
      w: 1680,
      h: 1280
    })
  })
})

describe('sweptView', () => {
  const a = { x: 0, y: 0, w: 100, h: 100 }
  test('a fling to the right covers the ground between', () => {
    expect(sweptView(a, { x: 300, y: 0, w: 100, h: 100 })).toEqual([{ x: 0, y: 0, w: 400, h: 100 }])
  })
  test('a long diagonal fling is just its two ends', () => {
    const far = { x: 2000, y: 2000, w: 100, h: 100 }
    expect(sweptView(a, far)).toEqual([a, far])
  })
  test('no motion is the view itself', () => {
    expect(sweptView(a, a)).toEqual([a])
  })
})

describe('cardsIn', () => {
  const cards = [
    { id: 1, x: 10, y: 10 },
    { id: 2, x: 500, y: 10, w: 50, h: 50 },
    { id: 3, x: 1000, y: 1000 }
  ]
  test('the cards on the path of a fling, and only those', () => {
    const path = sweptView({ x: 0, y: 0, w: 100, h: 100 }, { x: 450, y: 0, w: 100, h: 100 })
    expect(cardsIn(cards, path, 40, 30)).toEqual([1, 2])
  })
  test('touching an edge is not overlapping', () => {
    expect(cardsIn([{ id: 9, x: 100, y: 0 }], [{ x: 0, y: 0, w: 100, h: 100 }], 10, 10)).toEqual([])
  })
})

describe('labelScale', () => {
  test('is 1 at 62% zoom and above', () => {
    expect(labelScale(0.62)).toBe(1)
    expect(labelScale(1)).toBe(1)
    expect(labelScale(2.5)).toBe(1)
  })
  test('keeps labels their size on screen below 62%', () => {
    expect(labelScale(0.31)).toBeCloseTo(2)
  })
  test('stops growing at 2.6 times', () => {
    expect(labelScale(0.2)).toBe(2.6)
    expect(labelScale(0.08)).toBe(2.6)
  })
})

describe('labelScaleAt', () => {
  test('starts where it was and ends where it goes', () => {
    expect(labelScaleAt(1, 2, 0)).toBe(1)
    expect(labelScaleAt(1, 2, -5)).toBe(1)
    expect(labelScaleAt(1, 2, LABEL_EASE_MS)).toBe(2)
    expect(labelScaleAt(1, 2, LABEL_EASE_MS + 50)).toBe(2)
  })
  test('eases out: most of the change early, never past the end', () => {
    const half = labelScaleAt(1, 2, LABEL_EASE_MS / 2)
    expect(half).toBeGreaterThan(1.8)
    expect(half).toBeLessThan(2)
    let last = 1
    for (let t = 0; t <= LABEL_EASE_MS; t += 8) {
      const v = labelScaleAt(1, 2, t)
      expect(v).toBeGreaterThanOrEqual(last)
      expect(v).toBeLessThanOrEqual(2)
      last = v
    }
  })
  test('shrinks as smoothly as it grows', () => {
    expect(labelScaleAt(2.6, 1, LABEL_EASE_MS / 2)).toBeCloseTo(2.6 - 1.6 * 0.875)
  })
  test('no change stays put', () => {
    expect(labelScaleAt(1.5, 1.5, 40)).toBe(1.5)
  })
})
