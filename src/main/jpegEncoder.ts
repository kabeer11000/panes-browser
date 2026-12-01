import type { NativeImage } from 'electron'
import { availableParallelism } from 'node:os'
import type { Worker } from 'node:worker_threads'
import { bitmapSize, type JpegOutput } from '@shared/jpeg'
import startEncoder from './jpegWorker?nodeWorker'
import type { JpegJob, JpegReply } from './jpegWorker'

/**
 * Tab pictures as JPEG without encoding on the main process. nativeImage's toJPEG (and resize) run on the thread that
 * calls them: a full-window picture took about 16 ms of main to encode, a small one a few, and pictures are taken
 * every few seconds while pages change, more on the board. Here main only copies the pixels out (toBitmap, about a
 * millisecond for a full window) and hands them to a worker (main/jpegWorker.ts), which resizes and encodes them.
 *
 * Should the workers keep failing, pictures are encoded on main as before, so a picture is never lost to this.
 */

export type { JpegOutput } from '@shared/jpeg'

/** Workers at most: two pictures are often wanted at once (a live page's, its card's), and more would only compete. */
const POOL = Math.max(1, Math.min(2, availableParallelism() - 1))
/** Workers that died before main stops starting new ones and encodes on main for the rest of the run. */
const MAX_DEATHS = 3

interface Slot {
  worker: Worker
  pending: Map<number, (reply: JpegReply | null) => void>
  dead: boolean
}

let slots: Slot[] = []
let deaths = 0
let nextId = 1

function spawn(): Slot | null {
  let worker: Worker
  try {
    worker = startEncoder({})
  } catch (err) {
    deaths++
    console.warn('[jpeg] could not start the encoder:', err)
    return null
  }
  worker.unref() // never what keeps the process up
  const slot: Slot = { worker, pending: new Map(), dead: false }
  worker.on('message', (reply: JpegReply) => {
    const done = slot.pending.get(reply.id)
    slot.pending.delete(reply.id)
    done?.(reply)
  })
  const die = (why: unknown): void => {
    if (slot.dead) return
    slot.dead = true
    deaths++
    slots = slots.filter((s) => s !== slot)
    console.warn('[jpeg] encoder stopped:', why)
    // what it had is encoded on main instead
    for (const done of slot.pending.values()) done(null)
    slot.pending.clear()
  }
  worker.on('error', die)
  worker.on('exit', (code) => die(`exit ${code}`))
  slots.push(slot)
  return slot
}

/** The least busy worker, a new one when all are busy and there is room; null when encoding falls back to main. */
function pick(): Slot | null {
  if (deaths >= MAX_DEATHS) return null
  let best: Slot | null = null
  for (const s of slots) if (!best || s.pending.size < best.pending.size) best = s
  if ((!best || best.pending.size > 0) && slots.length < POOL) return spawn() ?? best
  return best
}

/** As the main process made them before: resized with nativeImage, then toJPEG. */
function onMain(image: NativeImage, outputs: readonly JpegOutput[]): Buffer[] {
  return outputs.map((o) =>
    (o.width !== undefined ? image.resize({ width: o.width, quality: 'good' }) : image).toJPEG(
      o.quality
    )
  )
}

function send(slot: Slot, job: JpegJob): Promise<JpegReply | null> {
  return new Promise((resolve) => {
    slot.pending.set(job.id, resolve)
    try {
      slot.worker.postMessage(job, [job.pixels])
    } catch {
      try {
        slot.worker.postMessage(job) // pixels that cannot be handed over are copied
      } catch {
        slot.pending.delete(job.id)
        resolve(null)
      }
    }
  })
}

/**
 * Several JPEGs of one picture (`outputs`, in that order), each `quality` and, with `width`, made that wide first
 * (the shape kept, as nativeImage.resize({ width }) does). The pixels are copied out once for all of them.
 */
export async function encodeJpegs(
  image: NativeImage,
  outputs: readonly JpegOutput[]
): Promise<Buffer[]> {
  if (outputs.length === 0) return []
  const slot = pick()
  if (!slot || image.isEmpty()) return onMain(image, outputs)
  const bitmap = image.toBitmap()
  const dip = image.getSize()
  const size = bitmapSize(bitmap.length, dip.width, dip.height)
  if (!size) return onMain(image, outputs)
  // toBitmap gives a buffer of its own; a view into a bigger one is copied out so only the pixels are handed over
  const whole = bitmap.byteOffset === 0 && bitmap.byteLength === bitmap.buffer.byteLength
  const pixels = (
    whole
      ? bitmap.buffer
      : bitmap.buffer.slice(bitmap.byteOffset, bitmap.byteOffset + bitmap.byteLength)
  ) as ArrayBuffer
  const reply = await send(slot, {
    id: nextId++,
    pixels,
    width: size.width,
    height: size.height,
    outputs: outputs.map((o) => ({ ...o }))
  })
  if (!reply || 'error' in reply) {
    if (reply) console.warn('[jpeg] could not encode:', reply.error)
    return onMain(image, outputs)
  }
  return reply.jpegs.map((b) => Buffer.from(b))
}

/** A JPEG of `image` at `quality`, made `width` wide first when given (see encodeJpegs). */
export async function encodeJpeg(image: NativeImage, output: JpegOutput): Promise<Buffer> {
  return (await encodeJpegs(image, [output]))[0]
}
