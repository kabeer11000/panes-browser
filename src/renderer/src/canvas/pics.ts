import { Lru } from '@shared/lru'
import { Paced } from '@shared/paced'
import { edgeFill } from '@shared/cardPic'
import ShrinkWorker from './shrinkWorker?worker&inline'

/**
 * Card pictures that never flash. An <img> put on the page decodes its picture after it is shown, so a card that comes
 * into view, or the whole board crossing the zoom where cards show less, showed blank boxes for a frame or more, all at
 * once. Here a picture is shown only once it is decoded (kept ready for a while after its card leaves the screen), and
 * each picture has a small copy for a board zoomed far out: going in and out of that zoom changes only how sharp the
 * pictures are.
 */

/** Width of the small copy: a card zoomed out below LOD_K is well under this on screen. */
const SMALL_W = 224
/** Decoded pictures kept ready for cards that come back, in pixels (about 128 MB at most, most are far smaller). */
const FULL_PX = 32_000_000
/** Small copies kept (each a few KB). */
const SMALL_KEEP = 1000
/** Pictures decoded at once (off the main thread): more only queue up behind each other there. */
const AT_ONCE = 3

export const full = new Lru<string, HTMLImageElement>(FULL_PX)
/**
 * Cards moving to their small copy as the board goes far out take turns, a few a frame: all at once was a new texture
 * each for the graphics card on the same frame (a third of a second's stall).
 */
export const smallTurns = new Paced(4, (run) => requestAnimationFrame(() => run()))
export const small = new Lru<string, string>(SMALL_KEEP, (_k, url) => {
  if (url.startsWith('blob:')) URL.revokeObjectURL(url)
})
export const bad = new Set<string>()

/** A picture's shape (width / height) and its page's colour along its bottom edge (null when it cannot be read). */
export interface PicLook {
  ar: number
  edge: string | null
}
/** Looks of the pictures prepared, by address and by small copy (each the same shape as its picture). */
const looks = new Lru<string, PicLook>(SMALL_KEEP * 2)
/** How a prepared picture looks (see shared/cardPic.ts): known as soon as it can show. */
export const picLook = (src: string): PicLook | undefined => looks.peek(src)

/** Device rows read along the bottom edge, and the samples taken across it. */
const EDGE_ROWS = 3
const EDGE_SAMPLES = 64

/**
 * The picture's bytes, for decoding off the main thread. createImageBitmap from an <img> decodes it again on the main
 * thread, synchronously: a board's worth of page pictures held the window for seconds as a space opened. From the
 * bytes (a Blob) Chromium decodes on its own threads. Null when they cannot be fetched (another site's picture, a data
 * address the page's CSP does not let it fetch): the <img> is used then.
 */
async function bytesOf(src: string): Promise<Blob | null> {
  if (!src.startsWith('panes-thumb:') && !src.startsWith('blob:')) return null
  try {
    const r = await fetch(src)
    return r.ok ? await r.blob() : null
  } catch {
    return null
  }
}

/** The page's own colour at the picture's bottom edge: what fills a card under a page flatter than it. */
async function edgeOf(img: HTMLImageElement, bytes: Blob | null): Promise<string | null> {
  const w = img.naturalWidth
  const h = img.naturalHeight
  const rows = Math.min(h, EDGE_ROWS)
  try {
    // sampled, not blended: each sample is a pixel of the page, so the most common one is its background
    const bmp = await createImageBitmap(bytes ?? img, 0, h - rows, w, rows, {
      resizeWidth: EDGE_SAMPLES,
      resizeHeight: rows,
      resizeQuality: 'pixelated'
    })
    const c = new OffscreenCanvas(EDGE_SAMPLES, rows)
    const ctx = c.getContext('2d', { willReadFrequently: true })
    if (!ctx) {
      bmp.close()
      return null
    }
    ctx.drawImage(bmp, 0, 0)
    bmp.close()
    return edgeFill(ctx.getImageData(0, 0, EDGE_SAMPLES, rows).data)
  } catch {
    return null // a picture from another site cannot be read back: the card's own colour fills under it
  }
}

const pending = new Map<string, Promise<void>>()
const queue: Array<() => void> = []
let running = 0

function slot(): Promise<() => void> {
  return new Promise((resolve) => {
    const go = (): void => {
      running++
      let done = false
      resolve(() => {
        if (done) return
        done = true
        running--
        queue.shift()?.()
      })
    }
    if (running < AT_ONCE) go()
    else queue.push(go)
  })
}

// small copies are encoded in a worker (shrinkWorker.ts); inlined, so it starts from the packaged file:// page too
let worker: Worker | null | undefined
let asked = 0
type Answer = { blob: Blob | null; edge?: string | null }
const answers = new Map<number, (a: Answer) => void>()
function encoder(): Worker | null {
  if (worker !== undefined) return worker
  try {
    worker = new ShrinkWorker()
    worker.onmessage = (e: MessageEvent<{ id: number } & Answer>) => {
      answers.get(e.data.id)?.(e.data)
      answers.delete(e.data.id)
    }
  } catch {
    worker = null // no worker: encoded here, as before
  }
  return worker
}

async function encode(bmp: ImageBitmap): Promise<Blob | null> {
  const w = encoder()
  if (w) {
    const id = ++asked
    return new Promise((resolve) => {
      answers.set(id, (a) => resolve(a.blob))
      w.postMessage({ id, bmp }, [bmp])
    })
  }
  const c = new OffscreenCanvas(bmp.width, bmp.height)
  c.getContext('2d')?.drawImage(bmp, 0, 0)
  bmp.close()
  return c.convertToBlob({ type: 'image/jpeg', quality: 0.8 })
}

async function shrink(src: string, img: HTMLImageElement, bytes: Blob | null): Promise<void> {
  if (small.has(src)) return
  const w = img.naturalWidth
  const h = img.naturalHeight
  if (w <= SMALL_W * 1.4) {
    small.set(src, src) // small already
    return
  }
  const sw = SMALL_W
  const sh = Math.max(1, Math.round((h * sw) / w))
  try {
    // decoded and shrunk off the main thread; encoded in the worker
    const bmp = await createImageBitmap(bytes ?? img, {
      resizeWidth: sw,
      resizeHeight: sh,
      resizeQuality: 'medium'
    })
    const blob = await encode(bmp)
    if (small.has(src)) return
    small.set(src, blob ? URL.createObjectURL(blob) : src)
  } catch {
    small.set(src, src) // a picture from another site cannot be read back: it is its own small copy
  }
}

/**
 * The small copy and the bottom edge's colour made in the worker from the picture's bytes (decoded there, not on the
 * interface's thread). Null without a worker.
 */
function inWorker(
  bytes: Blob,
  img: HTMLImageElement,
  wantSmall: boolean,
  wantEdge: boolean
): Promise<Answer> | null {
  const w = encoder()
  if (!w) return null
  const iw = img.naturalWidth
  const ih = img.naturalHeight
  const id = ++asked
  return new Promise((resolve) => {
    answers.set(id, resolve)
    w.postMessage({
      id,
      bytes,
      w: iw,
      h: ih,
      sw: SMALL_W,
      sh: Math.max(1, Math.round((ih * SMALL_W) / iw)),
      small: wantSmall,
      edge: wantEdge
    })
  })
}

/** Decode `src` (and make its small copy) once, however many cards ask. */
export function prepare(src: string): Promise<void> {
  if (full.has(src) && small.has(src)) return Promise.resolve()
  let p = pending.get(src)
  if (p) return p
  p = (async () => {
    const release = await slot()
    try {
      let img = full.get(src)
      if (!img) {
        img = new Image()
        img.decoding = 'async'
        // tabs' pictures come from panes-thumb:// with CORS: asked for so, they can be read back
        if (src.startsWith('panes-thumb:')) img.crossOrigin = 'anonymous'
        img.src = src
        await img.decode()
        full.set(src, img, Math.max(1, img.naturalWidth * img.naturalHeight))
      }
      const needLook = !looks.has(src) && img.naturalWidth > 0 && img.naturalHeight > 0
      const bytes = needLook || !small.has(src) ? await bytesOf(src) : null
      // a picture already small is its own small copy; the rest is made in the worker from the bytes when there are any
      if (!small.has(src) && img.naturalWidth <= SMALL_W * 1.4) small.set(src, src)
      const wantSmall = !small.has(src)
      const done =
        bytes && (needLook || wantSmall) ? inWorker(bytes, img, wantSmall, needLook) : null
      if (done) {
        const a = await done
        if (needLook)
          looks.set(src, { ar: img.naturalWidth / img.naturalHeight, edge: a.edge ?? null })
        if (wantSmall && !small.has(src)) small.set(src, a.blob ? URL.createObjectURL(a.blob) : src)
      } else {
        if (needLook)
          looks.set(src, {
            ar: img.naturalWidth / img.naturalHeight,
            edge: await edgeOf(img, bytes)
          })
        await shrink(src, img, bytes)
      }
      const smallUrl = small.peek(src)
      const look = looks.peek(src)
      if (smallUrl && look) looks.set(smallUrl, look)
    } catch {
      bad.add(src)
    } finally {
      release()
    }
  })().finally(() => pending.delete(src))
  pending.set(src, p)
  return p
}

/** Small copies of pictures cards may show, made while nothing else is going on (a board opened zoomed out). */
export function warmPics(srcs: Iterable<string>): () => void {
  const todo = [...srcs].filter((s) => s && !small.has(s) && !bad.has(s))
  let dead = false
  let idle = 0
  const next = (): void => {
    if (dead) return
    const s = todo.shift()
    if (!s) return
    void prepare(s).then(() => {
      if (!dead) idle = requestIdleCallback(next, { timeout: 2000 })
    })
  }
  idle = requestIdleCallback(next, { timeout: 2000 })
  return () => {
    dead = true
    cancelIdleCallback(idle)
  }
}

/** The decoded picture for `src`, if it is kept (its size tells how sharp it is). */
export const fullPic = (src: string): HTMLImageElement | undefined => full.peek(src)
