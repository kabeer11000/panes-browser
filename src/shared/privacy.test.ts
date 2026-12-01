import { describe, expect, test } from 'bun:test'
import {
  boostKey,
  frontKind,
  isLocalAddress,
  KindSites,
  kindFlags,
  opensInNormalTab,
  otherKindLinkItem,
  paletteKind,
  PerKind,
  previewStartsLive,
  remoteSuggestAllowed
} from './privacy'

const NORMAL = { private: false, tor: false }
const PRIVATE = { private: true, tor: false }
const TOR = { private: true, tor: true }

describe('remoteSuggestAllowed', () => {
  test('a Tor or private page never sends what is typed to the search engine', () => {
    expect(remoteSuggestAllowed('tor', 'tor')).toBe(false)
    expect(remoteSuggestAllowed('private', 'private')).toBe(false)
  })
  test('the main process refuses when a private page is in front, whatever the window says', () => {
    expect(remoteSuggestAllowed('normal', 'tor')).toBe(false)
    expect(remoteSuggestAllowed('normal', 'private')).toBe(false)
  })
  test('a caller that does not say which kind of page it types for is refused', () => {
    expect(remoteSuggestAllowed(undefined, 'normal')).toBe(false)
    expect(remoteSuggestAllowed('', 'normal')).toBe(false)
  })
  test('a normal page in front of a normal palette gets suggestions', () => {
    expect(remoteSuggestAllowed('normal', 'normal')).toBe(true)
  })
})

describe('paletteKind', () => {
  test('on the board with no card picked it is a new card: normal, whatever tab is active behind the board', () => {
    expect(paletteKind({ onBoard: true, target: undefined, active: TOR })).toBe('normal')
    expect(paletteKind({ onBoard: true, target: null, active: PRIVATE })).toBe('normal')
  })
  test("on the board, a card's own tab decides", () => {
    expect(paletteKind({ onBoard: true, target: TOR, active: NORMAL })).toBe('tor')
    expect(paletteKind({ onBoard: true, target: NORMAL, active: TOR })).toBe('normal')
  })
  test('in the tab view, the active tab decides', () => {
    expect(paletteKind({ onBoard: false, active: PRIVATE })).toBe('private')
    expect(paletteKind({ onBoard: false, active: null })).toBe('normal')
  })
})

describe('frontKind', () => {
  test('the tab view follows the active tab (the focused pane)', () => {
    expect(
      frontKind({ canvasMode: false, previewOpen: false, previewKind: 'normal', activeKind: 'tor' })
    ).toBe('tor')
  })
  test('the board with no preview is normal, even with a Tor tab active behind it', () => {
    expect(
      frontKind({ canvasMode: true, previewOpen: false, previewKind: 'normal', activeKind: 'tor' })
    ).toBe('normal')
  })
  test("the board's preview decides while it is open", () => {
    expect(
      frontKind({
        canvasMode: true,
        previewOpen: true,
        previewKind: 'private',
        activeKind: 'normal'
      })
    ).toBe('private')
    expect(
      frontKind({ canvasMode: true, previewOpen: true, previewKind: 'normal', activeKind: 'tor' })
    ).toBe('normal')
  })
})

describe('kindFlags and otherKindLinkItem', () => {
  test('a new page keeps the kind it was opened from', () => {
    expect(kindFlags('normal')).toEqual(NORMAL)
    expect(kindFlags('private')).toEqual(PRIVATE)
    expect(kindFlags('tor')).toEqual(TOR)
  })
  test('a Tor page offers a new Tor tab, never a private one (that would leave Tor)', () => {
    expect(otherKindLinkItem('tor')).toEqual({ label: 'Open link in new Tor tab', kind: 'tor' })
    expect(otherKindLinkItem('normal').kind).toBe('private')
    expect(otherKindLinkItem('private').kind).toBe('private')
  })
})

describe('opensInNormalTab', () => {
  test("Panes' own pages typed in a private or Tor tab open in a normal tab", () => {
    expect(opensInNormalTab('panes://settings', 'tor')).toBe(true)
    expect(opensInNormalTab('panes://history/', 'private')).toBe(true)
    expect(opensInNormalTab('PANES://Passwords', 'tor')).toBe(true)
  })
  test('the error page and the reader stay in the tab they belong to', () => {
    expect(opensInNormalTab('panes://error/?url=x', 'tor')).toBe(false)
    expect(opensInNormalTab('panes://reader', 'private')).toBe(false)
  })
  test('web pages and normal tabs are left alone', () => {
    expect(opensInNormalTab('https://example.com', 'tor')).toBe(false)
    expect(opensInNormalTab('panes://settings', 'normal')).toBe(false)
  })
})

describe('previewStartsLive', () => {
  const base = { reader: true, call: false, unreadable: false, savedLive: false }
  test('a private or Tor card always opens live (the reader has nothing for it)', () => {
    expect(previewStartsLive({ ...base, kind: 'private' })).toBe(true)
    expect(previewStartsLive({ ...base, kind: 'private', forceLive: false })).toBe(true)
  })
  test('a normal page keeps the old rule', () => {
    expect(previewStartsLive({ ...base, kind: 'page' })).toBe(false)
    expect(previewStartsLive({ ...base, kind: 'page', reader: false })).toBe(true)
    expect(previewStartsLive({ ...base, kind: 'page', savedLive: true })).toBe(true)
    expect(previewStartsLive({ ...base, kind: 'page', forceLive: true })).toBe(true)
    expect(previewStartsLive({ ...base, kind: 'page', savedLive: true, forceLive: false })).toBe(
      false
    )
  })
})

describe('isLocalAddress', () => {
  test('loopback in every spelling the browser accepts', () => {
    for (const u of [
      'http://127.0.0.1:11434/',
      'http://localhost/',
      'http://api.localhost/',
      'http://[::1]/',
      'http://0.0.0.0/',
      'http://2130706433/', // 127.0.0.1 as one number
      'http://0x7f.1/',
      'http://[::ffff:127.0.0.1]/',
      'ws://127.0.0.1:9000/',
      'http://localhost./'
    ])
      expect(isLocalAddress(u)).toBe(true)
  })
  test('private and link-local networks and local names', () => {
    for (const u of [
      'http://10.0.0.1/',
      'http://172.16.0.1/',
      'http://172.31.255.255/',
      'http://192.168.1.1/',
      'http://169.254.169.254/',
      'http://100.64.0.1/',
      'http://[fd00::1]/',
      'http://[fe80::1]/',
      'http://printer.local/',
      'http://nas.home.arpa/'
    ])
      expect(isLocalAddress(u)).toBe(true)
  })
  test('public addresses and onion services pass', () => {
    for (const u of [
      'https://example.com/',
      'http://172.32.0.1/',
      'http://8.8.8.8/',
      'http://[2001:db8::1]/',
      'http://expyuzz4wqqyqhjn.onion/',
      'panes://settings',
      'not a url'
    ])
      expect(isLocalAddress(u)).toBe(false)
  })
})

describe('PerKind and KindSites', () => {
  test('each kind has its own, made on first use and dropped as a whole', () => {
    const p = new PerKind(() => new Set<string>())
    p.of('tor').add('a.com')
    expect(p.of('private').has('a.com')).toBe(false)
    expect(p.of('tor').has('a.com')).toBe(true)
    p.reset('tor')
    expect(p.peek('tor')).toBeUndefined()
    expect(p.of('tor').size).toBe(0)
  })
  test('site choices of a kind never reach the other kind and are gone once it is done', () => {
    const s = new KindSites()
    s.update('private', { siteZoom: { 'a.com': 2 }, mutedSites: ['b.com'] })
    expect(s.of('tor').siteZoom).toEqual({})
    expect(s.of('private').siteZoom['a.com']).toBe(2)
    s.of('tor').boosts[boostKey(1, 'a.com')] = {} as never
    s.reset('private')
    expect(s.of('private').mutedSites).toEqual([])
    expect(Object.keys(s.of('tor').boosts)).toEqual(['1 a.com'])
  })
})
