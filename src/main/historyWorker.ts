import { parentPort, workerData } from 'node:worker_threads'
import { compactHistory } from './historyFiles'

/** Folds the history log into a new snapshot off the main thread (see historyFiles.ts). One job per worker. */

export interface CompactJob {
  dir: string
  base: string
  upTo: number
}

/** How many visits the new snapshot holds, or what went wrong. */
export type CompactReply = { entries: number } | { error: string }

try {
  const { dir, base, upTo } = workerData as CompactJob
  parentPort?.postMessage({ entries: compactHistory(dir, base, upTo) } satisfies CompactReply)
} catch (err) {
  parentPort?.postMessage({ error: String(err) } satisfies CompactReply)
}
