/**
 * The board's finished card pictures kept on disk (IndexedDB, which Chromium writes off the interface's thread): a card
 * whose picture, size, look and words were drawn before, in this run or an earlier one, gets its levels back from disk
 * in a few milliseconds instead of being decoded, cut, shrunk and drawn again. A board of hundreds of cards comes up
 * at once after a restart, and zooming back to a size seen before costs no decoding.
 *
 * Only normal pages' pictures reach this (the GL layer never draws a private or Tor card). Keyed by the picture's own
 * bytes (a hash), not its address, which changes every run. Kept under a budget, the oldest used going first.
 */

export interface CellLevel {
  w: number
  h: number
  data: Uint8ClampedArray<ArrayBuffer>
}

interface Row {
  k: string
  /** The levels' sizes, in order; their pixels one after the other in `data`. */
  sizes: Array<[number, number]>
  data: ArrayBuffer
}
interface Meta {
  k: string
  at: number
  bytes: number
}

const DB = 'panes-cells'
const VERSION = 1
/** Bytes kept on disk at most, and the most one picture may take (larger ones are quick to redo from the slot). */
const BUDGET = 256 * 1024 * 1024
export const CELL_MAX_BYTES = 512 * 1024
/** How long after the first use the budget is looked at (out of the board's busy first seconds). */
const PRUNE_AFTER_MS = 30_000

let opened: Promise<IDBDatabase | null> | null = null
function db(): Promise<IDBDatabase | null> {
  opened ??= new Promise((resolve) => {
    try {
      const req = indexedDB.open(DB, VERSION)
      req.onupgradeneeded = () => {
        const d = req.result
        if (!d.objectStoreNames.contains('cells')) d.createObjectStore('cells', { keyPath: 'k' })
        if (!d.objectStoreNames.contains('meta'))
          d.createObjectStore('meta', { keyPath: 'k' }).createIndex('at', 'at')
      }
      req.onsuccess = () => {
        schedulePrune()
        resolve(req.result)
      }
      req.onerror = () => resolve(null)
      req.onblocked = () => resolve(null)
    } catch {
      resolve(null) // no IndexedDB here: pictures are made as before
    }
  })
  return opened
}

const done = (req: IDBRequest): Promise<unknown> =>
  new Promise((resolve) => {
    req.onsuccess = () => resolve(req.result)
    req.onerror = () => resolve(undefined)
  })

/** The levels kept for `key`, or null. A hit is marked used now (for the budget). */
export async function getCell(key: string): Promise<CellLevel[] | null> {
  const d = await db()
  if (!d) return null
  try {
    const tx = d.transaction(['cells', 'meta'], 'readwrite')
    const row = (await done(tx.objectStore('cells').get(key))) as Row | undefined
    if (!row) return null
    tx.objectStore('meta').put({
      k: key,
      at: Date.now(),
      bytes: row.data.byteLength
    } satisfies Meta)
    const out: CellLevel[] = []
    let off = 0
    for (const [w, h] of row.sizes) {
      const n = w * h * 4
      if (off + n > row.data.byteLength) return null // a damaged row: made again
      out.push({ w, h, data: new Uint8ClampedArray(row.data, off, n) })
      off += n
    }
    return out
  } catch {
    return null
  }
}

/** Keep `levels` for `key` (in the background; a failure only means it is made again next time). */
type Levels = ReadonlyArray<{ width: number; height: number; data: Uint8ClampedArray }>

/*
 * Written sparingly, for the disk's sake (an SSD wears with what is written to it):
 * - a card's small picture (the same at every zoom, a few KB) is written once;
 * - a picture made for the zoom on screen only once the board has stayed at that zoom a while: zooming through sizes
 *   on the way somewhere else writes nothing (each stop would otherwise write a screenful of pictures);
 * - and at most WRITE_PER_DAY bytes a day: past it, the cache is only read until the next day.
 * Nothing already kept is written again (a picture is written only when it was not found).
 */
const SETTLE_MS = 3000
const WRITE_PER_DAY = 64 * 1024 * 1024
const waiting = new Map<string, Levels>()
let settleTimer = 0
let zoomNow = 0

/** The board's zoom, every frame it draws: a change drops the pictures made for the zoom it left. */
export function noteZoom(k: number): void {
  if (k === zoomNow) return
  zoomNow = k
  waiting.clear()
  window.clearTimeout(settleTimer)
  settleTimer = 0
}

/** Keep `levels` for `key`: at once for a card's small picture, else once the zoom has settled (see above). */
export function putCell(key: string, levels: Levels, settle: boolean): void {
  if (!settle) return write(key, levels)
  waiting.set(key, levels)
  if (settleTimer) return
  settleTimer = window.setTimeout(() => {
    settleTimer = 0
    const all = [...waiting]
    waiting.clear()
    for (const [k, l] of all) write(k, l)
  }, SETTLE_MS)
}

const DAY_KEY = 'panes:cellWrites'
/** Whether `bytes` more may be written today, counting them if so. */
function spend(bytes: number): boolean {
  const day = new Date().toISOString().slice(0, 10)
  let used = 0
  try {
    const kept = JSON.parse(localStorage.getItem(DAY_KEY) ?? 'null') as {
      day: string
      bytes: number
    } | null
    if (kept?.day === day) used = kept.bytes
  } catch {
    // unreadable: counted from nothing
  }
  if (used + bytes > WRITE_PER_DAY) return false
  try {
    localStorage.setItem(DAY_KEY, JSON.stringify({ day, bytes: used + bytes }))
  } catch {
    return false // storage off: no count kept, so nothing written either
  }
  return true
}

function write(key: string, levels: Levels): void {
  let bytes = 0
  for (const l of levels) bytes += l.data.byteLength
  if (bytes > CELL_MAX_BYTES || !spend(bytes)) return
  void db().then((d) => {
    if (!d) return
    try {
      const data = new Uint8Array(bytes)
      let off = 0
      for (const l of levels) {
        data.set(new Uint8Array(l.data.buffer, l.data.byteOffset, l.data.byteLength), off)
        off += l.data.byteLength
      }
      const tx = d.transaction(['cells', 'meta'], 'readwrite')
      tx.objectStore('cells').put({
        k: key,
        sizes: levels.map((l) => [l.width, l.height]),
        data: data.buffer
      } satisfies Row)
      tx.objectStore('meta').put({ k: key, at: Date.now(), bytes } satisfies Meta)
    } catch {
      // full disk, or the database went away: nothing kept
    }
  })
}

let pruneTimer = 0
function schedulePrune(): void {
  if (pruneTimer) return
  pruneTimer = window.setTimeout(() => void prune(), PRUNE_AFTER_MS)
}

/** Over the budget: the least recently used go first, until it fits again. */
async function prune(): Promise<void> {
  pruneTimer = 0
  const d = await db()
  if (!d) return
  const metas = ((await done(d.transaction('meta').objectStore('meta').index('at').getAll())) ??
    []) as Meta[]
  let total = 0
  for (const m of metas) total += m.bytes
  if (total <= BUDGET) return
  const tx = d.transaction(['cells', 'meta'], 'readwrite')
  // oldest first (the index's order), down to nine tenths of the budget so it is not done again at once
  for (const m of metas) {
    if (total <= BUDGET * 0.9) break
    tx.objectStore('cells').delete(m.k)
    tx.objectStore('meta').delete(m.k)
    total -= m.bytes
  }
}

/** A short, stable name for a picture's bytes (the cache's key is made from it). */
export async function bytesKey(bytes: ArrayBuffer): Promise<string> {
  const h = new Uint8Array(await crypto.subtle.digest('SHA-256', bytes))
  let s = ''
  for (let i = 0; i < 12; i++) s += h[i].toString(16).padStart(2, '0')
  return s
}
