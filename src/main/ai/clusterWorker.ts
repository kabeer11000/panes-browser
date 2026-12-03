import { parentPort, workerData } from 'node:worker_threads'
import { agglomerative } from '@shared/ai/cluster'

/** The AI tidy's grouping off the main thread: 500 tabs of 768-wide vectors are about a quarter second of it. */
const { vectors, threshold, minSize } = workerData as {
  vectors: Float32Array[]
  threshold?: number
  minSize?: number
}
parentPort?.postMessage(agglomerative(vectors, threshold, minSize))
