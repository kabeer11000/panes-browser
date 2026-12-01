import { describe, expect, test } from 'bun:test'
import {
  assembleBoard,
  boardsToImport,
  BoardTable,
  BoardWriter,
  HEAD,
  rowKeys,
  sameJson,
  splitBoard,
  type BoardBackend,
  type BoardRow,
  type BoardWrite
} from './boardRows'

type Board = Record<string, unknown>

/** The rows in memory, written a transaction at a time (all or nothing), counting what each write touched. */
class FakeBackend implements BoardBackend {
  data = new Map<string, Map<string, string>>()
  writes: BoardWrite[][] = []
  failNext = false

  rows(space: string): BoardRow[] {
    return [...(this.data.get(space) ?? new Map<string, string>())].map(([key, body]) => ({
      key,
      body
    }))
  }

  spaces(): string[] {
    return [...this.data.keys()].filter((s) => (this.data.get(s)?.size ?? 0) > 0)
  }

  write(writes: readonly BoardWrite[]): void {
    if (this.failNext) {
      this.failNext = false
      throw new Error('disk full')
    }
    const copy = new Map([...this.data].map(([s, rows]) => [s, new Map(rows)]))
    for (const w of writes) {
      const rows = w.all ? new Map<string, string>() : (copy.get(w.space) ?? new Map())
      for (const key of w.drops) rows.delete(key)
      for (const r of w.puts) rows.set(r.key, r.body)
      copy.set(w.space, rows)
    }
    this.data = copy
    this.writes.push([...writes])
  }

  /** Rows put and dropped by the last write. */
  get lastTouched(): { puts: string[]; drops: string[]; all: boolean } {
    const ws = this.writes[this.writes.length - 1] ?? []
    return {
      puts: ws.flatMap((w) => w.puts.map((r) => r.key)).sort(),
      drops: ws.flatMap((w) => w.drops).sort(),
      all: ws.some((w) => w.all)
    }
  }
}

const card = (id: number, x = 0): Board => ({
  id,
  url: `https://e.com/${id}`,
  x,
  y: 0,
  frame: null
})
const board = (n: number, extra: Board = {}): Board => ({
  v: 1,
  boot: 'b',
  seq: n,
  frames: [{ id: 'f1', name: 'One', kind: 'user', x: 0, y: 0, w: 10, h: 10, pinned: true }],
  cards: Array.from({ length: n }, (_, i) => card(i + 1)),
  notes: [],
  items: { '-1': { kind: 'link', url: 'https://a.com/' }, '-2': { kind: 'text', text: 'hi' } },
  connectors: [{ id: 'c1', from: { card: 1 }, to: { card: 2 } }],
  view: { x: 1, y: 2, k: 1 },
  usedAt: 1,
  ...extra
})
/** The rows a first save writes. */
const rowsOf = (b: Board): BoardRow[] => new BoardWriter().plan('x', b).puts
const roundTrip = (b: Board): Board | null => assembleBoard(rowsOf(b))
const asJson = (v: unknown): unknown => JSON.parse(JSON.stringify(v))
const accept = (raw: unknown): Board | null =>
  raw && typeof raw === 'object' && (raw as Board).v === 1 ? (raw as Board) : null

describe('boardRows and assembleBoard', () => {
  test('a board comes back as JSON would keep it, field order included', () => {
    const b = board(5, { marks: [{ id: 'm1', kind: 'pen', pts: [1, 2, 3] }], split: [1, 2] })
    const back = roundTrip(b)
    expect(back).toEqual(asJson(b) as Board)
    expect(JSON.stringify(back)).toBe(JSON.stringify(b))
  })

  test('missing lists stay missing, and unknown fields stay in the head', () => {
    const b: Board = {
      v: 1,
      boot: '',
      seq: 0,
      frames: [],
      cards: [],
      notes: [],
      future: { a: [1] }
    }
    const back = roundTrip(b)!
    expect(JSON.stringify(back)).toBe(JSON.stringify(b))
    expect('connectors' in back).toBe(false)
    expect('items' in back).toBe(false)
  })

  test('a row per element, keyed by id', () => {
    const keys = rowKeys(splitBoard(board(3)))
    expect(keys).toContain('cards:1')
    expect(keys).toContain('cards:3')
    expect(keys).toContain('frames:f1')
    expect(keys).toContain('items:-2')
    expect(keys).toContain('connectors:c1')
    expect(keys).toContain('order:cards')
    expect(keys).toContain(HEAD)
  })

  test('elements with the same id, or none, still each get a row of their own', () => {
    const b = board(0, {
      cards: [card(1, 1), card(1, 2), { url: 'x' }, card(1, 3), null],
      notes: ['loose', 'loose']
    })
    expect(JSON.stringify(roundTrip(b))).toBe(JSON.stringify(b))
  })

  test('a number id and the same id as a string do not take each other’s row', () => {
    const b = board(0, { marks: [{ id: 1 }, { id: '1' }] })
    expect(JSON.stringify(roundTrip(b))).toBe(JSON.stringify(b))
  })

  test('an undefined element is null, as JSON has it', () => {
    const b = board(0, { notes: [undefined] })
    expect(roundTrip(b)).toEqual(asJson(b) as Board)
  })

  test('rows that do not make a board throw; none at all is no board', () => {
    expect(assembleBoard([])).toBeNull()
    const rows = rowsOf(board(2))
    expect(() => assembleBoard(rows.filter((r) => r.key !== 'cards:2'))).toThrow()
    expect(() => assembleBoard(rows.filter((r) => r.key !== HEAD))).toThrow()
    expect(() => assembleBoard(rows.filter((r) => r.key !== 'order:cards'))).toThrow()
    expect(() =>
      assembleBoard(rows.map((r) => (r.key === 'cards:1' ? { ...r, body: '{"id"' } : r)))
    ).toThrow()
  })
})

describe('sameJson', () => {
  test('compares as JSON, field order included', () => {
    expect(sameJson({ a: 1, b: [1, { c: 'x' }] }, { a: 1, b: [1, { c: 'x' }] })).toBe(true)
    expect(sameJson({ a: 1, b: 2 }, { b: 2, a: 1 })).toBe(false)
    expect(sameJson([1, 2], [1, 2, 3])).toBe(false)
    expect(sameJson({ a: null }, { a: 0 })).toBe(false)
    expect(sameJson([], {})).toBe(false)
    expect(sameJson('1', 1)).toBe(false)
  })
})

describe('BoardWriter', () => {
  test('writes only the rows that changed since the last write', () => {
    const wr = new BoardWriter()
    const first = wr.plan('1', board(100))
    expect(first.all).toBe(true) // its rows on disk were never read: replaced whole
    wr.commit(first)
    const moved = board(100)
    ;(moved.cards as Board[])[41] = card(42, 500)
    moved.usedAt = 2
    const w = wr.plan('1', moved)
    expect(w.all).toBe(false)
    expect(w.puts.map((r) => r.key).sort()).toEqual(['cards:42', HEAD])
    expect(w.drops).toEqual([])
  })

  test('an added or removed element writes its row and the order', () => {
    const wr = new BoardWriter()
    wr.commit(wr.plan('1', board(10)))
    const fewer = board(10)
    fewer.cards = (fewer.cards as Board[]).filter((c) => c.id !== 3)
    const w = wr.plan('1', fewer)
    expect(w.puts.map((r) => r.key)).toEqual(['order:cards'])
    expect(w.drops).toEqual(['cards:3'])
    wr.commit(w)
    const more = { ...fewer, cards: [...(fewer.cards as Board[]), card(99)] }
    expect(
      wr
        .plan('1', more)
        .puts.map((r) => r.key)
        .sort()
    ).toEqual(['cards:99', 'order:cards'])
  })

  test('a list that goes away drops its rows and its order', () => {
    const wr = new BoardWriter()
    wr.commit(wr.plan('1', board(2)))
    const b = board(2)
    delete b.connectors
    const w = wr.plan('1', b)
    expect(w.drops.sort()).toEqual(['connectors:c1', 'order:connectors'])
    expect(w.puts.map((r) => r.key)).toEqual([HEAD])
  })

  test('a reorder writes just the order; a moved element that changed too, its row', () => {
    const wr = new BoardWriter()
    wr.commit(wr.plan('1', board(4)))
    const b = board(4)
    const cards = (b.cards as Board[]).slice().reverse()
    cards[0] = { ...cards[0], x: 7 } // card 4, now first
    const w = wr.plan('1', { ...b, cards })
    expect(w.puts.map((r) => r.key).sort()).toEqual(['cards:4', 'order:cards'])
    expect(w.drops).toEqual([])
  })

  test('items reordered or with one entry changed', () => {
    const wr = new BoardWriter()
    wr.commit(wr.plan('1', board(1)))
    const items = {
      '-2': { kind: 'text', text: 'hi' },
      '-1': { kind: 'link', url: 'https://b.com/' }
    }
    const w = wr.plan('1', board(1, { items }))
    expect(w.puts.map((r) => r.key).sort()).toEqual(['items:-1', 'order:items'])
  })

  test('a list that became a record is rewritten, and reads back', () => {
    const be = new FakeBackend()
    const t = new BoardTable(be, accept)
    t.set('1', board(2, { marks: [{ id: 'a', n: 1 }] }))
    t.write()
    const next = board(2, { marks: { a: { id: 'a', n: 1 }, b: 2 } })
    t.set('1', next)
    t.write()
    expect(new BoardTable(be, accept).get('1')).toEqual(asJson(next) as Board)
  })

  test('saves in a row reuse the keys while the ids stay the same', () => {
    const wr = new BoardWriter()
    const a = wr.plan('1', board(3))
    wr.commit(a)
    const b = wr.plan('1', board(3, { usedAt: 2 }))
    expect(b.next!.parts.get('cards')!.keys).toBe(a.next!.parts.get('cards')!.keys)
    wr.commit(b)
    const c = wr.plan('1', board(4))
    expect(c.next!.parts.get('cards')!.keys).not.toBe(a.next!.parts.get('cards')!.keys)
  })

  test('the same board again writes nothing', () => {
    const wr = new BoardWriter()
    wr.commit(wr.plan('1', board(5)))
    expect(BoardWriter.empty(wr.plan('1', board(5)))).toBe(true)
  })
})

describe('BoardTable', () => {
  test('saves land in the backend and read back the same', () => {
    const be = new FakeBackend()
    const t = new BoardTable(be, accept)
    t.set('1', board(20))
    t.set('2', board(3))
    t.write()
    expect(be.writes.length).toBe(1) // both boards in one transaction
    const again = new BoardTable(be, accept)
    expect(again.get('1')).toEqual(asJson(board(20)) as Board)
    expect(again.get('2')).toEqual(asJson(board(3)) as Board)
    expect(again.get('3')).toBeUndefined()
  })

  test('a board read back is diffed against: a change writes just its rows', () => {
    const be = new FakeBackend()
    const a = new BoardTable(be, accept)
    a.set('1', board(50))
    a.write()
    const b = new BoardTable(be, accept)
    const loaded = b.get('1')!
    const next = {
      ...loaded,
      cards: (loaded.cards as Board[]).map((c) => (c.id === 7 ? { ...c, x: 9 } : c))
    }
    b.set('1', next)
    b.write()
    expect(be.lastTouched).toEqual({ puts: ['cards:7'], drops: [], all: false })
    expect(new BoardTable(be, accept).get('1')).toEqual(asJson(next) as Board)
  })

  test('a save to a board never read replaces its rows whole', () => {
    const be = new FakeBackend()
    const a = new BoardTable(be, accept)
    a.set('1', board(5))
    a.write()
    const b = new BoardTable(be, accept)
    b.set('1', board(2))
    b.write()
    expect(be.lastTouched.all).toBe(true)
    expect(new BoardTable(be, accept).get('1')).toEqual(asJson(board(2)) as Board)
  })

  test('a failed write is written again with the next one, nothing lost', () => {
    const be = new FakeBackend()
    const t = new BoardTable(be, accept)
    t.set('1', board(4))
    t.write()
    const changed = board(4, { usedAt: 5 })
    t.set('1', changed)
    be.failNext = true
    expect(() => t.write()).toThrow()
    expect(t.pending).toBe(true)
    t.write()
    expect(be.lastTouched.puts).toEqual([HEAD])
    expect(new BoardTable(be, accept).get('1')).toEqual(asJson(changed) as Board)
  })

  test('rows that do not read give the fallback board, and the next save rewrites them whole', () => {
    const be = new FakeBackend()
    const a = new BoardTable(be, accept)
    a.set('1', board(3))
    a.write()
    be.data.get('1')!.delete('cards:2')
    const fromJson = board(1, { from: 'json' })
    const b = new BoardTable(be, accept, (space) => (space === '1' ? fromJson : null))
    expect(b.get('1')).toBe(fromJson)
    b.set('1', board(3, { fixed: true }))
    b.write()
    expect(be.lastTouched.all).toBe(true)
    expect(new BoardTable(be, accept).get('1')).toEqual(asJson(board(3, { fixed: true })) as Board)
  })

  test('stored reads every board as it is in the backend, skipping one that does not read', () => {
    const be = new FakeBackend()
    const t = new BoardTable(be, accept)
    t.set('1', board(2))
    t.set('2', board(1))
    t.write()
    t.set('1', board(9)) // not written yet: not in stored()
    be.data.get('2')!.delete(HEAD)
    const s = t.stored()
    expect([...s.keys()]).toEqual(['1'])
    expect(s.get('1')).toEqual(asJson(board(2)) as Board)
  })
})

describe('boardsToImport', () => {
  test('files win; the old single file fills in the spaces with none; non-boards are left out', () => {
    const files = new Map([['1', board(1, { from: 'file' })]])
    const legacy = { '1': board(1, { from: 'old' }), '2': board(2, { from: 'old' }), '3': { v: 2 } }
    const out = boardsToImport(files, legacy, accept)
    expect([...out.keys()].sort()).toEqual(['1', '2'])
    expect(out.get('1')!.from).toBe('file')
    expect(out.get('2')!.from).toBe('old')
  })

  test('no old file: just the files', () => {
    const files = new Map([['4', board(0)]])
    expect(boardsToImport(files, null, accept)).toEqual(files)
  })
})
