import { afterAll, describe, expect, mock, test } from 'bun:test'
import { mkdtempSync, rmSync } from 'fs'
import { tmpdir } from 'os'
import { join } from 'path'

const dir = mkdtempSync(join(tmpdir(), 'panes-history-'))
mock.module('electron', () => ({ app: { getPath: () => dir } }))
// bun does not read the @shared alias for main files; importing is not under test here
mock.module('@shared/importers', () => ({
  mergeByTime: () => ({ items: [], nextId: 1, added: 0 })
}))
const { HistoryStore } = await import('./history')

afterAll(() => rmSync(dir, { recursive: true, force: true }))

const wait = (ms: number): Promise<void> => new Promise((r) => setTimeout(r, ms))

describe('HistoryStore.removeUrl', () => {
  test('removes every visit to that address and nothing else', async () => {
    const h = new HistoryStore()
    h.add('https://a.example/', 'A')
    await wait(10)
    h.add('https://b.example/', 'B')
    await wait(10)
    // a visit more than the duplicate window apart counts again: put a second one in by hand
    h.add('https://c.example/', 'C')
    h.add('https://a.example/', 'A again')
    const gone: string[][] = []
    h.onRemoved((urls) => gone.push(urls))
    h.removeUrl('https://a.example/')
    const urls = h.all().map((e) => e.url)
    expect(urls).not.toContain('https://a.example/')
    expect(urls).toContain('https://b.example/')
    expect(urls).toContain('https://c.example/')
    expect(gone).toEqual([['https://a.example/']])
  })

  test('an address with no visits changes nothing', () => {
    const h = new HistoryStore()
    const before = h.all().length
    h.removeUrl('https://nowhere.example/')
    expect(h.all().length).toBe(before)
  })
})
