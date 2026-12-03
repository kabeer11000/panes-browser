import { describe, expect, test } from 'bun:test'
import {
  BUFFER_STEP,
  bufferSide,
  COPIES_PER_FRAME,
  growTo,
  LayerCopy,
  parseColor,
  parseShadows,
  placeholderTile,
  slotsFor,
  smallCap,
  smallSlot,
  SlotPool,
  snapPx,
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

describe('growTo', () => {
  test('no growth while under half full', () => {
    expect(growTo(0, 32, 2048)).toBeNull()
    expect(growTo(15, 32, 2048)).toBeNull()
  })
  test('doubles once past half, before it is full', () => {
    expect(growTo(16, 32, 2048)).toBe(64)
    expect(growTo(600, 1024, 2048)).toBe(2048)
  })
  test('a layer past the end gets an array that holds it', () => {
    expect(growTo(300, 32, 2048)).toBe(512)
  })
  test('never past the cap, and not at all once there', () => {
    expect(growTo(1500, 1024, 1500)).toBe(1500)
    expect(growTo(1499, 1500, 1500)).toBeNull()
    expect(growTo(40, 48, 48, 4)).toBeNull()
  })
})

describe('LayerCopy', () => {
  test('a write goes to the drawn array, to the new one once its layer is copied, past the end to the new one only', () => {
    const c = new LayerCopy(64)
    c.copied = 10
    expect(c.targets(3)).toEqual({ old: true, next: true })
    expect(c.targets(10)).toEqual({ old: true, next: false })
    expect(c.targets(63)).toEqual({ old: true, next: false })
    expect(c.targets(64)).toEqual({ old: false, next: true })
  })
  test('a frame copies within the budget, at least one layer, never past the used ones', () => {
    const c = new LayerCopy(1024)
    expect(c.step(1000, 6)).toBe(Math.floor(COPIES_PER_FRAME / 6))
    expect(c.step(1000, 64)).toBe(1)
    c.copied = 998
    expect(c.step(1000, 6)).toBe(2)
    c.copied = 1000
    expect(c.step(1000, 6)).toBe(0)
    expect(c.done(1000)).toBe(true)
  })
  test('with writes landing all through the copy, the new array ends up with every picture', () => {
    // arrays as lists of which picture each layer holds; writes and copy steps interleaved at random
    let seed = 7
    const rand = (n: number): number => {
      seed = (seed * 1103515245 + 12345) % 2 ** 31
      return seed % n
    }
    for (let run = 0; run < 50; run++) {
      const from = 64
      const old: number[] = []
      for (let l = 0; l < 40; l++) old[l] = 1000 + l
      let used = 40
      const next: number[] = []
      const truth: number[] = old.slice()
      const c = new LayerCopy(from)
      let pic = 0
      while (!c.done(used) || pic < 200) {
        if (rand(3) === 0 || c.done(used)) {
          const layer = rand(128)
          const p = ++pic
          truth[layer] = p
          const t = c.targets(layer)
          if (t.old) {
            old[layer] = p
            used = Math.max(used, layer + 1)
          }
          if (t.next) next[layer] = p
        } else {
          const n = c.step(used, 6)
          for (let i = 0; i < n; i++) next[c.copied + i] = old[c.copied + i]!
          c.copied += n
        }
        if (pic >= 200 && c.done(used)) break
      }
      for (let l = 0; l < truth.length; l++)
        if (truth[l] !== undefined) expect(next[l]).toBe(truth[l]!)
    }
  })
})

describe('LayerCopy.clearRuns', () => {
  test('runs of empty layers, skipping those that hold a picture, within the budget', () => {
    const c = new LayerCopy(4)
    const holds = (l: number): boolean => l < 4 || l === 6 || l === 7
    expect(c.clearRuns(12, holds, 3)).toEqual([
      [4, 6],
      [8, 9]
    ])
    expect(c.cleared(12)).toBe(false)
    expect(c.clearRuns(12, holds, 10)).toEqual([[9, 12]])
    expect(c.cleared(12)).toBe(true)
    expect(c.clearRuns(12, holds, 10)).toEqual([])
  })
  test('every layer of the new array ends up holding a picture or cleared, none twice', () => {
    const count = 300
    const held = new Set([0, 1, 2, 50, 51, 299])
    const c = new LayerCopy(3)
    const seen = new Set<number>()
    while (!c.cleared(count))
      for (const [a, b] of c.clearRuns(count, (l) => held.has(l), 17))
        for (let l = a; l < b; l++) {
          expect(seen.has(l) || held.has(l)).toBe(false)
          seen.add(l)
        }
    for (let l = 0; l < count; l++) expect(seen.has(l) || held.has(l)).toBe(true)
  })
})

describe('smallSlot', () => {
  test('slots go to the units in turn, each unit a quarter as deep', () => {
    expect(smallSlot(0, 4)).toEqual({ unit: 0, layer: 0 })
    expect(smallSlot(5, 4)).toEqual({ unit: 1, layer: 1 })
    expect(smallSlot(2047, 4)).toEqual({ unit: 3, layer: 511 })
  })
  test('no two slots share a place', () => {
    const seen = new Set<string>()
    for (let s = 0; s < 8192; s++) {
      const a = smallSlot(s, 4)
      const k = `${a.unit}:${a.layer}`
      expect(seen.has(k)).toBe(false)
      seen.add(k)
    }
  })
})

describe('smallCap', () => {
  test('the board spread over the units, a little room over, in steps of 32', () => {
    expect(smallCap(2000, 4, 2048, 0)).toBe(544)
    expect(smallCap(10, 4, 2048, 0)).toBe(64)
    expect(smallCap(0, 4, 2048, 0)).toBe(32)
  })
  test('never under the layer asked for, never over the chunk', () => {
    expect(smallCap(10, 4, 2048, 700)).toBe(701)
    expect(smallCap(100_000, 4, 2048, 0)).toBe(2048)
  })
  test('with the cap, a 2000-card board never grows a unit past 544', () => {
    let count = 32
    for (let layer = 0; layer < 500; layer++) {
      const to = growTo(layer, count, smallCap(2000, 4, 2048, layer))
      if (to !== null) count = to
    }
    expect(count).toBeLessThanOrEqual(544)
  })
})

describe('bufferSide', () => {
  test('the first size is the step at or above it', () => {
    expect(bufferSide(1679, 300)).toBe(1792)
    expect(bufferSide(1004, 150)).toBe(1024)
    expect(bufferSide(1792, 300)).toBe(1792)
    expect(bufferSide(1, 0)).toBe(BUFFER_STEP)
  })
  test('the board growing a pixel a frame (it opening) keeps the buffer it has', () => {
    let have = bufferSide(1679, 300)
    const sizes = new Set<number>()
    for (let need = 1679; need <= 1739; need++) sizes.add((have = bufferSide(need, have)))
    expect([...sizes]).toEqual([1792])
  })
  test('outgrown: the next step up', () => {
    expect(bufferSide(1793, 1792)).toBe(2048)
  })
  test('a sidebar sliding in (a smaller board) keeps it; far smaller gives memory back', () => {
    expect(bufferSide(1792 - 280, 1792)).toBe(1792)
    expect(bufferSide(1792 - 2 * BUFFER_STEP, 1792)).toBe(1280)
    expect(bufferSide(600, 1792)).toBe(768)
  })
  test('always covers what is needed, never more than two steps over', () => {
    for (let have = 1; have < 3000; have += 97)
      for (let need = 1; need < 3000; need += 13) {
        const got = bufferSide(need, have)
        expect(got).toBeGreaterThanOrEqual(need)
        expect(got - need).toBeLessThan(2 * BUFFER_STEP)
      }
  })
})

describe('snapPx', () => {
  test('lands on a whole device pixel at any scale', () => {
    for (const dpr of [1, 1.25, 1.5, 2])
      for (const v of [0, 0.3, 10.49, -7.77, 1234.5678]) {
        const s = snapPx(v, dpr)
        expect(Math.abs(s * dpr - Math.round(s * dpr))).toBeLessThan(1e-9)
        expect(Math.abs(s - v)).toBeLessThanOrEqual(0.5 / dpr + 1e-9)
      }
  })
})
