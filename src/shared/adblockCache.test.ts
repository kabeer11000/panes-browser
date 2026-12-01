import { describe, expect, test } from 'bun:test'
import { AnswerCache, originKey, verdictKey } from './adblockCache'

describe('originKey', () => {
  test('scheme, host and port only', () => {
    expect(originKey('https://a.example.com/path/x?q=1#h')).toBe('https://a.example.com')
    expect(originKey('https://a.example.com:8443?q')).toBe('https://a.example.com:8443')
    expect(originKey('http://b.org#x')).toBe('http://b.org')
    expect(originKey('https://c.net')).toBe('https://c.net')
    expect(originKey('')).toBe('')
  })
})

describe('verdictKey', () => {
  const k = (over: Partial<Record<string, unknown>> = {}): string | null =>
    verdictKey(
      (over.url as string) ?? 'https://ads.example/x.js',
      (over.source as string) ?? 'https://site.example/page?a',
      (over.type as string) ?? 'script',
      (over.method as string) ?? 'GET',
      (over.firstParty as boolean) ?? false,
      (over.aggressive as boolean) ?? false
    )

  test('the same question from another page of the same site is the same key', () => {
    expect(k({ source: 'https://site.example/other' })).toBe(k())
  })

  test('anything the decision reads makes another key', () => {
    const base = k()
    for (const over of [
      { url: 'https://ads.example/y.js' },
      { source: 'https://other.example/page' },
      { source: 'http://site.example/page' },
      { type: 'image' },
      { method: 'POST' },
      { firstParty: true },
      { aggressive: true }
    ])
      expect(k(over)).not.toBe(base)
  })

  test('no key for a huge URL', () => {
    expect(k({ url: 'https://x.example/' + 'a'.repeat(5000) })).toBeNull()
  })
})

describe('AnswerCache', () => {
  test('keeps answers, null ones included, until cleared', () => {
    const c = new AnswerCache<{ v: number } | null>(10_000)
    expect(c.get('a')).toBeUndefined()
    c.set('a', { v: 1 })
    c.set('b', null)
    expect(c.get('a')).toEqual({ v: 1 })
    expect(c.get('b')).toBeNull()
    expect(c.get(null)).toBeUndefined()
    c.clear()
    expect(c.get('a')).toBeUndefined()
    expect(c.size).toBe(0)
  })

  test('holds to its budget, oldest out first', () => {
    const c = new AnswerCache<number>(1000)
    for (let i = 0; i < 100; i++) c.set(`key-${i}`, i)
    expect(c.size).toBeLessThan(20)
    expect(c.get('key-99')).toBe(99)
    expect(c.get('key-0')).toBeUndefined()
    c.set('big', 1, 5000) // heavier than the budget: kept alone
    expect(c.size).toBe(1)
  })
})
