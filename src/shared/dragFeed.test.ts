import { describe, expect, test } from 'bun:test'
import { createPointerFeed, sameFlat } from './dragFeed'

describe('createPointerFeed', () => {
  test('starts where the press was', () => {
    const f = createPointerFeed(3, 4)
    expect([f.x, f.y]).toEqual([3, 4])
  })

  test('tells every subscriber after a move, with the new position', () => {
    const f = createPointerFeed(0, 0)
    const seen: number[][] = []
    f.subscribe(() => seen.push([f.x, f.y]))
    f.subscribe(() => seen.push([-f.x, -f.y]))
    f.set(5, 6)
    expect(seen).toEqual([
      [5, 6],
      [-5, -6]
    ])
  })

  test('a move to the same place tells nobody', () => {
    const f = createPointerFeed(1, 1)
    let n = 0
    f.subscribe(() => n++)
    f.set(1, 1)
    expect(n).toBe(0)
  })

  test('unsubscribe stops the calls, also when done during a call', () => {
    const f = createPointerFeed(0, 0)
    let a = 0
    let b = 0
    const offA = f.subscribe(() => {
      a++
      offA()
    })
    f.subscribe(() => b++)
    f.set(1, 0)
    f.set(2, 0)
    expect([a, b]).toEqual([1, 2])
  })
})

describe('sameFlat', () => {
  test('same fields and values', () => {
    expect(
      sameFlat({ kind: 'pane', tabId: 2, edge: 'left' }, { kind: 'pane', tabId: 2, edge: 'left' })
    ).toBe(true)
    expect(sameFlat({ x: 1, y: 2, w: 3, h: 4 }, { x: 1, y: 2, w: 3, h: 5 })).toBe(false)
  })
  test('a different kind of target is different', () => {
    expect(sameFlat({ kind: 'list', index: 3, groupId: null }, { kind: 'space', spaceId: 3 })).toBe(
      false
    )
  })
  test('null and missing', () => {
    expect(sameFlat(null, null)).toBe(true)
    expect(sameFlat(null, { a: 1 })).toBe(false)
    expect(sameFlat({ a: 1 }, undefined)).toBe(false)
  })
})
