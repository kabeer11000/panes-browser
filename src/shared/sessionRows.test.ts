import { describe, expect, test } from 'bun:test'
import {
  importPlan,
  JSON_MTIME,
  ORDER,
  readSession,
  rowOf,
  savedTime,
  SAVED_AT,
  SessionWriter,
  withHistory,
  type SessionBackend,
  type SessionRow,
  type SessionWrite
} from './sessionRows'

/** The rows in memory, a write applied all or nothing, as SQLite's transaction does. */
class MemoryBackend implements SessionBackend {
  rows = new Map<number, { key: number; space: number; text: string }>()
  histories = new Map<number, string>()
  metaRows = new Map<string, string>()
  fail = false

  tabs(): Array<{ key: number; space: number; text: string }> {
    return [...this.rows.values()].reverse() // in no particular order
  }
  meta(): Array<{ key: string; value: string }> {
    return [...this.metaRows].map(([key, value]) => ({ key, value }))
  }
  history(key: number): string | null {
    return this.histories.get(key) ?? null
  }
  write(w: SessionWrite): void {
    if (this.fail) throw new Error('disk full')
    const rows = new Map(this.rows)
    const histories = new Map(this.histories)
    const meta = new Map(this.metaRows)
    for (const key of w.dropTabs) {
      rows.delete(key)
      histories.delete(key)
    }
    for (const t of w.tabs) rows.set(t.key, { ...t })
    for (const h of w.histories) histories.set(h.key, h.history)
    for (const key of w.dropHistories) histories.delete(key)
    if (w.order) meta.set(ORDER, JSON.stringify(w.order))
    for (const m of w.meta) meta.set(m.key, m.value)
    for (const key of w.dropMeta) meta.delete(key)
    meta.set(SAVED_AT, '1')
    this.rows = rows
    this.histories = histories
    this.metaRows = meta
  }
}

const history = (i: number): object => ({
  entries: [
    { url: `https://t${i}.test/back`, title: 'back' },
    { url: `https://t${i}.test/`, title: `T${i}`, pageState: `state-${i}` }
  ],
  index: 1
})

const tab = (i: number, extra: object = {}): Record<string, unknown> => ({
  url: `https://t${i}.test/`,
  spaceId: 1 + (i % 3),
  title: `Tab ${i}`,
  favicon: null,
  groupId: null,
  pinned: false,
  history: history(i),
  shown: 1000 + i,
  ...extra
})

/** What lifecycle.ts writeSession hands the store for a tab (`unread`: restored, not loaded since). */
const rowFor = (key: number, record: Record<string, unknown>, unread = false): SessionRow => {
  const row = rowOf(record)
  return { key, space: row.space, text: row.text, history: unread ? undefined : row.history }
}

const META = {
  active: 0,
  groups: [],
  spaces: [{ spaceId: 1, active: 0, layout: null }],
  canvas: false
}

/** A writer and backend holding `n` tabs, as after a save. */
function saved(n: number): { backend: MemoryBackend; writer: SessionWriter; rows: SessionRow[] } {
  const backend = new MemoryBackend()
  const writer = new SessionWriter()
  const rows = Array.from({ length: n }, (_, i) => rowFor(i + 1, tab(i)))
  const w = writer.plan(rows, META)
  backend.write(w)
  writer.commit(w)
  return { backend, writer, rows }
}

/** A tab read back with its history put back, as session-v2.json had it. */
const whole = (backend: MemoryBackend, record: object, key: number): unknown =>
  JSON.parse(withHistory(JSON.stringify(record), backend.history(key)))

describe('rowOf and withHistory', () => {
  test('every field kept, unknown ones too, the history apart, and back as it was', () => {
    const record = tab(7, { future: { a: 1 } })
    const row = rowOf(record)
    expect(row.space).toBe(2)
    expect(JSON.parse(row.history!)).toEqual(history(7))
    const back = JSON.parse(row.text)
    expect(back.history).toBeUndefined()
    expect(back.future).toEqual({ a: 1 })
    expect(JSON.parse(withHistory(row.text, row.history))).toEqual(record)
  })

  test('no history, or a null one', () => {
    const plain = { url: 'https://x.test/', spaceId: 4 }
    expect(rowOf(plain)).toEqual({ text: JSON.stringify(plain), space: 4, history: null })
    expect(rowOf({ ...plain, history: null }).history).toBeNull()
    expect(withHistory(JSON.stringify(plain), null)).toBe(
      JSON.stringify({ ...plain, history: null })
    )
  })

  test('not a record at all', () => {
    expect(rowOf(null)).toEqual({ text: 'null', space: 0, history: null })
    expect(rowOf([1])).toEqual({ text: '[1]', space: 0, history: null })
    expect(withHistory('null', '{}')).toBe('null')
    expect(withHistory('{}', '{"index":0}')).toBe('{"history":{"index":0}}')
  })

  test('the same text as stringifying the record with its history', () => {
    const record = {
      url: 'https://a.test/"q"',
      spaceId: 1,
      title: 'a' + String.fromCharCode(0x2028) + 'b',
      history: history(1)
    }
    const { history: h, ...rest } = record
    expect(withHistory(JSON.stringify(rest), JSON.stringify(h))).toBe(
      JSON.stringify({ ...rest, history: h })
    )
  })
})

describe('importPlan and readSession', () => {
  const session = {
    tabs: [tab(0), tab(1, { history: null }), tab(2, { pinned: true, groupId: 5 })],
    active: 2,
    groups: [{ id: 5, name: 'G', color: 'blue', collapsed: false, spaceId: 3 }],
    spaces: [{ spaceId: 1, active: 0, layout: null }],
    canvas: true,
    unknownField: 'kept'
  }

  test('a session-v2.json goes in whole and comes back the same, histories apart', () => {
    const backend = new MemoryBackend()
    backend.write(importPlan(session))
    const read = readSession(backend)
    expect(read.keys).toEqual([1, 2, 3])
    expect(read.savedAt).toBe(1)
    const { tabs, ...rest } = read.value
    expect(rest).toEqual({
      active: 2,
      groups: session.groups,
      spaces: session.spaces,
      canvas: true,
      unknownField: 'kept'
    } as never)
    expect(tabs.every((t) => t.history === undefined)).toBe(true) // startup parses no history
    const full = tabs.map((t, i) => whole(backend, t, read.keys[i]))
    expect(full).toEqual(session.tabs)
    expect(backend.history(2)).toBeNull()
  })

  test('in the saved order, whatever order the rows come in; rows the order misses come last', () => {
    const { backend, writer, rows } = saved(4)
    const w = writer.plan([rows[2], rows[0], rows[3], rows[1]], META)
    backend.write(w)
    expect(readSession(backend).keys).toEqual([3, 1, 4, 2])
    backend.metaRows.set(ORDER, '[3,99,1]') // a key with no row is skipped
    expect(readSession(backend).keys).toEqual([3, 1, 2, 4])
    backend.metaRows.set(ORDER, 'not json')
    expect(readSession(backend).keys).toEqual([1, 2, 3, 4])
  })

  test('the reserved rows are not session fields', () => {
    const backend = new MemoryBackend()
    const w = importPlan({ ...session, [ORDER]: 'x', [SAVED_AT]: 5 })
    w.meta.push({ key: JSON_MTIME, value: '1234.5' })
    backend.write(w)
    const read = readSession(backend)
    expect(read.jsonMtime).toBe(1234.5)
    expect(Object.keys(read.value).sort()).toEqual(
      ['active', 'canvas', 'groups', 'spaces', 'tabs', 'unknownField'].sort()
    )
  })

  test('an empty or odd session', () => {
    const backend = new MemoryBackend()
    backend.write(importPlan({ active: 0 }))
    expect(readSession(backend).value).toEqual({ active: 0, tabs: [] })
    const b2 = new MemoryBackend()
    b2.write(importPlan({ tabs: 'no', active: 1 }))
    expect(readSession(b2).value).toEqual({ active: 1, tabs: [] })
  })

  test('the writer read back writes nothing for the same session', () => {
    const backend = new MemoryBackend()
    backend.write(importPlan(session))
    const read = readSession(backend)
    const rows = session.tabs.map((t, i) => rowFor(read.keys[i], t, true))
    expect(SessionWriter.empty(read.writer.plan(rows, session))).toBe(true)
  })

  test('a row that does not parse fails the read (the database is then set aside)', () => {
    const backend = new MemoryBackend()
    backend.rows.set(1, { key: 1, space: 1, text: '{"url":' })
    expect(() => readSession(backend)).toThrow()
  })
})

describe('SessionWriter', () => {
  test('nothing changed: nothing written', () => {
    const { writer, rows } = saved(50)
    expect(SessionWriter.empty(writer.plan(rows, META))).toBe(true)
  })

  test('only the tabs that changed, at thousands of tabs', () => {
    const { writer, rows, backend } = saved(5000)
    const next = rows.slice()
    for (let i = 0; i < 5000; i += 250) next[i] = rowFor(i + 1, tab(i, { title: 'changed' }))
    const w = writer.plan(next, META)
    expect(w.tabs.length).toBe(20)
    expect(w.histories.length + w.dropHistories.length + w.dropTabs.length + w.meta.length).toBe(0)
    expect(w.order).toBeNull()
    backend.write(w)
    writer.commit(w)
    expect(JSON.parse(backend.rows.get(251)!.text).title).toBe('changed')
    expect(SessionWriter.empty(writer.plan(next, META))).toBe(true)
  })

  test('the same text made again counts as the same', () => {
    const { writer, rows } = saved(3)
    const again = rows.map((r) => ({ ...r, text: (' ' + r.text).slice(1) }))
    expect(SessionWriter.empty(writer.plan(again, META))).toBe(true)
  })

  test('a moved tab rewrites the order, not the tabs', () => {
    const { writer, rows } = saved(5)
    const w = writer.plan([rows[0], rows[2], rows[1], rows[3], rows[4]], META)
    expect(w.tabs).toEqual([])
    expect(w.order).toEqual([1, 3, 2, 4, 5])
  })

  test('a closed tab: its rows go', () => {
    const { writer, rows, backend } = saved(3)
    const w = writer.plan([rows[0], rows[2]], META)
    expect(w.dropTabs).toEqual([2])
    expect(w.order).toEqual([1, 3])
    backend.write(w)
    expect(backend.histories.has(2)).toBe(false)
  })

  test('a new tab, with and without a history', () => {
    const { writer, rows } = saved(2)
    const w = writer.plan(
      [...rows, rowFor(10, tab(10)), rowFor(11, tab(11, { history: null }))],
      META
    )
    expect(w.tabs.map((t) => t.key)).toEqual([10, 11])
    expect(w.histories.map((h) => h.key)).toEqual([10])
    expect(w.dropHistories).toEqual([])
    expect(w.order).toEqual([1, 2, 10, 11])
  })

  test('a history changed or gone, the record the same', () => {
    const { writer, rows } = saved(2)
    const w = writer.plan(
      [
        { ...rows[0], history: '{"scrolled":1}' },
        { ...rows[1], history: null }
      ],
      META
    )
    expect(w.tabs).toEqual([])
    expect(w.histories).toEqual([{ key: 1, history: '{"scrolled":1}' }])
    expect(w.dropHistories).toEqual([2])
  })

  test('a restored history not read back: left alone, then written once known', () => {
    const backend = new MemoryBackend()
    backend.write(importPlan({ tabs: [tab(0), tab(1)], ...META }))
    const read = readSession(backend)
    const unread = [tab(0), tab(1)].map((t, i) => rowFor(read.keys[i], t, true))
    // renamed: the record is rewritten, the history left as it is, and still not known
    const renamed = rowFor(read.keys[1], tab(1, { title: 'new' }), true)
    const w1 = read.writer.plan([unread[0], renamed], META)
    expect(w1.tabs.map((t) => t.key)).toEqual([2])
    expect(w1.histories.length + w1.dropHistories.length).toBe(0)
    backend.write(w1)
    read.writer.commit(w1)
    expect(backend.history(2)).toBe(JSON.stringify(history(1)))
    // loaded, with no history now: the saved one goes (not known, so it may be there)
    const w2 = read.writer.plan([unread[0], { ...renamed, history: null }], META)
    expect(w2.dropHistories).toEqual([2])
    backend.write(w2)
    read.writer.commit(w2)
    expect(
      SessionWriter.empty(read.writer.plan([unread[0], { ...renamed, history: null }], META))
    ).toBe(true)
    // loaded with the same history it had: written once, then known
    const loaded = rowFor(read.keys[0], tab(0))
    const w3 = read.writer.plan([loaded, { ...renamed, history: null }], META)
    expect(w3.histories.map((h) => h.key)).toEqual([1])
    backend.write(w3)
    read.writer.commit(w3)
    expect(
      SessionWriter.empty(read.writer.plan([loaded, { ...renamed, history: null }], META))
    ).toBe(true)
  })

  test('the window fields: only those that changed, one gone dropped', () => {
    const { writer, rows } = saved(2)
    const w = writer.plan(rows, { ...META, active: 1, canvas: undefined })
    expect(w.meta).toEqual([{ key: 'active', value: '1' }])
    expect(w.dropMeta).toEqual(['canvas'])
  })

  test('a failed write is written again by the next save', () => {
    const { writer, rows, backend } = saved(3)
    const next = [rowFor(1, tab(0, { title: 'new' })), rows[2], rows[1]]
    backend.fail = true
    const w = writer.plan(next, META)
    expect(() => backend.write(w)).toThrow()
    backend.fail = false
    const again = writer.plan(next, META)
    expect(again).toEqual(w)
    backend.write(again)
    writer.commit(again)
    expect(JSON.parse(backend.rows.get(1)!.text).title).toBe('new')
    expect(readSession(backend).keys).toEqual([1, 3, 2])
  })

  test('the same key twice is a mistake, not a silent overwrite', () => {
    const { writer, rows } = saved(2)
    expect(() => writer.plan([rows[0], rows[0]], META)).toThrow()
  })
})

describe('savedTime', () => {
  test('a saved time comes back as it was', () => {
    expect(savedTime(1_700_000_000_000)).toBe(1_700_000_000_000)
  })
  test('missing or broken reads as never: not recent', () => {
    for (const v of [undefined, null, '5', NaN, Infinity, -1, 0]) expect(savedTime(v)).toBe(0)
  })
  test('a record keeps when it was opened through a save and read back', () => {
    const text = JSON.stringify({ url: 'https://a.test/', spaceId: 1, shown: 0, opened: 42 })
    const back = JSON.parse(text) as { shown?: unknown; opened?: unknown }
    expect([savedTime(back.shown), savedTime(back.opened)]).toEqual([0, 42])
  })
})
