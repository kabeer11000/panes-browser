import { agglomerative } from '@shared/ai/cluster'
import clusterWorker from './clusterWorker?nodeWorker'

/**
 * Tabs grouped by their pages' vectors (shared/ai/cluster.ts agglomerative), in a worker thread: on main, a 500-tab
 * tidy held the window for a quarter of a second (and 1.3 s before the clustering was made O(n^2)), so it could not
 * even be told to stop. Group members are the tabs' ids. Worked out on main as before if the worker fails.
 */
export function groupVectors<T extends { id: number; vec: Float32Array }>(
  tabs: readonly T[],
  threshold?: number,
  minSize?: number
): Promise<number[][]> {
  const ids = (groups: number[][]): number[][] => groups.map((g) => g.map((i) => tabs[i].id))
  if (tabs.length < 2) return Promise.resolve([])
  const vectors = tabs.map((t) => t.vec)
  return new Promise((resolve) => {
    let done = false
    const worker = clusterWorker({ workerData: { vectors, threshold, minSize } })
    worker.once('message', (groups: number[][]) => {
      done = true
      void worker.terminate()
      resolve(ids(groups))
    })
    const fail = (why: unknown): void => {
      if (done) return
      done = true
      console.warn('[ai] grouping worker:', why instanceof Error ? why.message : why)
      resolve(ids(agglomerative(vectors, threshold, minSize)))
    }
    worker.once('error', fail)
    worker.once('exit', (code) => fail(`worker exited (${code})`))
  })
}
