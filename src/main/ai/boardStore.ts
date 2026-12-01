import { app } from 'electron'
import { existsSync } from 'fs'
import { join } from 'path'
import startCheckpoint from '../sessionCheckpoint?nodeWorker'
import type { CheckpointJob, CheckpointReply } from '../sessionCheckpoint'
import { flushOnQuit } from '../store'
import { FOLDER, LEGACY, MOVED, openBoardDb, type BoardStore } from './boardDb'
import { BoardFiles } from './boardFiles'
import { boardKeys } from './boardFolder'

export type { BoardStore } from './boardDb'

/**
 * A passive checkpoint of the boards database in a worker thread. The worker is the session database's
 * (main/sessionCheckpoint.ts): it checkpoints whichever file it is given.
 */
function checkpointInWorker(file: string): Promise<void> {
  return new Promise((resolve, reject) => {
    const worker = startCheckpoint({ workerData: { file } satisfies CheckpointJob })
    worker.once('message', (msg: CheckpointReply) => {
      void worker.terminate()
      if ('error' in msg) reject(new Error(msg.error))
      else resolve()
    })
    worker.once('error', reject)
    worker.once('exit', (code) => reject(new Error(`checkpoint worker exited (${code})`))) // no-op after a reply
  })
}

/**
 * The boards for this run: in SQLite (boardDb.ts), else a JSON file per space (boardFiles.ts) when SQLite cannot be
 * used at all. Flushed with the stores on quit, and closed once Panes quits.
 */
export function openBoardStore<T extends object>(
  accept: (raw: unknown) => T | null
): BoardStore<T> {
  const dir = app.getPath('userData')
  try {
    const db = openBoardDb(dir, accept, checkpointInWorker)
    flushOnQuit(db)
    app.once('will-quit', () => db.close())
    return db
  } catch (err) {
    console.error('[boards] SQLite could not be used, the boards are kept in JSON files:', err)
  }
  // the files the database was made from, when they were moved aside already
  const folder = join(dir, FOLDER)
  const moved = join(dir, MOVED)
  const files = boardKeys(folder).length === 0 && existsSync(moved) ? moved : folder
  return new BoardFiles<T>(files, accept, join(dir, LEGACY))
}
