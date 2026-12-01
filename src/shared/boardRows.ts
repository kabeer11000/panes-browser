/**
 * A canvas board as rows of a database (main/ai/boardDb.ts): a row for the board's own fields, a row for each card,
 * section, note, arrow, drawing and item, and a row with the order of each of those lists. A save writes only the
 * rows whose contents changed since the last save, so dragging one card of a 5000-card board writes two rows, not
 * the whole board. Pure: the database is behind BoardBackend (an in-memory fake in the tests).
 *
 * Lossless: a board read back is the board as JSON would have kept it, field order included. Lists the board does
 * not have stay missing; anything this file does not know stays in the board's own row.
 */

/** The fields kept a row per element (lists) or per entry (records, such as `items`). */
export const PARTS = ['frames', 'cards', 'notes', 'connectors', 'marks', 'items'] as const

/** The board's own fields; the parts split out are named in it (`s`) and hold a placeholder in `b`. */
export const HEAD = 'head'
/** `order:<part>`: the keys of that part's rows, in the part's order. */
const ORDER = 'order:'
/** Between a part's name and an element's key in its row's key (`cards:12`). */
const SEP = ':'
/** Makes a key of an element with no id, or with an id an earlier element has: never in an id from JSON as typed. */
const ODD = '\u001f'

export interface BoardRow {
  key: string
  body: string
}

/** What the board's own row holds. `s`: each part split out, and whether it was a list ('a') or a record ('o'). */
interface Head {
  b: Record<string, unknown>
  s: Array<[string, 'a' | 'o']>
}

/** A part of a board split out: its elements' (or entries') row keys and values, in order. */
interface Part {
  kind: 'a' | 'o'
  /** A list's elements' ids as they were (the keys are made from them alone; see listKeys). Null for a record. */
  ids: unknown[] | null
  keys: string[]
  values: unknown[]
}

/** A board split into rows, values not yet made text (so they can be compared with the last save's). */
export interface SplitBoard {
  head: Head
  parts: Map<string, Part>
}

/** The rows' keys of a list's elements: their ids, made unique, in the list's order. */
function listKeys(ids: readonly unknown[]): string[] {
  const seen = new Set<string>()
  const out = new Array<string>(ids.length)
  for (let i = 0; i < ids.length; i++) {
    const id = ids[i]
    let key = typeof id === 'string' || typeof id === 'number' ? String(id) : `${ODD}${i}`
    if (seen.has(key)) {
      let n = 1
      while (seen.has(`${key}${ODD}${n}`)) n++
      key = `${key}${ODD}${n}`
    }
    seen.add(key)
    out[i] = key
  }
  return out
}

const isRecord = (v: unknown): v is Record<string, unknown> =>
  v !== null && typeof v === 'object' && !Array.isArray(v)

const sameList = (a: readonly unknown[], b: readonly unknown[]): boolean => {
  if (a === b) return true
  if (a.length !== b.length) return false
  for (let i = 0; i < a.length; i++) if (a[i] !== b[i]) return false
  return true
}

/**
 * A board as its rows. `prev`: the same board split before; a part whose ids are the same as then (most saves: a
 * card moved, a note typed in) keeps its keys from then, so they are not made again.
 */
export function splitBoard(board: Record<string, unknown>, prev?: SplitBoard): SplitBoard {
  const head: Head = { b: { ...board }, s: [] }
  const parts = new Map<string, Part>()
  for (const name of PARTS) {
    const v = board[name]
    const before = prev?.parts.get(name)
    if (Array.isArray(v)) {
      const ids = v.map((el) => (el as { id?: unknown } | null)?.id)
      const keys = before?.ids && sameList(before.ids, ids) ? before.keys : listKeys(ids)
      parts.set(name, { kind: 'a', ids, keys, values: v })
      head.s.push([name, 'a'])
    } else if (isRecord(v)) {
      const fresh = Object.keys(v)
      const keys =
        before && before.kind === 'o' && sameList(before.keys, fresh) ? before.keys : fresh
      parts.set(name, { kind: 'o', ids: null, keys, values: keys.map((k) => v[k]) })
      head.s.push([name, 'o'])
    } else continue
    head.b[name] = 0 // keeps the field's place; the rows hold what is in it
  }
  return { head, parts }
}

/** A row's key: the part's name and the element's key (`cards:12`), or `order:<part>`, or HEAD. */
const rowKey = (part: string, key: string): string => part + SEP + key

/** The keys of all the rows a split board has (for tests and checks). */
export function rowKeys(s: SplitBoard): string[] {
  const out = [HEAD]
  for (const [name, p] of s.parts) {
    out.push(ORDER + name)
    for (const k of p.keys) out.push(rowKey(name, k))
  }
  return out
}

/** A row's text. Never undefined (an undefined element is null in JSON). */
const textOf = (v: unknown): string => JSON.stringify(v) ?? 'null'

/**
 * The board the rows of a space make, or null when the space has none. Throws when they do not make one (a row
 * missing or unreadable): the caller then has the board from elsewhere.
 */
export function assembleBoard(rows: Iterable<BoardRow>): Record<string, unknown> | null {
  const byKey = new Map<string, string>()
  for (const r of rows) byKey.set(r.key, r.body)
  if (byKey.size === 0) return null
  const headText = byKey.get(HEAD)
  if (headText === undefined) throw new Error('the board has no head row')
  const head = JSON.parse(headText) as Head
  if (!isRecord(head) || !isRecord(head.b) || !Array.isArray(head.s))
    throw new Error('the board head row is not one')
  const board = head.b
  for (const [part, kind] of head.s) {
    const orderText = byKey.get(ORDER + part)
    if (orderText === undefined) throw new Error(`the board has no order for ${part}`)
    const keys = JSON.parse(orderText) as unknown
    if (!Array.isArray(keys)) throw new Error(`the board order for ${part} is not a list`)
    const read = (k: string): unknown => {
      const body = byKey.get(part + SEP + k)
      if (body === undefined) throw new Error(`the board is missing ${part} ${k}`)
      return JSON.parse(body)
    }
    if (kind === 'a') board[part] = keys.map((k) => read(String(k)))
    else {
      const out: Record<string, unknown> = {}
      for (const k of keys) out[String(k)] = read(String(k))
      board[part] = out
    }
  }
  return board
}

/**
 * Whether two values are the same as JSON, field order included (a reordered object is written again, so the text
 * on disk keeps the order). No text is made: comparing a 5000-card board this way takes well under a millisecond.
 */
export function sameJson(a: unknown, b: unknown): boolean {
  if (a === b) return true
  if (typeof a !== 'object' || typeof b !== 'object' || a === null || b === null) return false
  if (Array.isArray(a)) {
    if (!Array.isArray(b) || a.length !== b.length) return false
    for (let i = 0; i < a.length; i++) if (!sameJson(a[i], b[i])) return false
    return true
  }
  if (Array.isArray(b)) return false
  const ka = Object.keys(a)
  const kb = Object.keys(b)
  if (ka.length !== kb.length) return false
  for (let i = 0; i < ka.length; i++) {
    const k = ka[i]
    if (k !== kb[i]) return false
    if (!sameJson((a as Record<string, unknown>)[k], (b as Record<string, unknown>)[k]))
      return false
  }
  return true
}

/** What one save writes for one space. `all`: the space's rows are replaced whole (its last rows are not known). */
export interface BoardWrite {
  space: string
  all: boolean
  puts: BoardRow[]
  drops: string[]
  /** The rows once written (null: the space has no board now). */
  next: SplitBoard | null
}

/** The rows of one part that changed from `before` (none: every row of it is new) to `now`. */
function planPart(w: BoardWrite, name: string, before: Part | undefined, now: Part): void {
  const sameKeys = !!before && before.kind === now.kind && sameList(before.keys, now.keys)
  if (!sameKeys) w.puts.push({ key: ORDER + name, body: textOf(now.keys) })
  if (sameKeys) {
    // the same rows in the same order: compared one for one, no lookups
    for (let i = 0; i < now.values.length; i++) {
      if (sameJson(before!.values[i], now.values[i])) continue
      w.puts.push({ key: rowKey(name, now.keys[i]), body: textOf(now.values[i]) })
    }
    return
  }
  const old = new Map<string, unknown>()
  if (before) for (let i = 0; i < before.keys.length; i++) old.set(before.keys[i], before.values[i])
  for (let i = 0; i < now.keys.length; i++) {
    const k = now.keys[i]
    if (old.has(k) && sameJson(old.get(k), now.values[i])) {
      old.delete(k)
      continue
    }
    old.delete(k)
    w.puts.push({ key: rowKey(name, k), body: textOf(now.values[i]) })
  }
  for (const k of old.keys()) w.drops.push(rowKey(name, k)) // what is left is gone
}

/** Works out the rows that changed since each space was last written (or read). */
export class BoardWriter {
  /** Each space's rows as last written or read; a space not here has rows not known (see BoardWrite.all). */
  private last = new Map<string, SplitBoard | null>()

  /** A space's board as read (null: it has none). It must not be changed after this. */
  seed(space: string, board: Record<string, unknown> | null): void {
    this.last.set(space, board ? splitBoard(board) : null)
  }

  /** The rows of `space` are no longer known (a write failed midway, say): the next write replaces them whole. */
  forget(space: string): void {
    this.last.delete(space)
  }

  /** What to write for `board` (null: the space has no board any more). */
  plan(space: string, board: Record<string, unknown> | null): BoardWrite {
    const known = this.last.has(space)
    const prev = this.last.get(space) ?? undefined
    const next = board ? splitBoard(board, prev) : null
    const w: BoardWrite = { space, all: !known, puts: [], drops: [], next }
    if (!next) {
      w.all = true // nothing kept: every row of the space goes
      return w
    }
    if (!prev || !sameJson(prev.head, next.head))
      w.puts.push({ key: HEAD, body: textOf(next.head) })
    for (const [name, now] of next.parts) planPart(w, name, prev?.parts.get(name), now)
    if (prev) {
      for (const [name, before] of prev.parts) {
        if (next.parts.has(name)) continue
        w.drops.push(ORDER + name)
        for (const k of before.keys) w.drops.push(rowKey(name, k))
      }
    }
    return w
  }

  /** Nothing to write. */
  static empty(w: BoardWrite): boolean {
    return !w.all && w.puts.length === 0 && w.drops.length === 0
  }

  /** The write landed. */
  commit(w: BoardWrite): void {
    this.last.set(w.space, w.next)
  }
}

/** Where the rows are kept (main/ai/boardDb.ts: SQLite). */
export interface BoardBackend {
  /** A space's rows; none when it has no board. */
  rows(space: string): BoardRow[]
  /** The spaces with a board. */
  spaces(): string[]
  /** All of these in one transaction, or none of them (it throws). */
  write(writes: readonly BoardWrite[]): void
}

/** About how many characters a write puts in the database. */
export function writeSize(writes: readonly BoardWrite[]): number {
  let n = 0
  for (const w of writes) {
    n += 64 + w.drops.length * 32
    for (const r of w.puts) n += r.key.length + r.body.length + 16
  }
  return n
}

/**
 * The boards in a backend, each read when first asked for and written as it changes (only its changed rows).
 * `fallback`: a space's board from elsewhere when its rows do not make one.
 */
export class BoardTable<T extends object> {
  private values = new Map<string, T | null>()
  private dirty = new Set<string>()
  private writer = new BoardWriter()

  constructor(
    private backend: BoardBackend,
    private accept: (raw: unknown) => T | null,
    private fallback: (space: string) => T | null = () => null
  ) {}

  get(space: string): T | undefined {
    if (!this.values.has(space)) this.values.set(space, this.read(space))
    return this.values.get(space) ?? undefined
  }

  private read(space: string): T | null {
    let raw: Record<string, unknown> | null
    try {
      raw = assembleBoard(this.backend.rows(space))
    } catch (err) {
      // the rows stay unknown to the writer: the next save of this board replaces them whole
      console.error('[boards] could not read the board of space', space, err)
      return this.fallback(space)
    }
    this.writer.seed(space, raw)
    if (!raw) return null
    const board = this.accept(raw)
    if (!board) console.error('[boards] the board of space', space, 'is not one')
    return board
  }

  /** A board changed. The value must not be changed after this; give a new one. */
  set(space: string, value: T): void {
    this.values.set(space, value)
    this.dirty.add(space)
  }

  get pending(): boolean {
    return this.dirty.size > 0
  }

  /**
   * Write the rows that changed since the last write, one transaction for all the boards changed. Returns about how
   * many characters it wrote. Throws when the write failed: nothing was written, and it is all written next time.
   */
  write(): number {
    if (this.dirty.size === 0) return 0
    const writes: BoardWrite[] = []
    for (const space of this.dirty) {
      const w = this.writer.plan(
        space,
        (this.values.get(space) ?? null) as Record<string, unknown> | null
      )
      if (!BoardWriter.empty(w)) writes.push(w)
    }
    if (writes.length > 0) this.backend.write(writes)
    for (const w of writes) this.writer.commit(w)
    this.dirty.clear()
    return writeSize(writes)
  }

  /** Every board in the backend as it is there (not as changed since), by space; one whose rows do not read is left out. */
  stored(): Map<string, Record<string, unknown>> {
    const out = new Map<string, Record<string, unknown>>()
    for (const space of this.backend.spaces()) {
      try {
        const board = assembleBoard(this.backend.rows(space))
        if (board) out.set(space, board)
      } catch (err) {
        console.error('[boards] could not read the board of space', space, err)
      }
    }
    return out
  }
}

/**
 * The boards a new database starts with: each space's own file (`files`), and from the single file of earlier
 * versions (`legacy`, `{ [spaceId]: board }`) the spaces with no file of their own. `legacy` is null when its boards
 * were moved out to files already (those are newer).
 */
export function boardsToImport<T>(
  files: ReadonlyMap<string, T>,
  legacy: Record<string, unknown> | null,
  accept: (raw: unknown) => T | null
): Map<string, T> {
  const out = new Map(files)
  for (const [key, raw] of Object.entries(legacy ?? {})) {
    if (out.has(key)) continue
    const board = accept(raw)
    if (board) out.set(key, board)
  }
  return out
}
