import { app } from 'electron'
import { copyFileSync, existsSync } from 'fs'
import { join } from 'path'
import { loadJson, writeDurable, writeDurableSync, type StoreSource } from './durableFile'

export type { StoreSource } from './durableFile'

/** Something with data that must be on disk before Panes quits. */
export interface Flushable {
  flush(): void
}

const flushables = new Set<Flushable>()

/** Have `item.flush()` run on quit, with the stores (see flushAllStores). Returns the undo. */
export function flushOnQuit(item: Flushable): () => void {
  flushables.add(item)
  return () => flushables.delete(item)
}

/**
 * Small JSON-file persistence with debounced atomic writes. Object fallbacks are merged over what's on disk.
 *
 * Durable against a crash or power loss (see durableFile.ts): an empty file after a hard reset once loaded as an
 * empty store and the next save wrote the emptiness over everything (a space's tabs were lost that way).
 */
export class JsonStore<T> {
  value: T
  readonly source: StoreSource
  private file: string
  private timer: NodeJS.Timeout | null = null

  constructor(name: string, fallback: T) {
    this.file = join(app.getPath('userData'), `${name}.json`)
    const wantArray = Array.isArray(fallback)
    const { value: raw, source } = loadJson<unknown>(this.file, { wantArray })
    this.source = source
    if (raw === null) this.value = fallback
    else this.value = wantArray ? (raw as T) : { ...fallback, ...(raw as object) }
    if (source === 'backup')
      console.error(`[store] ${name}: the file could not be read, loaded an older copy`)
    else if (source === 'broken')
      console.error(`[store] ${name}: no copy could be read, starting from the default`)
    flushables.add(this)
  }

  /** Copy the file as it is on disk to `<name>.<label>.json` (kept before a change that may throw data away). */
  keepCopy(label: string): void {
    if (!existsSync(this.file)) return
    try {
      copyFileSync(this.file, `${this.file.slice(0, -'.json'.length)}.${label}.json`)
    } catch (err) {
      console.error('[store] could not copy', this.file, err)
    }
  }

  /**
   * The value as JSON already, in parts (save's `text`), to write in place of stringifying it; null: stringify it.
   * Cleared by a save without one.
   */
  private text: readonly string[] | null = null

  /**
   * Write soon. `text`: the value already as JSON, in parts written one after the other (see writeDurable), for a
   * big value whose owner keeps most of its text from one save to the next (the session, main/tabs/lifecycle.ts).
   */
  save(text?: readonly string[]): void {
    this.text = text ?? null
    if (this.timer) return
    this.timer = setTimeout(() => void this.write(), 500)
  }

  /**
   * The debounced write: off the main thread's way (a big file would hold up input and IPC for the length of a
   * synchronous write). One at a time; a save while one is running writes again after it.
   */
  private writing: Promise<void> | null = null
  private seq = 0
  private flushedAt = 0
  private async write(): Promise<void> {
    this.timer = null
    if (this.writing) {
      await this.writing
      // (TypeScript cannot see the write's own `finally` clearing it while this waited)
      if (this.timer || (this.writing as Promise<void> | null)) return // a later save, or another waiter, has it
    }
    const started = ++this.seq
    const text = this.text ?? JSON.stringify(this.value)
    // a synchronous flush since (quitting) wrote newer contents: this older copy must not land over them
    this.writing = writeDurable(this.file, text, () => this.flushedAt <= started)
      .catch((err) => console.error('[store] write failed:', this.file, err))
      .finally(() => (this.writing = null))
    await this.writing
  }

  /** Write now, synchronously (Panes is quitting). */
  flush(): void {
    if (this.timer) clearTimeout(this.timer)
    this.timer = null
    this.flushedAt = ++this.seq
    try {
      // never the temporary file an unfinished async write is using
      writeDurableSync(this.file, this.text ?? JSON.stringify(this.value), '.sync.tmp')
    } catch (err) {
      console.error('[store] write failed:', this.file, err)
    }
  }
}

export function flushAllStores(): void {
  for (const s of flushables) s.flush()
}
