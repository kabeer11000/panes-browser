import { app } from 'electron'
import { type SavedSession, type SessionRow, withHistory } from '@shared/sessionRows'
import { jsonWithArray, KeptByInputs } from '@shared/sessionText'
import startCheckpoint from './sessionCheckpoint?nodeWorker'
import type { CheckpointJob, CheckpointReply } from './sessionCheckpoint'
import { openSession, readJsonSession, type SessionStore } from './sessionDb'
import { flushOnQuit, JsonStore, type StoreSource } from './store'

export type { SessionStore } from './sessionDb'

/**
 * The session as session-v2.json, as it was kept before main/sessionDb.ts: only when SQLite cannot be used at all, so
 * the session is still saved. The whole file is written each save, from each tab's text kept between saves.
 */
class JsonSession implements SessionStore {
  readonly lazyHistory = false
  readonly value: SavedSession
  readonly keys: readonly number[]
  readonly source: StoreSource
  private store: JsonStore<SavedSession>
  /** Each tab's text with its history back in it, made again only when either is another string. */
  private texts = new KeptByInputs<number, string>()

  constructor(dir: string) {
    this.store = new JsonStore<SavedSession>('session-v2', { tabs: [], active: 0 })
    // the copy left once the session moved to the database is a candidate too (the store's own reading skips it)
    const found = this.store.source === 'file' ? null : readJsonSession(dir)
    this.value = found?.value ?? this.store.value
    this.source = found ? (found.main ? 'file' : 'backup') : this.store.source
    this.keys = this.value.tabs.map((_, i) => i + 1)
  }

  save(rows: readonly SessionRow[], meta: object): void {
    // (a history is never left unread here: lazyHistory is off)
    const texts = rows.map((r) =>
      this.texts.get(r.key, [r.text, r.history], () => withHistory(r.text, r.history ?? null))
    )
    this.texts.sweep()
    this.store.save(jsonWithArray('tabs', texts, meta as Record<string, unknown>))
  }

  history(): string | null {
    return null
  }

  flush(): void {
    this.store.flush()
  }

  close(): void {
    // nothing held open: the file is written whole by each save
  }
}

/** A passive checkpoint of the session database in a worker thread (see sessionCheckpoint.ts). */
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
 * The session store for this run: the SQLite one (main/sessionDb.ts), else session-v2.json. Flushed with the other
 * stores on quit, and closed once the windows have closed (their last save done: see TabManager.shutdown).
 */
export function openSessionStore(): SessionStore {
  const dir = app.getPath('userData')
  let store: SessionStore
  try {
    store = openSession(dir, checkpointInWorker)
  } catch (err) {
    console.error(
      '[session] SQLite could not be used, the session is kept in session-v2.json:',
      err
    )
    return new JsonSession(dir)
  }
  flushOnQuit(store)
  app.once('will-quit', () => store.close())
  return store
}
