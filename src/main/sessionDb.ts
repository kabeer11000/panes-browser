import { existsSync, renameSync, rmSync, statSync } from 'fs'
import { join } from 'path'
import type { DatabaseSync, StatementSync } from 'node:sqlite'
import { readJson, type StoreSource } from './durableFile'
import {
  importPlan,
  JSON_MTIME,
  ORDER,
  readSession,
  SAVED_AT,
  SessionWriter,
  type SavedSession,
  type SessionBackend,
  type SessionRow,
  type SessionWrite
} from '@shared/sessionRows'

/**
 * The saved session in SQLite (session.db in the data folder), in place of session-v2.json. That file was rewritten
 * whole, tens of megabytes with thousands of tabs, and read and parsed whole at startup; here a save writes only the
 * rows of the tabs that changed (shared/sessionRows.ts), and startup reads the tabs' records only, each tab's history
 * and page state read once it loads. Without Electron (scripts/session-db-check.ts runs it in plain Node).
 *
 * Node's built-in node:sqlite, not a native module: nothing may be unpacked beside app.asar.
 *
 * Moving over: with no database yet, session-v2.json is imported into a new one in one transaction, which also marks
 * the database complete (user_version), so a crash midway leaves an unmarked database and the import is done again
 * from the JSON. The JSON is left as it is until a later start has read the database back, then renamed to
 * session-v2.json.migrated. A database that cannot be read is set aside (session.corrupt-<time>.db) and the session
 * taken from the JSON files left. A session-v2.json written after the database was (an older Panes ran meanwhile: an
 * app layer rolled back) is taken in over it, so going back and forth between versions loses nothing; the time of the
 * file taken in is kept, so the same file (one dated ahead of the clock) is never taken in twice.
 */

/** The saved session, wherever it is kept (here, or the JSON file when SQLite cannot be used: main/sessionStore.ts). */
export interface SessionStore {
  /** The session as it was read at startup (only restore reads it). */
  readonly value: SavedSession
  /** Each tab's row key, by its place in value.tabs. */
  readonly keys: readonly number[]
  readonly source: StoreSource
  /** The tabs' histories are not in `value`: read with history() when the tab loads. */
  readonly lazyHistory: boolean
  /** Write the session: `rows` in their order, `meta` its other fields (active, groups, spaces, canvas). */
  save(rows: readonly SessionRow[], meta: object): void
  /** A tab's history as saved, as JSON (see lazyHistory); null for none, or when it could not be read. */
  history(key: number): string | null
  /** Panes is quitting: everything on disk. */
  flush(): void
  /** Panes is quitting, after the last save. */
  close(): void
}

/** Runs a checkpoint of the database in `file` off the main thread (main/sessionCheckpoint.ts). */
export type Checkpointer = (file: string) => Promise<void>

const DB_NAME = 'session.db'
const JSON_NAME = 'session-v2.json'
/**
 * The format of the tables below, in user_version, set by the transaction that fills a new database. 0: a database
 * that transaction never finished (or an empty file), with no session in it yet.
 */
const FORMAT = 1
const SCHEMA = `
CREATE TABLE IF NOT EXISTS tabs (key INTEGER PRIMARY KEY, space INTEGER NOT NULL, record TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS history (key INTEGER PRIMARY KEY, history TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS meta (key TEXT PRIMARY KEY, value TEXT NOT NULL);
`
/** About how much is written (characters) before the log is copied into the database (see SqliteSession.save). */
const CHECKPOINT_CHARS = 4 << 20

type Sqlite = typeof import('node:sqlite')
let sqlite: Sqlite | null = null

/** Node's word that node:sqlite is experimental, as process.emitWarning is called with it (and no other warning). */
export function isSqliteWarning(warning: string | Error, opt?: unknown): boolean {
  const type =
    typeof warning !== 'string'
      ? warning.name
      : typeof opt === 'string'
        ? opt
        : (opt as { type?: unknown } | undefined)?.type
  const text = typeof warning === 'string' ? warning : warning.message
  return type === 'ExperimentalWarning' && /\bSQLite\b/i.test(text)
}

/**
 * node:sqlite, loaded on first use. Node versions that call it experimental say so on stderr as it loads: that one
 * warning is dropped while it loads (any other warning, then or later, still shows).
 */
export function loadSqlite(): Sqlite {
  if (sqlite) return sqlite
  const emit = process.emitWarning
  process.emitWarning = function (warning: string | Error, ...rest: unknown[]) {
    if (isSqliteWarning(warning, rest[0])) return
    return (emit as (...args: unknown[]) => void).call(process, warning, ...rest)
  } as typeof process.emitWarning
  try {
    sqlite = process.getBuiltinModule('node:sqlite')
  } finally {
    process.emitWarning = emit
  }
  if (!sqlite?.DatabaseSync) throw new Error('node:sqlite is not available')
  return sqlite
}

/** The rows in a node:sqlite database, written with statements prepared once. */
export class SqliteBackend implements SessionBackend {
  private putTab: StatementSync
  private dropTab: StatementSync
  private putHistory: StatementSync
  private dropHistory: StatementSync
  private getHistory: StatementSync
  private putMeta: StatementSync
  private dropMeta: StatementSync

  constructor(private db: DatabaseSync) {
    this.putTab = db.prepare('INSERT OR REPLACE INTO tabs (key, space, record) VALUES (?, ?, ?)')
    this.dropTab = db.prepare('DELETE FROM tabs WHERE key = ?')
    this.putHistory = db.prepare('INSERT OR REPLACE INTO history (key, history) VALUES (?, ?)')
    this.dropHistory = db.prepare('DELETE FROM history WHERE key = ?')
    this.getHistory = db.prepare('SELECT history FROM history WHERE key = ?')
    this.putMeta = db.prepare('INSERT OR REPLACE INTO meta (key, value) VALUES (?, ?)')
    this.dropMeta = db.prepare('DELETE FROM meta WHERE key = ?')
  }

  tabs(): Array<{ key: number; space: number; text: string }> {
    return this.db.prepare('SELECT key, space, record AS text FROM tabs').all() as Array<{
      key: number
      space: number
      text: string
    }>
  }

  meta(): Array<{ key: string; value: string }> {
    return this.db.prepare('SELECT key, value FROM meta').all() as Array<{
      key: string
      value: string
    }>
  }

  history(key: number): string | null {
    const row = this.getHistory.get(key) as { history: string } | undefined
    return row ? row.history : null
  }

  write(w: SessionWrite): void {
    this.apply(w, false)
  }

  /** Everything in the database replaced by `w` and the database marked complete, in one transaction. */
  replace(w: SessionWrite): void {
    this.apply(w, true)
  }

  private apply(w: SessionWrite, replace: boolean): void {
    this.db.exec('BEGIN')
    try {
      if (replace) this.db.exec('DELETE FROM tabs; DELETE FROM history; DELETE FROM meta;')
      for (const key of w.dropTabs) {
        this.dropTab.run(key)
        this.dropHistory.run(key)
      }
      for (const t of w.tabs) this.putTab.run(t.key, t.space, t.text)
      for (const h of w.histories) this.putHistory.run(h.key, h.history)
      for (const key of w.dropHistories) this.dropHistory.run(key)
      if (w.order) this.putMeta.run(ORDER, JSON.stringify(w.order))
      for (const m of w.meta) this.putMeta.run(m.key, m.value)
      for (const key of w.dropMeta) this.dropMeta.run(key)
      // when the rows were last written: a session-v2.json newer than that was written by an older Panes (see above)
      this.putMeta.run(SAVED_AT, String(Date.now()))
      if (replace) this.db.exec(`PRAGMA user_version = ${FORMAT}`)
      this.db.exec('COMMIT')
    } catch (err) {
      try {
        this.db.exec('ROLLBACK')
      } catch {
        // SQLite rolled it back itself
      }
      throw err
    }
  }
}

/** About how many characters a write puts in the log. */
function sizeOf(w: SessionWrite): number {
  let n = 64
  for (const t of w.tabs) n += t.text.length + 16
  for (const h of w.histories) n += h.history.length + 16
  if (w.order) n += w.order.length * 6
  for (const m of w.meta) n += m.value.length + m.key.length
  return n
}

/** The session in session.db, open from startup until Panes quits. */
export class SqliteSession implements SessionStore {
  readonly lazyHistory = true
  private db: DatabaseSync | null
  private backend: SqliteBackend
  /** Written since the log was last copied into the database (see save). */
  private unsaved = 0
  private checkpointing: Promise<void> | null = null

  constructor(
    db: DatabaseSync,
    private file: string,
    readonly value: SavedSession,
    readonly keys: readonly number[],
    private writer: SessionWriter,
    readonly source: StoreSource,
    /** When the rows were last written (ms since epoch), null when the database does not say. */
    readonly savedAt: number | null,
    /** The modification time of the session-v2.json last taken in, null for none. */
    readonly jsonMtime: number | null,
    private checkpoint?: Checkpointer
  ) {
    this.db = db
    this.backend = new SqliteBackend(db)
    // copying the log into the database forces both to the disk, which can take a few hundred milliseconds: done
    // by a worker thread's connection instead of in the save that crossed SQLite's own mark (see save)
    if (checkpoint) db.exec('PRAGMA wal_autocheckpoint = 0')
  }

  /**
   * One transaction with the rows that changed. A failed one (a full disk) is said and left: what it held is still
   * not in the database as far as the writer knows, so the next save writes it again. Every few megabytes written,
   * the log is copied into the database off the main thread (a passive checkpoint goes on beside the saves).
   */
  save(rows: readonly SessionRow[], meta: object): void {
    if (!this.db) return
    const w = this.writer.plan(rows, meta)
    if (SessionWriter.empty(w)) return
    try {
      this.backend.write(w)
      this.writer.commit(w)
    } catch (err) {
      console.error('[session] save failed:', err)
      return
    }
    this.unsaved += sizeOf(w)
    if (this.checkpoint && !this.checkpointing && this.unsaved >= CHECKPOINT_CHARS) {
      this.unsaved = 0
      this.checkpointing = this.checkpoint(this.file)
        .catch((err) => console.error('[session] checkpoint failed:', err))
        .finally(() => (this.checkpointing = null))
    }
  }

  history(key: number): string | null {
    if (!this.db) return null
    try {
      return this.backend.history(key)
    } catch (err) {
      console.error('[session] could not read a history:', err)
      return null
    }
  }

  /** The log into the database file, so the file alone holds the session. */
  flush(): void {
    try {
      this.db?.exec('PRAGMA wal_checkpoint(TRUNCATE)')
      this.unsaved = 0
    } catch (err) {
      console.error('[session] checkpoint failed:', err)
    }
  }

  close(): void {
    if (!this.db) return
    this.flush()
    try {
      this.db.close()
    } catch (err) {
      console.error('[session] close failed:', err)
    }
    this.db = null
  }
}

/** A passive checkpoint of the database in `file`, on a connection of its own (main/sessionCheckpoint.ts). */
export function checkpointFile(file: string): void {
  const db = new (loadSqlite().DatabaseSync)(file)
  try {
    db.exec('PRAGMA busy_timeout = 2000; PRAGMA wal_checkpoint(PASSIVE);')
  } finally {
    db.close()
  }
}

/** Keep an unreadable database (and its log) under another name: no save may write over what can still be recovered. */
function setDbAside(file: string): void {
  const aside = file.replace(/\.db$/, `.corrupt-${Date.now()}.db`)
  for (const suffix of ['', '-wal']) {
    try {
      if (existsSync(file + suffix)) renameSync(file + suffix, aside + suffix)
    } catch (err) {
      console.error('[session] could not set aside', file + suffix, err)
    }
  }
  for (const suffix of ['-shm', '']) {
    try {
      rmSync(file + suffix, { force: true }) // could not be moved: it cannot stay as the session either
    } catch (err) {
      console.error('[session] could not remove', file + suffix, err)
    }
  }
}

/**
 * Open (or make) a session database, with its log (WAL) on. Its format: 0 for one never filled (see FORMAT). Throws
 * when the file is not a database.
 */
function openDb(S: Sqlite, file: string): { db: DatabaseSync; format: number } {
  const db = new S.DatabaseSync(file)
  try {
    // WAL with synchronous=NORMAL: a commit is not forced to the disk, a checkpoint is. A crash of Panes loses
    // nothing; a power loss can lose the last saves, never the database.
    db.exec('PRAGMA journal_mode = WAL; PRAGMA synchronous = NORMAL;')
    const v = db.prepare('PRAGMA user_version').get() as { user_version?: unknown } | undefined
    const format = typeof v?.user_version === 'number' ? v.user_version : 0
    return { db, format }
  } catch (err) {
    db.close()
    throw err
  }
}

/**
 * Fill a database with a session (session-v2.json's contents, or an empty one), in place of anything in it, in one
 * transaction. `mtime`: the modification time of the session-v2.json it is from. Done with a rollback journal where
 * it can be (no other connection has the database open) and every write forced to the disk: tens of megabytes go
 * straight into the file, not through the log and then again.
 */
function fill(db: DatabaseSync, session: object, mtime: number | null): void {
  try {
    db.exec('PRAGMA journal_mode = DELETE')
  } catch {
    // in use elsewhere: through the log, as any save
  }
  db.exec('PRAGMA synchronous = FULL')
  try {
    db.exec(SCHEMA)
    const w = importPlan(session)
    if (mtime !== null) w.meta.push({ key: JSON_MTIME, value: String(mtime) })
    new SqliteBackend(db).replace(w)
  } finally {
    db.exec('PRAGMA journal_mode = WAL; PRAGMA synchronous = NORMAL;')
  }
}

function mtimeOf(file: string): number | null {
  try {
    return statSync(file).mtimeMs
  } catch {
    return null
  }
}

/**
 * The newest readable copy of session-v2.json: the file, the copy renamed once moved over to the database, then the
 * temporary and backup copies durableFile.ts leaves. `main`: it was the file itself.
 */
export function readJsonSession(dir: string): { value: SavedSession; main: boolean } | null {
  const file = join(dir, JSON_NAME)
  const candidates = [file, file + '.migrated', file + '.tmp', file + '.sync.tmp', file + '.bak']
  for (let i = 0; i < candidates.length; i++) {
    const raw = readJson(candidates[i], false) as { tabs?: unknown } | null
    if (raw && Array.isArray(raw.tabs))
      return { value: { active: 0, ...raw } as SavedSession, main: i === 0 }
  }
  return null
}

/**
 * session-v2.json when it was written after the database last was (an older Panes ran since), was not taken in
 * already, and reads; with its modification time.
 */
function newerJson(
  dir: string,
  db: { savedAt: number | null; jsonMtime: number | null }
): { value: SavedSession; mtime: number } | null {
  const file = join(dir, JSON_NAME)
  const mtime = mtimeOf(file)
  if (mtime === null || mtime === db.jsonMtime) return null
  if (db.savedAt !== null && mtime <= db.savedAt) return null
  const raw = readJson(file, false) as { tabs?: unknown } | null
  return raw && Array.isArray(raw.tabs)
    ? { value: { active: 0, ...raw } as SavedSession, mtime }
    : null
}

/**
 * The session database in `dir`, made (from session-v2.json when there is one) if there is none or it cannot be
 * read (see above). Throws only when SQLite cannot be used at all: the caller then keeps the JSON file.
 * `checkpoint`: copies the log into the database off the main thread (without it, SQLite does so in a save).
 */
export function openSession(dir: string, checkpoint?: Checkpointer): SqliteSession {
  const S = loadSqlite()
  const file = join(dir, DB_NAME)
  const json = join(dir, JSON_NAME)

  /** The rows of an open, filled database. Throws on rows that do not read, after closing the database. */
  const read = (db: DatabaseSync): ReturnType<typeof readSession> => {
    try {
      return readSession(new SqliteBackend(db))
    } catch (err) {
      db.close()
      throw err
    }
  }
  const session = (
    db: DatabaseSync,
    rows: ReturnType<typeof readSession>,
    source: StoreSource
  ): SqliteSession =>
    new SqliteSession(
      db,
      file,
      rows.value,
      rows.keys,
      rows.writer,
      source,
      rows.savedAt,
      rows.jsonMtime,
      checkpoint
    )

  let unreadable = false
  let db: DatabaseSync | null = null
  if (existsSync(file)) {
    let rows: ReturnType<typeof readSession> | null = null
    try {
      const open = openDb(S, file)
      db = open.db
      if (open.format >= FORMAT) rows = read(db)
    } catch (err) {
      console.error('[session] the session database could not be read, set aside:', err)
      setDbAside(file)
      unreadable = true
      db = null
    }
    if (db && rows) {
      const newer = newerJson(dir, rows)
      if (!newer) {
        // read back on a start after the one that moved it over: the JSON is no longer needed as the session
        if (existsSync(json)) {
          try {
            renameSync(json, json + '.migrated')
          } catch (err) {
            console.error('[session] could not rename', json, err)
          }
        }
        return session(db, rows, 'file')
      }
      console.warn(
        '[session] session-v2.json was written after the database (an older Panes ran): taken in'
      )
      fill(db, newer.value, newer.mtime)
      return session(db, read(db), 'file')
    }
    // else: format 0, an import that never finished: done again below, in the same file
  }
  db ??= openDb(S, file).db
  const found = readJsonSession(dir)
  if (found && !found.main)
    console.error('[session] session-v2.json could not be read, used an older copy')
  fill(db, found?.value ?? { tabs: [], active: 0 }, found?.main ? mtimeOf(json) : null)
  const source: StoreSource = unreadable
    ? found
      ? 'backup'
      : 'broken'
    : found
      ? found.main
        ? 'file'
        : 'backup'
      : 'new'
  return session(db, read(db), source)
}
