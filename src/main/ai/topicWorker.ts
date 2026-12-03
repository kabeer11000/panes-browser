import { parentPort, workerData } from 'node:worker_threads'
import { topicClusters, type TopicTab } from '@shared/ai/topics'

/** Tidy's topic grouping off the main thread: a board of 1000 tabs is tens of milliseconds of it (see topics.ts). */
parentPort?.postMessage(topicClusters(workerData as TopicTab[]))
