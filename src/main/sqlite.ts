import { existsSync, renameSync, rmSync } from 'fs'
import type { DatabaseSync } from 'node:sqlite'
import { loadSqlite } from './sessionDb'

/**
 * Opening and setting aside the SQLite databases in the data folder (node:sqlite, loaded by sessionDb.ts loadSqlite,
 * which keeps its experimental warning quiet). Used by the boards (main/ai/boardDb.ts).
 */

/**
 * Open (or make) a database with its log (WAL) on, and its format (user_version; 0 for a new one). Throws when the
 * file is not a database. WAL with synchronous=NORMAL: a commit is not forced to the disk, a checkpoint is. A crash
 * of Panes loses nothing; a power loss can lose the last saves, never the database.
 */
export function openWal(file: string): { db: DatabaseSync; format: number } {
  const db = new (loadSqlite().DatabaseSync)(file)
  try {
    db.exec('PRAGMA journal_mode = WAL; PRAGMA synchronous = NORMAL;')
    const v = db.prepare('PRAGMA user_version').get() as { user_version?: unknown } | undefined
    return { db, format: typeof v?.user_version === 'number' ? v.user_version : 0 }
  } catch (err) {
    db.close()
    throw err
  }
}

/**
 * Keep an unreadable database (and its log) under another name (`x.corrupt-<time>.db`): no save may write over what
 * can still be recovered. What cannot be moved is removed, so a new database can take the name.
 */
export function setDbAside(file: string, tag: string): void {
  const aside = file.replace(/\.db$/, `.corrupt-${Date.now()}.db`)
  for (const suffix of ['', '-wal']) {
    try {
      if (existsSync(file + suffix)) renameSync(file + suffix, aside + suffix)
    } catch (err) {
      console.error(`[${tag}] could not set aside`, file + suffix, err)
    }
  }
  for (const suffix of ['-shm', '-wal', '']) {
    try {
      rmSync(file + suffix, { force: true })
    } catch (err) {
      console.error(`[${tag}] could not remove`, file + suffix, err)
    }
  }
}
