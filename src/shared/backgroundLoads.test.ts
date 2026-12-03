import { describe, expect, test } from 'bun:test'
import { BackgroundLoads } from './backgroundLoads'

const any = (): boolean => true

describe('BackgroundLoads', () => {
  test('the first few load at once, the rest wait in order', () => {
    const q = new BackgroundLoads(2)
    expect([1, 2, 3, 4].map((id) => q.open(id))).toEqual([true, true, false, false])
    expect(q.counts).toEqual({ loading: 2, waiting: 2 })
    expect(q.done(1, any)).toBe(3)
    expect(q.done(2, any)).toBe(4)
    expect(q.done(3, any)).toBeNull()
    expect(q.counts).toEqual({ loading: 1, waiting: 0 })
  })
  test('one that may not load (shown already, closed, over the limit) is skipped and forgotten', () => {
    const q = new BackgroundLoads(1)
    q.open(1)
    q.open(2)
    q.open(3)
    expect(q.done(1, (id) => id !== 2)).toBe(3)
    expect(q.counts).toEqual({ loading: 1, waiting: 0 })
  })
  test('none may load: the place stays free', () => {
    const q = new BackgroundLoads(1)
    q.open(1)
    q.open(2)
    expect(q.done(1, () => false)).toBeNull()
    expect(q.counts).toEqual({ loading: 0, waiting: 0 })
    expect(q.open(3)).toBe(true)
  })
  test('a dropped tab frees its place and leaves the queue', () => {
    const q = new BackgroundLoads(1)
    q.open(1)
    q.open(2)
    q.open(3)
    q.drop(2)
    q.drop(1)
    expect(q.next(any)).toBe(3)
    expect(q.counts).toEqual({ loading: 1, waiting: 0 })
  })
  test('a place freed without a load finishing is filled by next', () => {
    const q = new BackgroundLoads(1)
    q.open(1)
    q.open(2)
    expect(q.next(any)).toBeNull() // still full
    q.drop(1)
    expect(q.next(any)).toBe(2)
  })
})
