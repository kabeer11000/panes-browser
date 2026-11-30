import {
  closeSync,
  fdatasync,
  fdatasyncSync,
  openSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeSync
} from 'fs'
import { join } from 'path'
import {
  applyOp,
  asSnapshot,
  encodeSnapshot,
  parseLog,
  segmentName,
  segmentsIn,
  type HistorySnapshot,
  type HistoryState
} from '@shared/historyOps'
import { loadJson, readJson, writeDurableSync, type StoreSource } from './durableFile'

/**
 * The history's files in the data folder, without Electron (the compaction worker uses this too). See
 * shared/historyOps.ts for the format.
 *
 * - `<base>.snapshot.json` (+ `.bak`, `.tmp`): the history folded up to segment `upTo`, written durably.
 * - `<base>.<n>.jsonl`: segment n of the log, one op per line, appended to by main.
 * - `<base>.json`: the history from before the log. Read when there is no snapshot yet and never changed, so an
 *   older Panes (an app layer that fails to load starts the installed copy) still finds its history.
 */

const snapshotFile = (dir: string, base: string): string => join(dir, `${base}.snapshot.json`)

export interface LoadedHistory {
  state: HistoryState
  /** The segment the base copy covered (0 for the old history.json or nothing at all). */
  upTo: number
  /** The highest segment number on disk or covered, so a new segment is numbered after it. */
  last: number
  /** Segments replayed over the base copy. */
  replayed: number
  /** Log lines that could not be read (a line cut off by a crash). */
  bad: number
  /** Where the base copy came from: the snapshot, or the history.json from before the log. */
  from: 'snapshot' | 'legacy' | 'none'
  /** How the snapshot itself loaded (`new` before the first compaction, `broken` if no copy was readable). */
  source: StoreSource
}

/**
 * The history as it was last written: the newest readable snapshot (or the old history.json), then every segment
 * after it, up to segment `through` when given. With `aside`, unreadable files are set aside (main at startup);
 * the worker leaves files where they are.
 */
export function loadHistory(
  dir: string,
  base: string,
  opts: { through?: number; aside?: boolean } = {}
): LoadedHistory {
  const aside = opts.aside ?? true
  const snap = loadJson(snapshotFile(dir, base), { accept: asSnapshot, aside })
  let found: HistorySnapshot | null = snap.value
  let from: LoadedHistory['from'] = 'snapshot'
  if (found === null) {
    // no snapshot yet (the first start since the log), or none readable: the history from before the log
    const legacy = loadJson(join(dir, `${base}.json`), { accept: asSnapshot, aside }).value
    found = legacy && { ...legacy, upTo: 0 } // it covers no segment, whatever it says
    from = legacy ? 'legacy' : 'none'
  }
  const base0: HistorySnapshot = found ?? { upTo: 0, nextId: 1, entries: [] }
  const state: HistoryState = { nextId: base0.nextId, entries: base0.entries }
  let files: string[] = []
  try {
    files = readdirSync(dir)
  } catch {
    // no folder yet
  }
  const all = segmentsIn(base, files)
  const through = opts.through ?? Infinity
  let replayed = 0
  let bad = 0
  for (const n of all) {
    if (n <= base0.upTo || n > through) continue
    let text: string
    try {
      text = readFileSync(join(dir, segmentName(base, n)), 'utf8')
    } catch {
      continue // deleted under us (a compaction finishing): it is in the snapshot then
    }
    const log = parseLog(text)
    for (const op of log.ops) applyOp(state, op)
    bad += log.bad
    replayed++
  }
  const last = Math.max(base0.upTo, all.length > 0 ? all[all.length - 1] : 0)
  return { state, upTo: base0.upTo, last, replayed, bad, from, source: snap.source }
}

/**
 * Fold segments up to `upTo` into a new snapshot (in the compaction worker; main has moved on to a later segment).
 * Then delete the segments the backup snapshot also covers: the newest snapshot or, if it is ever unreadable, its
 * backup plus the segments after it, always make up the whole history. Returns how many visits the snapshot holds.
 */
export function compactHistory(dir: string, base: string, upTo: number): number {
  const loaded = loadHistory(dir, base, { through: upTo, aside: false })
  if (loaded.upTo >= upTo) return loaded.state.entries.length // already folded that far
  const file = snapshotFile(dir, base)
  writeDurableSync(file, encodeSnapshot({ upTo, ...loaded.state }), '.tmp')
  const bak = asSnapshot(readJson(file + '.bak', false))
  // no backup yet (the first compaction): the fallback is the old history.json, which covers no segment
  const covered = bak ? bak.upTo : 0
  for (const n of segmentsIn(base, readdirSync(dir))) {
    if (n > covered) break
    rmSync(join(dir, segmentName(base, n)), { force: true })
  }
  return loaded.state.entries.length
}

/**
 * Appends ops to the current segment. A write is a plain synchronous append of one short line (microseconds, and
 * on disk even if Panes crashes right after); forcing it onto the disk itself (against a power loss) runs on the
 * thread pool a moment later, so the main thread never waits for the disk.
 */
export class SegmentWriter {
  private fd: number | null = null
  /** Bytes appended to the current segment. */
  bytes = 0
  private syncTimer: NodeJS.Timeout | null = null
  /** Forced writes, one after another, so a segment is closed only after its last one. */
  private syncs: Promise<void> = Promise.resolve()
  /** Segments rotated away and not closed yet: a quit forces them to disk too. */
  private closing = new Set<number>()

  constructor(
    private dir: string,
    private base: string,
    /** The current segment's number. */
    public n: number,
    private syncDelayMs = 1000
  ) {}

  append(text: string): void {
    // opened on the first write, so a run without visits leaves no empty segment
    if (this.fd === null) this.fd = openSync(join(this.dir, segmentName(this.base, this.n)), 'a')
    writeSync(this.fd, text)
    this.bytes += Buffer.byteLength(text)
    if (!this.syncTimer) {
      this.syncTimer = setTimeout(() => {
        this.syncTimer = null
        if (this.fd !== null) void this.datasync(this.fd)
      }, this.syncDelayMs)
      this.syncTimer.unref?.()
    }
  }

  private datasync(fd: number): Promise<void> {
    this.syncs = this.syncs.then(
      () => new Promise<void>((resolve) => fdatasync(fd, () => resolve()))
    )
    return this.syncs
  }

  /**
   * Start a new segment. Resolves with the old one's number once it is on disk and closed, ready to be folded.
   */
  rotate(): Promise<number> {
    const fd = this.fd
    const done = this.n
    this.fd = null
    this.n++
    this.bytes = 0
    if (fd === null) return Promise.resolve(done)
    this.closing.add(fd)
    return this.datasync(fd).then(() => {
      this.closing.delete(fd)
      closeSync(fd)
      return done
    })
  }

  /** Force everything written so far onto the disk, now (Panes is quitting). */
  flush(): void {
    if (this.syncTimer) clearTimeout(this.syncTimer)
    this.syncTimer = null
    for (const fd of [...this.closing, ...(this.fd === null ? [] : [this.fd])]) {
      try {
        fdatasyncSync(fd)
      } catch (err) {
        console.error('[history] could not force the log to disk', err)
      }
    }
  }
}
