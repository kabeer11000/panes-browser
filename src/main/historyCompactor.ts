import startCompaction from './historyWorker?nodeWorker'
import type { CompactJob, CompactReply } from './historyWorker'

/** Fold the history log up to segment `upTo` in a worker thread; resolves with the snapshot's visit count. */
export function compactInWorker(dir: string, base: string, upTo: number): Promise<number> {
  return new Promise((resolve, reject) => {
    const worker = startCompaction({ workerData: { dir, base, upTo } satisfies CompactJob })
    worker.once('message', (msg: CompactReply) => {
      void worker.terminate()
      if ('error' in msg) reject(new Error(msg.error))
      else resolve(msg.entries)
    })
    worker.once('error', reject)
    worker.once('exit', (code) => reject(new Error(`history worker exited (${code})`))) // no-op after a reply
  })
}
