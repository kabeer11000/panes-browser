import { describe, expect, test } from 'bun:test'
import {
  applyOp,
  asSnapshot,
  encodeOp,
  encodeSnapshot,
  isOp,
  parseLog,
  segmentName,
  segmentNumber,
  segmentsIn,
  type HistoryOp,
  type HistoryState
} from './historyOps'
import type { HistoryEntry } from './types'

const entry = (id: number, time = id * 1000, url = `https://e${id}.example/`): HistoryEntry => ({
  id,
  url,
  title: `Page ${id}`,
  favicon: null,
  time
})
const state = (...entries: HistoryEntry[]): HistoryState => ({
  nextId: entries.reduce((m, e) => Math.max(m, e.id), 0) + 1,
  entries
})

describe('applyOp', () => {
  test('add puts the visit on top and moves nextId past it', () => {
    const s = state(entry(1))
    applyOp(s, { op: 'add', e: entry(2) })
    expect(s.entries.map((e) => e.id)).toEqual([2, 1])
    expect(s.nextId).toBe(3)
  })

  test('add keeps the history to its cap, dropping the oldest', () => {
    const s = state(entry(2), entry(1))
    applyOp(s, { op: 'add', e: entry(3) }, 2)
    expect(s.entries.map((e) => e.id)).toEqual([3, 2])
  })

  test('time moves one visit and leaves the rest', () => {
    const s = state(entry(2), entry(1))
    applyOp(s, { op: 'time', id: 2, time: 99 })
    expect(s.entries[0].time).toBe(99)
    expect(s.entries[1].time).toBe(1000)
  })

  test('meta sets the title and icon given, and only those', () => {
    const s = state(entry(1))
    applyOp(s, { op: 'meta', id: 1, favicon: 'https://e1.example/i.png' })
    expect(s.entries[0]).toMatchObject({ title: 'Page 1', favicon: 'https://e1.example/i.png' })
    applyOp(s, { op: 'meta', id: 1, title: 'New' })
    expect(s.entries[0]).toMatchObject({ title: 'New', favicon: 'https://e1.example/i.png' })
  })

  test('a change to a visit no longer there changes nothing', () => {
    const s = state(entry(1))
    applyOp(s, { op: 'meta', id: 7, title: 'x' })
    applyOp(s, { op: 'time', id: 7, time: 5 })
    expect(s).toEqual(state(entry(1)))
  })

  test('del removes by id and gives a new array, leaving the old one as it was', () => {
    const s = state(entry(3), entry(2), entry(1))
    const before = s.entries
    applyOp(s, { op: 'del', ids: [2, 9] })
    expect(s.entries.map((e) => e.id)).toEqual([3, 1])
    expect(before).toHaveLength(3)
  })

  test('clear drops visits from a time on, or all of them', () => {
    const s = state(entry(3), entry(2), entry(1))
    applyOp(s, { op: 'clear', from: 2000 })
    expect(s.entries.map((e) => e.id)).toEqual([1])
    applyOp(s, { op: 'clear', from: null })
    expect(s.entries).toEqual([])
    expect(s.nextId).toBe(4) // ids are never reused
  })

  test('merge sorts imported visits in by time, within the cap', () => {
    const s = state(entry(2, 5000), entry(1, 1000))
    applyOp(s, { op: 'merge', add: [entry(3, 3000), entry(4, 9000)] }, 3)
    expect(s.entries.map((e) => e.id)).toEqual([4, 2, 3])
    expect(s.nextId).toBe(5)
  })
})

describe('isOp', () => {
  test('accepts every op it writes', () => {
    const ops: HistoryOp[] = [
      { op: 'add', e: entry(1) },
      { op: 'time', id: 1, time: 2 },
      { op: 'meta', id: 1, title: 't' },
      { op: 'del', ids: [1, 2] },
      { op: 'clear', from: null },
      { op: 'clear', from: 5 },
      { op: 'merge', add: [entry(2)] }
    ]
    for (const op of ops) expect(isOp(JSON.parse(JSON.stringify(op)))).toBe(true)
  })

  test('turns down wrong shapes', () => {
    for (const v of [
      null,
      7,
      [],
      { op: 'nope' },
      { op: 'add', e: { id: 1 } },
      { op: 'add', e: { ...entry(1), id: 1.5 } },
      { op: 'time', id: '1', time: 2 },
      { op: 'meta', id: 1, title: 3 },
      { op: 'del', ids: [1, 'x'] },
      { op: 'clear' },
      { op: 'merge', add: [{}] }
    ])
      expect(isOp(v)).toBe(false)
  })
})

describe('parseLog', () => {
  const lines = [
    { op: 'add', e: entry(1) } as HistoryOp,
    { op: 'time', id: 1, time: 5 } as HistoryOp
  ]
  const text = lines.map(encodeOp).join('')

  test('reads every line back', () => {
    expect(parseLog(text)).toEqual({ ops: lines, bad: 0 })
  })

  test('a torn last line (a crash mid-append) is skipped, the rest kept', () => {
    const torn = text + encodeOp({ op: 'add', e: entry(2) }).slice(0, 20)
    expect(parseLog(torn)).toEqual({ ops: lines, bad: 1 })
  })

  test('zero bytes a power loss left at the end are ignored', () => {
    expect(parseLog(text + '\0'.repeat(512))).toEqual({ ops: lines, bad: 0 })
  })

  test('a torn line followed by lines written after a restart loses only that line', () => {
    // the next run starts a new segment, but even appended to the same file the line after the tear is safe
    const later = encodeOp({ op: 'del', ids: [1] })
    const out = parseLog(text + '{"op":"add","e":{"id":2,"u' + '\n' + later)
    expect(out.ops).toEqual([...lines, { op: 'del', ids: [1] }])
    expect(out.bad).toBe(1)
  })

  test('a line of another shape is skipped and counted', () => {
    expect(parseLog('{"op":"what"}\n[1]\n' + text).bad).toBe(2)
  })

  test('an empty file has no ops', () => {
    expect(parseLog('')).toEqual({ ops: [], bad: 0 })
  })
})

describe('replaying the log', () => {
  test('gives what was held in memory', () => {
    const live = state()
    const ops: HistoryOp[] = [
      { op: 'add', e: entry(1) },
      { op: 'add', e: entry(2) },
      { op: 'meta', id: 2, title: 'Two' },
      { op: 'time', id: 2, time: 2500 },
      { op: 'merge', add: [entry(3, 1500)] },
      { op: 'del', ids: [1] },
      { op: 'add', e: entry(4) }
    ]
    let text = ''
    for (const op of ops) {
      applyOp(live, op)
      text += encodeOp(op)
    }
    const again = state()
    for (const op of parseLog(text).ops) applyOp(again, op)
    expect(again).toEqual(live)
  })
})

describe('snapshots', () => {
  test('round trip, with upTo first in the text', () => {
    const snap = { upTo: 4, ...state(entry(2), entry(1)) }
    const text = encodeSnapshot(snap)
    expect(text.startsWith('{"upTo":4,')).toBe(true)
    expect(asSnapshot(JSON.parse(text))).toEqual(snap)
  })

  test('a history.json from before the log reads as upTo 0', () => {
    expect(asSnapshot({ nextId: 3, entries: [entry(2), entry(1)] })).toEqual({
      upTo: 0,
      ...state(entry(2), entry(1))
    })
  })

  test('nextId is never at or below an id in use', () => {
    expect(asSnapshot({ nextId: 1, entries: [entry(5)] })?.nextId).toBe(6)
    expect(asSnapshot({ entries: [] })?.nextId).toBe(1)
  })

  test('bad entries are dropped and the wrong shape is no snapshot', () => {
    expect(asSnapshot({ nextId: 2, entries: [entry(1), { id: 'x' }] })?.entries).toEqual([entry(1)])
    expect(asSnapshot({ nextId: 2 })).toBeNull()
    expect(asSnapshot([1])).toBeNull()
    expect(asSnapshot(null)).toBeNull()
  })
})

describe('segment names', () => {
  test('round trip', () => {
    expect(segmentName('history', 12)).toBe('history.12.jsonl')
    expect(segmentNumber('history', 'history.12.jsonl')).toBe(12)
  })

  test('other files are not segments', () => {
    for (const f of [
      'history.json',
      'history.snapshot.json',
      'history.x.jsonl',
      'history..jsonl',
      'history.1.jsonl.tmp',
      'other.1.jsonl',
      'history.-1.jsonl'
    ])
      expect(segmentNumber('history', f)).toBeNull()
  })

  test('segmentsIn sorts by number, not by name', () => {
    expect(
      segmentsIn('history', [
        'history.10.jsonl',
        'history.json',
        'history.9.jsonl',
        'history.1.jsonl'
      ])
    ).toEqual([1, 9, 10])
  })
})
