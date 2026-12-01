import { parentPort, workerData } from 'node:worker_threads'
import { checkpointFile } from './sessionDb'

/**
 * Copies the session database's log into the database (a passive checkpoint) off the main thread: it forces both to
 * the disk, which can take a few hundred milliseconds (see sessionDb.ts SqliteSession.save). One job per worker.
 */

export interface CheckpointJob {
  file: string
}

export type CheckpointReply = { done: true } | { error: string }

try {
  checkpointFile((workerData as CheckpointJob).file)
  parentPort?.postMessage({ done: true } satisfies CheckpointReply)
} catch (err) {
  parentPort?.postMessage({ error: String(err) } satisfies CheckpointReply)
}
