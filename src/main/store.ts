import { app } from 'electron'
import {
  closeSync,
  copyFileSync,
  existsSync,
  fdatasyncSync,
  openSync,
  readFileSync,
  renameSync,
  writeSync
} from 'fs'
import { open, rename } from 'fs/promises'
import { join } from 'path'

const stores = new Set<JsonStore<unknown>>()

/**
 * Where a store's value came from when it loaded.
 * - `file`: the file itself.
 * - `backup`: the file was unreadable (a crash or power loss mid-write) and a good older copy was used.
 * - `new`: there was nothing on disk yet.
 * - `broken`: files were there but none could be read; the value is the fallback.
 */
export type StoreSource = 'file' | 'backup' | 'new' | 'broken'

/** Parsed contents, or null for a missing, empty, zero-filled, cut-off or wrongly shaped file. */
function readJson(file: string, wantArray: boolean): unknown {
  let text: string
  try {
    text = readFileSync(file, 'utf8')
  } catch {
    return null
  }
  try {
    const raw: unknown = JSON.parse(text)
    if (wantArray) return Array.isArray(raw) ? raw : null
    return raw !== null && typeof raw === 'object' && !Array.isArray(raw) ? raw : null
  } catch {
    return null
  }
}

/**
 * Small JSON-file persistence with debounced atomic writes. Object fallbacks are merged over what's on disk.
 *
 * Durable against a crash or power loss: each write goes to a temporary file that is forced to disk before it
 * replaces the old one, and the copy it replaces is kept as `<name>.json.bak`. Without the forced write, Windows can
 * keep a rename and lose the data behind it, leaving an empty file after a hard reset; that file then loaded as an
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
    // newest first: the file, then a finished temporary copy a crash left before its rename, then the backup
    const candidates = [this.file, this.file + '.tmp', this.file + '.sync.tmp', this.file + '.bak']
    let raw: unknown = null
    let from = -1
    for (let i = 0; i < candidates.length && raw === null; i++) {
      raw = readJson(candidates[i], wantArray)
      if (raw !== null) from = i
    }
    const mainThere = existsSync(this.file)
    const anyThere = mainThere || candidates.some((f) => existsSync(f))
    if (from > 0 && mainThere) this.setAside()
    if (raw === null) {
      this.value = fallback
      this.source = anyThere ? 'broken' : 'new'
      if (mainThere) this.setAside()
    } else {
      this.value = wantArray ? (raw as T) : { ...fallback, ...(raw as object) }
      this.source = from === 0 ? 'file' : 'backup'
    }
    if (this.source === 'backup')
      console.error(`[store] ${name}: the file could not be read, loaded an older copy`)
    else if (this.source === 'broken')
      console.error(`[store] ${name}: no copy could be read, starting from the default`)
    stores.add(this as JsonStore<unknown>)
  }

  /** Keep an unreadable file under another name, so no save can write over what may still be recovered from it. */
  private setAside(): void {
    try {
      renameSync(this.file, `${this.file.slice(0, -'.json'.length)}.corrupt-${Date.now()}.json`)
    } catch (err) {
      console.error('[store] could not set aside', this.file, err)
    }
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

  save(): void {
    if (this.timer) return
    this.timer = setTimeout(() => void this.write(), 500)
  }

  /** The current file becomes the backup, the written copy the file. A missing current file is no error. */
  private swapIn(tmp: string): void {
    try {
      renameSync(this.file, this.file + '.bak')
    } catch {
      // first write: nothing to keep
    }
    renameSync(tmp, this.file)
  }

  /**
   * The debounced write: off the main thread's way (a big file such as the history would hold up input and IPC for
   * the length of a synchronous write). One at a time; a save while one is running writes again after it.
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
    const tmp = this.file + '.tmp'
    const text = JSON.stringify(this.value)
    this.writing = (async () => {
      const fh = await open(tmp, 'w')
      try {
        await fh.writeFile(text)
        await fh.datasync() // on disk before the rename, or a power loss can leave the renamed file empty
      } finally {
        await fh.close()
      }
      // a synchronous flush since (quitting) wrote newer contents: this older copy must not land over them
      if (this.flushedAt > started) return
      try {
        await rename(this.file, this.file + '.bak')
      } catch {
        // first write: nothing to keep
      }
      if (this.flushedAt > started) return // a flush landed between the two renames
      await rename(tmp, this.file)
    })()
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
      const tmp = this.file + '.sync.tmp' // never the file an unfinished async write is using
      const fd = openSync(tmp, 'w')
      try {
        writeSync(fd, JSON.stringify(this.value))
        fdatasyncSync(fd)
      } finally {
        closeSync(fd)
      }
      this.swapIn(tmp)
    } catch (err) {
      console.error('[store] write failed:', this.file, err)
    }
  }
}

export function flushAllStores(): void {
  for (const s of stores) s.flush()
}
