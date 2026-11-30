import type { HistoryEntry } from './types'

/**
 * The browsing history on disk is a snapshot plus a log of changes since it (P2): a visit appends one short line
 * instead of writing the whole history (2.6 MB of JSON, built on the main thread twice a second, before). The log
 * comes in numbered segments; a snapshot says which segment it was folded up to (`upTo`), and loading replays the
 * segments after that on top of it. Folding (compaction) runs in a worker thread.
 *
 * Main applies a change to its in-memory history through `applyOp` and appends the same op, so replaying the log
 * gives exactly what main held.
 */

export const HISTORY_CAP = 20000

export interface HistoryState {
  nextId: number
  entries: HistoryEntry[] // newest first
}

export interface HistorySnapshot extends HistoryState {
  /** The last log segment folded into it. A history.json from before the log counts as 0. */
  upTo: number
}

export type HistoryOp =
  /** A new visit, on top. */
  | { op: 'add'; e: HistoryEntry }
  /** A visit seen again within moments (a reload or a redirect echo) only moves its time. */
  | { op: 'time'; id: number; time: number }
  /** The title or icon a page reported after its visit was recorded. */
  | { op: 'meta'; id: number; title?: string; favicon?: string }
  | { op: 'del'; ids: number[] }
  /** Drop every visit at or after `from` (a time), or every visit when null. */
  | { op: 'clear'; from: number | null }
  /** Visits from another browser, merged in at their own times. */
  | { op: 'merge'; add: HistoryEntry[] }

const isNum = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v)
const isId = (v: unknown): v is number => Number.isInteger(v)

export function isEntry(v: unknown): v is HistoryEntry {
  if (v === null || typeof v !== 'object') return false
  const e = v as Record<string, unknown>
  return (
    isId(e.id) &&
    typeof e.url === 'string' &&
    typeof e.title === 'string' &&
    (e.favicon === null || typeof e.favicon === 'string') &&
    isNum(e.time)
  )
}

/** Whether a parsed log line is an op this version can apply. Anything else is skipped, never guessed at. */
export function isOp(v: unknown): v is HistoryOp {
  if (v === null || typeof v !== 'object') return false
  const o = v as Record<string, unknown>
  switch (o.op) {
    case 'add':
      return isEntry(o.e)
    case 'time':
      return isId(o.id) && isNum(o.time)
    case 'meta':
      return (
        isId(o.id) &&
        (o.title === undefined || typeof o.title === 'string') &&
        (o.favicon === undefined || typeof o.favicon === 'string')
      )
    case 'del':
      return Array.isArray(o.ids) && o.ids.every(isId)
    case 'clear':
      return o.from === null || isNum(o.from)
    case 'merge':
      return Array.isArray(o.add) && o.add.every(isEntry)
    default:
      return false
  }
}

/** A snapshot, or a history.json from before the log (no `upTo`); null for anything else. */
export function asSnapshot(raw: unknown): HistorySnapshot | null {
  if (raw === null || typeof raw !== 'object' || Array.isArray(raw)) return null
  const r = raw as Record<string, unknown>
  if (!Array.isArray(r.entries)) return null
  const entries = (r.entries as unknown[]).filter(isEntry)
  const top = entries.reduce((m, e) => Math.max(m, e.id), 0)
  const nextId = isId(r.nextId) && r.nextId > top ? r.nextId : top + 1
  const upTo = isId(r.upTo) && r.upTo >= 0 ? r.upTo : 0
  return { upTo, nextId, entries }
}

/** The snapshot as written: `upTo` first, so a reader can tell what it covers from its first bytes. */
export const encodeSnapshot = (s: HistorySnapshot): string =>
  JSON.stringify({ upTo: s.upTo, nextId: s.nextId, entries: s.entries })

const byNewest = (a: HistoryEntry, b: HistoryEntry): number => b.time - a.time

/**
 * Apply one change in place. The entries array is replaced (not changed) by deletes, clears and merges, so a
 * caller holding the old array still sees what was there before.
 */
export function applyOp(s: HistoryState, op: HistoryOp, cap = HISTORY_CAP): void {
  switch (op.op) {
    case 'add':
      s.entries.unshift(op.e)
      if (s.entries.length > cap) s.entries.length = cap
      s.nextId = Math.max(s.nextId, op.e.id + 1)
      return
    case 'time': {
      const e = s.entries.find((x) => x.id === op.id)
      if (e) e.time = op.time
      return
    }
    case 'meta': {
      const e = s.entries.find((x) => x.id === op.id)
      if (!e) return
      if (op.title) e.title = op.title
      if (op.favicon) e.favicon = op.favicon
      return
    }
    case 'del': {
      const drop = new Set(op.ids)
      s.entries = s.entries.filter((e) => !drop.has(e.id))
      return
    }
    case 'clear': {
      const from = op.from
      s.entries = from === null ? [] : s.entries.filter((e) => e.time < from)
      return
    }
    case 'merge':
      // stable sort: equal times keep their order, on main and on every replay alike
      s.entries = [...s.entries, ...op.add].sort(byNewest).slice(0, cap)
      for (const e of op.add) s.nextId = Math.max(s.nextId, e.id + 1)
      return
  }
}

export const encodeOp = (op: HistoryOp): string => JSON.stringify(op) + '\n'

/**
 * The ops in a log segment, in order. A line that does not parse or is not an op is skipped and counted: the last
 * line of a segment can be cut off by a crash or a power loss (part of the line, or a run of zero bytes where the
 * file system had reserved room), and nothing after a bad line depends on it.
 */
export function parseLog(text: string): { ops: HistoryOp[]; bad: number } {
  const ops: HistoryOp[] = []
  let bad = 0
  for (const raw of text.split('\n')) {
    const line = raw.replace(/\0/g, '').trim()
    if (!line) continue
    let v: unknown
    try {
      v = JSON.parse(line)
    } catch {
      bad++
      continue
    }
    if (isOp(v)) ops.push(v)
    else bad++
  }
  return { ops, bad }
}

/** `history.12.jsonl` for base `history`, segment 12. */
export const segmentName = (base: string, n: number): string => `${base}.${n}.jsonl`

/** The segment number of a file name, or null when it is not one of `base`'s segments. */
export function segmentNumber(base: string, file: string): number | null {
  if (!file.startsWith(base + '.') || !file.endsWith('.jsonl')) return null
  const mid = file.slice(base.length + 1, -'.jsonl'.length)
  if (!/^[0-9]{1,15}$/.test(mid)) return null
  return Number(mid)
}

/** The segment numbers among `files`, lowest first. */
export function segmentsIn(base: string, files: readonly string[]): number[] {
  const out: number[] = []
  for (const f of files) {
    const n = segmentNumber(base, f)
    if (n !== null) out.push(n)
  }
  return out.sort((a, b) => a - b)
}
