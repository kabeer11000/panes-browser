import { afterAll, describe, expect, test } from 'bun:test'
import { existsSync, mkdtempSync, readdirSync, rmSync, utimesSync, writeFileSync } from 'fs'
import { tmpdir } from 'os'
import { join } from 'path'
import { rowOf, withHistory, type SessionRow } from '@shared/sessionRows'
import { isSqliteWarning, openSession, type SqliteSession } from './sessionDb'

// Bun has node:sqlite too: the real database, files and all, as Panes uses it. Unlike Node's, Bun's keeps a closed
// database's file open until its statements are collected, so what needs the file gone or renamed right after a
// close (the log removed on close, a database read halfway then set aside) is checked in Electron's Node instead, by
// scripts/session-db-check.ts.

const dirs: string[] = []
afterAll(() => {
  Bun.gc(true)
  for (const d of dirs) {
    try {
      rmSync(d, { recursive: true, force: true })
    } catch {
      // still held by Bun (see above): left in the temporary folder
    }
  }
})
const fresh = (): string => {
  const d = mkdtempSync(join(tmpdir(), 'panes-session-'))
  dirs.push(d)
  return d
}

const record = (i: number, title = `Tab ${i}`): Record<string, unknown> => ({
  url: `https://t${i}.test/`,
  spaceId: 1,
  title,
  favicon: null,
  groupId: null,
  pinned: i === 0,
  history: {
    entries: [
      { url: `https://t${i}.test/back`, title: 'back' },
      { url: `https://t${i}.test/`, title, pageState: `state-${i}` }
    ],
    index: 1
  },
  shown: 100 + i
})
const json = (tabs: number): Record<string, unknown> => ({
  tabs: Array.from({ length: tabs }, (_, i) => record(i)),
  active: 1,
  groups: [],
  spaces: [{ spaceId: 1, active: 1, layout: null }],
  canvas: false
})
const writeJson = (dir: string, value: unknown, name = 'session-v2.json'): void =>
  writeFileSync(join(dir, name), JSON.stringify(value))

/** Each tab of a session read back, with its history read back into it. */
const full = (s: SqliteSession): unknown[] =>
  s.value.tabs.map((t, i) => JSON.parse(withHistory(JSON.stringify(t), s.history(s.keys[i]))))

/** What writeSession hands the store (`unread`: restored, not loaded since). */
const rowFor = (key: number, r: Record<string, unknown>, unread = false): SessionRow => {
  const row = rowOf(r)
  return { key, space: row.space, text: row.text, history: unread ? undefined : row.history }
}
const META = {
  active: 1,
  groups: [],
  spaces: [{ spaceId: 1, active: 1, layout: null }],
  canvas: false
}

describe('openSession', () => {
  test('nothing there: a new, empty session', () => {
    const dir = fresh()
    const s = openSession(dir)
    expect(s.source).toBe('new')
    expect(s.value.tabs).toEqual([])
    s.close()
    expect(existsSync(join(dir, 'session.db'))).toBe(true)
  })

  test('session-v2.json moves over whole, and is kept until a later start reads the database', () => {
    const dir = fresh()
    const before = json(3)
    writeJson(dir, before)
    const s = openSession(dir)
    expect(s.source).toBe('file')
    expect(full(s)).toEqual(before.tabs as unknown[])
    expect(s.value.active).toBe(1)
    // startup read no history
    expect(s.value.tabs[0].history).toBeUndefined()
    s.close()
    expect(existsSync(join(dir, 'session-v2.json'))).toBe(true)

    const again = openSession(dir)
    expect(again.source).toBe('file')
    expect(full(again)).toEqual(before.tabs as unknown[])
    again.close()
    expect(existsSync(join(dir, 'session-v2.json'))).toBe(false)
    expect(existsSync(join(dir, 'session-v2.json.migrated'))).toBe(true)
  })

  test('saves come back on the next start', () => {
    const dir = fresh()
    writeJson(dir, json(4))
    const s = openSession(dir)
    const rows = s.value.tabs.map((t, i) => rowFor(s.keys[i], t as never, true))
    rows[2] = { ...rowFor(s.keys[2], record(2, 'renamed')), history: '{"entries":[],"index":0}' }
    s.save([rows[2], rows[0], rows[1]], { ...META, active: 0 }) // tab 3 closed, tab 2 moved first
    s.close()

    const again = openSession(dir)
    expect(again.value.tabs.map((t) => t.title)).toEqual(['renamed', 'Tab 0', 'Tab 1'])
    expect(again.value.active).toBe(0)
    expect(again.history(again.keys[0])).toBe('{"entries":[],"index":0}')
    expect(again.history(again.keys[1])).toBe(JSON.stringify(record(0).history)) // never read, never rewritten
    expect(again.history(4)).toBeNull() // the closed tab's went with it
    again.close()
  })

  test('a crash during the import: the unfinished database is filled again from the JSON', () => {
    const dir = fresh()
    writeJson(dir, json(2))
    // what a crash before the import's commit leaves: the tables, no rows, user_version still 0
    const { DatabaseSync } = process.getBuiltinModule('node:sqlite')
    const half = new DatabaseSync(join(dir, 'session.db'))
    half.exec(
      'CREATE TABLE tabs (key INTEGER PRIMARY KEY, ord INTEGER, space INTEGER, record TEXT)'
    )
    half.close()
    const s = openSession(dir)
    expect(s.source).toBe('file')
    expect(full(s)).toEqual(json(2).tabs as unknown[])
    s.close()
    expect(readdirSync(dir).some((f) => f.includes('corrupt'))).toBe(false)
  })

  test('an unreadable database is set aside and the JSON taken', () => {
    const dir = fresh()
    writeJson(dir, json(2), 'session-v2.json.migrated')
    writeFileSync(join(dir, 'session.db'), 'not a database at all, not even close')
    const s = openSession(dir)
    expect(s.source).toBe('backup')
    expect(full(s)).toEqual(json(2).tabs as unknown[])
    s.close()
    expect(readdirSync(dir).some((f) => /^session\.corrupt-\d+\.db$/.test(f))).toBe(true)
  })

  test('an empty database file (a power loss) is not an empty session', () => {
    const dir = fresh()
    writeJson(dir, json(1), 'session-v2.json.bak')
    writeFileSync(join(dir, 'session.db'), '')
    const s = openSession(dir)
    expect(s.source).toBe('backup')
    expect(s.value.tabs.length).toBe(1)
    s.close()
  })

  test('an unreadable database and nothing else: broken, and an empty session', () => {
    const dir = fresh()
    writeFileSync(join(dir, 'session.db'), 'garbage garbage garbage garbage')
    const s = openSession(dir)
    expect(s.source).toBe('broken')
    expect(s.value.tabs).toEqual([])
    s.close()
  })

  test('an unreadable session-v2.json: its backup', () => {
    const dir = fresh()
    writeFileSync(join(dir, 'session-v2.json'), '{"tabs": [')
    writeJson(dir, json(2), 'session-v2.json.bak')
    const s = openSession(dir)
    expect(s.source).toBe('backup')
    expect(s.value.tabs.length).toBe(2)
    s.close()
  })

  test('a session-v2.json written after the database (an older Panes ran) is taken in', () => {
    const dir = fresh()
    writeJson(dir, json(2))
    openSession(dir).close()
    openSession(dir).close() // the JSON is renamed: moved over
    writeJson(dir, json(5)) // the older version wrote it since
    const later = (Date.now() + 60_000) / 1000
    utimesSync(join(dir, 'session-v2.json'), later, later)
    const s = openSession(dir)
    expect(s.value.tabs.length).toBe(5)
    expect(full(s)).toEqual(json(5).tabs as unknown[])
    s.save([rowFor(s.keys[0], record(0))], META) // closed down to one tab
    s.close()
    // dated ahead of the clock, it is still newer than that save: taken in once only, then set aside
    const after = openSession(dir)
    expect(after.value.tabs.length).toBe(1)
    after.close()
    expect(existsSync(join(dir, 'session-v2.json'))).toBe(false)
    expect(existsSync(join(dir, 'session-v2.json.migrated'))).toBe(true)
  })

  test('an older session-v2.json does not replace the database', () => {
    const dir = fresh()
    writeJson(dir, json(2))
    const s = openSession(dir)
    s.save([rowFor(s.keys[0], record(0))], META) // one tab left
    s.close()
    const earlier = (Date.now() - 60_000) / 1000
    utimesSync(join(dir, 'session-v2.json'), earlier, earlier)
    const again = openSession(dir)
    expect(again.value.tabs.length).toBe(1)
    again.close()
  })

  test('nothing changed: nothing written', () => {
    const dir = fresh()
    writeJson(dir, json(3))
    const s = openSession(dir)
    const rows = s.value.tabs.map((t, i) => rowFor(s.keys[i], t as never, true))
    Bun.sleepSync(5)
    s.save(rows, { ...s.value, tabs: undefined })
    s.close()
    // no transaction: the time of the last write is still the import's
    const again = openSession(dir)
    expect(again.savedAt).toBe(s.savedAt)
    again.close()
  })
})

describe('isSqliteWarning', () => {
  test("only Node's word that SQLite is experimental", () => {
    const text = 'SQLite is an experimental feature and might change at any time'
    expect(isSqliteWarning(text, 'ExperimentalWarning')).toBe(true)
    expect(isSqliteWarning(text, { type: 'ExperimentalWarning' })).toBe(true)
    const err = Object.assign(new Error(text), { name: 'ExperimentalWarning' })
    expect(isSqliteWarning(err)).toBe(true)
    expect(isSqliteWarning('WASI is an experimental feature', 'ExperimentalWarning')).toBe(false)
    expect(isSqliteWarning(text, 'DeprecationWarning')).toBe(false)
    expect(isSqliteWarning(text)).toBe(false)
  })
})
