import { describe, expect, test } from 'bun:test'
import { angleAbout, resizeTurned, type TurnedBox } from './markResize'

const box: TurnedBox = { x: 100, y: 100, w: 200, h: 100 }
const corner = (b: TurnedBox, cx: number, cy: number): { x: number; y: number } => {
  const a = ((b.rot ?? 0) * Math.PI) / 180
  const mx = b.x + b.w / 2
  const my = b.y + b.h / 2
  const px = cx * (b.w / 2)
  const py = cy * (b.h / 2)
  return {
    x: mx + px * Math.cos(a) - py * Math.sin(a),
    y: my + px * Math.sin(a) + py * Math.cos(a)
  }
}

describe('resizeTurned', () => {
  test('south-east, unturned: the top-left corner stays', () => {
    expect(resizeTurned(box, 'se', 30, 20, { min: 12 })).toEqual({ x: 100, y: 100, w: 230, h: 120 })
  })
  test('north-west, unturned: the bottom-right corner stays', () => {
    const r = resizeTurned(box, 'nw', -30, -20, { min: 12 })
    expect(r).toEqual({ x: 70, y: 80, w: 230, h: 120 })
  })
  test('a side only changes its own axis', () => {
    expect(resizeTurned(box, 'e', 40, 999, { min: 12 })).toEqual({ x: 100, y: 100, w: 240, h: 100 })
    expect(resizeTurned(box, 'n', 999, -10, { min: 12 })).toEqual({ x: 100, y: 90, w: 200, h: 110 })
    expect(resizeTurned(box, 'w', 50, 0, { min: 12 })).toEqual({ x: 150, y: 100, w: 150, h: 100 })
  })
  test('sizes stop at the minimum, and the far side still stays', () => {
    const r = resizeTurned(box, 'w', 500, 0, { min: 12 })
    expect(r.w).toBe(12)
    expect(r.x + r.w).toBe(300)
  })
  test('Shift on a corner keeps the proportions', () => {
    const r = resizeTurned(box, 'se', 100, 0, { min: 12, aspect: true })
    expect(r.w / r.h).toBeCloseTo(2)
    expect(r.w).toBeCloseTo(300)
  })
  test('a turned drawing resizes along its own axes and its far corner stays on the board', () => {
    const b: TurnedBox = { ...box, rot: 90 }
    // turned a quarter: its own +x points down the board
    const before = corner(b, -1, -1)
    const r = resizeTurned(b, 'se', 0, 40, { min: 12 })
    expect(r.w).toBeCloseTo(240)
    expect(r.h).toBeCloseTo(100)
    const after = corner({ ...r, rot: 90 }, -1, -1)
    expect(after.x).toBeCloseTo(before.x)
    expect(after.y).toBeCloseTo(before.y)
  })
  test('a 30 degree turn keeps the opposite corner for every corner', () => {
    const b: TurnedBox = { ...box, rot: 30 }
    for (const [dir, cx, cy] of [
      ['se', -1, -1],
      ['nw', 1, 1],
      ['ne', -1, 1],
      ['sw', 1, -1]
    ] as const) {
      const before = corner(b, cx, cy)
      const after = corner({ ...resizeTurned(b, dir, 17, -9, { min: 12 }), rot: 30 }, cx, cy)
      expect(after.x).toBeCloseTo(before.x)
      expect(after.y).toBeCloseTo(before.y)
    }
  })
})

describe('angleAbout', () => {
  test('right is 0, down is 90 (screen axes)', () => {
    expect(angleAbout(0, 0, 10, 0)).toBe(0)
    expect(angleAbout(0, 0, 0, 10)).toBe(90)
    expect(angleAbout(0, 0, -10, 0)).toBe(180)
  })
})
