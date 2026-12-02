import type { LayoutNode } from './layout'
import type { NavHistory } from './navHistory'
import type { TabGroup } from './tabgroups'

/**
 * The saved session as rows (main/sessionDb.ts keeps them in SQLite). Each tab is two rows: its record (address,
 * title, icon, group...: a few hundred bytes, read at startup) and its back/forward list with the current page's saved
 * state (scroll, forms: up to 64 KB, nearly all of the session's size and most of the time it took to parse), read
 * only once the tab loads. The order of the tabs and the window's fields (the active tab, groups, each space's split
 * view) are a few small rows of their own, so moving a tab rewrites one row, not every tab's.
 *
 * A save writes only the rows that changed since the last one, in one transaction, so with thousands of tabs it costs
 * what the few that changed cost. Electron-free, with the database behind SessionBackend, so it is tested with a fake.
 */

/** One tab as saved (keys in the order they are written; older sessions may lack some). */
export interface SavedTab {
  url: string
  spaceId: number
  title?: string
  favicon?: string | null
  groupId?: number | null
  pinned?: boolean
  /** Only in a session read from session-v2.json: from the database it is read when the tab loads. */
  history?: NavHistory | null
  /** Last on screen (ms since epoch), for pre-loading after a restart. */
  shown?: number
  /** When it was opened (ms since epoch; 0 for one restored): the recent rows count a tab opened behind as recent. */
  opened?: number
}

/** A time read back from a saved tab (shown, opened): 0 when missing or not a time, so it never counts as recent. */
export function savedTime(v: unknown): number {
  return typeof v === 'number' && Number.isFinite(v) && v > 0 ? v : 0
}

/** The whole session as it is restored, the shape session-v2.json had. */
export interface SavedSession {
  tabs: SavedTab[]
  active: number
  groups?: Array<TabGroup & { spaceId: number }>
  /** The canvas board was up when it was saved. */
  canvas?: boolean
  /** Per space: its split view and the tab it was on, tabs by their place in `tabs`. */
  spaces?: Array<{ spaceId: number; active: number | null; layout: LayoutNode | null }>
}

/**
 * One tab to save. `key` names its rows and stays the tab's across restarts; its place in the list is its order.
 * `text`: its record as JSON, without its history. `history`: its back/forward list as JSON, null for none, undefined
 * to leave the saved one as it is (a restored tab not loaded since: its list was never read back).
 */
export interface SessionRow {
  key: number
  space: number
  text: string
  history: string | null | undefined
}

/** One transaction's worth of changes: rows put (insert or replace) and rows deleted. */
export interface SessionWrite {
  tabs: Array<{ key: number; space: number; text: string }>
  /** Tabs gone: their rows, and their histories with them. */
  dropTabs: number[]
  histories: Array<{ key: number; history: string }>
  dropHistories: number[]
  /** The tabs' keys in their order, when it changed. */
  order: number[] | null
  meta: Array<{ key: string; value: string }>
  dropMeta: string[]
}

/** Where the rows are kept (main/sessionDb.ts: SQLite; tests: in memory). */
export interface SessionBackend {
  /** Every tab row, in no particular order. */
  tabs(): Array<{ key: number; space: number; text: string }>
  /** Every meta row, the reserved ones (ORDER, SAVED_AT, JSON_MTIME) included. */
  meta(): Array<{ key: string; value: string }>
  /** A tab's history as saved, null for none. */
  history(key: number): string | null
  /** All of it or none of it (one transaction). Throws when it could not. */
  write(w: SessionWrite): void
}

/** The meta row with the tabs' keys in their order (SessionWrite.order), as JSON. */
export const ORDER = 'order'
/** A meta row the backend keeps itself: when the rows were last written (ms since epoch). */
export const SAVED_AT = 'saved-at'
/** A meta row: the modification time of the session-v2.json the rows were imported from, when they were. */
export const JSON_MTIME = 'json-mtime'
/** Meta rows that are not fields of the session. */
const RESERVED = new Set([ORDER, SAVED_AT, JSON_MTIME])

/** A saved tab's record (anything read back, so not trusted to be one) as its row's text and its history's. */
export function rowOf(record: unknown): { text: string; space: number; history: string | null } {
  const r = record as { spaceId?: unknown; history?: unknown } | null
  const space = typeof r?.spaceId === 'number' ? r.spaceId : 0
  if (!r || typeof r !== 'object' || Array.isArray(r))
    return { text: JSON.stringify(record), space, history: null }
  const { history, ...rest } = r
  return {
    text: JSON.stringify(rest),
    space,
    history: history === undefined || history === null ? null : JSON.stringify(history)
  }
}

/**
 * A record's text with its history back in it, as JSON.stringify writes `{ ...record, history }` (no parsing: the
 * record is an object, so its text ends in `}`). For writing session-v2.json (main/sessionStore.ts).
 */
export function withHistory(text: string, history: string | null): string {
  if (!text.startsWith('{') || !text.endsWith('}')) return text
  return `${text.slice(0, -1)}${text === '{}' ? '' : ','}"history":${history ?? 'null'}}`
}

/** The session's fields other than its tabs, as meta rows' values (each as JSON). */
function metaOf(session: object): Map<string, string> {
  const out = new Map<string, string>()
  for (const [key, value] of Object.entries(session)) {
    if (key === 'tabs' || RESERVED.has(key) || value === undefined) continue
    out.set(key, JSON.stringify(value))
  }
  return out
}

function sameOrder(a: readonly number[], b: readonly SessionRow[]): boolean {
  if (a.length !== b.length) return false
  for (let i = 0; i < a.length; i++) if (a[i] !== b[i].key) return false
  return true
}

interface Kept {
  space: number
  text: string
  /** undefined: not known (in the database, never read back). */
  history: string | null | undefined
}

/**
 * What the database holds, as far as saving needs to know, so each save writes only what changed. Seeded from what
 * was read at startup (seed), or from nothing for a new database; kept in step by commit after each write that went
 * through. A write that failed leaves it as it was, so the next save writes those changes again.
 */
export class SessionWriter {
  private kept = new Map<number, Kept>()
  private keptOrder: number[] = []
  private keptMeta = new Map<string, string>()

  /** What was read back (see readSession): histories are not, so each may be there. */
  seed(
    rows: ReadonlyArray<{ key: number; space: number; text: string }>,
    meta: ReadonlyMap<string, string>
  ): void {
    this.kept.clear()
    for (const r of rows) this.kept.set(r.key, { space: r.space, text: r.text, history: undefined })
    this.keptOrder = rows.map((r) => r.key)
    this.keptMeta = new Map(meta)
  }

  /** The changes that make the database hold `rows` (in this order) and `meta` (the session's other fields). */
  plan(rows: readonly SessionRow[], meta: object): SessionWrite {
    const w: SessionWrite = {
      tabs: [],
      dropTabs: [],
      histories: [],
      dropHistories: [],
      order: null,
      meta: [],
      dropMeta: []
    }
    const seen = new Set<number>()
    for (const r of rows) {
      if (seen.has(r.key)) throw new Error(`session row ${r.key} twice`)
      seen.add(r.key)
      const was = this.kept.get(r.key)
      if (!was || was.space !== r.space || was.text !== r.text)
        w.tabs.push({ key: r.key, space: r.space, text: r.text })
      // the same text in another string (made again since): kept as this one, so the next save need not read it
      else was.text = r.text
      if (r.history === undefined) continue
      const before = was ? was.history : null
      if (before === r.history) {
        if (was) was.history = r.history
        continue
      }
      if (r.history === null) w.dropHistories.push(r.key)
      else w.histories.push({ key: r.key, history: r.history })
    }
    for (const key of this.kept.keys()) if (!seen.has(key)) w.dropTabs.push(key)
    if (!sameOrder(this.keptOrder, rows)) w.order = rows.map((r) => r.key)
    const next = metaOf(meta)
    for (const [key, value] of next)
      if (this.keptMeta.get(key) !== value) w.meta.push({ key, value })
    for (const key of this.keptMeta.keys()) if (!next.has(key)) w.dropMeta.push(key)
    return w
  }

  /** `w` went to the database: remember what it now holds. */
  commit(w: SessionWrite): void {
    for (const key of w.dropTabs) this.kept.delete(key)
    for (const t of w.tabs) {
      const was = this.kept.get(t.key)
      // a rewritten record keeps what is known of its history, not known included
      this.kept.set(t.key, { space: t.space, text: t.text, history: was ? was.history : null })
    }
    for (const h of w.histories) {
      const was = this.kept.get(h.key)
      if (was) was.history = h.history
    }
    for (const key of w.dropHistories) {
      const was = this.kept.get(key)
      if (was) was.history = null
    }
    if (w.order) this.keptOrder = w.order
    for (const m of w.meta) this.keptMeta.set(m.key, m.value)
    for (const key of w.dropMeta) this.keptMeta.delete(key)
  }

  /** Whether `w` writes nothing. */
  static empty(w: SessionWrite): boolean {
    return (
      w.tabs.length === 0 &&
      w.dropTabs.length === 0 &&
      w.histories.length === 0 &&
      w.dropHistories.length === 0 &&
      w.order === null &&
      w.meta.length === 0 &&
      w.dropMeta.length === 0
    )
  }
}

/**
 * A session from session-v2.json (any object read from it) as the write that puts it in an empty database, nothing
 * lost: each tab keeps every field it had, its key is its place plus one, and every other field becomes a meta row.
 */
export function importPlan(session: object): SessionWrite {
  const raw = (session as { tabs?: unknown }).tabs
  const tabs = Array.isArray(raw) ? raw : []
  const rows: SessionRow[] = tabs.map((record, i) => ({ key: i + 1, ...rowOf(record) }))
  return new SessionWriter().plan(rows, session)
}

/** The keys in ORDER's row (an unreadable one counts as none). */
function orderOf(value: string | undefined): number[] {
  if (value === undefined) return []
  try {
    const keys: unknown = JSON.parse(value)
    return Array.isArray(keys) ? keys.filter((k): k is number => typeof k === 'number') : []
  } catch {
    return []
  }
}

/**
 * The session as read back from a backend, with each tab's row key (in `keys`, by place) and a writer seeded with
 * what was read. Histories are left in the database (see SessionBackend.history). Throws on a row that does not parse.
 * Rows the order does not name (none should be: both are written in one transaction) come last, so none is lost.
 */
export function readSession(backend: SessionBackend): {
  value: SavedSession
  keys: number[]
  writer: SessionWriter
  savedAt: number | null
  jsonMtime: number | null
} {
  const byKey = new Map(backend.tabs().map((r) => [r.key, r]))
  const meta = new Map<string, string>()
  let order: number[] = []
  let savedAt: number | null = null
  let jsonMtime: number | null = null
  for (const m of backend.meta()) {
    if (m.key === ORDER) order = orderOf(m.value)
    else if (m.key === SAVED_AT) savedAt = Number(m.value) || null
    else if (m.key === JSON_MTIME) jsonMtime = Number(m.value) || null
    else meta.set(m.key, m.value)
  }
  const rows: Array<{ key: number; space: number; text: string }> = []
  for (const key of order) {
    const r = byKey.get(key)
    if (!r) continue
    rows.push(r)
    byKey.delete(key)
  }
  rows.push(...[...byKey.values()].sort((a, b) => a.key - b.key))
  const tabs = rows.map((r) => JSON.parse(r.text) as SavedTab)
  const fields: Record<string, unknown> = {}
  for (const [key, value] of meta) fields[key] = JSON.parse(value)
  const value = { active: 0, ...fields, tabs } as SavedSession
  const writer = new SessionWriter()
  writer.seed(rows, meta)
  return { value, keys: rows.map((r) => r.key), writer, savedAt, jsonMtime }
}
