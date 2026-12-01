import { describe, expect, test } from 'bun:test'
import { jsonInParts } from './jsonParts'

const never = (): undefined => undefined

describe('jsonInParts', () => {
  test('joined, the parts are exactly what JSON.stringify writes', async () => {
    const values: Record<string, unknown>[] = [
      {},
      { a: 1 },
      { cards: [] },
      { items: {} },
      {
        v: 1,
        cards: [{ id: 1, url: 'x' }, { id: -2 }],
        frames: [],
        items: { a: { t: 'n' } },
        b: 'q"\n'
      },
      {
        skip: undefined,
        fn: () => 1,
        arr: [undefined, () => 1, 3, null],
        obj: { u: undefined, n: null, s: 's' }
      },
      { first: undefined, second: 2 },
      {
        nested: [[1, [2]], { deep: { er: [true] } }],
        date: new Date(0),
        text: '\u00e9\u2028\ud83d\ude00 \ud800'
      }
    ]
    for (const v of values) expect((await jsonInParts(v, never)).join('')).toBe(JSON.stringify(v))
  })

  test('a plain object with a null prototype is written as one too', async () => {
    const o = Object.create(null) as Record<string, unknown>
    o.k = 1
    const v = { o }
    expect((await jsonInParts(v, never)).join('')).toBe(JSON.stringify(v))
  })

  test('pauses between entries and waits for each pause', async () => {
    const v = { cards: Array.from({ length: 50 }, (_, id) => ({ id })), items: { a: 1, b: 2 } }
    let asked = 0
    let waited = 0
    const parts = await jsonInParts(v, () => {
      asked++
      return asked % 10 === 0 ? Promise.resolve().then(() => void waited++) : undefined
    })
    expect(asked).toBe(52)
    expect(waited).toBe(5)
    expect(parts.join('')).toBe(JSON.stringify(v))
  })
})
