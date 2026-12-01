import { nativeImage } from 'electron'
import { readdirSync, readFileSync, renameSync } from 'fs'
import { mkdir, readFile, rm, unlink, writeFile } from 'fs/promises'
import { basename, dirname, join } from 'path'
import { Lru } from '@shared/lru'
import { jpegSize } from '@shared/tabPictures'
import { encodeJpeg } from './jpegEncoder'

/**
 * Bytes of pictures kept in memory: about 200 pictures of a page (a canvas card's is about 30 KB, a full-size one a
 * few hundred). The rest wait on disk, so 5000 tabs do not hold 300 MB of pictures nobody is looking at.
 */
const MEMORY_BUDGET = 16 * 1024 * 1024
/** JPEG quality of the small copies served for `?w=` (the cards' pictures are taken at 70 to 80). */
const SMALL_QUALITY = 80

/** A tab's current picture. A new picture is a new Pic, so work that finishes late can tell it is stale. */
interface Pic {
  /** May go to disk: false for a private or Tor tab's picture, which is only ever in memory. */
  mayDisk: boolean
  /** Its copy on disk, once written. */
  file: string | null
  /** Widths of the small copies made of it (in `hot` while they last). */
  small: Set<number>
}

/**
 * The tabs' pictures (JPEG bytes), by tab id. The most recently used are kept in memory (a budget of bytes); the
 * others are written to a folder of this run's as they fall out of it and read back, without blocking main, when
 * asked for. A private or Tor tab's picture never goes to disk: it stays in memory. Small copies for `?w=` are made
 * one at a time on request and kept in memory with the rest (they are cheap to make again from the picture).
 */
export class TabPics {
  private pics = new Map<number, Pic>()
  /** Bytes of normal tabs' pictures and of small copies, by key (see keyOf), the least recently used going first. */
  private hot = new Lru<string, Buffer>(MEMORY_BUDGET, (k, v) => this.evicted(k, v))
  /** Pictures that stay in memory: private and Tor ones, and ones the disk would not take. */
  private held = new Map<number, Buffer>()
  /** Pictures out of `hot` on their way to disk: still served from memory until written. */
  private saving = new Map<number, Buffer>()
  /** Small copies being made, so the same one asked for twice is made once. */
  private making = new Map<string, Promise<Buffer | null>>()
  /** Small copies wait for each other: each is a decode, resize and encode on main, so one at a time. */
  private resizing: Promise<unknown> = Promise.resolve()
  private made: Promise<boolean> | null = null
  private seq = 0

  constructor(private dir: string) {
    // the last run's pictures name tabs that are gone: moved aside at once (a rename), removed in the background
    // (thousands of files would hold up the start)
    const parent = dirname(dir)
    const stale = `${basename(dir)}-old-`
    try {
      renameSync(dir, `${dir}-old-${Date.now().toString(36)}`)
    } catch {
      // none left from the last run
    }
    try {
      for (const name of readdirSync(parent))
        if (name.startsWith(stale)) void rm(join(parent, name), { recursive: true, force: true })
    } catch {
      // no data folder yet
    }
  }

  set(id: number, jpeg: Buffer, mayDisk: boolean): void {
    this.drop(id)
    this.pics.set(id, { mayDisk, file: null, small: new Set() })
    if (mayDisk) this.hot.set(keyOf(id), jpeg, jpeg.length)
    else this.held.set(id, jpeg)
  }

  has(id: number): boolean {
    return this.pics.has(id)
  }

  /**
   * The picture, at once: from memory, or read from disk while main waits (a few hundred microseconds for a card's
   * picture). For callers that cannot wait; the window's pictures go through `read`.
   */
  get(id: number): Buffer | null {
    const pic = this.pics.get(id)
    if (!pic) return null
    const m = this.inMemory(id, false)
    if (m) return m
    if (!pic.file) return null
    try {
      return readFileSync(pic.file)
    } catch {
      this.lost(id, pic)
      return null
    }
  }

  /**
   * The picture without blocking main, `width` px wide at most when asked (a small copy, made once and kept while it
   * is used); null when the tab has none. `use`: it is being shown, so it is kept in memory over the least used.
   */
  async read(id: number, width: number | null = null, use = true): Promise<Buffer | null> {
    const pic = this.pics.get(id)
    if (!pic) return null
    if (width === null) return this.full(id, pic, use)
    const key = keyOf(id, width)
    const have = this.hot.get(key)
    if (have) return have
    const running = this.making.get(key)
    if (running) return running
    const p = this.small(id, pic, width).finally(() => this.making.delete(key))
    this.making.set(key, p)
    return p
  }

  delete(id: number): void {
    this.drop(id)
  }

  private inMemory(id: number, use: boolean): Buffer | undefined {
    const key = keyOf(id)
    return (
      this.held.get(id) ?? (use ? this.hot.get(key) : this.hot.peek(key)) ?? this.saving.get(id)
    )
  }

  private async full(id: number, pic: Pic, use: boolean): Promise<Buffer | null> {
    const m = this.inMemory(id, use)
    if (m) return m
    if (!pic.file) return null
    try {
      const bytes = await readFile(pic.file)
      // still this picture: back in memory while it is being shown (out again, with nothing to write, when unused)
      if (use && this.pics.get(id) === pic) this.hot.set(keyOf(id), bytes, bytes.length)
      return bytes
    } catch {
      // replaced while it was read (its file went with the old picture): the new one instead
      const now = this.pics.get(id)
      if (now && now !== pic) return this.full(id, now, use)
      if (now === pic) this.lost(id, pic)
      return null
    }
  }

  private async small(id: number, pic: Pic, width: number): Promise<Buffer | null> {
    const bytes = await this.full(id, pic, false)
    if (!bytes) return null
    // no wider than asked already: served as it is (no copy, no decode)
    const size = jpegSize(bytes)
    if (size && size.width <= width) return bytes
    const turn = this.resizing.then(() => new Promise((res) => setImmediate(res)))
    const out = turn.then(async (): Promise<Buffer> => {
      // replaced or closed while waiting its turn: not worth a resize
      if (this.pics.get(id) !== pic) return bytes
      const img = nativeImage.createFromBuffer(bytes)
      if (img.isEmpty() || img.getSize().width <= width) return bytes
      // resized and encoded off main (main/jpegEncoder.ts); only the decode above is main's
      const jpeg = await encodeJpeg(img, { quality: SMALL_QUALITY, width })
      if (this.pics.get(id) !== pic) return jpeg
      pic.small.add(width)
      this.hot.set(keyOf(id, width), jpeg, jpeg.length)
      return jpeg
    })
    this.resizing = out.catch(() => undefined)
    try {
      return await out
    } catch {
      return bytes // a picture nativeImage cannot read: the original, as before
    }
  }

  /** Out of memory: a small copy is just dropped; a picture not on disk yet is written there. */
  private evicted(key: string, bytes: Buffer): void {
    if (key.includes('@')) return
    const id = Number(key)
    const pic = this.pics.get(id)
    if (!pic || pic.file || !pic.mayDisk || this.saving.has(id)) return
    this.saving.set(id, bytes)
    void this.save(id, pic, bytes)
  }

  private async save(id: number, pic: Pic, bytes: Buffer): Promise<void> {
    // a new name for each picture: one being read for the window is never half overwritten
    const file = join(this.dir, `${id}-${(++this.seq).toString(36)}.jpg`)
    let ok = await this.folder()
    if (ok) {
      try {
        await writeFile(file, bytes)
      } catch {
        ok = false
        void unlink(file).catch(() => undefined) // a part written before the disk filled up
      }
    }
    if (this.saving.get(id) === bytes) this.saving.delete(id)
    if (this.pics.get(id) !== pic) {
      // replaced or closed while it was written
      if (ok) void unlink(file).catch(() => undefined)
      return
    }
    if (ok) pic.file = file
    else this.held.set(id, bytes) // a full or read-only disk: kept in memory as before
  }

  private folder(): Promise<boolean> {
    this.made ??= mkdir(this.dir, { recursive: true }).then(
      () => true,
      () => {
        this.made = null // tried again with the next picture
        return false
      }
    )
    return this.made
  }

  /** Its file could not be read: the tab has no picture (as before), so it is taken again. */
  private lost(id: number, pic: Pic): void {
    if (this.pics.get(id) === pic) this.drop(id)
  }

  private drop(id: number): void {
    const pic = this.pics.get(id)
    if (!pic) return
    // out of the map first: evicted() then knows these bytes are not to be written
    this.pics.delete(id)
    this.hot.delete(keyOf(id))
    for (const w of pic.small) this.hot.delete(keyOf(id, w))
    this.held.delete(id)
    this.saving.delete(id)
    if (pic.file) void unlink(pic.file).catch(() => undefined) // already gone
  }
}

/** A picture's key in `hot`: the tab's id, and `@width` for a small copy. */
const keyOf = (id: number, width?: number): string =>
  width === undefined ? String(id) : `${id}@${width}`
