/**
 * The GPU layer's slots for cards (useFarView asks): the page's picture decoded and cut to the card as the card places
 * it (its full width from the top, or a page flatter than the card at the card's width with the page's own colour
 * under it), the site's icon for a page with no picture, then the drawing itself in a worker (farCellWorker.ts),
 * every level a good downscale of the one above. The interface's thread only decodes (off-thread anyway) and uploads.
 */
import { cardPicFit } from '@shared/cardPic'
import { cachedIcon } from '@shared/favicon'
import { bad, full, picLook, prepare, small } from './pics'
import { drawCell, type CellLook, type DrawJob } from './farCellDraw'
import CellWorker from './farCellWorker?worker&inline'
import { bytesKey, getCell, putCell } from './cellCache'

export type { CellLook } from './farCellDraw'

/** The words' coverage curve: 1 is none; tuned against the element's own text (Chromium's text contrast). */
const TEXT_BOOST = 1.6
/** The small copy's width (pics.ts SMALL_W): a slot no wider than this is drawn from it, a wider one from the page's picture. */
const SMALL_W = 224

/** The page's picture at full size, decoded (not through the kept pictures, which may let it go any moment). */
async function sharp(src: string): Promise<HTMLImageElement | null> {
  const kept = full.peek(src)
  if (kept && kept.naturalWidth > 0) return kept
  const i = new Image()
  if (src.startsWith('panes-thumb:')) i.crossOrigin = 'anonymous'
  i.src = src
  try {
    await i.decode()
    return i
  } catch {
    return null
  }
}

/**
 * The page's picture decoded straight to a bitmap off the main thread: no small copy made and encoded, no edge read
 * here (the worker finds it), so a board of thousands of new cards gets its pictures several times faster than
 * through pics.ts. Null when it cannot be fetched (the slower path then).
 */
let warned = false
async function picBytes(src: string): Promise<Blob | null> {
  if (bad.has(src)) return null
  try {
    const r = await fetch(src)
    return r.ok ? await r.blob() : null
  } catch (e) {
    if (!warned) console.warn('[far] picture fetch failed', src.slice(0, 60), String(e))
    warned = true
    return null
  }
}

/**
 * Whether the disk cache is worth it on this machine. On an SSD a kept picture comes back in a millisecond or two, far
 * sooner than it is made again; on a hard disk scattered reads can take longer than the making itself. Both are timed
 * as they happen (a running average of each), and once there is enough of both, the cache is used only while reading
 * stays clearly quicker. It is looked at again as the averages move.
 */
const diskMs = { avg: 0, n: 0 }
const makeMs = { avg: 0, n: 0 }
const MIN_SAMPLES = 12
function timed(t: { avg: number; n: number }, ms: number): void {
  t.n++
  t.avg += (ms - t.avg) / Math.min(t.n, 50)
}
function diskPays(): boolean {
  if (diskMs.n < MIN_SAMPLES || makeMs.n < MIN_SAMPLES) return true
  return diskMs.avg < makeMs.avg * 0.7
}

/** Pictures' byte hashes by address (an address names one picture: a new one gets a new address). */
const hashes = new Map<string, string>()
async function hashOf(src: string, bytes: Blob): Promise<string> {
  let h = hashes.get(src)
  if (h) return h
  h = await bytesKey(await bytes.arrayBuffer())
  if (hashes.size > 20_000) hashes.clear()
  hashes.set(src, h)
  return h
}

/** Everything a slot's pixels depend on besides the picture itself (cellCache.ts keys by both). */
function cellKey(
  hash: string,
  job: CellJob,
  size: number,
  look: CellLook,
  area: { w: number; h: number } | undefined
): string {
  const words = job.words ? JSON.stringify([job.words.title, job.words.site, job.words.under]) : ''
  return [
    'v1',
    hash,
    `${job.w}x${job.h}`,
    size,
    area ? `${area.w}x${area.h}` : '-',
    words,
    JSON.stringify(look),
    TEXT_BOOST
  ].join('|')
}

/** A decoded picture to draw a slot `width` px wide from (null: none yet): the small copy when it is enough. */
async function source(src: string, width: number): Promise<HTMLImageElement | null> {
  if (bad.has(src)) return null
  await prepare(src)
  if (width > SMALL_W) return sharp(src)
  const s = small.peek(src)
  if (!s) return sharp(src)
  const i = new Image()
  i.crossOrigin = 'anonymous'
  i.src = s
  try {
    await i.decode()
    return i
  } catch {
    return sharp(src)
  }
}

const icons = new Map<string, Promise<ImageBitmap | null>>()
/** A site's icon as a bitmap (through the icon cache; fetched, so it never taints the texture), or null. */
function icon(url: string): Promise<ImageBitmap | null> {
  let p = icons.get(url)
  if (!p) {
    p = fetch(cachedIcon(url))
      .then((r) => (r.ok ? r.blob() : null))
      .then((b) => (b ? createImageBitmap(b) : null))
      .catch(() => null)
    icons.set(url, p)
    if (icons.size > 2000) icons.delete(icons.keys().next().value as string)
  }
  return p
}

export interface CellJob {
  /** The picture box in board units. */
  w: number
  h: number
  snap?: string
  favicon?: string
  /**
   * The card's words, drawn as its element draws them when the board is near enough to read them (WORDS_K): the
   * title and site in the row under the picture (`under` board px high), and a page with no picture yet its title and
   * site under its icon tile. Without it, no words.
   */
  words?: { title: string; site: string; under: number }
}

// the workers, started once (inlined, so they start from the packaged file:// page too), taking turns; none: drawn
// here instead
const WORKERS = 2
let workers: Worker[] | null | undefined
let asked = 0
type Level = { w: number; h: number; data: Uint8ClampedArray<ArrayBuffer> }
const answers = new Map<number, (mips: Level[] | null) => void>()
function drawer(): Worker | null {
  if (workers === undefined) {
    try {
      workers = Array.from({ length: WORKERS }, () => {
        const w = new CellWorker()
        w.onmessage = (e: MessageEvent<{ id: number; mips: Level[] | null }>) => {
          answers.get(e.data.id)?.(e.data.mips)
          answers.delete(e.data.id)
        }
        return w
      })
    } catch {
      workers = null
    }
  }
  return workers ? workers[asked % workers.length] : null
}

/**
 * The slot's levels for a card (pixels, the largest first, each half the one before). With `area` (device px, at most `size`), the card fills only that much of the slot from its top left:
 * drawn at its size on screen, it is sampled one to one, as sharp as the card's element would draw it.
 */
export async function bakeCell(
  job: CellJob,
  size: number,
  look: CellLook,
  area?: { w: number; h: number }
): Promise<ImageData[]> {
  const under = job.words?.under ?? 0
  const sx = (area?.w ?? size) / job.w
  const sy = (area?.h ?? size) / (job.h + under)
  let pic: ImageBitmap | null = null
  let edge: string | null = null
  // made before (this run or an earlier one) and kept on disk: back at once, nothing decoded or drawn
  const bytes = job.snap ? await picBytes(job.snap) : null
  let key: string | null = null
  if (bytes && job.snap && diskPays()) {
    key = cellKey(await hashOf(job.snap, bytes), job, size, look, area)
    const t0 = performance.now()
    const kept = await getCell(key)
    if (kept) {
      timed(diskMs, performance.now() - t0)
      return kept.map((l) => new ImageData(l.data, l.w, l.h))
    }
  }
  const made = performance.now()
  // the fast way: the picture decoded, then cut and shrunk to the slot, both on the browser's own threads
  const whole = bytes ? await createImageBitmap(bytes).catch(() => null) : null
  let strip: ImageBitmap | null = null
  if (whole) {
    const f = cardPicFit(whole.width / whole.height, job.w / job.h)
    const crop =
      f.fit === 'contain'
        ? { w: whole.width, h: whole.height }
        : { w: whole.width, h: Math.max(1, Math.round(whole.height * f.shows)) }
    const dest = { w: job.w, h: f.fit === 'contain' ? job.h * f.covers : job.h }
    try {
      pic = await createImageBitmap(whole, 0, 0, crop.w, crop.h, {
        resizeWidth: Math.max(1, Math.round(dest.w * sx)),
        resizeHeight: Math.max(1, Math.round(dest.h * sy)),
        resizeQuality: 'high'
      })
      if (f.fit === 'contain') {
        const rows = Math.min(whole.height, 3)
        strip = await createImageBitmap(whole, 0, whole.height - rows, whole.width, rows, {
          resizeWidth: 64,
          resizeHeight: rows,
          resizeQuality: 'pixelated'
        })
      }
    } finally {
      whole.close()
    }
  }
  const img = job.snap && !whole ? await source(job.snap, Math.round(job.w * sx)) : null
  if (img) {
    const iw = img.naturalWidth
    const ih = img.naturalHeight
    const f = cardPicFit(iw / ih, job.w / job.h)
    // the picture region on the box, and the part of the picture in it (board units, then slot pixels)
    let crop = { x: 0, y: 0, w: iw, h: ih }
    let dest = { w: job.w, h: job.h }
    if (f.fit === 'contain') {
      dest = { w: job.w, h: job.h * f.covers }
      edge = picLook(job.snap!)?.edge ?? null
    } else crop = { x: 0, y: 0, w: iw, h: ih * f.shows }
    // decoded and shrunk off the main thread, in one step
    pic = await createImageBitmap(img, crop.x, crop.y, crop.w, crop.h, {
      resizeWidth: Math.max(1, Math.round(dest.w * sx)),
      resizeHeight: Math.max(1, Math.round(dest.h * sy)),
      resizeQuality: 'high'
    })
  }
  const ic = !img && !pic && job.favicon ? await icon(job.favicon) : null
  const draw: DrawJob = {
    w: job.w,
    h: job.h,
    size,
    area,
    pic,
    strip,
    edge,
    // the worker gets its own copy of a shared icon (the transfer would take it from every other card)
    icon: ic ? await createImageBitmap(ic) : null,
    words: job.words,
    look,
    boost: TEXT_BOOST
  }
  const w = drawer()
  if (!w) {
    const mips = drawCell(draw)
    pic?.close()
    strip?.close()
    draw.icon?.close()
    return mips
  }
  const id = ++asked
  const mips = await new Promise<Level[] | null>((resolve) => {
    answers.set(id, resolve)
    const moved: Transferable[] = []
    if (pic) moved.push(pic)
    if (strip) moved.push(strip)
    if (draw.icon) moved.push(draw.icon)
    w.postMessage({ id, job: draw }, moved)
  })
  if (!mips) throw new Error('slot not drawn')
  const out = mips.map((m) => new ImageData(m.data, m.w, m.h))
  // kept for next time only when made from the picture's bytes (the key is their hash)
  if (whole) timed(makeMs, performance.now() - made)
  // a card's small picture (no area: one size for every zoom) is kept at once, the rest once the zoom settles
  if (key && whole && diskPays()) putCell(key, out, area !== undefined)
  return out
}
