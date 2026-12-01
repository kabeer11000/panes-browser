import { describe, expect, test } from 'bun:test'
import {
  parseColor,
  parseShadows,
  placeholderTile,
  slotsFor,
  SlotPool,
  SpatialIndex
} from './farView'

const near = (a: number[], b: number[]): void => {
  expect(a.length).toBe(b.length)
  a.forEach((v, i) => expect(v).toBeCloseTo(b[i], 3))
}

describe('parseColor', () => {
  test('rgb and rgba, comma and space syntax', () => {
    near(parseColor('rgb(255, 0, 128)')!, [1, 0, 128 / 255, 1])
    near(parseColor('rgba(0, 0, 0, 0.35)')!, [0, 0, 0, 0.35])
    near(parseColor('rgb(10 20 30 / 50%)')!, [10 / 255, 20 / 255, 30 / 255, 0.5])
  })
  test('color(srgb) as color-mix computes', () => {
    near(parseColor('color(srgb 0.5 0.25 1 / 0.2)')!, [0.5, 0.25, 1, 0.2])
    near(parseColor('color(srgb 0.1 0.2 0.3)')!, [0.1, 0.2, 0.3, 1])
  })
  test('hex and transparent', () => {
    near(parseColor('#fff')!, [1, 1, 1, 1])
    near(parseColor('#00000080')!, [0, 0, 0, 128 / 255])
    near(parseColor('transparent')!, [0, 0, 0, 0])
  })
  test('unknown is null', () => {
    expect(parseColor('oklch(0.5 0.1 20)')).toBeNull()
    expect(parseColor('rgb(1)')).toBeNull()
  })
})

describe('parseShadows', () => {
  test('a computed layered shadow, colour first', () => {
    const s = parseShadows(
      'rgba(255, 255, 255, 0.06) 0px 0.5px 0px 0px inset, color(srgb 1 1 1 / 0.1) 0px 0px 0px 0.5px, rgba(0, 0, 0, 0.35) 0px 1px 2px 0px'
    )
    expect(s.length).toBe(3)
    expect(s[0].inset).toBe(true)
    expect(s[1]).toMatchObject({ inset: false, x: 0, y: 0, blur: 0, spread: 0.5 })
    near(s[1].color, [1, 1, 1, 0.1])
    expect(s[2]).toMatchObject({ x: 0, y: 1, blur: 2, spread: 0 })
  })
  test('colour last, and none', () => {
    expect(parseShadows('0px 4px 16px rgb(0 0 0 / 0.14)')[0]).toMatchObject({ y: 4, blur: 16 })
    expect(parseShadows('none')).toEqual([])
  })
})

describe('SpatialIndex', () => {
  const items = [
    { id: 1, x: 0, y: 0, w: 240, h: 300 },
    { id: 2, x: 100, y: 100, w: 240, h: 300 }, // over 1 where they overlap
    { id: 3, x: 5000, y: -3000, w: 240, h: 300 }
  ]
  const ix = new SpatialIndex(items, 512)
  test('the topmost item under a point', () => {
    expect(ix.at(10, 10)?.id).toBe(1)
    expect(ix.at(150, 150)?.id).toBe(2)
    expect(ix.at(5100, -2900)?.id).toBe(3)
    expect(ix.at(-10, -10)).toBeNull()
  })
  test('items across bucket edges are found once', () => {
    const wide = new SpatialIndex([{ id: 9, x: 500, y: 500, w: 600, h: 600 }], 512)
    expect(wide.within({ x: 0, y: 0, w: 2000, h: 2000 }).map((i) => i.id)).toEqual([9])
    expect(wide.at(1050, 1050)?.id).toBe(9)
  })
})

describe('SlotPool', () => {
  test('grows when every slot is pinned, keeping the slots in use', () => {
    const p = new SlotPool<string>(2)
    expect(p.take('a')?.slot).toBe(0)
    expect(p.take('b')?.slot).toBe(1)
    expect(p.take('c', () => true)).toBeNull()
    p.grow(3)
    expect(p.size).toBe(3)
    expect(p.take('c', () => true)).toEqual({ slot: 2, evicted: null })
    expect(p.get('a')).toBe(0)
    expect(p.get('b')).toBe(1)
    p.grow(2) // never shrinks
    expect(p.size).toBe(3)
  })
  test('hands out free slots, then evicts the least recently used', () => {
    const p = new SlotPool<string>(2)
    expect(p.take('a')!.evicted).toBeNull()
    expect(p.take('b')!.evicted).toBeNull()
    p.touch('a')
    const c = p.take('c')!
    expect(c.evicted).toBe('b')
    expect(p.get('c')).toBe(c.slot)
    expect(p.get('b')).toBeUndefined()
  })
  test('pinned keys are not evicted; none left gives null', () => {
    const p = new SlotPool<string>(1)
    p.take('a')
    expect(p.take('b', (k) => k === 'a')).toBeNull()
    p.drop('a')
    expect(p.take('b')!.evicted).toBeNull()
  })
})

describe('placeholderTile', () => {
  test('centred horizontally, column centred vertically', () => {
    const t = placeholderTile(240, 274)
    expect(t.x).toBe(100)
    expect(t.w).toBe(40)
    // content 40 + 4 + 6 + 17.55 + 6 + 15 = 88.55; room 274 - 60 = 214
    expect(t.y).toBeCloseTo(20 + (214 - 88.55) / 2, 3)
  })
  test('a short box keeps the top padding', () => {
    expect(placeholderTile(240, 80).y).toBe(20)
  })
})

describe('slotsFor', () => {
  test('a power of two that holds the layer, from the minimum, at most the cap', () => {
    expect(slotsFor(0, 512)).toBe(32)
    expect(slotsFor(31, 512)).toBe(32)
    expect(slotsFor(32, 512)).toBe(64)
    expect(slotsFor(300, 512)).toBe(512)
    expect(slotsFor(600, 512)).toBe(512)
    expect(slotsFor(0, 48, 4)).toBe(4)
    expect(slotsFor(5, 48, 4)).toBe(8)
    expect(slotsFor(40, 48, 4)).toBe(48)
  })
})
