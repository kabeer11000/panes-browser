import { describe, expect, test } from 'bun:test'
import { Paced } from './paced'

function frames(): { next: (run: () => void) => void; tick: () => Promise<void> } {
  let queued: Array<() => void> = []
  return {
    next: (run) => queued.push(run),
    tick: async () => {
      const now = queued
      queued = []
      for (const r of now) r()
      await Promise.resolve() // let the resolved turns run their continuations
    }
  }
}

describe('Paced', () => {
  test('hands out at most perFrame turns a frame, in order', async () => {
    const f = frames()
    const p = new Paced(3, f.next)
    const got: number[] = []
    for (let i = 0; i < 7; i++) void p.turn().then(() => got.push(i))
    expect(got).toEqual([])
    await f.tick()
    expect(got).toEqual([0, 1, 2])
    await f.tick()
    expect(got).toEqual([0, 1, 2, 3, 4, 5])
    await f.tick()
    expect(got).toEqual([0, 1, 2, 3, 4, 5, 6])
    expect(p.pending).toBe(0)
  })

  test('asks for no frame when nothing waits', async () => {
    let asked = 0
    const p = new Paced(2, (run) => {
      asked++
      run()
    })
    expect(asked).toBe(0)
    await p.turn()
    expect(asked).toBe(1)
  })

  test('a turn asked for meanwhile joins the queue in order', async () => {
    const f = frames()
    const p = new Paced(1, f.next)
    const got: string[] = []
    void p.turn().then(() => got.push('a'))
    await f.tick()
    void p.turn().then(() => got.push('b'))
    void p.turn().then(() => got.push('c'))
    await f.tick()
    await f.tick()
    expect(got).toEqual(['a', 'b', 'c'])
  })
})
