import { clusterable, hostClusters, hostOf } from './canvas/geometry'
import type { Group, TabLite } from './canvas/model'
import { fallbackName, GROUP_NAME_MAX } from './grouping'
import { cleanTitle } from './titles'

/**
 * Tidy without a model: tabs grouped by topic from their titles and addresses. Each tab is a TF-IDF bag of the words in
 * its title, its address's path and search query, and its site; tabs are joined by average-linkage clustering on
 * cosine similarity, and each group is named after the words most of its tabs share. Tabs left alone after that are
 * grouped by site, as before. Pure, deterministic and fast: 1000 tabs in a few tens of milliseconds (topics.test.ts).
 */

export interface TopicTab extends TabLite {
  title: string
}

/** Two groups merge while their average similarity stays at or above this (tuned on topics.test.ts's fixture). */
export const TOPIC_THRESHOLD = 0.1
/** How much a path word counts against a title word: slugs repeat the title, and add ids and folder names. */
const PATH_WEIGHT = 0.5
/** How much being on the same site counts against a shared title word. */
const SITE_WEIGHT = 0.25

// Words that say nothing about what a page is about: English function words, and what sites put in every title or
// address (sign-in pages, docs folders, video and question pages, file endings).
const STOP = new Set(
  `a about above after again all also am an and any are as at be because been before being below between both but by
can could did do does doing down during each few for from further had has have having he her here hers him his how i
if in into is it its itself just me more most my no nor not now of off on once only or other our ours out over own
same she should so some such than that the their them then there these they this those through to too under until up
very was we were what when where which while who whom why will with would you your yours vs via get got use using
new tab home page pages official site website welcome login log sign signin signup account untitled index html htm
php aspx www http https com org net en us uk wiki search results result watch video videos question questions
answer answers issue issues pull pulls blob tree main master docs doc documentation reference guide tutorial free
online best top dp gp ref utm amp id status post posts comments thread story news article articles read view`
    .split(/\s+/)
    .filter(Boolean)
)

/** A word's base form, so "keyboards" and "keyboard", "taxes" and "tax" meet. */
function stem(w: string): string {
  if (w.length > 4 && w.endsWith('ies')) return w.slice(0, -3) + 'y'
  if (w.length > 4 && /(x|z|ch|sh|ss)es$/.test(w)) return w.slice(0, -2)
  if (w.length > 3 && w.endsWith('s') && !/(ss|us|is)$/.test(w)) return w.slice(0, -1)
  return w
}

const WORD = /[\p{L}\p{N}]+[+#]*/gu
/** "MechanicalKeyboards", a subreddit's or a brand's run-together words: read as the words. */
const PASCAL = /^(?:[A-Z][a-z]+){2,}$/
/** "useEffect", a name in code: read as itself and as its words ("Effects" pages are about it too). */
const CAMEL = /^[a-z]+(?:[A-Z][a-z]+)+$/
const parts = (w: string): string[] =>
  PASCAL.test(w)
    ? w.match(/[A-Z][a-z]+/g)!
    : CAMEL.test(w)
      ? [w, ...w.match(/^[a-z]+|[A-Z][a-z]+/g)!]
      : [w]

/** The topic words of some text, base form and as written. Numbers, ids and stop words are left out. */
function words(text: string, drop: ReadonlySet<string>): Array<{ stem: string; shown: string }> {
  const out: Array<{ stem: string; shown: string }> = []
  for (const m of text.matchAll(WORD)) {
    if (drop.has(m[0].toLowerCase())) continue
    for (const shown of parts(m[0])) {
      const low = shown.toLowerCase()
      if (low.length < 2 || STOP.has(low) || drop.has(low)) continue
      // numbers, hashes and slug ids ("a1b2c3d4", "12345") are not topics
      if (/^\d+$/.test(low) || (/\d/.test(low) && low.length > 5)) continue
      out.push({ stem: stem(low), shown })
    }
  }
  return out
}

/** The site a tab is on, without subdomains ("docs.rust-lang.org" and "rust-lang.org" are one site). */
// ponytail: last two labels, so "bbc.co.uk" reads as "co.uk"; a public-suffix list if that ever groups the wrong tabs
const siteOf = (url: string): string => hostOf(url).split('.').slice(-2).join('.')

/** The search a results page shows ("?q=rust+async"), which says what the tab is about better than its title. */
function queryOf(u: URL): string {
  for (const k of ['q', 'query', 'search_query', 'k', 'search'])
    if (u.searchParams.get(k)) return u.searchParams.get(k)!
  return ''
}

interface Doc {
  /** Feature to weight before IDF: a word's stem, or "@site". */
  tf: Map<string, number>
  /** How each stem was written in this tab's title, for names. */
  shown: Map<string, string>
}

function docOf(t: TopicTab): Doc {
  const tf = new Map<string, number>()
  const shown = new Map<string, string>()
  let u: URL | null = null
  try {
    u = new URL(t.url)
  } catch {
    // not an address: the title alone
  }
  // the site's own name in a title ("GitHub", "YouTube") is the site feature's job, not a topic
  const labels = new Set(hostOf(t.url).split('.'))
  const add = (key: string, w: number): void => {
    tf.set(key, Math.max(tf.get(key) ?? 0, w))
  }
  // what the person sees (the title, a search's words): full weight, and what names are made of
  const seen = (text: string): void => {
    for (const w of words(text, labels)) {
      add(w.stem, 1)
      if (!shown.has(w.stem)) shown.set(w.stem, w.shown)
    }
  }
  seen(cleanTitle(t.title, t.url).title)
  if (u) {
    seen(queryOf(u))
    for (const w of words(decodeURIComponentSafe(u.pathname), labels)) add(w.stem, PATH_WEIGHT)
    const site = siteOf(t.url)
    if (site) add('@' + site, SITE_WEIGHT)
  }
  return { tf, shown }
}

function decodeURIComponentSafe(s: string): string {
  try {
    return decodeURIComponent(s)
  } catch {
    return s
  }
}

/** Unit-length TF-IDF vectors, sparse. IDF is ln(1 + N/df): a word every tab has still counts a little. */
function vectors(docs: Doc[]): { vecs: Array<Map<string, number>>; idf: Map<string, number> } {
  const df = new Map<string, number>()
  for (const d of docs) for (const k of d.tf.keys()) df.set(k, (df.get(k) ?? 0) + 1)
  const idf = new Map<string, number>()
  for (const [k, n] of df) idf.set(k, Math.log(1 + docs.length / n))
  const vecs = docs.map((d) => {
    const v = new Map<string, number>()
    let norm = 0
    for (const [k, w] of d.tf) {
      const x = w * idf.get(k)!
      v.set(k, x)
      norm += x * x
    }
    norm = Math.sqrt(norm)
    if (norm > 0) for (const [k, x] of v) v.set(k, x / norm)
    return v
  })
  return { vecs, idf }
}

/** Cosine similarity of every pair, through the words they share (pairs that share none stay 0). */
function similarity(vecs: Array<Map<string, number>>): Float32Array {
  const n = vecs.length
  const sim = new Float32Array(n * n)
  const postings = new Map<string, Array<[number, number]>>()
  vecs.forEach((v, i) => {
    for (const [k, x] of v) {
      const p = postings.get(k)
      if (p) p.push([i, x])
      else postings.set(k, [[i, x]])
    }
  })
  for (const p of postings.values())
    for (let a = 0; a < p.length; a++)
      for (let b = a + 1; b < p.length; b++) {
        const s = p[a][1] * p[b][1]
        sim[p[a][0] * n + p[b][0]] += s
        sim[p[b][0] * n + p[a][0]] += s
      }
  return sim
}

/**
 * Average-linkage clustering of `n` items with pairwise similarity `sim` (row-major n by n, overwritten), by the
 * nearest-neighbour chain: O(n^2), where merging the closest pair each round is O(n^3). Groups merge while their average
 * similarity is at least `threshold`. Returns groups of `minSize` or more, as item indexes.
 */
export function averageLinkage(
  sim: Float32Array,
  n: number,
  threshold: number,
  minSize = 2
): number[][] {
  const live = new Array<boolean>(n).fill(true)
  const members: number[][] = Array.from({ length: n }, (_, i) => [i])
  let left = n
  const chain: number[] = []
  while (left > 1) {
    if (chain.length === 0) chain.push(live.indexOf(true))
    const a = chain[chain.length - 1]
    const prev = chain.length > 1 ? chain[chain.length - 2] : -1
    // a's nearest live item; the one before it in the chain wins a tie, so the chain always ends
    let b = prev
    let best = prev >= 0 ? sim[a * n + prev] : -Infinity
    for (let c = 0; c < n; c++) {
      if (!live[c] || c === a) continue
      const s = sim[a * n + c]
      if (s > best) {
        best = s
        b = c
      }
    }
    if (b < 0 || best < threshold) {
      // nothing is close enough to a now, and merges elsewhere never bring anything closer (average linkage): done
      live[a] = false
      left--
      chain.pop()
      continue
    }
    if (b !== prev) {
      chain.push(b)
      continue
    }
    // a and b are each other's nearest: merge b into a
    chain.length -= 2
    const sa = members[a].length
    const sb = members[b].length
    for (let k = 0; k < n; k++) {
      if (!live[k] || k === a || k === b) continue
      const s = (sa * sim[a * n + k] + sb * sim[b * n + k]) / (sa + sb)
      sim[a * n + k] = s
      sim[k * n + a] = s
    }
    members[a] = members[a].concat(members[b])
    members[b] = []
    live[b] = false
    left--
  }
  return members
    .filter((m) => m.length >= Math.max(2, minSize))
    .map((m) => m.sort((x, y) => x - y))
    .sort((x, y) => x[0] - y[0])
}

/**
 * A group's name: the word most of its tabs share (and a second one that most share too), as written in their titles.
 * The site's name when they share no word (they were grouped by site).
 */
function nameOf(ids: number[], docs: Doc[], idf: Map<string, number>, urls: string[]): string {
  const count = new Map<string, number>()
  for (const i of ids)
    for (const k of docs[i].shown.keys())
      if (!k.startsWith('@')) count.set(k, (count.get(k) ?? 0) + 1)
  const need = Math.max(2, Math.ceil(ids.length / 2))
  const ranked = [...count]
    .filter(([, c]) => c >= need)
    .map(([k, c]) => ({ k, score: (c / ids.length) * idf.get(k)! }))
    .sort((x, y) => y.score - x.score || (x.k < y.k ? -1 : 1))
    // a second word that is part of the first says nothing new ("useEffect Effect")
    .filter((r, i, all) => i === 0 || !(all[0].k.includes(r.k) || r.k.includes(all[0].k)))
    .slice(0, 2)
  if (ranked.length === 0) return fallbackName(urls)
  // where each word stands in the titles on average, so the two read in their usual order ("Mechanical Keyboard")
  const shownAs = (k: string): string => {
    const forms = new Map<string, number>()
    for (const i of ids) {
      const f = docs[i].shown.get(k)
      if (f) forms.set(f, (forms.get(f) ?? 0) + 1)
    }
    const f = [...forms].sort((x, y) => y[1] - x[1])[0][0]
    return f === f.toLowerCase() ? f.charAt(0).toUpperCase() + f.slice(1) : f
  }
  const pos = (k: string): number => {
    let sum = 0
    let n = 0
    for (const i of ids) {
      const at = [...docs[i].shown.keys()].indexOf(k)
      if (at >= 0) {
        sum += at
        n++
      }
    }
    return n ? sum / n : 0
  }
  return ranked
    .sort((x, y) => pos(x.k) - pos(y.k))
    .map((r) => shownAs(r.k))
    .join(' ')
    .slice(0, GROUP_NAME_MAX)
    .trim()
}

/** Groups of tabs by topic, named; the tabs no topic took are grouped by site (two or more). Largest groups first. */
export function topicClusters(tabs: TopicTab[], threshold = TOPIC_THRESHOLD): Group[] {
  const list = clusterable(tabs)
  const docs = list.map(docOf)
  const { vecs, idf } = vectors(docs)
  const groups: Group[] = averageLinkage(similarity(vecs), list.length, threshold).map((m) => ({
    name: nameOf(
      m,
      docs,
      idf,
      m.map((i) => list[i].url)
    ),
    ids: m.map((i) => list[i].id)
  }))
  const taken = new Set(groups.flatMap((g) => g.ids))
  return [...groups, ...hostClusters(list.filter((t) => !taken.has(t.id)))].sort(
    (a, b) => b.ids.length - a.ids.length || a.ids[0] - b.ids[0]
  )
}
