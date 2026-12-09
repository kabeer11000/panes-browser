import type { Bookmark, HistoryEntry, TabInfo } from './types'
import { displayHost, resolveInput } from './url'

export type ResultKind =
  'go' | 'search' | 'tab' | 'bookmark' | 'history' | 'similar' | 'suggestion' | 'action'

export interface SearchResult {
  id: string
  kind: ResultKind
  title: string
  subtitle?: string
  favicon?: string | null
  url?: string
  tabId?: number
  actionId?: string
  /** A history row that can be removed from the history from here (not a bookmark, not a whole-site row). */
  forgettable?: boolean
}

/** A page from history or bookmarks that matches what was typed, with its ranking score. */
export interface LocalSuggestion {
  url: string
  title: string
  favicon: string | null
  bookmark: boolean
  score: number
  /** A row for a whole site (rankLocal's site rows), not one address. */
  site?: boolean
}

export interface SearchAction {
  id: string
  title: string
  keywords: string
  /** Shown beside the title, as the menus show it. */
  shortcut?: string
}

/**
 * Every app action, in the order the empty command bar offers them (the first three). Each is reachable by typing part
 * of its title or a keyword. Shortcuts shown here must match main/tabs.ts handleKey (search.test.ts checks they are
 * unique). Ids not handled by the window's own UI (App.tsx onAction) go to TabManager.runAction.
 */
export const ACTIONS: SearchAction[] = [
  {
    id: 'settings',
    title: 'Open settings',
    keywords: 'settings preferences options theme',
    shortcut: 'Ctrl+,'
  },
  {
    id: 'canvas',
    title: 'Canvas view',
    keywords: 'canvas board overview tabs frames map new board',
    shortcut: 'Ctrl+Shift+K'
  },
  {
    id: 'chat',
    title: 'Open chat',
    keywords: 'chat ask ai assistant question',
    shortcut: 'Ctrl+Shift+L'
  },
  { id: 'new-tab', title: 'New tab', keywords: 'new tab open blank', shortcut: 'Ctrl+T' },
  { id: 'tour', title: 'Take the tour', keywords: 'tour guide help how to use learn start' },
  {
    id: 'new-private',
    title: 'New private tab',
    keywords: 'private incognito window new tab',
    shortcut: 'Ctrl+Shift+N'
  },
  { id: 'new-tor', title: 'New Tor tab', keywords: 'tor onion anonymous private window new tab' },
  {
    id: 'reopen',
    title: 'Reopen closed tab',
    keywords: 'reopen restore undo closed tab',
    shortcut: 'Ctrl+Shift+T'
  },
  { id: 'close-tab', title: 'Close tab', keywords: 'close tab', shortcut: 'Ctrl+W' },
  {
    id: 'close-others',
    title: 'Close other tabs',
    keywords: 'close other tabs everything else'
  },
  {
    id: 'duplicate',
    title: 'Duplicate tab',
    keywords: 'duplicate copy clone tab'
  },
  {
    id: 'pin',
    title: 'Pin or unpin tab',
    keywords: 'pin unpin tab pinned'
  },
  {
    id: 'mute',
    title: 'Mute or unmute tab',
    keywords: 'mute unmute sound audio silence tab',
    shortcut: 'Ctrl+M'
  },
  {
    id: 'ask-selection',
    title: 'Ask about selection',
    keywords: 'ask explain translate summarise summarize selected text ai',
    shortcut: 'Ctrl+Shift+Y'
  },
  {
    id: 'circle',
    title: 'Circle to search',
    keywords: 'circle search lens lasso select region screen picture image copy text ocr',
    shortcut: 'Ctrl+Shift+S'
  },
  {
    id: 'reader',
    title: 'Reader mode',
    keywords: 'reader mode read article simplify clean distraction',
    shortcut: 'Ctrl+Shift+E'
  },
  { id: 'find', title: 'Find in page', keywords: 'find search text page', shortcut: 'Ctrl+F' },
  {
    id: 'bookmark',
    title: 'Bookmark this page',
    keywords: 'bookmark save star favourite favorite page',
    shortcut: 'Ctrl+D'
  },
  { id: 'reload', title: 'Reload page', keywords: 'reload refresh', shortcut: 'Ctrl+R' },
  {
    id: 'hard-reload',
    title: 'Reload ignoring cache',
    keywords: 'hard reload refresh cache',
    shortcut: 'Ctrl+Shift+R'
  },
  {
    id: 'split',
    title: 'Toggle split view',
    keywords: 'split view panes tile',
    shortcut: 'Ctrl+\\'
  },
  {
    id: 'pip',
    title: 'Picture in picture',
    keywords: 'picture pip video float window',
    shortcut: 'Alt+P'
  },
  { id: 'fullscreen', title: 'Full screen', keywords: 'fullscreen full screen', shortcut: 'F11' },
  { id: 'zoom-in', title: 'Zoom in', keywords: 'zoom in bigger larger', shortcut: 'Ctrl+=' },
  { id: 'zoom-out', title: 'Zoom out', keywords: 'zoom out smaller', shortcut: 'Ctrl+-' },
  {
    id: 'zoom-reset',
    title: 'Reset zoom',
    keywords: 'zoom reset actual size 100',
    shortcut: 'Ctrl+0'
  },
  { id: 'print', title: 'Print', keywords: 'print page pdf export', shortcut: 'Ctrl+P' },
  {
    id: 'save-pdf',
    title: 'Save page as PDF',
    keywords: 'save page pdf export document print'
  },
  {
    id: 'save-page',
    title: 'Save page',
    keywords: 'save page as html mhtml file download offline',
    shortcut: 'Ctrl+S'
  },
  { id: 'qr-code', title: 'QR code for this page', keywords: 'qr code scan phone share link' },
  { id: 'open-file', title: 'Open file', keywords: 'open file local pdf image' },
  {
    id: 'view-source',
    title: 'View page source',
    keywords: 'view page source html code',
    shortcut: 'Ctrl+U'
  },
  {
    id: 'devtools',
    title: 'Developer tools',
    keywords: 'developer tools devtools inspect console',
    shortcut: 'F12'
  },
  {
    id: 'ai-settings',
    title: 'AI settings',
    keywords: 'ai settings model local cloud assistant titles'
  },
  { id: 'ai-setup', title: 'Set up AI', keywords: 'ai set up setup onboarding local cloud model' },
  { id: 'history', title: 'Open history', keywords: 'history recent visited', shortcut: 'Ctrl+H' },
  {
    id: 'bookmarks',
    title: 'Open bookmarks',
    keywords: 'bookmarks saved favourites favorites',
    shortcut: 'Ctrl+Shift+O'
  },
  { id: 'downloads', title: 'Open downloads', keywords: 'downloads files', shortcut: 'Ctrl+J' },
  {
    id: 'screen-time',
    title: 'Screen time',
    keywords: 'screen time usage digital health wellbeing limits how long sites'
  },
  { id: 'passwords', title: 'Open passwords', keywords: 'passwords logins credentials' },
  {
    id: 'privacy',
    title: 'Private and Tor',
    keywords: 'private tor privacy incognito page'
  },
  { id: 'software', title: 'About and updates', keywords: 'about updates version software' },
  {
    id: 'settings-search',
    title: 'Settings: search engine',
    keywords: 'settings search engine default'
  },
  {
    id: 'settings-appearance',
    title: 'Settings: appearance',
    keywords: 'settings appearance theme accent colour color dark light'
  },
  {
    id: 'settings-tabs',
    title: 'Settings: tabs layout',
    keywords: 'settings tabs layout vertical horizontal sidebar'
  },
  {
    id: 'settings-downloads',
    title: 'Settings: downloads',
    keywords: 'settings downloads folder ask where'
  },
  {
    id: 'settings-privacy',
    title: 'Settings: privacy',
    keywords: 'settings privacy tracking permissions'
  },
  {
    id: 'settings-clear-data',
    title: 'Clear browsing data',
    keywords: 'clear browsing data history cookies cache delete',
    shortcut: 'Ctrl+Shift+Delete'
  },
  {
    id: 'grid',
    title: 'Tab overview',
    keywords: 'tab overview grid task view all tabs',
    shortcut: 'Ctrl+Shift+A'
  },
  {
    id: 'stack',
    title: 'Tab stack',
    keywords: 'tab stack switch recent tabs flip',
    shortcut: 'Ctrl+Shift+Space'
  },
  { id: 'new-space', title: 'New space', keywords: 'space workspace group profile' },
  {
    id: 'sidebar',
    title: 'Toggle sidebar',
    keywords: 'sidebar hide show collapse',
    shortcut: 'Ctrl+B'
  },
  {
    id: 'save-session',
    title: 'Save all tabs as a session',
    keywords: 'save session tabs dump export',
    shortcut: 'Ctrl+Shift+D'
  },
  { id: 'welcome', title: 'Welcome tour', keywords: 'welcome tour intro help' },
  { id: 'feedback', title: 'Send feedback', keywords: 'feedback bug report email' }
]

/** Actions that talk to the AI: left out while AI is off (its settings and setup stay, to turn it on). */
export const AI_ACTIONS: readonly string[] = ['chat', 'ask-selection']

/** Actions whose title or keywords hold every typed word, the ones whose title starts with one first. */
export function matchActions(query: string, limit: number, ai = true): SearchAction[] {
  const tokens = tokensOf(query)
  if (tokens.length === 0) return []
  const hits = ACTIONS.filter(
    (a) => (ai || !AI_ACTIONS.includes(a.id)) && hasAll(`${a.title} ${a.keywords}`, tokens)
  )
  const rank = (a: SearchAction): number =>
    a.title
      .toLowerCase()
      .split(/\W+/)
      .some((w) => w.startsWith(tokens[0]))
      ? 0
      : 1
  return hits
    .map((a, i) => ({ a, i }))
    .sort((x, y) => rank(x.a) - rank(y.a) || x.i - y.i)
    .map((x) => x.a)
    .slice(0, limit)
}

const MAX_TABS = 3
const MAX_ACTIONS = 5
const MAX_REMOTE = 5
const MAX_SIMILAR = 3
const DAY_MS = 86_400_000

const tokensOf = (q: string): string[] => q.toLowerCase().split(/\s+/).filter(Boolean)
const hasAll = (text: string, tokens: string[]): boolean => {
  const t = text.toLowerCase()
  return tokens.every((tok) => t.includes(tok))
}

/** The words of a title, camel humps split too ("GitHub" gives git, hub), lower-cased. */
const wordsOf = (text: string): string[] =>
  text
    .replace(/([a-z])([A-Z])/g, '$1 $2')
    .toLowerCase()
    .split(/[^\p{L}\p{N}]+/u)
    .filter(Boolean)

/** Every letter of `tok` appears in `text`, in order (a loose, typo-tolerant match). */
const inOrder = (text: string, tok: string): boolean => {
  let i = 0
  for (const ch of text) if (ch === tok[i] && ++i === tok.length) return true
  return false
}

/** A tab's match for one typed word: how good (0: none). A site or word that starts with it beats a mention. */
function tokenScore(
  tok: string,
  host: string,
  words: string[],
  title: string,
  url: string
): number {
  if (host.startsWith(tok) || host.split('.').some((p) => p.startsWith(tok))) return 10
  if (words.some((w) => w.startsWith(tok))) return 8
  const initials = words.map((w) => w[0]).join('')
  if (tok.length >= 2 && initials[0] === tok[0] && inOrder(initials, tok)) return 6 // initials, in order: "gh" for GitHub, "ym" for YouTube Music
  if (title.includes(tok) || host.includes(tok)) return 5
  if (url.includes(tok)) return 3
  if (tok.length >= 3 && (inOrder(host, tok) || inOrder(title, tok))) return 1
  return 0
}

/** Match quality at or above which a tab is what was meant: it goes above the search row, so Enter switches to it. */
const STRONG_PER_TOKEN = 8

/**
 * Open tabs matching the query, best first: every typed word must match (see tokenScore), and among equal matches
 * the one used last wins. Empty query: the tabs used last, newest first. `strong`: the best is clearly what was meant.
 */
export function rankTabs(
  tabs: readonly TabInfo[],
  query: string,
  activeId: number | null,
  now: number
): { tabs: TabInfo[]; strong: boolean } {
  const tokens = tokensOf(query)
  const recency = (t: TabInfo): number =>
    t.usedAt > 0 ? 3 * Math.exp(-Math.max(0, now - t.usedAt) / (6 * 3_600_000)) : 0
  const scored = tabs
    .filter((t) => t.url && (t.id !== activeId || tokens.length > 0))
    .map((t) => {
      const host = displayHost(t.url).toLowerCase()
      const title = t.title.toLowerCase()
      const words = wordsOf(t.title)
      let match = 0
      for (const tok of tokens) {
        const m = tokenScore(tok, host, words, title, t.url.toLowerCase())
        if (m === 0) return null
        match += m
      }
      return { t, match, score: match + recency(t) }
    })
    .filter((x) => x !== null)
    .sort((a, b) => b.score - a.score || b.t.usedAt - a.t.usedAt)
  const best = scored[0]
  // an address typed (example.org): a tab is what was meant only if it is on that site. A tab that merely shares a
  // word with it ("Example Domain" on example.com) took Enter, and the address typed never loaded
  const typed = isUrlLike(query.trim())
    ? displayHost(resolveInput(query.trim(), '')).toLowerCase()
    : ''
  const onTyped = (t: TabInfo): boolean => {
    const h = displayHost(t.url).toLowerCase()
    return h === typed || h.endsWith('.' + typed) || typed.endsWith('.' + h)
  }
  return {
    tabs: scored.map((x) => x.t),
    strong:
      !!best &&
      (!typed || onTyped(best.t)) &&
      tokens.length > 0 &&
      query.trim().length >= 2 &&
      best.t.id !== activeId &&
      best.match >= STRONG_PER_TOKEN * tokens.length &&
      !/[/:]/.test(query) // a full address typed (scheme or path) is meant to be loaded
  }
}

/** True when the text would be loaded as an address rather than searched for. */
export function isUrlLike(input: string): boolean {
  const probe = 'SEARCH:'
  const r = resolveInput(input, probe)
  return r !== '' && !r.startsWith(probe)
}

/**
 * Pages worth jumping to: history grouped by address, scored by how well they match and by
 * frecency (visit count and recency), with a boost for bookmarks. Empty query = most frecent.
 */
export function rankLocal(
  query: string,
  history: HistoryEntry[],
  bookmarks: Bookmark[],
  now: number,
  limit: number
): LocalSuggestion[] {
  const tokens = tokensOf(query)
  const pages = new Map<
    string,
    { title: string; favicon: string | null; visits: number; last: number; bookmark: boolean }
  >()
  for (const h of history) {
    const p = pages.get(h.url)
    if (p) {
      p.visits++
      p.last = Math.max(p.last, h.time)
      p.title ||= h.title
      p.favicon ??= h.favicon
    } else {
      pages.set(h.url, {
        title: h.title,
        favicon: h.favicon,
        visits: 1,
        last: h.time,
        bookmark: false
      })
    }
  }
  for (const b of bookmarks) {
    const p = pages.get(b.url)
    if (p) p.bookmark = true
    else
      pages.set(b.url, {
        title: b.title,
        favicon: b.favicon,
        visits: 0,
        last: b.time,
        bookmark: true
      })
  }

  const ranked: LocalSuggestion[] = []
  for (const [url, p] of pages) {
    const host = displayHost(url)
    const hay = `${p.title} ${url}`
    if (tokens.length > 0 && !hasAll(hay, tokens)) continue
    let match = 0
    for (const tok of tokens) {
      if (host.startsWith(tok)) match += 50
      else if (
        p.title
          .toLowerCase()
          .split(/\W+/)
          .some((w) => w.startsWith(tok))
      )
        match += 30
      else match += 10
    }
    const ageDays = (now - p.last) / DAY_MS
    const recency = 25 * Math.exp(-ageDays / 14) // fades over a couple of weeks
    const frequency = Math.log2(1 + p.visits) * 6
    const score = match + recency + frequency + (p.bookmark ? 15 : 0)
    ranked.push({ url, title: p.title || host, favicon: p.favicon, bookmark: p.bookmark, score })
  }
  ranked.push(...siteRows(tokens, pages, now))
  return perHost(
    ranked.sort((a, b) => b.score - a.score),
    MAX_PER_HOST
  ).slice(0, limit)
}

/** No site fills the list: at most this many rows from one host (its site row included). */
const MAX_PER_HOST = 2
/** A site row sits above every page of its own site that matches as well. */
const SITE_BONUS = 20

type Page = {
  title: string
  favicon: string | null
  visits: number
  last: number
  bookmark: boolean
}

/**
 * One row for a whole site when what is typed starts its name ("you" for youtube.com): the site's home, scored by
 * every visit to the site. Visits are kept per address, so a site used through many pages (youtube.com/watch?v=...,
 * gemini.google.com/app/<chat>) never had one address with enough visits, and a deep page won over the site.
 */
function siteRows(tokens: string[], pages: Map<string, Page>, now: number): LocalSuggestion[] {
  if (tokens.length !== 1) return []
  const tok = tokens[0]
  const sites = new Map<
    string,
    {
      origin: string
      visits: number
      last: number
      favicon: string | null
      plain: Map<string, Page>
      paths: string[]
    }
  >()
  for (const [url, p] of pages) {
    let u: URL
    try {
      u = new URL(url)
    } catch {
      continue
    }
    if (u.protocol !== 'http:' && u.protocol !== 'https:') continue
    const host = displayHost(url)
    if (!host.startsWith(tok)) continue
    const s = sites.get(host) ?? {
      origin: u.origin,
      visits: 0,
      last: 0,
      favicon: null,
      plain: new Map<string, Page>(),
      paths: []
    }
    s.visits += p.visits
    s.last = Math.max(s.last, p.last)
    s.favicon ??= p.favicon
    s.paths.push(u.pathname)
    // only a plain address can be a home: no query (a search, a video) and no fragment
    if (!u.search && !u.hash) s.plain.set(u.pathname, p)
    sites.set(host, s)
  }
  const out: LocalSuggestion[] = []
  for (const [host, s] of sites) {
    const homePath = homeOf([...s.plain.keys()], s.paths)
    const home = homePath ? s.plain.get(homePath) : undefined
    const ageDays = (now - s.last) / DAY_MS
    const score =
      50 +
      25 * Math.exp(-ageDays / 14) +
      Math.log2(1 + s.visits) * 6 +
      (home?.bookmark ? 15 : 0) +
      SITE_BONUS
    out.push({
      url: s.origin + (homePath ?? '/'),
      title: home?.title || host,
      favicon: home?.favicon ?? s.favicon,
      bookmark: !!home?.bookmark,
      score,
      site: true
    })
  }
  return out
}

/**
 * A site's home, learned from its own visits rather than a list of sites: the shortest plain address visited that
 * is the front page ("/") or holds other visited pages under it (gemini.google.com/app, the start of a new chat,
 * with the chats at /app/<id> under it). Null when there is none: the front page then, which such sites send on to
 * their own start (Gemini's front page goes to /app).
 */
export function homeOf(plainPaths: string[], visitedPaths: string[]): string | null {
  const candidates = [...plainPaths].sort((a, b) => a.length - b.length || a.localeCompare(b))
  for (const path of candidates) {
    if (path === '/') return path
    const base = path.endsWith('/') ? path : path + '/'
    if (visitedPaths.filter((v) => v.startsWith(base)).length >= 2) return path
  }
  return null
}

/** The same page, ignoring the scheme, a leading www. and a trailing slash. */
function sameAddress(a: string, b: string): boolean {
  const key = (u: string): string => {
    try {
      const x = new URL(u)
      return x.host.replace(/^www\./, '') + x.pathname.replace(/\/$/, '') + x.search
    } catch {
      return u
    }
  }
  return key(a) === key(b)
}

/** Best first, one row per address (a site row replaces its front page's own), and no more than `max` per host. */
function perHost(sorted: LocalSuggestion[], max: number): LocalSuggestion[] {
  const seen = new Set<string>()
  const count = new Map<string, number>()
  const out: LocalSuggestion[] = []
  for (const s of sorted) {
    if (seen.has(s.url)) continue
    const host = displayHost(s.url)
    const n = count.get(host) ?? 0
    if (n >= max) continue
    seen.add(s.url)
    count.set(host, n + 1)
    out.push(s)
  }
  return out
}

interface BuildInput {
  query: string
  tabs: TabInfo[]
  activeId: number | null
  local: LocalSuggestion[]
  remote: string[]
  /** Pages from history that match by meaning (AI), shown after the ones that match by letters. */
  semantic?: LocalSuggestion[]
  engineName: string
  maxLocal?: number
  /** For how recently each tab was used (tests pass a fixed one). */
  now?: number
  /** AI is on: the actions that use it are offered. */
  ai?: boolean
  /** Actions that make no sense where the bar is open (the board's own: "Canvas view" while on the board). */
  hide?: readonly string[]
  /** The site name the box has filled in (inlineCompletion): the top row goes there, as Enter does. */
  completion?: string | null
  /** The tabs of the space's split view (left to right), kept while another tab is in front: offered as one row. */
  split?: readonly number[]
}

/**
 * Everything shown in the command bar, in order: the top action (go or search), open tabs,
 * bookmarks and history, search suggestions, then quick actions. Empty query shows where you
 * were and what you use most.
 */
export function buildResults({
  query,
  tabs,
  activeId,
  local,
  remote,
  semantic = [],
  engineName,
  maxLocal = 5,
  now = Date.now(),
  ai = true,
  hide = [],
  completion = null,
  split = []
}: BuildInput): SearchResult[] {
  const q = query.trim()
  const results: SearchResult[] = []
  const shownUrls = new Set<string>()

  const tabResult = (t: TabInfo): SearchResult => ({
    id: `tab:${t.id}`,
    kind: 'tab',
    title: t.title || displayHost(t.url) || 'New tab',
    subtitle: displayHost(t.url),
    favicon: t.favicon,
    tabId: t.id,
    url: t.url
  })

  const ranked = rankTabs(tabs, q, activeId, now)
  const tabMatches = ranked.tabs.slice(0, MAX_TABS + (q ? 0 : 3))
  // the tab clearly meant goes first, so Enter switches to it (Shift+Enter still searches or goes)
  // The site whose name the box has filled in: its home is the top row, and Enter goes there. That holds even with
  // a tab of the same site matching strongly, unless that tab is on the home itself: deep in a site (a video, a
  // chat), typing its name means its home or a new start, not the page already open.
  const site = completion
    ? local.find((s) => s.site && displayHost(s.url).toLowerCase() === completion.toLowerCase())
    : undefined
  const home: SearchResult | null =
    q && completion
      ? {
          id: 'top:go',
          kind: 'go',
          title: completion,
          subtitle: 'Go to address',
          url: site?.url ?? completion
        }
      : null
  // One page, one place: another tab already on that site wins Enter (switch to it, as Chrome's "Switch to tab"),
  // the site's home right under it. Typing a site's name while one of its pages is open in another tab opened a second
  // copy before. On that site's page yourself, the home is what is meant.
  const homeHost = home ? displayHost(home.url ?? '').toLowerCase() : ''
  const siteTab = home
    ? tabMatches.find((t) => t.id !== activeId && displayHost(t.url).toLowerCase() === homeHost)
    : undefined
  const strongTab = siteTab ?? (ranked.strong ? tabMatches[0] : null)
  const homeFirst =
    !!home && !siteTab && (!strongTab || !sameAddress(strongTab.url, home.url ?? ''))
  if (strongTab && !homeFirst) {
    // 'top:site': on top because of the site name the field completes, not a match of its own (SearchPalette)
    results.push({ ...tabResult(strongTab), id: strongTab === siteTab ? 'top:site' : 'top:tab' })
    shownUrls.add(strongTab.url)
  }
  if (home && (homeFirst || !strongTab || (siteTab && !sameAddress(siteTab.url, home.url ?? '')))) {
    results.push(home)
    if (site) shownUrls.add(site.url)
  } else if (q && !home) {
    results.push(
      isUrlLike(q)
        ? { id: 'top:go', kind: 'go', title: q, subtitle: 'Go to address', url: q }
        : { id: 'top:search', kind: 'search', title: q, subtitle: `Search ${engineName}`, url: q }
    )
  }
  // the split view as one row (switching to any of its tabs brings the split back): offered while it is not the one in
  // front, when nothing is typed or what is typed matches one of its tabs
  const inSplit = split.flatMap((id) => tabs.find((t) => t.id === id) ?? [])
  if (
    inSplit.length >= 2 &&
    (activeId === null || !split.includes(activeId)) &&
    (!q || inSplit.some((t) => rankTabs([t], q, null, now).tabs.length > 0))
  ) {
    results.push({
      id: `split:${split.join('+')}`,
      kind: 'tab',
      title: inSplit.map((t) => t.title || displayHost(t.url) || 'New tab').join('  +  '),
      subtitle: 'Split view',
      favicon: inSplit[0].favicon,
      tabId: inSplit[0].id
    })
  }
  for (const t of strongTab && !homeFirst
    ? tabMatches.filter((x) => x !== strongTab)
    : tabMatches) {
    results.push(tabResult(t))
    shownUrls.add(t.url)
  }

  for (const s of local) {
    if (
      shownUrls.has(s.url) ||
      results.filter((r) => r.kind === 'bookmark' || r.kind === 'history').length >= maxLocal
    ) {
      continue
    }
    shownUrls.add(s.url)
    results.push({
      id: `${s.bookmark ? 'bookmark' : 'history'}:${s.url}`,
      kind: s.bookmark ? 'bookmark' : 'history',
      title: s.title,
      subtitle: displayHost(s.url),
      favicon: s.favicon,
      url: s.url,
      forgettable: !s.bookmark && !s.site
    })
  }

  for (const s of semantic) {
    if (
      !q ||
      shownUrls.has(s.url) ||
      results.filter((r) => r.kind === 'similar').length >= MAX_SIMILAR
    )
      continue
    shownUrls.add(s.url)
    results.push({
      id: `similar:${s.url}`,
      kind: 'similar',
      title: s.title || displayHost(s.url),
      subtitle: displayHost(s.url),
      favicon: s.favicon,
      url: s.url
    })
  }

  // actions sit above the web's suggestions: a command you typed the name of is not buried under ten searches
  const actions = matchActions(q, MAX_ACTIONS + hide.length, ai)
    .filter((a) => !hide.includes(a.id))
    .slice(0, MAX_ACTIONS)
  for (const a of actions) {
    results.push({
      id: `action:${a.id}`,
      kind: 'action',
      title: a.title,
      subtitle: a.shortcut,
      actionId: a.id
    })
  }
  for (const text of remote.slice(0, MAX_REMOTE)) {
    if (text.toLowerCase() === q.toLowerCase()) continue
    results.push({ id: `suggestion:${text}`, kind: 'suggestion', title: text, url: text })
  }

  if (!q) {
    for (const a of ACTIONS.filter((x) => !hide.includes(x.id)).slice(0, 3)) {
      results.push({
        id: `action:${a.id}`,
        kind: 'action',
        title: a.title,
        subtitle: a.shortcut,
        actionId: a.id
      })
    }
  }
  return results
}

/** Section heading for a result, or null for the top result which sits above any heading. */
export function sectionOf(kind: ResultKind): string | null {
  switch (kind) {
    case 'go':
    case 'search':
      return null
    case 'tab':
      return 'Tabs'
    case 'bookmark':
    case 'history':
    case 'similar':
      return 'Bookmarks and history'
    case 'suggestion':
      return 'Search suggestions'
    case 'action':
      return 'Actions'
  }
}

/** Finish a site name the user is typing, Chrome-style: "gith" becomes "github.com". Null if nothing fits. */
export function inlineCompletion(typed: string, local: LocalSuggestion[]): string | null {
  const t = typed.toLowerCase()
  if (t.length < 1 || /\s/.test(t)) return null
  for (const s of local) {
    const host = displayHost(s.url)
    if (host.length > t.length && host.toLowerCase().startsWith(t))
      return typed + host.slice(t.length)
  }
  return null
}
