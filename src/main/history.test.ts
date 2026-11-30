import { afterAll, beforeEach, describe, expect, mock, test } from 'bun:test'
import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'fs'
import { tmpdir } from 'os'
import { join } from 'path'

let dir = mkdtempSync(join(tmpdir(), 'panes-history-'))
const dirs = [dir]
mock.module('electron', () => ({ app: { getPath: () => dir } }))
const { HistoryStore } = await import('./history')
const { compactHistory } = await import('./historyFiles')
const { flushAllStores } = await import('./store')

afterAll(() => {
  for (const d of dirs) rmSync(d, { recursive: true, force: true })
})

const wait = (ms: number): Promise<void> => new Promise((r) => setTimeout(r, ms))
/** Compaction in this thread (the app runs it in a worker). */
const inThread = (d: string, base: string, upTo: number): Promise<number> =>
  Promise.resolve(compactHistory(d, base, upTo))
const open = (): InstanceType<typeof HistoryStore> => new HistoryStore(inThread)
const urls = (h: InstanceType<typeof HistoryStore>): string[] => h.all().map((e) => e.url)

describe('HistoryStore.removeUrl', () => {
  test('removes every visit to that address and nothing else', async () => {
    const h = open()
    h.add('https://a.example/', 'A')
    await wait(10)
    h.add('https://b.example/', 'B')
    await wait(10)
    // a visit more than the duplicate window apart counts again: put a second one in by hand
    h.add('https://c.example/', 'C')
    h.add('https://a.example/', 'A again')
    const gone: string[][] = []
    h.onRemoved((list) => gone.push(list))
    h.removeUrl('https://a.example/')
    expect(urls(h)).not.toContain('https://a.example/')
    expect(urls(h)).toContain('https://b.example/')
    expect(urls(h)).toContain('https://c.example/')
    expect(gone).toEqual([['https://a.example/']])
  })

  test('an address with no visits changes nothing', () => {
    const h = open()
    const before = h.all().length
    h.removeUrl('https://nowhere.example/')
    expect(h.all().length).toBe(before)
  })
})

describe('HistoryStore on disk', () => {
  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), 'panes-history-'))
    dirs.push(dir)
  })

  test('every change is there after a restart, without any save call', () => {
    const h = open()
    h.add('https://a.example/', 'A')
    h.add('https://b.example/', 'B')
    h.updateMeta('https://b.example/', { title: 'Bee', favicon: 'https://b.example/f.png' })
    h.add('https://c.example/', 'C')
    h.remove(h.all().find((e) => e.url === 'https://a.example/')!.id)
    const again = open()
    expect(again.all()).toEqual(h.all())
    expect(again.all().find((e) => e.url === 'https://b.example/')).toMatchObject({
      title: 'Bee',
      favicon: 'https://b.example/f.png'
    })
  })

  test('a reload within moments moves the visit, not a new one, after a restart too', () => {
    const h = open()
    h.add('https://a.example/', 'A')
    h.add('https://a.example/', 'A')
    expect(open().all()).toHaveLength(1)
  })

  test('meta that changes nothing writes nothing', () => {
    const h = open()
    h.add('https://a.example/', 'A')
    h.updateMeta('https://a.example/', { title: 'A' })
    const log = readdirSync(dir).filter((f) => f.endsWith('.jsonl'))
    expect(readFileSync(join(dir, log[0]), 'utf8').trim().split('\n')).toHaveLength(1)
  })

  test('migration: the old history.json loads, is folded into a snapshot and is left as it was', async () => {
    const old = {
      nextId: 3,
      entries: [
        { id: 2, url: 'https://two.example/', title: 'Two', favicon: null, time: 2000 },
        { id: 1, url: 'https://one.example/', title: 'One', favicon: null, time: 1000 }
      ]
    }
    writeFileSync(join(dir, 'history.json'), JSON.stringify(old))
    const h = open()
    expect(h.all()).toEqual(old.entries)
    h.add('https://three.example/', 'Three')
    expect(h.all()[0].id).toBe(3)
    await h.compactNow()
    expect(existsSync(join(dir, 'history.snapshot.json'))).toBe(true)
    expect(JSON.parse(readFileSync(join(dir, 'history.json'), 'utf8'))).toEqual(old)
    expect(urls(open())).toEqual([
      'https://three.example/',
      'https://two.example/',
      'https://one.example/'
    ])
  })

  test('clear and import are kept across a restart', async () => {
    const h = open()
    h.add('https://a.example/', 'A')
    const added = h.importMany([
      { url: 'https://old.example/', title: 'Old', time: 1000 },
      { url: 'ftp://skip.example/', title: 'Skip', time: 1000 }
    ])
    expect(added).toBe(1)
    expect(urls(open())).toEqual(['https://a.example/', 'https://old.example/'])
    await wait(5)
    h.clear(60_000) // the last minute: the visit to a, not the old import
    expect(urls(open())).toEqual(['https://old.example/'])
    h.clear(null)
    expect(open().all()).toEqual([])
  })

  test('compaction keeps visits added while it runs', async () => {
    const h = open()
    h.add('https://a.example/', 'A')
    const run = h.compactNow()
    h.add('https://b.example/', 'B')
    await run
    expect(urls(open())).toEqual(['https://b.example/', 'https://a.example/'])
  })

  test('a failed compaction keeps the log', async () => {
    const h = new HistoryStore(() => Promise.reject(new Error('worker died')))
    h.add('https://a.example/', 'A')
    await h.compactNow()
    expect(urls(open())).toEqual(['https://a.example/'])
  })

  test('the quit flush forces the log onto the disk', () => {
    const h = open()
    h.add('https://a.example/', 'A')
    flushAllStores()
    expect(urls(open())).toEqual(['https://a.example/'])
  })
})
