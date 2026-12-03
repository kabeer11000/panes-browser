import { createRequire } from 'node:module'
import { readFileSync } from 'node:fs'
const dir = process.argv[2]
const require = createRequire(import.meta.url)
const M = await require(dir + '/cactus.js')({ wasmBinary: readFileSync(dir + '/cactus.wasm') })
const bytes = readFileSync(dir + '/needle3.cact')
const p = M._malloc(bytes.length)
M.HEAPU8.set(bytes, p)
M._cactus_load(p, BigInt(bytes.length))
M._free(p)
const err = () => M.UTF8ToString(M._cactus_last_error())
const tools = JSON.stringify([
  {
    name: 'file_tab',
    description:
      'File a browser tab under the general subject it is about, such as a country, product category, field of study or hobby.',
    parameters: {
      type: 'object',
      properties: {
        subject: { type: 'string', description: 'one or two words, the broad subject' }
      },
      required: ['subject']
    }
  }
])
console.log(
  'init',
  M.ccall('cactus_init', 'number', ['string', 'string', 'string'], [null, tools, null]),
  err()
)
const cap = 4096,
  out = M._malloc(cap)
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
for (const s of S) {
  M._cactus_reset()
  const t = performance.now()
  const n = M.ccall(
    'cactus_complete',
    'number',
    ['string', 'number', 'number', 'number', 'number', 'number'],
    [s, 0, 0, 32, out, cap]
  )
  console.log(
    Math.round(performance.now() - t) + 'ms',
    s,
    '=>',
    n < 0 ? err() : M.UTF8ToString(out)
  )
}
