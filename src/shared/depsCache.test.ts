import { describe, expect, test } from 'bun:test'
import { DepsCache, sameDeps } from './depsCache'

describe('sameDeps', () => {
  test('same values in order', () => {
    const o = {}
    expect(sameDeps([1, 'a', o, undefined], [1, 'a', o, undefined])).toBe(true)
    expect(sameDeps([], [])).toBe(true)
  })
  test('objects compare by identity, not by content', () => {
    expect(sameDeps([{ a: 1 }], [{ a: 1 }])).toBe(false)
  })
  test('a different length or order differs', () => {
    expect(sameDeps([1, 2], [1, 2, 3])).toBe(false)
    expect(sameDeps([1, 2], [2, 1])).toBe(false)
  })
  test('NaN equals itself; +0 and -0 differ (Object.is)', () => {
    expect(sameDeps([NaN], [NaN])).toBe(true)
    expect(sameDeps([0], [-0])).toBe(false)
  })
  test('undefined and null differ', () => {
    expect(sameDeps([undefined], [null])).toBe(false)
  })
})

describe('DepsCache', () => {
  test('makes a value once while its inputs stay the same', () => {
    const c = new DepsCache<number, { n: number }>()
    let made = 0
    const make = (): { n: number } => ({ n: ++made })
    const tab = { id: 1 }
    const a = c.get(1, [tab, 'x'], make)
    const b = c.get(1, [tab, 'x'], make)
    expect(b).toBe(a)
    expect(made).toBe(1)
  })
  test('makes it again when an input changes, and keeps the new one', () => {
    const c = new DepsCache<number, number>()
    let made = 0
    const make = (): number => ++made
    c.get(1, ['a'], make)
    expect(c.get(1, ['b'], make)).toBe(2)
    expect(c.get(1, ['b'], make)).toBe(2)
    expect(c.get(1, ['a'], make)).toBe(3)
  })
  test('keys are kept apart', () => {
    const c = new DepsCache<number, string>()
    expect(c.get(1, [], () => 'one')).toBe('one')
    expect(c.get(2, [], () => 'two')).toBe('two')
    expect(c.get(1, [], () => 'other')).toBe('one')
    expect(c.size).toBe(2)
  })
  test('a scratch list refilled between calls is copied, not kept', () => {
    const c = new DepsCache<number, number>()
    const scratch: unknown[] = []
    let made = 0
    const ask = (id: number, v: unknown): number => {
      scratch.length = 0
      scratch.push(v)
      return c.get(id, scratch, () => ++made)
    }
    ask(1, 'a')
    ask(2, 'b') // refills the scratch list: card 1's inputs must still read 'a'
    expect(ask(1, 'a')).toBe(1)
    expect(made).toBe(2)
  })
  test('a null value is kept like any other', () => {
    const c = new DepsCache<number, null>()
    let made = 0
    c.get(1, [1], () => (made++, null))
    c.get(1, [1], () => (made++, null))
    expect(made).toBe(1)
  })
  test('prune lets go of the keys turned down; clear of all', () => {
    const c = new DepsCache<number, number>()
    for (const k of [1, 2, 3]) c.get(k, [], () => k)
    c.prune((k) => k !== 2)
    expect(c.size).toBe(2)
    let made = false
    c.get(2, [], () => ((made = true), 2))
    expect(made).toBe(true)
    c.clear()
    expect(c.size).toBe(0)
  })
})
