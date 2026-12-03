import { describe, expect, mock, test } from 'bun:test'

// the lane alone: the SDK and the providers reach for Electron and the network
mock.module('./sdk', () => ({ ai: () => ({}), loadAi: async () => undefined }))
mock.module('./providers', () => ({
  appleModels: () => null,
  cloudModels: () => null,
  compatibleModels: () => null,
  localModels: () => null
}))
const { Lane } = await import('./router')

const sleep = (ms: number): Promise<void> => new Promise((r) => setTimeout(r, ms))

describe('Lane', () => {
  test('a background job waits while held; a person waiting goes at once', async () => {
    let held = true
    const lane = new Lane(() => held)
    const order: string[] = []
    const low = lane.submit(async () => order.push('low'), 'low')
    const high = lane.submit(async () => order.push('high'), 'high')
    await high
    expect(order).toEqual(['high'])
    await sleep(300)
    expect(order).toEqual(['high'])
    held = false
    await low
    expect(order).toEqual(['high', 'low'])
  })
  test('not held: jobs run in order', async () => {
    const lane = new Lane()
    const order: number[] = []
    await Promise.all([1, 2, 3].map((n) => lane.submit(async () => order.push(n), 'low')))
    expect(order).toEqual([1, 2, 3])
  })
})
