import { copyFileSync, existsSync, mkdirSync, writeFileSync } from 'fs'
import { join } from 'path'
import { performance } from 'perf_hooks'
import { jsonInParts } from '@shared/jsonParts'
import { timeSlicer } from '@shared/slice'
import { loadJson, writeDurable, writeDurableSync } from '../durableFile'
import { flushOnQuit } from '../store'
import { boardKeys, KEY, MIGRATED, readLegacyBoards } from './boardFolder'

/**
 * The canvas boards on disk, a file per space (`<dir>/<spaceId>.json`), written as they change.
 *
 * They were one file holding every space's board, stringified whole on main half a second after any board changed: a
 * few big boards made every card dragged cost the window milliseconds of main for the boards it was not even showing.
 * Now only a board that changed is written, and its text is made a card at a time with pauses between (see
 * shared/jsonParts.ts): taking the board to a worker thread would cost main a structured copy as big as the
 * stringify it saves.
 *
 * Writes are as durable as the stores' (main/durableFile.ts: a temporary file forced to disk, then renamed over the
 * old one, which is kept as `.bak`), and whatever has not been written yet is written synchronously as Panes quits
 * (flushOnQuit). The single file of earlier versions is read once and its boards written out a file each; it is left
 * where it was.
 *
 * The boards are now kept in SQLite (boardDb.ts), which imports these files: they are kept only when SQLite cannot be
 * used at all.
 */

/** Writes wait this long after a change, so a burst of changes is written once. */
const DEBOUNCE_MS = 500
/** Main stringifies a board this long at most before letting input and painting in. */
const SLICE_MS = 4

export class BoardFiles<T extends object> {
  private values = new Map<string, T>()
  /** Changed since last written. */
  private dirty = new Set<string>()
  /** Being written by the async writer now (a quit must write them again: that write may not finish). */
  private writing = new Set<string>()
  /** When each board was last written synchronously (by `seq`): an older async copy must not land over it. */
  private flushedAt = new Map<string, number>()
  private seq = 0
  private timer: NodeJS.Timeout | null = null
  private running = false

  /**
   * `accept`: the value when a parsed file holds a board, else null (then an older copy is tried, see loadJson).
   * `legacy`: the single file of earlier versions, `{ spaces: { [spaceId]: board } }`.
   */
  constructor(
    private readonly dir: string,
    private readonly accept: (raw: unknown) => T | null,
    legacy?: string
  ) {
    mkdirSync(dir, { recursive: true })
    for (const key of boardKeys(dir)) {
      const { value, source } = loadJson<T>(this.file(key), { accept })
      if (value) this.values.set(key, value)
      if (source === 'backup')
        console.error(`[boards] ${key}: the file could not be read, loaded an older copy`)
      else if (source === 'broken') console.error(`[boards] ${key}: no copy could be read`)
    }
    if (legacy && !existsSync(join(dir, MIGRATED))) this.migrate(legacy)
    flushOnQuit(this)
  }

  /**
   * The old single file's boards, each into a file of its own unless that space has one already. Synchronous, once:
   * the boards must be there before the first is asked for. The old file stays, untouched.
   */
  private migrate(legacy: string): void {
    let ok = true
    for (const [key, raw] of Object.entries(readLegacyBoards(legacy) ?? {})) {
      const board = this.accept(raw)
      if (!board || this.values.has(key)) continue
      this.values.set(key, board)
      if (!KEY.test(key)) continue // kept in memory as before; no file can be named after it
      try {
        writeDurableSync(this.file(key), JSON.stringify(board))
      } catch (err) {
        ok = false
        this.dirty.add(key) // written again later; the old file is read again next start too
        console.error('[boards] could not move a board out of the old file:', key, err)
      }
    }
    if (this.dirty.size > 0) this.schedule()
    if (ok) {
      try {
        writeFileSync(join(this.dir, MIGRATED), String(Date.now()))
      } catch (err) {
        console.error('[boards] could not note the move:', err)
      }
    }
  }

  private file(key: string): string {
    return join(this.dir, `${key}.json`)
  }

  get(key: string): T | undefined {
    return this.values.get(key)
  }

  /** A board changed: it is written soon (only it). The value must not be changed after this; give a new one. */
  set(key: string, value: T): void {
    this.values.set(key, value)
    if (!KEY.test(key)) return
    this.dirty.add(key)
    this.schedule()
  }

  /** Copy the board files as they are on disk into `<dir>/<label>/` (kept before a change that may lose boards). */
  keepCopy(label: string): void {
    try {
      const to = join(this.dir, label)
      mkdirSync(to, { recursive: true })
      for (const key of this.values.keys()) {
        const from = this.file(key)
        if (KEY.test(key) && existsSync(from)) copyFileSync(from, join(to, `${key}.json`))
      }
    } catch (err) {
      console.error('[boards] could not copy the boards:', err)
    }
  }

  private schedule(): void {
    if (this.timer) return
    this.timer = setTimeout(() => {
      this.timer = null
      void this.run()
    }, DEBOUNCE_MS)
  }

  /** Write the changed boards, one after the other. A change while this runs is written by the run after it. */
  private async run(): Promise<void> {
    if (this.running) return // the running one sees the new changes before it stops
    this.running = true
    const pause = timeSlicer(
      SLICE_MS,
      () => performance.now(),
      () => new Promise((res) => setImmediate(res))
    )
    try {
      while (this.dirty.size > 0) {
        const [key] = this.dirty
        this.dirty.delete(key)
        const value = this.values.get(key)
        if (!value) continue
        this.writing.add(key)
        const started = ++this.seq
        try {
          const parts = await jsonInParts(value as Record<string, unknown>, pause)
          await writeDurable(this.file(key), parts, () => (this.flushedAt.get(key) ?? 0) <= started)
        } catch (err) {
          console.error('[boards] write failed:', key, err)
        } finally {
          this.writing.delete(key)
        }
      }
    } finally {
      this.running = false
    }
  }

  /** Write every board not yet on disk now, synchronously (Panes is quitting). */
  flush(): void {
    if (this.timer) clearTimeout(this.timer)
    this.timer = null
    for (const key of new Set([...this.dirty, ...this.writing])) {
      const value = this.values.get(key)
      if (!value) continue
      this.flushedAt.set(key, ++this.seq)
      try {
        // never the temporary file an unfinished async write is using
        writeDurableSync(this.file(key), JSON.stringify(value), '.sync.tmp')
      } catch (err) {
        console.error('[boards] write failed:', key, err)
      }
    }
    this.dirty.clear()
  }
}
