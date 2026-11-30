import { afterAll, describe, expect, mock, test } from 'bun:test'
import { existsSync, mkdtempSync, readdirSync, rmSync, statSync } from 'fs'
import { tmpdir } from 'os'
import { join } from 'path'

const dir = mkdtempSync(join(tmpdir(), 'panes-aiindex-'))
// only the folder is needed from the runtime (which would pull in Electron's network stack)
mock.module('./runtime', () => ({ aiRoot: () => join(dir, 'ai') }))
const { EmbeddingIndex } = await import('./index')
type Router = ConstructorParameters<typeof EmbeddingIndex>[0]

afterAll(() => rmSync(dir, { recursive: true, force: true }))

const ai = join(dir, 'ai')
const bin = join(ai, 'index.bin')
const meta = join(ai, 'index.json')
/** A model that gives every text the same small vector. */
const router = {
  embed: async (texts: string[]) => ({ vectors: texts.map(() => [1, 0, 0]), signature: 's' })
} as unknown as Router
const doc = (n: number): { url: string; title: string; text: string; visited: number } => ({
  url: `https://p${n}.example/`,
  title: `P${n}`,
  text: `text ${n}`,
  visited: n
})
/** The periodic write, without waiting out its timer. */
const write = (ix: InstanceType<typeof EmbeddingIndex>): Promise<void> =>
  (ix as unknown as { write(): Promise<void> }).write()
const reset = (): void => rmSync(ai, { recursive: true, force: true })

describe('EmbeddingIndex saving', () => {
  test('the periodic write saves a pair that loads back', async () => {
    reset()
    const ix = new EmbeddingIndex(router, () => false)
    await ix.upsert([doc(1), doc(2)])
    await write(ix)
    expect(existsSync(bin) && existsSync(meta)).toBe(true)
    const again = new EmbeddingIndex(router, () => false)
    expect(again.size).toBe(2)
    ix.flush() // nothing timer-driven left behind
  })

  test('a quit flush with nothing changed writes nothing', async () => {
    reset()
    const ix = new EmbeddingIndex(router, () => false)
    await ix.upsert([doc(1)])
    await write(ix)
    const at = statSync(bin).mtimeMs
    rmSync(bin)
    ix.flush()
    expect(existsSync(bin)).toBe(false)
    expect(at).toBeGreaterThan(0)
  })

  test('a quit flush during a write is not overwritten by the older write', async () => {
    reset()
    const ix = new EmbeddingIndex(router, () => false)
    await ix.upsert([doc(1)])
    const older = write(ix) // serialised with one page
    await ix.upsert([doc(2)])
    ix.flush() // two pages, now
    await older
    expect(new EmbeddingIndex(router, () => false).size).toBe(2)
  })

  test('clear during a write leaves no index on disk', async () => {
    reset()
    const ix = new EmbeddingIndex(router, () => false)
    await ix.upsert([doc(1)])
    const running = write(ix)
    ix.clear()
    await running
    await new Promise((r) => setTimeout(r, 20))
    expect(existsSync(bin) || existsSync(meta)).toBe(false)
    expect(readdirSync(ai).filter((f) => f.startsWith('index.'))).toEqual([])
  })
})
