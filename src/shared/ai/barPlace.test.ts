import { describe, expect, test } from 'bun:test'
import { BAR_EDGE, barPlace } from './barPlace'

const view = { x: 0, y: 0, k: 1 }
const box = { x: 400, y: 300, w: 200, h: 100 }

describe('barPlace', () => {
  test('above the middle of the box when there is room', () => {
    expect(barPlace(box, view, 1200, 300)).toEqual({ x: 500, y: 300, below: false, shift: 0 })
  })
  test('below the box when it is close to the board top', () => {
    const r = barPlace({ ...box, y: 60 }, view, 1200, 300)
    expect(r.below).toBe(true)
    expect(r.y).toBe(160)
  })
  test("a section's name counts: room above means above the name", () => {
    expect(barPlace({ ...box, y: 130 }, view, 1200, 300).below).toBe(false)
    expect(barPlace({ ...box, y: 130 }, view, 1200, 300, 44).below).toBe(true)
  })
  test('the zoom and the pan move it on screen, the anchor stays on the box', () => {
    const r = barPlace(box, { x: 100, y: 0, k: 0.5 }, 1200, 300)
    expect(r).toEqual({ x: 500, y: 300, below: false, shift: 0 })
    // the box's top at 50 on screen: no room
    expect(barPlace(box, { x: 0, y: -100, k: 0.5 }, 1200, 300).below).toBe(true)
  })
  test('kept inside the board on both sides', () => {
    const left = barPlace({ x: 0, y: 300, w: 40, h: 40 }, view, 1200, 300)
    expect(20 + left.shift - 150).toBe(BAR_EDGE)
    const right = barPlace({ x: 1180, y: 300, w: 20, h: 40 }, view, 1200, 300)
    expect(1190 + right.shift + 150).toBe(1200 - BAR_EDGE)
  })
  test('not moved before it is measured', () => {
    expect(barPlace({ x: 0, y: 300, w: 40, h: 40 }, view, 1200, 0).shift).toBe(0)
  })
})
