import { afterAll, describe, expect, mock, test } from 'bun:test'
import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'fs'
import { tmpdir } from 'os'
import { join } from 'path'

const dir = mkdtempSync(join(tmpdir(), 'panes-store-'))
mock.module('electron', () => ({ app: { getPath: () => dir } }))
const { JsonStore } = await import('./store')

const path = (name: string, ext = '.json'): string => join(dir, `${name}${ext}`)
const onDisk = (name: string, ext = '.json'): unknown =>
  JSON.parse(readFileSync(path(name, ext), 'utf8'))
const put = (name: string, ext: string, text: string): void => writeFileSync(path(name, ext), text)
const wait = (ms: number): Promise<void> => new Promise((r) => setTimeout(r, ms))
/** The file as JSON text, or null while it is missing or half written. */
const text = (name: string, ext = '.json'): string | null => {
  try {
    return JSON.stringify(onDisk(name, ext))
  } catch {
    return null
  }
}
/**
 * Until the file holds `value` (a debounced, fsynced write has landed), up to 5 s. Fixed sleeps failed on a busy
 * machine: forcing a write to disk can take longer than the debounce's margin.
 */
const landed = async (name: string, value: unknown, ext = '.json'): Promise<void> => {
  const want = JSON.stringify(value)
  for (const end = Date.now() + 5000; text(name, ext) !== want && Date.now() < end;) await wait(25)
}
const setAside = (name: string): string[] =>
  readdirSync(dir).filter((f) => f.startsWith(`${name}.corrupt-`))

afterAll(() => rmSync(dir, { recursive: true, force: true }))

describe('JsonStore', () => {
  test('a burst of saves lands as the last value', async () => {
    const s = new JsonStore('burst', { n: 0 })
    for (let i = 1; i <= 5; i++) {
      s.value = { n: i }
      s.save()
    }
    await landed('burst', { n: 5 })
    expect(onDisk('burst')).toEqual({ n: 5 })
  })

  test('a save while a write runs is written after it', async () => {
    const s = new JsonStore('again', { n: 0 })
    s.value = { n: 1 }
    s.save()
    await wait(510) // the first write has started
    s.value = { n: 2 }
    s.save()
    await landed('again', { n: 2 })
    expect(onDisk('again')).toEqual({ n: 2 })
  })

  test('a flush on quit is not overwritten by an older write still running', async () => {
    const s = new JsonStore('quit', { n: 0 })
    s.value = { n: 1 }
    s.save()
    await wait(505)
    s.value = { n: 2 }
    s.flush()
    await wait(200)
    expect(onDisk('quit')).toEqual({ n: 2 })
  })
})

describe('JsonStore after a crash', () => {
  // the reported case: a hard reset left the session file empty, the tabs loaded as none and were saved over
  test('an empty file loads the backup', () => {
    put('empty', '.json', '')
    put('empty', '.json.bak', JSON.stringify({ tabs: [1, 2, 3] }))
    const s = new JsonStore('empty', { tabs: [] as number[] })
    expect(s.value.tabs).toEqual([1, 2, 3])
    expect(s.source).toBe('backup')
  })

  test('a zero-filled file loads the backup', () => {
    put('zeros', '.json', '\0'.repeat(4096))
    put('zeros', '.json.bak', JSON.stringify({ n: 7 }))
    expect(new JsonStore('zeros', { n: 0 }).value).toEqual({ n: 7 })
  })

  test('a cut-off file loads the backup', () => {
    put('cut', '.json', '{"tabs":[{"url":"https://a.b/"},{"ur')
    put('cut', '.json.bak', JSON.stringify({ tabs: [{ url: 'https://a.b/' }] }))
    expect(new JsonStore('cut', { tabs: [] as unknown[] }).value.tabs).toHaveLength(1)
  })

  test('a finished temporary copy is preferred over the older backup', () => {
    put('tmpwin', '.json', '')
    put('tmpwin', '.json.tmp', JSON.stringify({ n: 2 }))
    put('tmpwin', '.json.bak', JSON.stringify({ n: 1 }))
    expect(new JsonStore('tmpwin', { n: 0 }).value).toEqual({ n: 2 })
  })

  test('a file missing between the two renames loads the backup', () => {
    put('between', '.json.bak', JSON.stringify({ n: 4 }))
    const s = new JsonStore('between', { n: 0 })
    expect(s.value).toEqual({ n: 4 })
    expect(s.source).toBe('backup')
  })

  test('the wrong shape counts as unreadable', () => {
    put('shape', '.json', '[1,2]')
    put('shape', '.json.bak', JSON.stringify({ n: 3 }))
    expect(new JsonStore('shape', { n: 0 }).value).toEqual({ n: 3 })
    put('shapeList', '.json', '{"n":1}')
    put('shapeList', '.json.bak', '[5]')
    expect(new JsonStore<number[]>('shapeList', []).value).toEqual([5])
  })

  test('an unreadable file is set aside, never written over', async () => {
    put('aside', '.json', '{"tabs":[1,2')
    const s = new JsonStore('aside', { tabs: [] as number[] })
    expect(s.source).toBe('broken')
    expect(s.value.tabs).toEqual([])
    const kept = setAside('aside')
    expect(kept).toHaveLength(1)
    s.save()
    await landed('aside', { tabs: [] })
    expect(readFileSync(join(dir, kept[0]), 'utf8')).toBe('{"tabs":[1,2')
    expect(onDisk('aside')).toEqual({ tabs: [] })
  })

  test('a file recovered from backup sets the bad one aside', () => {
    put('rec', '.json', '')
    put('rec', '.json.bak', JSON.stringify({ n: 1 }))
    new JsonStore('rec', { n: 0 })
    expect(setAside('rec')).toHaveLength(1)
  })

  test('nothing on disk is a new store, not a broken one', () => {
    const s = new JsonStore('fresh', { n: 9 })
    expect(s.value).toEqual({ n: 9 })
    expect(s.source).toBe('new')
    expect(setAside('fresh')).toHaveLength(0)
  })

  test('a readable file is used as it is', () => {
    put('good', '.json', JSON.stringify({ n: 1 }))
    put('good', '.json.bak', JSON.stringify({ n: 0 }))
    const s = new JsonStore('good', { n: 5, extra: true })
    expect(s.value).toEqual({ n: 1, extra: true })
    expect(s.source).toBe('file')
  })
})

describe('JsonStore backups', () => {
  test('after two saves the backup holds the previous value', async () => {
    const s = new JsonStore('bak', { n: 0 })
    s.value = { n: 1 }
    s.save()
    await landed('bak', { n: 1 })
    s.value = { n: 2 }
    s.save()
    await landed('bak', { n: 2 })
    await landed('bak', { n: 1 }, '.json.bak')
    expect(onDisk('bak')).toEqual({ n: 2 })
    expect(onDisk('bak', '.json.bak')).toEqual({ n: 1 })
    expect(existsSync(path('bak', '.json.tmp'))).toBe(false)
  })

  test('a flush leaves the file and its backup readable', () => {
    const s = new JsonStore('flushbak', { n: 0 })
    s.value = { n: 1 }
    s.flush()
    s.value = { n: 2 }
    s.flush()
    expect(onDisk('flushbak')).toEqual({ n: 2 })
    expect(onDisk('flushbak', '.json.bak')).toEqual({ n: 1 })
    expect(existsSync(path('flushbak', '.json.sync.tmp'))).toBe(false)
  })

  test('keepCopy copies the file under a label', () => {
    put('copy', '.json', JSON.stringify({ n: 3 }))
    new JsonStore('copy', { n: 0 }).keepCopy('before-restore')
    expect(onDisk('copy', '.before-restore.json')).toEqual({ n: 3 })
  })
})
