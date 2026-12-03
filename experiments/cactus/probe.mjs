import { createRequire } from 'node:module'
import { readFileSync } from 'node:fs'
const dir = process.argv[2]
const require = createRequire(import.meta.url)
const createCactus = require(dir + '/cactus.js')
const mem = () => Math.round(process.memoryUsage().rss / 1e6)
let t = performance.now()
const M = await createCactus({ wasmBinary: readFileSync(dir + '/cactus.wasm') })
const bytes = readFileSync(dir + '/needle3.cact')
const p = M._malloc(bytes.length)
M.HEAPU8.set(bytes, p)
let r = M._cactus_load(p, BigInt(bytes.length))
const err = () =>
  M.UTF8ToString
    ? M.UTF8ToString(M._cactus_last_error())
    : M.ccall('cactus_last_error', 'string', [], [])
console.log(
  'load',
  r,
  err(),
  'models',
  M._cactus_models(),
  Math.round(performance.now() - t),
  'ms rss',
  mem()
)
M._free(p)
t = performance.now()
r = M.ccall('cactus_init', 'number', ['string', 'string', 'string'], [null, null, null])
console.log('init', r, err(), Math.round(performance.now() - t))
const cap = 4096,
  out = M._malloc(cap * 4)
const embed = (s) => {
  const n = M.ccall(
    'cactus_embed',
    'number',
    ['string', 'number', 'number', 'number', 'number'],
    [s, 0, 0, out, cap]
  )
  if (n < 0) throw new Error(err())
  return new Float32Array(M.HEAPU8.buffer, out, n).slice()
}
t = performance.now()
const v = embed('Lisbon travel guide')
console.log('dim', v.length, Math.round(performance.now() - t), 'ms', v.slice(0, 4))
const cos = (a, b) => {
  let d = 0,
    x = 0,
    y = 0
  for (let i = 0; i < a.length; i++) {
    d += a[i] * b[i]
    x += a[i] * a[i]
    y += b[i] * b[i]
  }
  return d / Math.sqrt(x * y)
}
const S = [
  'Lisbon travel guide',
  'Things to do in Portugal',
  'Apple pie recipe',
  'Apple iPhone 16 review',
  'Best chocolate cake recipe',
  'Samsung Galaxy S25 review',
  'NYC subway map',
  'New York restaurants',
  'ML course',
  'Intro to machine learning'
]
const E = S.map(embed)
const mu = new Float32Array(E[0].length)
for (const e of E) for (let i = 0; i < e.length; i++) mu[i] += e[i] / E.length
const C = E.map((e) => e.map((x, i) => x - mu[i]))
for (let i = 0; i < S.length; i++)
  console.log(S[i].padEnd(28), C.map((e) => cos(C[i], e).toFixed(2)).join(' '))
for (let L = 0; L < 4; L++) {
  const sl = C.map((e) => e.slice(L * 768, (L + 1) * 768))
  console.log(
    'lane',
    L,
    'lis-por',
    cos(sl[0], sl[1]).toFixed(2),
    'pie-iph',
    cos(sl[2], sl[3]).toFixed(2),
    'pie-cake',
    cos(sl[2], sl[4]).toFixed(2),
    'nyc-ny',
    cos(sl[6], sl[7]).toFixed(2),
    'ml',
    cos(sl[8], sl[9]).toFixed(2),
    'lis-ml',
    cos(sl[0], sl[9]).toFixed(2)
  )
}
