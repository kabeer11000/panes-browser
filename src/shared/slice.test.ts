import { describe, expect, test } from 'bun:test'
import { timeSlicer } from './slice'

describe('timeSlicer', () => {
  test('pauses only once the budget is spent, then counts again from the pause', async () => {
    let t = 0
    let pauses = 0
    const slice = timeSlicer(
      4,
      () => t,
      async () => {
        pauses++
        t += 1 // time passes while others run
      }
    )
    t = 3
    expect(slice()).toBeUndefined()
    t = 4
    await slice()
    expect(pauses).toBe(1)
    t = 7 // 2 ms after the pause ended at 5
    expect(slice()).toBeUndefined()
    t = 9
    await slice()
    expect(pauses).toBe(2)
  })

  test('a zero budget pauses every time', async () => {
    let pauses = 0
    const slice = timeSlicer(
      0,
      () => 0,
      async () => void pauses++
    )
    await slice()
    await slice()
    expect(pauses).toBe(2)
  })
})
