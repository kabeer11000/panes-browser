import { app } from 'electron'
import { mergeByTime, type ImportedPage } from '@shared/importers'
import {
  applyOp,
  encodeOp,
  HISTORY_CAP,
  type HistoryOp,
  type HistoryState
} from '@shared/historyOps'
import type { Bookmark, HistoryEntry } from '@shared/types'
import { loadHistory, SegmentWriter } from './historyFiles'
import { flushOnQuit, JsonStore } from './store'

export const MAX_ENTRIES = HISTORY_CAP
const DUPLICATE_WINDOW_MS = 5000
const BASE = 'history'
/** A segment this big (about 5000 visits) is folded into the snapshot. */
const COMPACT_BYTES = 1 << 20
/** Folding what an earlier run left waits until startup is over. */
const COMPACT_AFTER_START_MS = 30_000

const isWeb = (url: string): boolean => /^https?:\/\//i.test(url)

/** Fold the log up to segment `upTo` into a new snapshot (in a worker thread, see historyCompactor.ts). */
export type Compactor = (dir: string, base: string, upTo: number) => Promise<number>

/**
 * The browsing history: held in memory for reads, kept on disk as a snapshot plus a log of changes (see
 * shared/historyOps.ts). Recording a visit appends one line; the main thread never serialises the whole history.
 */
export class HistoryStore {
  private dir = app.getPath('userData')
  private data: HistoryState
  private writer: SegmentWriter
  private compacting = false
  private removedListeners: Array<(urls: string[]) => void> = []

  constructor(private compact: Compactor) {
    const loaded = loadHistory(this.dir, BASE)
    this.data = loaded.state
    this.writer = new SegmentWriter(this.dir, BASE, loaded.last + 1)
    if (loaded.source === 'backup')
      console.error('[history] the snapshot could not be read, loaded an older copy')
    else if (loaded.source === 'broken')
      console.error(`[history] no snapshot could be read, loaded from ${loaded.from}`)
    if (loaded.bad > 0) console.error(`[history] skipped ${loaded.bad} unreadable log lines`)
    flushOnQuit(this.writer)
    // the old history.json, or segments an earlier run left: fold them in once startup is over
    if (loaded.from === 'legacy' || loaded.replayed > 0)
      setTimeout(() => void this.compactNow(), COMPACT_AFTER_START_MS).unref()
  }

  /** Change the history in memory and append the change to the log. */
  private apply(op: HistoryOp): void {
    applyOp(this.data, op)
    try {
      this.writer.append(encodeOp(op))
    } catch (err) {
      console.error('[history] could not write the log', err)
    }
    if (this.writer.bytes > COMPACT_BYTES) void this.compactNow()
  }

  /** Start a new segment and fold everything before it into the snapshot. One at a time. */
  async compactNow(): Promise<void> {
    if (this.compacting) return
    this.compacting = true
    try {
      const upTo = await this.writer.rotate()
      await this.compact(this.dir, BASE, upTo)
    } catch (err) {
      console.error('[history] compaction failed (the log is kept):', err)
    } finally {
      this.compacting = false
    }
  }

  /** Told which pages no longer have any visit left after a delete or a clear. */
  onRemoved(l: (urls: string[]) => void): void {
    this.removedListeners.push(l)
  }

  /** Pages that were among `before` and have no entry in the history now. */
  private goneFrom(before: HistoryEntry[]): void {
    if (this.removedListeners.length === 0) return
    const left = new Set(this.data.entries.map((e) => e.url))
    const gone = [...new Set(before.map((e) => e.url))].filter((u) => !left.has(u))
    if (gone.length > 0) for (const l of this.removedListeners) l(gone)
  }

  /** The icon last seen for a page, if any visit has one. */
  faviconFor(url: string): string | null {
    return this.data.entries.find((e) => e.url === url && e.favicon)?.favicon ?? null
  }

  add(url: string, title: string): void {
    if (!isWeb(url)) return
    const top = this.data.entries[0]
    const now = Date.now()
    if (top && top.url === url && now - top.time < DUPLICATE_WINDOW_MS) {
      this.apply({ op: 'time', id: top.id, time: now }) // reload or redirect echo, not a new visit
    } else {
      this.apply({ op: 'add', e: { id: this.data.nextId, url, title, favicon: null, time: now } })
    }
  }

  /** Titles and favicons arrive after navigation commits, so patch the most recent visit. */
  updateMeta(url: string, meta: { title?: string; favicon?: string | null }): void {
    const entry = this.data.entries.slice(0, 5).find((e) => e.url === url)
    if (!entry) return
    const title = meta.title && meta.title !== entry.title ? meta.title : undefined
    const favicon = meta.favicon && meta.favicon !== entry.favicon ? meta.favicon : undefined
    if (title === undefined && favicon === undefined) return // nothing new: no log line
    this.apply({ op: 'meta', id: entry.id, title, favicon })
  }

  /** Every visit, newest first (read only). */
  all(): readonly HistoryEntry[] {
    return this.data.entries
  }

  list(query: string, limit: number, offset: number): HistoryEntry[] {
    const q = query.trim().toLowerCase()
    const all = this.data.entries
    const hits = q
      ? all.filter((e) => e.title.toLowerCase().includes(q) || e.url.toLowerCase().includes(q))
      : all
    return hits.slice(offset, offset + limit)
  }

  remove(id: number): void {
    this.removeMany([id])
  }

  /** Every visit to one address (a suggestion removed from the command bar, as Shift+Delete in Chrome). */
  removeUrl(url: string): void {
    this.removeMany(this.data.entries.filter((e) => e.url === url).map((e) => e.id))
  }

  removeMany(ids: number[]): void {
    const drop = new Set(ids)
    const before = this.data.entries.filter((e) => drop.has(e.id))
    if (before.length === 0) return
    this.apply({ op: 'del', ids: before.map((e) => e.id) })
    this.goneFrom(before)
  }

  /** Pages from another browser, kept at their own times. Returns how many were added. */
  importMany(pages: ImportedPage[]): number {
    const first = this.data.nextId
    const { items, added } = mergeByTime(
      this.data.entries,
      pages,
      (p, id) => ({ id, url: p.url, title: p.title, favicon: null, time: p.time }),
      first,
      MAX_ENTRIES
    )
    const fresh = items.filter((e) => e.id >= first)
    if (fresh.length === 0) return 0
    this.apply({ op: 'merge', add: fresh })
    void this.compactNow() // an import is one long line: fold it in at once
    return added
  }

  /** Clear everything, or only visits newer than `sinceMs` milliseconds ago. */
  clear(sinceMs: number | null): void {
    const before = this.data.entries
    this.apply({ op: 'clear', from: sinceMs === null ? null : Date.now() - sinceMs })
    this.goneFrom(before)
  }
}

interface BookmarkData {
  nextId: number
  items: Bookmark[] // newest first
}

export class BookmarkStore {
  private store = new JsonStore<BookmarkData>('bookmarks', { nextId: 1, items: [] })

  list(): Bookmark[] {
    return this.store.value.items
  }

  has(url: string): boolean {
    return this.store.value.items.some((b) => b.url === url)
  }

  /** Add the page, or remove it if already bookmarked. Returns true when it is now bookmarked. */
  toggle(url: string, title: string, favicon: string | null): boolean {
    const d = this.store.value
    if (this.has(url)) {
      d.items = d.items.filter((b) => b.url !== url)
      this.store.save()
      return false
    }
    d.items.unshift({ id: d.nextId++, url, title: title || url, favicon, time: Date.now() })
    this.store.save()
    return true
  }

  remove(id: number): void {
    const d = this.store.value
    d.items = d.items.filter((b) => b.id !== id)
    this.store.save()
  }

  /** Bookmarks from another browser; addresses already bookmarked are left alone. Returns how many were added. */
  importMany(pages: ImportedPage[]): number {
    const d = this.store.value
    const seen = new Set(d.items.map((b) => b.url))
    const now = Date.now()
    const fresh: Bookmark[] = []
    for (const p of pages) {
      if (seen.has(p.url)) continue
      seen.add(p.url)
      fresh.push({ id: d.nextId++, url: p.url, title: p.title, favicon: null, time: p.time || now })
    }
    d.items = [...d.items, ...fresh].sort((a, b) => b.time - a.time)
    this.store.save()
    return fresh.length
  }
}
