import { describe, expect, test } from 'bun:test'
import {
  linkOrigin,
  preloadAllowed,
  PreconnectThrottle,
  PRECONNECT_BURST,
  PRECONNECT_EVERY_MS,
  typedOrigin
} from './prefetch'

describe('linkOrigin', () => {
  const page = 'https://news.example.com/item?id=1'
  test('another site: its origin', () => {
    expect(linkOrigin('https://other.org/a/b?c#d', page)).toBe('https://other.org')
    expect(linkOrigin('http://other.org:8080/', page)).toBe('http://other.org:8080')
  })
  test('the page own site: nothing to gain', () => {
    expect(linkOrigin('/item?id=2', page)).toBeNull()
    expect(linkOrigin('https://news.example.com/x', page)).toBeNull()
    expect(linkOrigin('#top', page)).toBeNull()
  })
  test('a subdomain or another scheme is another origin', () => {
    expect(linkOrigin('https://example.com/', page)).toBe('https://example.com')
    expect(linkOrigin('http://news.example.com/', page)).toBe('http://news.example.com')
  })
  test('not web addresses', () => {
    expect(linkOrigin('mailto:a@b.c', page)).toBeNull()
    expect(linkOrigin('javascript:void(0)', page)).toBeNull()
    expect(linkOrigin('tel:123', page)).toBeNull()
    expect(linkOrigin('ftp://files.example.com/', page)).toBeNull()
    expect(linkOrigin('http://[bad', page)).toBeNull()
  })
  test('a page with no address of its own', () => {
    expect(linkOrigin('https://a.org/', 'about:blank')).toBe('https://a.org')
    expect(linkOrigin('/x', 'about:blank')).toBeNull()
  })
})

describe('typedOrigin', () => {
  test('web addresses', () => {
    expect(typedOrigin('https://github.com/electron', true)).toBe('https://github.com')
    expect(typedOrigin('https://duckduckgo.com/?q=a%20b', false)).toBe('https://duckduckgo.com')
  })
  test('http: is asked over https: first with HTTPS-first on', () => {
    expect(typedOrigin('http://example.com/a', true)).toBe('https://example.com')
    expect(typedOrigin('http://example.com/a', false)).toBe('http://example.com')
  })
  test('local addresses stay on http:', () => {
    expect(typedOrigin('http://localhost:5173/', true)).toBe('http://localhost:5173')
    expect(typedOrigin('http://192.168.1.1/', true)).toBe('http://192.168.1.1')
  })
  test('anything else: null', () => {
    expect(typedOrigin('file:///C:/a.txt', true)).toBeNull()
    expect(typedOrigin('panes://settings', true)).toBeNull()
    expect(typedOrigin('about:blank', true)).toBeNull()
    expect(typedOrigin('', true)).toBeNull()
    expect(typedOrigin('not a url', true)).toBeNull()
  })
})

describe('preloadAllowed', () => {
  test('only normal tabs with the setting on', () => {
    expect(preloadAllowed({ setting: true, private: false, tor: false })).toBe(true)
    expect(preloadAllowed({ setting: false, private: false, tor: false })).toBe(false)
    expect(preloadAllowed({ setting: true, private: true, tor: false })).toBe(false)
    expect(preloadAllowed({ setting: true, private: false, tor: true })).toBe(false)
    expect(preloadAllowed({ setting: true, private: true, tor: true })).toBe(false)
  })
})

describe('PreconnectThrottle', () => {
  test('one connection per origin per window', () => {
    const t = new PreconnectThrottle()
    expect(t.allow('https://a.org', 0)).toBe(true)
    expect(t.allow('https://a.org', 1)).toBe(false)
    expect(t.allow('https://a.org', PRECONNECT_EVERY_MS - 1)).toBe(false)
    expect(t.allow('https://a.org', PRECONNECT_EVERY_MS)).toBe(true)
  })
  test('a burst of origins is capped, then frees up', () => {
    const t = new PreconnectThrottle()
    for (let i = 0; i < PRECONNECT_BURST; i++) expect(t.allow(`https://s${i}.org`, i)).toBe(true)
    expect(t.allow('https://late.org', PRECONNECT_BURST)).toBe(false)
    // the first one ages out first
    expect(t.allow('https://late.org', PRECONNECT_EVERY_MS)).toBe(true)
    expect(t.allow('https://later.org', PRECONNECT_EVERY_MS)).toBe(false)
  })
  test('custom limits', () => {
    const t = new PreconnectThrottle(100, 1)
    expect(t.allow('a', 0)).toBe(true)
    expect(t.allow('b', 50)).toBe(false)
    expect(t.allow('b', 100)).toBe(true)
  })
})
