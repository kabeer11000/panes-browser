import { describe, expect, test } from 'bun:test'
import { placeAfterOpener } from './tabOrder'

describe('placeAfterOpener', () => {
  const openers = (m: Record<number, number>) => (t: number) => m[t] ?? null
  test('straight after the tab it came from', () => {
    expect(placeAfterOpener([1, 2, 3, 9], 9, 1, openers({}))).toEqual([1, 9, 2, 3])
  })
  test('after the ones already opened from it, in the order they were opened', () => {
    const o = openers({ 7: 1, 8: 1, 9: 1 })
    let order = [1, 2, 3]
    for (const id of [7, 8, 9]) order = placeAfterOpener([...order, id], id, 1, o)
    expect(order).toEqual([1, 7, 8, 9, 2, 3])
  })
  test('a tab opened from another tab in between ends the run', () => {
    expect(placeAfterOpener([1, 7, 2, 3, 9], 9, 1, openers({ 7: 1, 9: 1, 2: 5 }))).toEqual([
      1, 7, 9, 2, 3
    ])
  })
  test('the source last in the list, or not in it', () => {
    expect(placeAfterOpener([1, 2, 9], 9, 2, openers({}))).toEqual([1, 2, 9])
    expect(placeAfterOpener([1, 2], 9, 5, openers({}))).toEqual([1, 2, 9])
  })
  test('a tab not yet in the list is put in', () => {
    expect(placeAfterOpener([1, 2, 3], 9, 2, openers({}))).toEqual([1, 2, 9, 3])
  })
})
