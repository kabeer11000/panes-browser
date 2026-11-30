import { describe, expect, test } from 'bun:test'
import { dropLeft, presenceOrder, startPresence, stepPresence } from './presence'

describe('presenceOrder', () => {
  test('a leaving key stays after the key it followed', () => {
    expect(presenceOrder([1, 2, 3, 4], [1, 3, 4], new Set([2]))).toEqual([1, 2, 3, 4])
  })
  test('a leaving first key stays first', () => {
    expect(presenceOrder([1, 2, 3], [2, 3], new Set([1]))).toEqual([1, 2, 3])
  })
  test('neighbours leaving together keep their order', () => {
    expect(presenceOrder([1, 2, 3, 4], [1, 4], new Set([2, 3]))).toEqual([1, 2, 3, 4])
  })
  test('the current order wins for the others (a reorder with a removal)', () => {
    expect(presenceOrder([1, 2, 3, 4], [4, 1, 3], new Set([2]))).toEqual([4, 1, 2, 3])
  })
  test('nothing leaving is just the current list', () => {
    expect(presenceOrder([1, 2], [2, 1, 5], new Set())).toEqual([2, 1, 5])
  })
})

describe('stepPresence', () => {
  test('an unchanged list returns the same state', () => {
    const s = startPresence([1, 2, 3])
    expect(stepPresence(s, [1, 2, 3])).toBe(s)
  })

  test('a reorder (the drop of a split) draws nothing new and nothing leaving', () => {
    const s = stepPresence(startPresence([1, 2, 3]), [2, 1, 3])
    expect(s.order).toEqual([2, 1, 3])
    expect(s.leaving).toEqual([])
    expect(s.entering).toEqual([])
  })

  test('a removed key leaves in place; an added one enters', () => {
    const s = stepPresence(startPresence([1, 2, 3]), [1, 3, 9])
    expect(s.order).toEqual([1, 2, 3, 9])
    expect(s.leaving).toEqual([2])
    expect(s.entering).toEqual([9])
  })

  test('a key that comes back while leaving stops leaving and enters again', () => {
    const a = stepPresence(startPresence([1, 2, 3]), [1, 3])
    const b = stepPresence(a, [1, 2, 3])
    expect(b.leaving).toEqual([])
    expect(b.order).toEqual([1, 2, 3])
    expect(b.entering).toEqual([2])
  })

  test('several removals one after another all keep leaving until dropped', () => {
    const a = stepPresence(startPresence([1, 2, 3, 4]), [1, 3, 4])
    const b = stepPresence(a, [1, 4])
    expect(b.leaving).toEqual([2, 3])
    expect(b.order).toEqual([1, 2, 3, 4])
  })

  test('the next step clears entering', () => {
    const a = stepPresence(startPresence([1]), [1, 2])
    expect(a.entering).toEqual([2])
    expect(stepPresence(a, [1, 2, 3]).entering).toEqual([3])
  })
})

describe('dropLeft', () => {
  test('finished keys are no longer drawn', () => {
    const a = stepPresence(startPresence([1, 2, 3]), [1, 3])
    const b = dropLeft(a, [2])
    expect(b.order).toEqual([1, 3])
    expect(b.leaving).toEqual([])
  })
  test('dropping a key that came back changes nothing', () => {
    const a = stepPresence(stepPresence(startPresence([1, 2]), [1]), [1, 2])
    expect(dropLeft(a, [2])).toBe(a)
  })
})
