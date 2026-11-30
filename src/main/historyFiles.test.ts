import { afterAll, describe, expect, test } from 'bun:test'
import {
  appendFileSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  renameSync,
  rmSync,
  writeFileSync
} from 'fs'
import { tmpdir } from 'os'
import { join } from 'path'
import {
  applyOp,
  encodeOp,
  encodeSnapshot,
  segmentName,
  type HistoryOp,
  type HistoryState
} from '@shared/historyOps'
import type { HistoryEntry } from '@shared/types'
import { compactHistory, loadHistory, SegmentWriter } from './historyFiles'

const root = mkdtempSync(join(tmpdir(), 'panes-historyfiles-'))
afterAll(() => rmSync(root, { recursive: true, force: true }))
let n = 0
const fresh = (): string => {
  const d = join(root, String(n++))
  mkdirSync(d)
  return d
}

const B = 'history'
const entry = (id: number): HistoryEntry => ({
  id,
  url: `https://e${id}.example/`,
  title: `Page ${id}`,
  favicon: null,
  time: id * 1000
})
const add = (id: number): HistoryOp => ({ op: 'add', e: entry(id) })
const ids = (s: HistoryState): number[] => s.entries.map((e) => e.id)
const seg = (dir: string, k: number, ops: HistoryOp[]): void =>
  writeFileSync(join(dir, segmentName(B, k)), ops.map(encodeOp).join(''))
const legacy = (dir: string, ...list: number[]): void =>
  writeFileSync(
    join(dir, 'history.json'),
    JSON.stringify({ nextId: Math.max(0, ...list) + 1, entries: list.map(entry) })
  )
const segments = (dir: string): string[] => readdirSync(dir).filter((f) => f.endsWith('.jsonl'))

describe('loadHistory', () => {
  test('nothing on disk is an empty history starting at segment 1', () => {
    const h = loadHistory(fresh(), B)
    expect(h.state).toEqual({ nextId: 1, entries: [] })
    expect(h.last + 1).toBe(1)
    expect(h.from).toBe('none')
    expect(h.source).toBe('new')
  })

  test('migration: the old history.json is the base, read and never changed', () => {
    const dir = fresh()
    legacy(dir, 3, 2, 1)
    const before = readFileSync(join(dir, 'history.json'), 'utf8')
    const h = loadHistory(dir, B)
    expect(ids(h.state)).toEqual([3, 2, 1])
    expect(h.state.nextId).toBe(4)
    expect(h.from).toBe('legacy')
    expect(readFileSync(join(dir, 'history.json'), 'utf8')).toBe(before)
  })

  test('migration recovers a cut-off history.json from its backup', () => {
    const dir = fresh()
    legacy(dir, 2, 1)
    renameSync(join(dir, 'history.json'), join(dir, 'history.json.bak'))
    writeFileSync(join(dir, 'history.json'), '{"nextId":3,"entries":[{"id":2')
    expect(ids(loadHistory(dir, B).state)).toEqual([2, 1])
  })

  test('segments after the base are replayed in order (10 after 9)', () => {
    const dir = fresh()
    legacy(dir, 1)
    seg(dir, 9, [add(2)])
    seg(dir, 10, [add(3), { op: 'del', ids: [1] }])
    const h = loadHistory(dir, B)
    expect(ids(h.state)).toEqual([3, 2])
    expect(h.replayed).toBe(2)
    expect(h.last).toBe(10)
  })

  test('segments the snapshot already covers are not applied twice', () => {
    const dir = fresh()
    writeFileSync(
      join(dir, 'history.snapshot.json'),
      encodeSnapshot({ upTo: 2, nextId: 3, entries: [entry(2), entry(1)] })
    )
    seg(dir, 1, [add(1)])
    seg(dir, 2, [add(2)])
    seg(dir, 3, [add(3)])
    const h = loadHistory(dir, B)
    expect(ids(h.state)).toEqual([3, 2, 1])
    expect(h.replayed).toBe(1)
  })

  test('a snapshot wins over the old history.json', () => {
    const dir = fresh()
    legacy(dir, 1)
    writeFileSync(
      join(dir, 'history.snapshot.json'),
      encodeSnapshot({ upTo: 1, nextId: 6, entries: [entry(5)] })
    )
    expect(ids(loadHistory(dir, B).state)).toEqual([5])
  })

  test('a torn last line costs that visit only', () => {
    const dir = fresh()
    seg(dir, 1, [add(1), add(2)])
    appendFileSync(join(dir, segmentName(B, 1)), encodeOp(add(3)).slice(0, 15))
    const h = loadHistory(dir, B)
    expect(ids(h.state)).toEqual([2, 1])
    expect(h.bad).toBe(1)
  })

  test('a corrupt snapshot falls back to its backup plus the segments after it: nothing lost', () => {
    const dir = fresh()
    const file = join(dir, 'history.snapshot.json')
    writeFileSync(file + '.bak', encodeSnapshot({ upTo: 1, nextId: 2, entries: [entry(1)] }))
    writeFileSync(file, '\0'.repeat(300))
    seg(dir, 2, [add(2)])
    seg(dir, 3, [add(3)])
    const h = loadHistory(dir, B)
    expect(ids(h.state)).toEqual([3, 2, 1])
    expect(h.source).toBe('backup')
    expect(readdirSync(dir).some((f) => f.startsWith('history.snapshot.corrupt-'))).toBe(true)
  })

  test('the worker reads without moving files', () => {
    const dir = fresh()
    writeFileSync(join(dir, 'history.snapshot.json'), 'garbage')
    loadHistory(dir, B, { aside: false })
    expect(existsSync(join(dir, 'history.snapshot.json'))).toBe(true)
  })

  test('no readable snapshot at all falls back to the old history.json', () => {
    const dir = fresh()
    legacy(dir, 1)
    writeFileSync(join(dir, 'history.snapshot.json'), '{"upTo":3,"ent')
    const h = loadHistory(dir, B)
    expect(h.source).toBe('broken')
    expect(h.from).toBe('legacy')
    expect(ids(h.state)).toEqual([1])
  })
})

describe('compactHistory', () => {
  test('folds the old history.json and the segments into a snapshot, deleting nothing the first time', () => {
    const dir = fresh()
    legacy(dir, 1)
    seg(dir, 1, [add(2)])
    seg(dir, 2, [add(3)])
    expect(compactHistory(dir, B, 1)).toBe(2)
    const h = loadHistory(dir, B)
    expect(ids(h.state)).toEqual([3, 2, 1])
    expect(h.upTo).toBe(1)
    // no backup snapshot yet: the old history.json plus segment 1 is still the fallback
    expect(segments(dir)).toEqual(['history.1.jsonl', 'history.2.jsonl'])
    expect(existsSync(join(dir, 'history.json'))).toBe(true)
  })

  test('deletes only the segments the backup snapshot covers too', () => {
    const dir = fresh()
    legacy(dir)
    seg(dir, 1, [add(1)])
    compactHistory(dir, B, 1)
    seg(dir, 2, [add(2)])
    compactHistory(dir, B, 2)
    expect(segments(dir)).toEqual(['history.2.jsonl'])
    seg(dir, 3, [add(3)])
    compactHistory(dir, B, 3)
    expect(segments(dir)).toEqual(['history.3.jsonl'])
    expect(ids(loadHistory(dir, B).state)).toEqual([3, 2, 1])
    // and the backup alone plus what is left gives the same
    rmSync(join(dir, 'history.snapshot.json'))
    expect(ids(loadHistory(dir, B).state)).toEqual([3, 2, 1])
  })

  test('leaves segments after upTo alone (main is writing them)', () => {
    const dir = fresh()
    seg(dir, 1, [add(1)])
    seg(dir, 2, [add(2)])
    compactHistory(dir, B, 1)
    expect(ids(loadHistory(dir, B).state)).toEqual([2, 1])
  })

  test('a crash after writing the new copy but before its rename loses nothing', () => {
    const dir = fresh()
    const file = join(dir, 'history.snapshot.json')
    seg(dir, 1, [add(1)])
    compactHistory(dir, B, 1)
    seg(dir, 2, [add(2)])
    compactHistory(dir, B, 2)
    // as if the second one stopped between "file -> .bak" and ".tmp -> file"
    renameSync(file, file + '.tmp')
    seg(dir, 3, [add(3)])
    expect(ids(loadHistory(dir, B, { aside: false }).state)).toEqual([3, 2, 1])
    // and the next compaction from there keeps the backup's segments
    compactHistory(dir, B, 3)
    rmSync(file)
    expect(ids(loadHistory(dir, B, { aside: false }).state)).toEqual([3, 2, 1])
  })

  test('a half-written new copy (killed mid-write) is ignored', () => {
    const dir = fresh()
    const file = join(dir, 'history.snapshot.json')
    seg(dir, 1, [add(1)])
    compactHistory(dir, B, 1)
    writeFileSync(file + '.tmp', '{"upTo":2,"nextId":3,"entries":[{"id"')
    seg(dir, 2, [add(2)])
    expect(ids(loadHistory(dir, B).state)).toEqual([2, 1])
  })

  test('does nothing when the snapshot already covers upTo', () => {
    const dir = fresh()
    seg(dir, 1, [add(1)])
    compactHistory(dir, B, 1)
    const before = readFileSync(join(dir, 'history.snapshot.json'), 'utf8')
    compactHistory(dir, B, 1)
    expect(readFileSync(join(dir, 'history.snapshot.json'), 'utf8')).toBe(before)
  })
})

describe('SegmentWriter', () => {
  test('appends lines that load back, and opens no file until the first one', async () => {
    const dir = fresh()
    const w = new SegmentWriter(dir, B, 1, 5)
    expect(segments(dir)).toEqual([])
    const live: HistoryState = { nextId: 1, entries: [] }
    for (const op of [add(1), add(2), { op: 'meta', id: 2, title: 'T' } as HistoryOp]) {
      applyOp(live, op)
      w.append(encodeOp(op))
    }
    expect(loadHistory(dir, B).state).toEqual(live)
    expect(await w.rotate()).toBe(1)
    w.flush()
  })

  test('rotate moves on to the next segment once the old one is closed', async () => {
    const dir = fresh()
    const w = new SegmentWriter(dir, B, 4)
    w.append(encodeOp(add(1)))
    const done = await w.rotate()
    expect(done).toBe(4)
    expect(w.n).toBe(5)
    expect(w.bytes).toBe(0)
    w.append(encodeOp(add(2)))
    expect(segments(dir).sort()).toEqual(['history.4.jsonl', 'history.5.jsonl'])
    // the closed segment can be deleted (Windows refuses while a handle is open)
    rmSync(join(dir, segmentName(B, 4)))
    w.flush()
    await w.rotate()
  })

  test('a rotate with nothing written gives the number without a file', async () => {
    const dir = fresh()
    const w = new SegmentWriter(dir, B, 1)
    expect(await w.rotate()).toBe(1)
    expect(segments(dir)).toEqual([])
  })

  test('flush forces what is written onto the disk without waiting for the timer', async () => {
    const dir = fresh()
    const w = new SegmentWriter(dir, B, 1, 60_000)
    w.append(encodeOp(add(1)))
    w.flush()
    expect(ids(loadHistory(dir, B).state)).toEqual([1])
    await w.rotate()
  })
})
