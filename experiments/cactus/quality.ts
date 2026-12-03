// Bench: Needle 3 (Cactus 4.2.2 wasm) embeddings vs Panes' TF-IDF topic grouping, on topics.test.ts's fixture and a synonym fixture.
import { createRequire } from 'node:module'
import { readFileSync } from 'node:fs'
import { cleanTitle } from '../../src/shared/ai/titles'
import { averageLinkage, topicClusters } from '../../src/shared/ai/topics'
const dir = process.argv[2]
const src = readFileSync(new URL('../../src/shared/ai/topics.test.ts', import.meta.url), 'utf8')
const RAW: Array<[string, string, string]> = eval(
  src.slice(src.indexOf('= [', src.indexOf('const RAW')) + 2, src.indexOf('\nconst TABS'))
)
const SYN: Array<[string, string, string]> = [
  ['pt', 'https://www.booking.com/city/pt/lisbon.html', 'Hotels in Lisbon | Booking.com'],
  ['pt', 'https://www.lonelyplanet.com/portugal', 'Portugal travel - Lonely Planet'],
  ['ny', 'https://new.mta.info/maps', 'NYC subway map | MTA'],
  [
    'ny',
    'https://www.timeout.com/newyork/restaurants',
    'The best restaurants in New York - Time Out'
  ],
  ['ml', 'https://www.coursera.org/learn/ml', 'ML course | Coursera'],
  ['ml', 'https://en.wikipedia.org/wiki/Machine_learning', 'Machine learning - Wikipedia'],
  ['bake', 'https://www.allrecipes.com/apple-pie', 'Apple pie recipe - Allrecipes'],
  ['bake', 'https://www.bbcgoodfood.com/chocolate-cake', 'Easy chocolate cake | BBC Good Food'],
  ['phone', 'https://www.theverge.com/iphone-16', 'Apple iPhone 16 review - The Verge'],
  [
    'phone',
    'https://www.gsmarena.com/samsung_galaxy_s25',
    'Samsung Galaxy S25 - Full phone specifications'
  ]
]
const require = createRequire(import.meta.url)
const M = await require(dir + '/cactus.js')({ wasmBinary: readFileSync(dir + '/cactus.wasm') })
const rss0 = process.memoryUsage().rss
const bytes = readFileSync(dir + '/needle3.cact')
const p = M._malloc(bytes.length)
M.HEAPU8.set(bytes, p)
M._cactus_load(p, BigInt(bytes.length))
M._free(p)
M.ccall('cactus_init', 'number', ['string', 'string', 'string'], [null, null, null])
const cap = 4096,
  out = M._malloc(cap * 4)
const embed = (s: string): Float32Array => {
  const n = M.ccall(
    'cactus_embed',
    'number',
    ['string', 'number', 'number', 'number', 'number'],
    [s, 0, 0, out, cap]
  )
  if (n < 0) throw new Error(M.UTF8ToString(M._cactus_last_error()))
  return new Float32Array(M.HEAPU8.buffer, out, n).slice()
}
function simOf(E: Float32Array[]): Float32Array {
  const d = E[0].length,
    n = E.length,
    mu = new Float32Array(d)
  for (const e of E) for (let i = 0; i < d; i++) mu[i] += e[i] / n
  const C = E.map((e) => {
    const c = e.map((x, i) => x - mu[i])
    const z = Math.hypot(...c)
    return c.map((x) => x / z)
  })
  const s = new Float32Array(n * n)
  for (let a = 0; a < n; a++)
    for (let b = 0; b < n; b++) {
      let x = 0
      for (let i = 0; i < d; i++) x += C[a][i] * C[b][i]
      s[a * n + b] = x
    }
  return s
}
function report(name: string, data: Array<[string, string, string]>): void {
  const t0 = performance.now()
  const E = data.map(([, u, t]) => embed(cleanTitle(t, u).title))
  const ms = performance.now() - t0
  const n = data.length,
    S = simOf(E),
    topic = (i: number) => data[i][0]
  // nearest-neighbour accuracy over topical tabs
  const topical = data.map((_, i) => i).filter((i) => topic(i) !== 'solo')
  const nn =
    topical.filter((i) => {
      let b = -1,
        bs = -Infinity
      for (let j = 0; j < n; j++)
        if (j !== i && S[i * n + j] > bs) {
          bs = S[i * n + j]
          b = j
        }
      return topic(b) === topic(i)
    }).length / topical.length
  console.log(
    `${name}: ${n} titles embedded in ${Math.round(ms)} ms (${(ms / n).toFixed(0)} ms each), embedding NN accuracy ${(nn * 100).toFixed(0)}%`
  )
  const score = (gs: number[][]) =>
    topical.filter((i) =>
      gs.some((g) => g.includes(i) && g.some((o) => o !== i && topic(o) === topic(i)))
    ).length / topical.length
  const mixed = (gs: number[][]) =>
    gs.filter((g) => new Set(g.map(topic).filter((t) => t !== 'solo')).size > 1).length
  for (const th of [0.05, 0.1, 0.15, 0.2, 0.3]) {
    const gs = averageLinkage(simOf(E), n, th)
    console.log(
      `  embed th=${th}: score ${(score(gs) * 100).toFixed(0)}%, ${gs.length} groups, ${mixed(gs)} mixed`
    )
  }
  const tabs = data.map(([, url, title], id) => ({ id, url, title, private: false }))
  const tf = topicClusters(tabs).map((g) => g.ids)
  console.log(
    `  tf-idf (shipping): score ${(score(tf) * 100).toFixed(0)}%, ${tf.length} groups, ${mixed(tf)} mixed`
  )
}
report('fixture-40', RAW)
report('synonyms-10', SYN)
const t = performance.now()
for (let i = 0; i < 100; i++)
  embed(cleanTitle(RAW[i % RAW.length][2], RAW[i % RAW.length][1]).title + ' ' + i)
const per = (performance.now() - t) / 100
console.log(
  `speed: ${per.toFixed(0)} ms/title -> 500 tabs ~${((per * 500) / 1000).toFixed(1)} s; wasm heap ${(M.HEAPU8.length / 1e6).toFixed(0)} MB; rss delta ${((process.memoryUsage().rss - rss0) / 1e6).toFixed(0)} MB`
)
