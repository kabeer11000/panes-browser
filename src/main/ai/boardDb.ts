import { existsSync, mkdirSync, readFileSync, renameSync, statSync, writeFileSync } from 'fs'
import { join } from 'path'
import type { DatabaseSync, StatementSync } from 'node:sqlite'
import {
  assembleBoard,
  BoardTable,
  boardsToImport,
  BoardWriter,
  type BoardBackend,
  type BoardRow,
  type BoardWrite
} from '@shared/boardRows'
import { loadJson } from '../durableFile'
import type { Checkpointer } from '../sessionDb'
import { openWal, setDbAside } from '../sqlite'
import { boardKeys, KEY, MIGRATED, readLegacyBoards } from './boardFolder'

/**
 * The canvas boards in SQLite (boards.db in the data folder), in place of a JSON file per space (boardFiles.ts). A
 * board is rows (shared/boardRows.ts): one per card, section, note, arrow, drawing and item, so a save writes only
 * the rows that changed, in one transaction, with statements prepared once; a board is read when its space is first
 * asked for. Node's built-in node:sqlite, not a native module: nothing may be unpacked beside app.asar. Without
 * Electron (scripts/boards-db-check.ts runs it in plain Node).
 *
 * Moving over: with no database yet, the board files (boards/<id>.json, and the single ai-canvas.json of earlier
 * versions where it was never moved out) are imported in one transaction, which also marks the database complete
 * (user_version), so a crash midway leaves an unmarked database and the import is done again. The files are left as
 * they are until a later start has read every board back from the database; then the folder is renamed
 * boards.migrated, never deleted, and an empty boards folder with its `migrated` mark put back (an older Panes run
 * after this one must not import ai-canvas.json again). A board file written after the database last was (an older
 * Panes ran meanwhile: an app layer rolled back, or a copy put back by hand) is taken in over the board in the
 * database, which is kept as a copy first.
 *
 * Fallback: a database that cannot be opened is set aside (boards.corrupt-<time>.db) and a new one imported from the
 * files (boards, else boards.migrated); a board whose rows do not read is taken from its file.
 */

/** The boards as CanvasService keeps them, wherever they are (here, or boardFiles.ts when SQLite cannot be used). */
export interface BoardStore<T> {
  get(key: string): T | undefined
  /** A board changed: it is written soon. The value must not be changed after this; give a new one. */
  set(key: string, value: T): void
  /** The boards as they are on disk, as JSON files into `boards/<label>/` (kept before a change that may lose some). */
  keepCopy(label: string): void
  /** Panes is quitting: everything on disk now. */
  flush(): void
}

const DB_NAME = 'boards.db'
export const FOLDER = 'boards'
export const MOVED = 'boards.migrated'
export const LEGACY = 'ai-canvas.json'
/** The format of the tables below, in user_version, set by the import. 0: an import that never finished. */
const FORMAT = 1
const SCHEMA = `
CREATE TABLE IF NOT EXISTS board_rows (space TEXT NOT NULL, key TEXT NOT NULL, body TEXT NOT NULL,
  PRIMARY KEY (space, key));
CREATE TABLE IF NOT EXISTS meta (key TEXT PRIMARY KEY, value TEXT NOT NULL);
`
/** When the rows were last written (ms): a board file newer than that was written by an older Panes (see above). */
const SAVED_AT = 'savedAt'
/** Writes wait this long after a change, so a drag's burst of saves is written once. */
const DEBOUNCE_MS = 500
/** About how much is written (characters) before the log is copied into the database off the main thread. */
const CHECKPOINT_CHARS = 4 << 20

/** The rows in a node:sqlite database, written with statements prepared once. */
export class SqliteBoards implements BoardBackend {
  private put: StatementSync
  private drop: StatementSync
  private dropSpace: StatementSync
  private select: StatementSync
  private putMeta: StatementSync

  constructor(private db: DatabaseSync) {
    this.put = db.prepare(
      'INSERT INTO board_rows (space, key, body) VALUES (?, ?, ?) ON CONFLICT (space, key) DO UPDATE SET body = excluded.body'
    )
    this.drop = db.prepare('DELETE FROM board_rows WHERE space = ? AND key = ?')
    this.dropSpace = db.prepare('DELETE FROM board_rows WHERE space = ?')
    this.select = db.prepare('SELECT key, body FROM board_rows WHERE space = ?')
    this.putMeta = db.prepare('INSERT OR REPLACE INTO meta (key, value) VALUES (?, ?)')
  }

  rows(space: string): BoardRow[] {
    return this.select.all(space) as unknown as BoardRow[]
  }

  spaces(): string[] {
    const rows = this.db
      .prepare('SELECT DISTINCT space FROM board_rows')
      .all() as unknown as Array<{
      space: string
    }>
    return rows.map((r) => r.space)
  }

  /** When the rows were last written, null when the database does not say. */
  savedAt(): number | null {
    const row = this.db.prepare('SELECT value FROM meta WHERE key = ?').get(SAVED_AT) as
      { value: string } | undefined
    const n = row ? Number(row.value) : NaN
    return Number.isFinite(n) ? n : null
  }

  write(writes: readonly BoardWrite[]): void {
    this.apply(writes, false)
  }

  /** Every board in the database replaced by `writes` and the database marked complete, in one transaction. */
  replace(writes: readonly BoardWrite[]): void {
    this.apply(writes, true)
  }

  private apply(writes: readonly BoardWrite[], replace: boolean): void {
    this.db.exec('BEGIN')
    try {
      if (replace) this.db.exec('DELETE FROM board_rows')
      for (const w of writes) {
        if (w.all) this.dropSpace.run(w.space)
        for (const key of w.drops) this.drop.run(w.space, key)
        for (const r of w.puts) this.put.run(w.space, r.key, r.body)
      }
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

/** Each board as a JSON file `<dir>/<id>.json` (only ids that can name a file). */
function writeBoardFiles(dir: string, boards: ReadonlyMap<string, unknown>): void {
  mkdirSync(dir, { recursive: true })
  for (const [key, board] of boards) {
    if (KEY.test(key)) writeFileSync(join(dir, `${key}.json`), JSON.stringify(board))
  }
}

/** The board in `<dir>/<key>.json` (or the older copies durableFile.ts leaves), leaving every file where it is. */
function readBoardFile<T>(dir: string, key: string, accept: (raw: unknown) => T | null): T | null {
  return KEY.test(key)
    ? loadJson<T>(join(dir, `${key}.json`), { accept, aside: false }).value
    : null
}

function mtimeOf(file: string): number | null {
  try {
    return statSync(file).mtimeMs
  } catch {
    return null
  }
}

/** The boards in SQLite, open from startup until Panes quits. */
export class BoardDb<T extends object> implements BoardStore<T> {
  private db: DatabaseSync | null
  private backend: SqliteBoards
  private table: BoardTable<T>
  private timer: NodeJS.Timeout | null = null
  /** Written since the log was last copied into the database. */
  private unsaved = 0
  private checkpointing: Promise<void> | null = null

  constructor(
    db: DatabaseSync,
    private dir: string,
    accept: (raw: unknown) => T | null,
    private checkpoint?: Checkpointer
  ) {
    this.db = db
    this.backend = new SqliteBoards(db)
    // a board whose rows do not read: its file, as long as one is kept
    const fallback = (key: string): T | null =>
      readBoardFile(join(dir, FOLDER), key, accept) ?? readBoardFile(join(dir, MOVED), key, accept)
    this.table = new BoardTable<T>(this.backend, accept, fallback)
    // copying the log into the database forces both to the disk: done by a worker thread's connection instead of
    // in whichever save crossed SQLite's own mark (see save)
    if (checkpoint) db.exec('PRAGMA wal_autocheckpoint = 0')
  }

  get file(): string {
    return join(this.dir, DB_NAME)
  }

  get(key: string): T | undefined {
    return this.table.get(key)
  }

  set(key: string, value: T): void {
    this.table.set(key, value)
    if (this.timer || !this.db) return
    this.timer = setTimeout(() => {
      this.timer = null
      this.save()
    }, DEBOUNCE_MS)
  }

  /**
   * Write the boards changed since the last save now, in one transaction. A failed one (a full disk) is said and
   * left: the boards stay changed, and the next save writes them. Every few megabytes written, the log is copied into
   * the database off the main thread (a passive checkpoint goes on beside the saves).
   */
  save(): void {
    if (!this.db) return
    try {
      this.unsaved += this.table.write()
    } catch (err) {
      console.error('[boards] save failed:', err)
      return
    }
    if (this.checkpoint && !this.checkpointing && this.unsaved >= CHECKPOINT_CHARS) {
      this.unsaved = 0
      this.checkpointing = this.checkpoint(this.file)
        .catch((err) => console.error('[boards] checkpoint failed:', err))
        .finally(() => (this.checkpointing = null))
    }
  }

  keepCopy(label: string): void {
    try {
      writeBoardFiles(join(this.dir, FOLDER, label), this.table.stored())
    } catch (err) {
      console.error('[boards] could not copy the boards:', err)
    }
  }

  /** Everything written and the log copied into the database file, so the file alone holds the boards. */
  flush(): void {
    if (this.timer) clearTimeout(this.timer)
    this.timer = null
    this.save()
    try {
      this.db?.exec('PRAGMA wal_checkpoint(TRUNCATE)')
      this.unsaved = 0
    } catch (err) {
      console.error('[boards] checkpoint failed:', err)
    }
  }

  /** Panes is quitting, after the last save. A board set after this is not written. */
  close(): void {
    if (!this.db) return
    this.flush()
    try {
      this.db.close()
    } catch (err) {
      console.error('[boards] close failed:', err)
    }
    this.db = null
  }
}

/** The boards a new database starts with: the folder's files (else the renamed folder's), and ai-canvas.json's. */
function boardsToMove<T>(dir: string, accept: (raw: unknown) => T | null): Map<string, T> {
  const folder = join(dir, FOLDER)
  const moved = join(dir, MOVED)
  const from = boardKeys(folder).length > 0 ? folder : moved
  const files = new Map<string, T>()
  for (const key of boardKeys(from)) {
    const { value, source } = loadJson<T>(join(from, `${key}.json`), { accept, aside: false })
    if (value) files.set(key, value)
    if (source === 'backup')
      console.error(`[boards] ${key}: the file could not be read, took an older copy`)
    else if (source === 'broken')
      console.error(`[boards] ${key}: no copy of the file could be read`)
  }
  // the old single file's boards are in the files already once boardFiles.ts marked them so (not the database's mark:
  // its boards went only into the database, and are taken from it again here)
  const marked = movedOut(folder) || movedOut(moved)
  return boardsToImport(files, marked ? null : readLegacyBoards(join(dir, LEGACY)), accept)
}

/** Fill an empty (or unfinished) database with `boards`, in one transaction that marks it complete. */
function fill<T extends object>(db: DatabaseSync, boards: ReadonlyMap<string, T>): void {
  db.exec(SCHEMA)
  const writer = new BoardWriter()
  const writes = [...boards].map(([key, board]) =>
    writer.plan(key, board as Record<string, unknown>)
  )
  new SqliteBoards(db).replace(writes)
  db.exec('PRAGMA wal_checkpoint(TRUNCATE)')
}

/**
 * Board files written after the database last was (an older Panes ran since, or a copy was put back by hand): taken
 * in over the boards in the database, which are kept first as `boards/replaced-<time>/<id>.json`.
 */
function takeInNewer<T>(
  dir: string,
  backend: SqliteBoards,
  accept: (raw: unknown) => T | null
): void {
  const folder = join(dir, FOLDER)
  const savedAt = backend.savedAt()
  if (savedAt === null) return
  const newer = new Map<string, T>()
  for (const key of boardKeys(folder)) {
    const mtime = mtimeOf(join(folder, `${key}.json`))
    if (mtime === null || mtime <= savedAt) continue
    const board = readBoardFile(folder, key, accept)
    if (board) newer.set(key, board)
  }
  if (newer.size === 0) return
  console.warn('[boards] board files newer than the database (an older Panes ran): taken in', [
    ...newer.keys()
  ])
  const replaced = new Map<string, unknown>()
  for (const key of newer.keys()) {
    try {
      const board = assembleBoard(backend.rows(key))
      if (board) replaced.set(key, board)
    } catch {
      // unreadable rows: nothing to keep
    }
  }
  writeBoardFiles(join(folder, `replaced-${Date.now()}`), replaced)
  const writer = new BoardWriter()
  backend.write(
    [...newer].map(([key, board]) => writer.plan(key, board as Record<string, unknown>))
  )
}

/**
 * The board files' folder renamed boards.migrated once every board in the database reads back (a later start than
 * the one that imported them). Never deleted; nothing happens when any board does not read.
 */
function retireFolder(dir: string, backend: SqliteBoards): void {
  const folder = join(dir, FOLDER)
  if (boardKeys(folder).length === 0) return
  for (const space of backend.spaces()) {
    try {
      assembleBoard(backend.rows(space))
    } catch (err) {
      console.error(
        '[boards] a board in the database does not read; the files are kept:',
        space,
        err
      )
      return
    }
  }
  const to = existsSync(join(dir, MOVED)) ? `${join(dir, MOVED)}-${Date.now()}` : join(dir, MOVED)
  try {
    renameSync(folder, to)
  } catch (err) {
    console.error('[boards] could not rename', folder, err)
  }
}

/** What the database writes in the `migrated` mark it puts in the boards folder (see keepMark). */
const DB_MARK = 'db:'

/** The folder's `migrated` mark is boardFiles.ts's: ai-canvas.json's boards were all written out as files there. */
function movedOut(folder: string): boolean {
  try {
    return !readFileSync(join(folder, MIGRATED), 'utf8').startsWith(DB_MARK)
  } catch {
    return false // no mark
  }
}

/**
 * The boards folder with its `migrated` mark: an older Panes (boardFiles.ts) then never imports ai-canvas.json again
 * (over boards changed since). Marked as the database's, which does read ai-canvas.json again (boardsToMove).
 */
function keepMark(dir: string): void {
  const folder = join(dir, FOLDER)
  try {
    mkdirSync(folder, { recursive: true })
    if (!existsSync(join(folder, MIGRATED)))
      writeFileSync(join(folder, MIGRATED), DB_MARK + String(Date.now()))
  } catch (err) {
    console.error('[boards] could not mark the boards folder:', err)
  }
}

/**
 * The boards database in `dir`, made (from the board files) if there is none or it cannot be read (see above).
 * Throws only when SQLite cannot be used at all: the caller then keeps the boards in files (boardFiles.ts).
 * `checkpoint`: copies the log into the database off the main thread (without it, SQLite does so in a save).
 */
export function openBoardDb<T extends object>(
  dir: string,
  accept: (raw: unknown) => T | null,
  checkpoint?: Checkpointer
): BoardDb<T> {
  const file = join(dir, DB_NAME)
  let db: DatabaseSync | null = null
  let ready = false
  if (existsSync(file)) {
    try {
      const open = openWal(file)
      db = open.db
      if (open.format >= FORMAT) {
        new SqliteBoards(db).savedAt() // its tables read
        ready = true
      }
    } catch (err) {
      console.error('[boards] the boards database could not be read, set aside:', err)
      try {
        db?.close()
      } catch {
        // not open
      }
      db = null
      setDbAside(file, 'boards')
    }
  }
  if (db && ready) {
    const backend = new SqliteBoards(db)
    takeInNewer(dir, backend, accept)
    retireFolder(dir, backend)
  } else {
    // none yet, an import that never finished (done again in the same file), or one set aside above
    db ??= openWal(file).db
    try {
      fill(db, boardsToMove(dir, accept))
    } catch (err) {
      db.close() // unmarked: the import is done again next start
      throw err
    }
  }
  keepMark(dir)
  return new BoardDb<T>(db, dir, accept, checkpoint)
}
