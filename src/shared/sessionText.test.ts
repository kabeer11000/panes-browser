import { describe, expect, test } from 'bun:test'
import { chunked, jsonWithArray, KeptByInputs } from './sessionText'

describe('jsonWithArray', () => {
  const tabs = [
    {
      url: 'https://a.test/',
      title: 'A "quoted"',
      history: { entries: [{ url: 'x', title: '' }], index: 0 }
    },
    { url: 'https://b.test/', title: '\u2028 line', history: null }
  ]
  const rest = {
    active: 1,
    groups: [],
    spaces: [{ spaceId: 1, active: null, layout: null }],
    canvas: false
  }

  test('the same text as stringifying the whole thing', () => {
    const parts = jsonWithArray(
      'tabs',
      tabs.map((t) => JSON.stringify(t)),
      rest
    )
    expect(parts.join('')).toBe(JSON.stringify({ tabs, ...rest }))
  })

  test('no tabs, and nothing else', () => {
    expect(jsonWithArray('tabs', [], rest).join('')).toBe(JSON.stringify({ tabs: [], ...rest }))
    expect(jsonWithArray('tabs', [], {}).join('')).toBe(JSON.stringify({ tabs: [] }))
    expect(jsonWithArray('tabs', ['1'], {}).join('')).toBe(JSON.stringify({ tabs: [1] }))
  })

  test('undefined fields are left out, as JSON.stringify does', () => {
    expect(jsonWithArray('tabs', [], { a: undefined, b: 2 }).join('')).toBe('{"tabs":[],"b":2}')
  })

  test('reads back', () => {
    const parsed = JSON.parse(
      jsonWithArray(
        'tabs',
        tabs.map((t) => JSON.stringify(t)),
        rest
      ).join('')
    )
    expect(parsed).toEqual({ tabs, ...rest })
  })
})

describe('chunked', () => {
  test('joins small parts into pieces, keeps the text', () => {
    const parts = Array.from({ length: 100 }, (_, i) => `part${i};`)
    const pieces = [...chunked(parts, 50)]
    expect(pieces.join('')).toBe(parts.join(''))
    expect(pieces.length).toBeGreaterThan(1)
    expect(pieces.length).toBeLessThan(parts.length)
    for (const p of pieces.slice(0, -1)) expect(p.length).toBeGreaterThanOrEqual(50)
  })

  test('a long part stays whole; a string is one piece', () => {
    const long = 'x'.repeat(200)
    expect([...chunked(['a', long, 'b'], 50)]).toEqual(['a' + long, 'b'])
    expect([...chunked('whole', 2)]).toEqual(['whole'])
    expect([...chunked([], 2)]).toEqual([])
  })
})

describe('KeptByInputs', () => {
  test('made again only when an input changes', () => {
    const k = new KeptByInputs<number, string>()
    let made = 0
    const history = { entries: [], index: 0 }
    const make = (): string => `v${++made}`
    expect(k.get(1, ['a', history], make)).toBe('v1')
    expect(k.get(1, ['a', history], make)).toBe('v1')
    // an equal but different object counts as changed
    expect(k.get(1, ['a', { entries: [], index: 0 }], make)).toBe('v2')
    expect(k.get(1, ['b', history], make)).toBe('v3')
    expect(k.get(1, ['b', history, 1], make)).toBe('v4')
    expect(k.get(1, [NaN], make)).toBe('v5')
    expect(k.get(1, [NaN], make)).toBe('v5')
  })

  test('sweep drops keys not asked for; forget drops one', () => {
    const k = new KeptByInputs<number, string>()
    k.get(1, [], () => 'a')
    k.get(2, [], () => 'b')
    k.sweep()
    expect(k.size).toBe(2)
    k.get(2, [], () => 'b2')
    k.sweep()
    expect(k.size).toBe(1)
    expect(k.get(2, [], () => 'other')).toBe('b')
    k.forget(2)
    expect(k.size).toBe(0)
  })
})
