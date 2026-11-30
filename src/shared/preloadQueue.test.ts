import { describe, expect, test } from 'bun:test'
import { BoardMotion, PreloadQueue } from './preloadQueue'

describe('PreloadQueue', () => {
  test('starts at most `max` loads, the newest wish first', () => {
    const q = new PreloadQueue(2, 6, 5000)
    for (const id of [1, 2, 3, 4]) q.want(id, 0)
    expect(q.next(10, false)).toBe(4)
    expect(q.next(10, false)).toBe(3)
    expect(q.next(10, false)).toBeNull()
    expect(q.counts).toEqual({ loading: 2, waiting: 2 })
    q.done(4)
    expect(q.next(20, false)).toBe(2)
  })

  test('starts nothing while the board moves, and resumes after', () => {
    const q = new PreloadQueue(3, 6, 5000)
    q.want(1, 0)
    expect(q.next(5, true)).toBeNull()
    expect(q.counts).toEqual({ loading: 0, waiting: 1 })
    expect(q.next(6, false)).toBe(1)
  })

  test('keeps only the newest wishes', () => {
    const q = new PreloadQueue(10, 3, 5000)
    for (const id of [1, 2, 3, 4, 5]) q.want(id, 0)
    const got: number[] = []
    for (let id = q.next(1, false); id !== null; id = q.next(1, false)) got.push(id)
    expect(got).toEqual([5, 4, 3])
  })

  test('drops wishes the pointer left long ago', () => {
    const q = new PreloadQueue(3, 6, 1000)
    q.want(1, 0)
    q.want(2, 900)
    expect(q.next(1500, false)).toBe(2)
    expect(q.next(1500, false)).toBeNull()
  })

  test('a stale wish is dropped even while the board moves', () => {
    const q = new PreloadQueue(3, 6, 1000)
    q.want(1, 0)
    expect(q.next(2000, true)).toBeNull()
    expect(q.next(2001, false)).toBeNull()
    expect(q.counts.waiting).toBe(0)
  })

  test('a wish again moves the tab to the front, once', () => {
    const q = new PreloadQueue(1, 6, 5000)
    q.want(1, 0)
    q.want(2, 1)
    q.want(1, 2)
    expect(q.counts.waiting).toBe(2)
    expect(q.next(3, false)).toBe(1)
  })

  test('a tab already loading is not wished again', () => {
    const q = new PreloadQueue(2, 6, 5000)
    q.want(1, 0)
    expect(q.next(1, false)).toBe(1)
    q.want(1, 2)
    expect(q.counts).toEqual({ loading: 1, waiting: 0 })
  })

  test('drop forgets a closed tab, loading or waiting', () => {
    const q = new PreloadQueue(1, 6, 5000)
    q.want(1, 0)
    q.want(2, 0)
    expect(q.next(1, false)).toBe(2)
    q.drop(2)
    q.drop(1)
    expect(q.counts).toEqual({ loading: 0, waiting: 0 })
    expect(q.next(2, false)).toBeNull()
  })

  test('done for a tab not loading changes nothing', () => {
    const q = new PreloadQueue(1, 6, 5000)
    q.want(1, 0)
    q.done(7)
    expect(q.next(1, false)).toBe(1)
    q.done(1)
    q.done(1)
    expect(q.counts).toEqual({ loading: 0, waiting: 0 })
  })
})

describe('BoardMotion', () => {
  test('moving until told still', () => {
    const m = new BoardMotion(1000)
    expect(m.moving(0)).toBe(false)
    m.set(true, 0)
    expect(m.moving(500)).toBe(true)
    m.set(false, 600)
    expect(m.moving(601)).toBe(false)
    expect(m.left(601)).toBe(0)
  })

  test('the word lapses unless said again', () => {
    const m = new BoardMotion(1000)
    m.set(true, 0)
    expect(m.moving(999)).toBe(true)
    expect(m.moving(1000)).toBe(false)
    m.set(true, 900)
    expect(m.moving(1500)).toBe(true)
    expect(m.left(1500)).toBe(400)
  })
})
