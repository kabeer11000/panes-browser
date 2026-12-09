import { describe, expect, test } from 'bun:test'
import {
  ACTIONS,
  buildResults,
  inlineCompletion,
  isUrlLike,
  matchActions,
  homeOf,
  rankLocal,
  rankTabs,
  sectionOf
} from './search'
import type { Bookmark, HistoryEntry, TabInfo } from './types'

const NOW = Date.UTC(2026, 9, 29)
const DAY = 86_400_000

const visit = (id: number, url: string, title: string, daysAgo = 0): HistoryEntry => ({
  id,
  url,
  title,
  favicon: null,
  time: NOW - daysAgo * DAY
})
const mark = (id: number, url: string, title: string): Bookmark => ({
  id,
  url,
  title,
  favicon: null,
  time: NOW - 40 * DAY
})
const tab = (id: number, url: string, title: string, usedAt = 0): TabInfo => ({
  id,
  url,
  title,
  usedAt,
  favicon: null,
  loading: false,
  bookmarked: false,
  canGoBack: false,
  canGoForward: false
})

describe('isUrlLike', () => {
  test('addresses versus searches', () => {
    expect(isUrlLike('github.com/x')).toBe(true)
    expect(isUrlLike('localhost:3000')).toBe(true)
    expect(isUrlLike('how to cook rice')).toBe(false)
    expect(isUrlLike('cats')).toBe(false)
    expect(isUrlLike('')).toBe(false)
  })
})

describe('rankLocal', () => {
  const history = [
    visit(1, 'https://github.com/a', 'GitHub', 0),
    visit(2, 'https://github.com/a', 'GitHub', 1),
    visit(3, 'https://github.com/a', 'GitHub', 2),
    visit(4, 'https://news.example.com/github-story', 'A story about GitHub', 0),
    visit(5, 'https://old.example.org/', 'Old github mirror', 300)
  ]

  test('requires every token to match', () => {
    expect(rankLocal('github story', history, [], NOW, 10).map((s) => s.url)).toEqual([
      'https://news.example.com/github-story'
    ])
  })
  test('a host prefix beats a mention in the title or path: the site, then its page', () => {
    const urls = rankLocal('github', history, [], NOW, 10).map((s) => s.url)
    expect(urls.slice(0, 2)).toEqual(['https://github.com/', 'https://github.com/a'])
  })
  test('recent beats stale for the same kind of match', () => {
    const urls = rankLocal('github', history, [], NOW, 10).map((s) => s.url)
    expect(urls.indexOf('https://news.example.com/github-story')).toBeLessThan(
      urls.indexOf('https://old.example.org/')
    )
  })
  test('bookmarks are boosted and flagged', () => {
    const r = rankLocal('', history, [mark(1, 'https://old.example.org/', 'Old')], NOW, 10)
    expect(r.find((s) => s.url === 'https://old.example.org/')?.bookmark).toBe(true)
  })
  test('empty query returns the most frecent pages first', () => {
    expect(rankLocal('', history, [], NOW, 2)[0].url).toBe('https://github.com/a')
  })
  test('respects the limit', () => {
    expect(rankLocal('', history, [], NOW, 1)).toHaveLength(1)
  })
})

describe('rankLocal: sites', () => {
  // the reported case: a site used through many deep pages, never its front page
  const watch = Array.from({ length: 30 }, (_, i) =>
    visit(100 + i, `https://www.youtube.com/watch?v=${i}`, `Video ${i}`, i % 5)
  )
  const others = [
    visit(1, 'https://yourdictionary.com/word', 'You: definition', 0),
    visit(2, 'https://yourdictionary.com/word', 'You: definition', 0),
    visit(3, 'https://example.com/youth', 'Youth article', 0)
  ]

  test('typing the start of a site name puts the site itself first', () => {
    const r = rankLocal('you', [...watch, ...others], [], NOW, 10)
    expect(r[0].url).toBe('https://www.youtube.com/')
    expect(r[0].title).toBe('youtube.com')
  })

  test('no site fills the list: at most two rows per host', () => {
    const r = rankLocal('you', [...watch, ...others], [], NOW, 10)
    const yt = r.filter((s) => s.url.includes('youtube.com'))
    expect(yt).toHaveLength(2)
    expect(r.some((s) => s.url.includes('yourdictionary.com'))).toBe(true)
  })

  test('a visited front page is the site row, not a second row', () => {
    const r = rankLocal(
      'you',
      [...watch, visit(200, 'https://www.youtube.com/', 'YouTube', 0)],
      [],
      NOW,
      10
    )
    expect(r.filter((s) => s.url === 'https://www.youtube.com/')).toHaveLength(1)
    expect(r[0]).toMatchObject({ url: 'https://www.youtube.com/', title: 'YouTube' })
  })

  test('only a typed site name makes a site row', () => {
    const r = rankLocal('video', watch, [], NOW, 10)
    expect(r.some((s) => s.url === 'https://www.youtube.com/')).toBe(false)
    expect(
      rankLocal('you tube', watch, [], NOW, 10).some((s) => s.url === 'https://www.youtube.com/')
    ).toBe(false)
  })

  test('no site row for non-web addresses', () => {
    const r = rankLocal('c', [visit(1, 'file:///C:/notes.txt', 'Notes', 0)], [], NOW, 10)
    expect(r.map((s) => s.url)).toEqual(['file:///C:/notes.txt'])
  })
})

describe('buildResults: completion', () => {
  const local = rankLocal(
    'you',
    [visit(1, 'https://www.youtube.com/watch?v=1', 'V', 0)],
    [],
    NOW,
    10
  )
  test('the top row goes to the completed site name', () => {
    const r = buildResults({
      query: 'you',
      tabs: [],
      activeId: null,
      local,
      remote: [],
      engineName: 'Google',
      completion: 'youtube.com'
    })
    expect(r[0]).toMatchObject({
      kind: 'go',
      title: 'youtube.com',
      url: 'https://www.youtube.com/'
    })
  })
  test('without a completion it is a search', () => {
    const r = buildResults({
      query: 'you',
      tabs: [],
      activeId: null,
      local,
      remote: [],
      engineName: 'Google'
    })
    expect(r[0]).toMatchObject({ kind: 'search', title: 'you' })
  })
  test('a tab clearly meant stays first', () => {
    const r = buildResults({
      query: 'you',
      tabs: [tab(7, 'https://www.youtube.com/', 'YouTube', NOW)],
      activeId: null,
      local,
      remote: [],
      engineName: 'Google',
      now: NOW,
      completion: 'youtube.com'
    })
    expect(r[0].kind).toBe('tab')
    expect(r.some((x) => x.kind === 'go')).toBe(false)
    expect(r.some((x) => x.kind === 'go' && x.title === 'youtube.com')).toBe(false)
  })
})

describe('buildResults', () => {
  const tabs = [
    tab(1, 'https://github.com/rafay/panes', 'panes repo'),
    tab(2, 'https://youtube.com/', 'YouTube')
  ]
  const base = { tabs, activeId: 1, local: [], remote: [], engineName: 'DuckDuckGo' }

  test('typed text becomes a search at the top', () => {
    const r = buildResults({ ...base, query: 'cats' })
    expect(r[0]).toMatchObject({ kind: 'search', subtitle: 'Search DuckDuckGo' })
  })
  test('an address becomes a go-to at the top', () => {
    expect(buildResults({ ...base, query: 'github.com' })[0].kind).toBe('go')
  })
  test('open tabs matching the query are listed, others are not', () => {
    const r = buildResults({ ...base, query: 'tube' })
    expect(r.filter((x) => x.kind === 'tab').map((x) => x.tabId)).toEqual([2])
  })
  test('a page already open as a tab is not repeated from history', () => {
    const local = [
      { url: 'https://youtube.com/', title: 'YouTube', favicon: null, bookmark: false, score: 9 }
    ]
    const r = buildResults({ ...base, query: 'tube', local })
    expect(r.filter((x) => x.url === 'https://youtube.com/')).toHaveLength(1)
  })
  test('a suggestion equal to the query is dropped', () => {
    const r = buildResults({ ...base, query: 'cats', remote: ['cats', 'cats and dogs'] })
    expect(r.filter((x) => x.kind === 'suggestion').map((x) => x.title)).toEqual(['cats and dogs'])
  })
  test('actions match by keyword', () => {
    const r = buildResults({ ...base, query: 'prefer' })
    expect(r.some((x) => x.kind === 'action' && x.actionId === 'settings')).toBe(true)
  })
  test('the new features are reachable by name, above web suggestions, with their shortcut', () => {
    for (const [q, id, key] of [
      ['canvas', 'canvas', 'Ctrl+Shift+K'],
      ['chat', 'chat', 'Ctrl+Shift+L'],
      ['pdf', 'print', 'Ctrl+P'],
      ['ai', 'ai-settings', undefined]
    ] as const) {
      const r = buildResults({ ...base, query: q, remote: [`${q} one`, `${q} two`] })
      const at = r.findIndex((x) => x.actionId === id)
      expect(at).toBeGreaterThan(-1)
      expect(r[at].subtitle).toBe(key)
      expect(at).toBeLessThan(r.findIndex((x) => x.kind === 'suggestion'))
    }
  })
  test('empty query offers other tabs and actions, no search row', () => {
    const r = buildResults({ ...base, query: '' })
    expect(r.some((x) => x.kind === 'search' || x.kind === 'go')).toBe(false)
    expect(r.filter((x) => x.kind === 'tab').map((x) => x.tabId)).toEqual([2])
    expect(r.some((x) => x.kind === 'action')).toBe(true)
  })
  test('sections group results sensibly', () => {
    expect(sectionOf('search')).toBeNull()
    expect(sectionOf('history')).toBe(sectionOf('bookmark'))
  })
})

describe('rankTabs', () => {
  const H = 3_600_000
  const tabs = [
    tab(1, 'https://docs.google.com/d/1', 'Budget 2026 - Google Sheets', NOW - 1000),
    tab(2, 'https://github.com/rafay/panes', 'rafay/panes: a browser', NOW - 5 * H),
    tab(3, 'https://music.youtube.com/', 'YouTube Music', NOW - 2 * H),
    tab(4, 'https://news.example.com/github-story', 'A story about GitHub', NOW - 60_000)
  ]
  const ids = (q: string, active: number | null = 1): number[] =>
    rankTabs(tabs, q, active, NOW).tabs.map((t) => t.id)
  test('a site that starts with the word beats a mention, even one used more recently', () => {
    expect(ids('git')).toEqual([2, 4])
  })
  test('initials and camel humps find a tab', () => {
    expect(ids('ym')).toEqual([3])
    expect(ids('hub')).toContain(2)
  })
  test('every word must match; a loose in-order match still finds it', () => {
    expect(ids('github story')).toEqual([4])
    expect(ids('ytmsc')).toEqual([3])
    expect(ids('zzz')).toEqual([])
  })
  test('empty query: the tabs used last, newest first, not the one you are on', () => {
    expect(ids('')).toEqual([4, 3, 2])
  })
  test('strong when the best match is a site or word start, not when an address with a path is typed', () => {
    expect(rankTabs(tabs, 'github', 1, NOW).strong).toBe(true)
    expect(rankTabs(tabs, 'github.com', 1, NOW).strong).toBe(true)
    expect(rankTabs(tabs, 'github.com/x', 1, NOW).strong).toBe(false)
    expect(rankTabs(tabs, 'g', 1, NOW).strong).toBe(false)
    expect(rankTabs(tabs, 'ytmsc', 1, NOW).strong).toBe(false)
    expect(rankTabs(tabs, 'budget', 1, NOW).strong).toBe(false) // the tab you are on is not switched to
  })
  test('a strong tab goes above the search row, so Enter switches to it', () => {
    const r = buildResults({
      query: 'github',
      tabs,
      activeId: 1,
      local: [],
      remote: [],
      engineName: 'X',
      now: NOW
    })
    expect(r[0]).toMatchObject({ kind: 'tab', tabId: 2 })
    expect(r[1].kind).toBe('search')
    expect(r.filter((x) => x.tabId === 2)).toHaveLength(1)
  })
})

describe('inlineCompletion', () => {
  const local = [
    { url: 'https://github.com/a', title: 'GitHub', favicon: null, bookmark: false, score: 9 },
    { url: 'https://gitlab.com/', title: 'GitLab', favicon: null, bookmark: false, score: 5 }
  ]
  test('completes the site name and keeps what was typed', () => {
    expect(inlineCompletion('gith', local)).toBe('github.com')
    expect(inlineCompletion('GiTh', local)).toBe('GiTh' + 'ub.com')
  })
  test('needs a prefix of the host (one character is enough) and no spaces', () => {
    expect(inlineCompletion('g', local)).toBe('github.com')
    expect(inlineCompletion('', local)).toBeNull()
    expect(inlineCompletion('hub', local)).toBeNull()
    expect(inlineCompletion('git hub', local)).toBeNull()
  })
  test('nothing to add when the host is already typed', () => {
    expect(inlineCompletion('github.com', local)).toBeNull()
  })
})

describe('command bar actions', () => {
  test('ids and shortcuts are unique', () => {
    const ids = ACTIONS.map((a) => a.id)
    expect(new Set(ids).size).toBe(ids.length)
    const keys = ACTIONS.flatMap((a) => (a.shortcut ? [a.shortcut] : []))
    expect(new Set(keys).size).toBe(keys.length)
  })
  test('every action has a title and is found by its own title', () => {
    for (const a of ACTIONS) {
      expect(a.title.length).toBeGreaterThan(0)
      expect(matchActions(a.title, ACTIONS.length).map((x) => x.id)).toContain(a.id)
    }
  })
  test('the app actions a person would look for are all there', () => {
    for (const [q, id] of [
      ['reader', 'reader'],
      ['mute', 'mute'],
      ['duplicate', 'duplicate'],
      ['pin', 'pin'],
      ['close other', 'close-others'],
      ['save pdf', 'save-pdf'],
      ['picture', 'pip'],
      ['split', 'split'],
      ['downloads', 'downloads'],
      ['history', 'history'],
      ['tor', 'new-tor'],
      ['incognito', 'new-private'],
      ['ai settings', 'ai-settings'],
      ['appearance', 'settings-appearance'],
      ['board', 'canvas']
    ] as const) {
      expect(matchActions(q, ACTIONS.length).map((x) => x.id)).toContain(id)
    }
  })
  test('a title that starts with the word comes before one that only mentions it', () => {
    const ids = matchActions('tab', ACTIONS.length).map((x) => x.id)
    expect(ids.indexOf('new-tab')).toBeLessThan(ids.indexOf('settings-tabs'))
    expect(ids.indexOf('settings-tabs')).toBeGreaterThan(-1)
  })
  test('nothing matches an empty query and the list is capped', () => {
    expect(matchActions('  ', 5)).toEqual([])
    expect(matchActions('tab', 2)).toHaveLength(2)
  })
})

describe('actions with AI off', () => {
  test('chat and ask about selection are left out; AI settings stay to turn it on', () => {
    const off = (q: string): string[] => matchActions(q, 50, false).map((a) => a.id)
    expect(off('chat')).not.toContain('chat')
    expect(off('ask')).not.toContain('ask-selection')
    expect(off('ai')).toContain('ai-settings')
    expect(matchActions('chat', 50).map((a) => a.id)).toContain('chat')
  })
})

describe('actions hidden where they make no sense', () => {
  const base = { tabs: [], activeId: null, local: [], remote: [], engineName: 'Google' }
  test('on the board, "Canvas view" is not offered, typed or not', () => {
    const typed = buildResults({ ...base, query: 'canvas', hide: ['canvas'] })
    expect(typed.some((r) => r.actionId === 'canvas')).toBe(false)
    const empty = buildResults({ ...base, query: '', hide: ['canvas'] })
    const actions = empty.filter((r) => r.kind === 'action').map((r) => r.actionId)
    expect(actions).not.toContain('canvas')
    expect(actions).toHaveLength(3)
  })
  test('elsewhere it is', () => {
    expect(buildResults({ ...base, query: 'canvas' }).some((r) => r.actionId === 'canvas')).toBe(
      true
    )
  })
})

describe('rankTabs: an address typed is loaded, not a tab that shares a word with it', () => {
  const tab = (id: number, url: string, title: string): TabInfo =>
    ({ id, url, title, usedAt: 1, favicon: null }) as unknown as TabInfo
  const tabs = [
    tab(1, 'https://example.com/', 'Example Domain'),
    tab(2, 'https://github.com/', 'GitHub')
  ]
  test('example.org does not make the example.com tab the Enter pick', () => {
    expect(rankTabs(tabs, 'example.org', null, 2).strong).toBe(false)
  })
  test('the address of an open tab still switches to it', () => {
    expect(rankTabs(tabs, 'github.com', null, 2).strong).toBe(true)
  })
  test('words still pick a tab', () => {
    expect(rankTabs(tabs, 'github', null, 2).strong).toBe(true)
  })
})

describe('the home of a site', () => {
  const deepTab = tab(9, 'https://www.youtube.com/watch?v=abc', 'A video - YouTube', NOW)
  const videos = Array.from({ length: 20 }, (_, i) =>
    visit(300 + i, `https://www.youtube.com/watch?v=${i}`, `Video ${i} - YouTube`, 0)
  )

  const youFor = (activeId: number | null): ReturnType<typeof buildResults> => {
    const local = rankLocal('you', videos, [], NOW, 10)
    return buildResults({
      query: 'you',
      tabs: [deepTab],
      activeId,
      local,
      remote: [],
      engineName: 'Google',
      now: NOW,
      completion: inlineCompletion('you', local)
    })
  }
  test('typing "you" while on the video yourself: youtube.com first', () => {
    expect(youFor(9)[0]).toMatchObject({ kind: 'go', url: 'https://www.youtube.com/' })
  })
  test('typing "you" with a video open in another tab: switch to it, the home right under it (no second copy)', () => {
    const r = youFor(null)
    expect(r[0]).toMatchObject({ kind: 'tab', tabId: 9 })
    expect(r[1]).toMatchObject({ kind: 'go', url: 'https://www.youtube.com/' })
    expect(r.filter((x) => x.kind === 'tab' && x.tabId === 9)).toHaveLength(1)
  })

  test('a tab already on the home is switched to, not opened again', () => {
    const local = rankLocal('you', videos, [], NOW, 10)
    const r = buildResults({
      query: 'you',
      tabs: [tab(4, 'https://www.youtube.com/', 'YouTube', NOW)],
      activeId: null,
      local,
      remote: [],
      engineName: 'Google',
      now: NOW,
      completion: 'youtube.com'
    })
    expect(r[0]).toMatchObject({ kind: 'tab', tabId: 4 })
  })

  const chats = Array.from({ length: 25 }, (_, i) =>
    visit(400 + i, `https://gemini.google.com/app/${(1000 + i).toString(16)}`, `Chat ${i}`, i % 3)
  )

  test('"gem" with only chats visited: the front page (Gemini sends it on to a new chat), not a chat', () => {
    const local = rankLocal('gem', chats, [], NOW, 10)
    expect(local[0]).toMatchObject({ url: 'https://gemini.google.com/', site: true })
    const r = buildResults({
      query: 'gem',
      tabs: [],
      activeId: null,
      local,
      remote: [],
      engineName: 'Google',
      completion: inlineCompletion('gem', local)
    })
    expect(r[0]).toMatchObject({ kind: 'go', url: 'https://gemini.google.com/' })
  })

  test('"gem" with the new-chat page visited: that page is the home', () => {
    const local = rankLocal(
      'gem',
      [...chats, visit(500, 'https://gemini.google.com/app', 'Gemini', 2)],
      [],
      NOW,
      10
    )
    expect(local[0]).toMatchObject({ url: 'https://gemini.google.com/app', title: 'Gemini' })
    expect(local.filter((s) => s.url.startsWith('https://gemini.google.com/app/'))).toHaveLength(1)
  })

  test('homeOf: the front page, a page with visits under it, or none', () => {
    expect(homeOf(['/', '/app'], ['/app/1', '/app/2'])).toBe('/')
    expect(homeOf(['/app', '/settings'], ['/app/1', '/app/2', '/settings'])).toBe('/app')
    expect(homeOf(['/settings'], ['/app/1', '/app/2'])).toBeNull()
    expect(homeOf(['/app'], ['/app/1'])).toBeNull() // one page under it is not a pattern
    expect(homeOf([], ['/watch'])).toBeNull()
  })
})

describe('the split view in search', () => {
  const tabs = [
    tab(1, 'https://mail.example.com/', 'Mail'),
    tab(2, 'https://docs.example.com/', 'Docs'),
    tab(3, 'https://news.example.org/', 'News')
  ]
  const input = { tabs, local: [], remote: [], engineName: 'Google', now: 0 }
  test('offered as one row while another tab is in front, picking its first tab', () => {
    const row = buildResults({ ...input, query: '', activeId: 3, split: [1, 2] }).find(
      (x) => x.id === 'split:1+2'
    )
    expect(row).toMatchObject({ kind: 'tab', tabId: 1, subtitle: 'Split view' })
    expect(row?.title).toContain('Mail')
    expect(row?.title).toContain('Docs')
  })
  test('found by a word of either of its tabs, not by a word of neither', () => {
    const has = (query: string): boolean =>
      buildResults({ ...input, query, activeId: 3, split: [1, 2] }).some(
        (x) => x.id === 'split:1+2'
      )
    expect(has('docs')).toBe(true)
    expect(has('mail')).toBe(true)
    expect(has('news')).toBe(false)
  })
  test('not offered while it is in front', () => {
    const r = buildResults({ ...input, query: '', activeId: 1, split: [1, 2] })
    expect(r.some((x) => x.id.startsWith('split:'))).toBe(false)
  })
})
