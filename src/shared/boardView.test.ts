import { describe, expect, test } from 'bun:test'
import { cardsIn, sweptView, worldView } from './boardView'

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
