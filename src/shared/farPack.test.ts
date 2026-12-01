import { describe, expect, test } from 'bun:test'
import {
  ASLEEP,
  DIM,
  flagsOf,
  HIDDEN,
  packInstance,
  SELECTED,
  spansOf,
  STRIDE,
  type FarInstance
} from './farPack'

const card = (over: Partial<FarInstance> = {}): FarInstance => ({
  x: 10,
  y: 20,
  w: 300,
  h: 200,
  radius: 14,
  fill: [1, 1, 1, 1],
  unit: 2,
  layer: 7,
  uvW: 0.5,
  uvH: 0.25,
  shadow: true,
  asleep: false,
  under: 0,
  ...over
})

describe('flagsOf', () => {
  test('one bit each', () => {
    expect(flagsOf(card())).toBe(0)
    expect(flagsOf(card({ asleep: true }))).toBe(ASLEEP)
    expect(flagsOf(card({ selected: true, dim: true }))).toBe(SELECTED + DIM)
    expect(flagsOf(card({ asleep: true, selected: true, dim: true, hidden: true }))).toBe(
      ASLEEP + SELECTED + DIM + HIDDEN
    )
  })
})

describe('packInstance', () => {
  test('writes the layout the shader reads', () => {
    const d = new Float32Array(STRIDE * 2)
    packInstance(d, 1, card({ ring: [0.5, 0.25, 0, 1], ringW: 2, dim: true, under: 30 }))
    const o = STRIDE
    expect([...d.subarray(o, o + 4)]).toEqual([10, 20, 300, 200])
    expect(d[o + 4]).toBe(14)
    expect([...d.subarray(o + 5, o + 9)]).toEqual([1, 1, 1, 1])
    expect([...d.subarray(o + 9, o + 13)]).toEqual([0.5, 0.25, 0, 1])
    expect(d[o + 13]).toBe(2)
    expect([d[o + 14], d[o + 15]]).toEqual([2, 7])
    expect(d[o + 16]).toBe(1)
    expect(d[o + 17]).toBe(DIM)
    expect([d[o + 18], d[o + 19]]).toEqual([0.5, 0.25])
    expect(d[o + 20]).toBe(30)
    // the instance before it untouched
    expect([...d.subarray(0, STRIDE)].every((v) => v === 0)).toBe(true)
  })
  test('defaults: no ring, the whole slot, no title row', () => {
    const d = new Float32Array(STRIDE)
    packInstance(d, 0, { ...card(), uvW: undefined, uvH: undefined, under: undefined })
    expect([...d.subarray(9, 14)]).toEqual([0, 0, 0, 0, 0])
    expect([d[18], d[19], d[20]]).toEqual([1, 1, 0])
  })
  test('the same instance again is no change', () => {
    const d = new Float32Array(STRIDE)
    expect(packInstance(d, 0, card())).toBe(true)
    expect(packInstance(d, 0, card())).toBe(false)
  })
  test('any one field is a change', () => {
    const d = new Float32Array(STRIDE)
    packInstance(d, 0, card())
    expect(packInstance(d, 0, card({ hidden: true }))).toBe(true)
    expect(packInstance(d, 0, card({ hidden: true, layer: 8 }))).toBe(true)
    expect(packInstance(d, 0, card({ hidden: true, layer: 8, x: 11 }))).toBe(true)
    expect(packInstance(d, 0, card({ hidden: true, layer: 8, x: 11 }))).toBe(false)
  })
  test('a value equal once stored as float32 is no change', () => {
    const d = new Float32Array(STRIDE)
    packInstance(d, 0, card({ uvW: 0.1 }))
    expect(packInstance(d, 0, card({ uvW: Math.fround(0.1) }))).toBe(false)
  })
})

describe('spansOf', () => {
  test('none', () => {
    expect(spansOf([], 8)).toEqual([])
  })
  test('neighbours within the gap share a span, in order, whatever order they came in', () => {
    expect(spansOf([40, 3, 5, 4, 100, 9], 8)).toEqual([
      [3, 9],
      [40, 40],
      [100, 100]
    ])
  })
  test('repeats count once', () => {
    expect(spansOf([2, 2, 2], 0)).toEqual([[2, 2]])
  })
  test('a gap of 0 joins only the same index; 1 joins adjacent ones', () => {
    expect(spansOf([1, 2], 0)).toEqual([
      [1, 1],
      [2, 2]
    ])
    expect(spansOf([1, 2], 1)).toEqual([[1, 2]])
  })
})
