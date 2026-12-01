import { parentPort } from 'node:worker_threads'
import { encodeOutputs, type JpegOutput } from '@shared/jpeg'

/**
 * Encodes tab pictures as JPEG in a worker thread (see main/jpegEncoder.ts and shared/jpeg.ts), so the main process
 * only copies the pixels out. Long-lived: it takes one job after another.
 */

export interface JpegJob {
  id: number
  /** BGRA, 4 bytes a pixel, `width` x `height`. */
  pixels: ArrayBuffer
  width: number
  height: number
  outputs: JpegOutput[]
}

export type JpegReply = { id: number; jpegs: ArrayBuffer[] } | { id: number; error: string }

parentPort?.on('message', (job: JpegJob) => {
  let reply: JpegReply
  try {
    const jpegs = encodeOutputs(new Uint8Array(job.pixels), job.width, job.height, job.outputs).map(
      // each is a copy of its own (slice), so it can be handed over whole
      (j) => j.buffer as ArrayBuffer
    )
    parentPort?.postMessage({ id: job.id, jpegs } satisfies JpegReply, jpegs)
    return
  } catch (err) {
    reply = { id: job.id, error: err instanceof Error ? err.message : String(err) }
  }
  parentPort?.postMessage(reply)
})
