/**
 * Pure parts of how main keeps tabs' pictures (main/tabPics.ts) and the canvas's cache of them on disk
 * (main/ai/canvas.ts): reading a JPEG's size without decoding it, the small-copy widths panes-thumb:// serves, and the
 * cache folder's index, so a board closing writes only the pictures that changed instead of walking every tab and file.
 */

/** Small copies are made this wide at least and at most; asked widths are rounded up to a step of this many pixels. */
/**
 * Widths pages' pictures are taken at. With sharper card pictures on (the default), every picture (a board card's, a
 * tab's stand-in) is taken at one size, wide enough for a card zoomed in on a high-density screen; off, the board's
 * own captures are small (about 30 KB each) and tabs' a little larger, as before.
 */
export const SHARP_PIC_W = 1280
export const cardPicWidth = (sharp: boolean): number => (sharp ? SHARP_PIC_W : 480)
export const tabPicWidth = (sharp: boolean): number => (sharp ? SHARP_PIC_W : 800)

export const SMALL_MIN = 16
export const SMALL_MAX = 4096
export const SMALL_STEP = 16

/**
 * The width a panes-thumb:// address asks for (`?w=320`), rounded up to SMALL_STEP so a card resized a pixel at a
 * time does not make a copy per pixel; null when it asks for none (or for nonsense): the picture as it is.
 */
export function smallWidth(url: string): number | null {
  const q = url.indexOf('?')
  if (q < 0) return null
  const raw = new URLSearchParams(url.slice(q + 1).split('#')[0]).get('w')
  if (raw === null || !/^\d{1,5}$/.test(raw.trim())) return null
  const w = Number(raw)
  if (w <= 0) return null
  const stepped = Math.ceil(w / SMALL_STEP) * SMALL_STEP
  return Math.max(SMALL_MIN, Math.min(SMALL_MAX, stepped))
}

/**
 * The tab and width a panes-thumb:// address asks for: `panes-thumb://t/<id>/<version>`, `?w=<px>` for a small
 * copy. Null when it names no tab.
 */
export function thumbAddress(url: string): { id: number; width: number | null } | null {
  const m = /^panes-thumb:\/\/t\/(\d+)\//.exec(url)
  return m ? { id: Number(m[1]), width: smallWidth(url) } : null
}

/**
 * A JPEG's size from its frame header, without decoding it (a decode is milliseconds of main for each picture; this
 * is a walk over a few segment headers). Null when the bytes are not a JPEG this can read.
 */
export function jpegSize(b: Uint8Array): { width: number; height: number } | null {
  if (b.length < 4 || b[0] !== 0xff || b[1] !== 0xd8) return null
  let i = 2
  while (i + 3 < b.length) {
    if (b[i] !== 0xff) return null
    const marker = b[i + 1]
    // fill bytes before a marker
    if (marker === 0xff) {
      i++
      continue
    }
    // markers with no length: restart markers, TEM, and a stray SOI
    if ((marker >= 0xd0 && marker <= 0xd7) || marker === 0x01 || marker === 0xd8) {
      i += 2
      continue
    }
    // end of image or start of scan before any frame header: none to be found
    if (marker === 0xd9 || marker === 0xda) return null
    const len = (b[i + 2] << 8) | b[i + 3]
    if (len < 2) return null
    // the frame headers (SOF0 to SOF15, except DHT C4, JPG C8 and DAC CC)
    if (marker >= 0xc0 && marker <= 0xcf && marker !== 0xc4 && marker !== 0xc8 && marker !== 0xcc) {
      if (i + 8 >= b.length) return null
      const height = (b[i + 5] << 8) | b[i + 6]
      const width = (b[i + 7] << 8) | b[i + 8]
      return width > 0 && height > 0 ? { width, height } : null
    }
    i += 2 + len
  }
  return null
}

/** A file of the canvas's picture cache: when it was written (ms) and how big it is. */
export interface CachedPic {
  at: number
  size: number
}

/**
 * What the canvas's picture cache folder holds, kept in memory once it has been read: which pictures need writing is
 * a lookup, and pruning sorts this list instead of listing and stat-ing the folder after every board.
 */
export class PicFolder {
  private files = new Map<string, CachedPic>()
  private bytes = 0

  get count(): number {
    return this.files.size
  }

  get size(): number {
    return this.bytes
  }

  /** Whether a picture taken at `takenAt` (ms; 0 for none taken this run) must be written to `name`. */
  wants(name: string, takenAt: number): boolean {
    if (takenAt === 0) return false
    const f = this.files.get(name)
    return !f || f.at < takenAt
  }

  /** A file found in the folder or just written. */
  put(name: string, at: number, size: number): void {
    this.remove(name)
    this.files.set(name, { at, size })
    this.bytes += size
  }

  remove(name: string): void {
    const f = this.files.get(name)
    if (!f) return
    this.files.delete(name)
    this.bytes -= f.size
  }

  /**
   * The files to delete, oldest first, until at most `maxFiles` are left and they hold at most `maxBytes` together.
   * They are taken out of the index here.
   */
  prune(maxFiles: number, maxBytes: number): string[] {
    if (this.files.size <= maxFiles && this.bytes <= maxBytes) return []
    const oldest = [...this.files].sort((a, b) => a[1].at - b[1].at)
    const out: string[] = []
    for (const [name] of oldest) {
      if (this.files.size <= maxFiles && this.bytes <= maxBytes) break
      this.remove(name)
      out.push(name)
    }
    return out
  }
}
