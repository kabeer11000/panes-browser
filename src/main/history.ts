import { mergeByTime, type ImportedPage } from '@shared/importers'
import type { Bookmark, HistoryEntry } from '@shared/types'
import { JsonStore } from './store'

export const MAX_ENTRIES = 20000
const DUPLICATE_WINDOW_MS = 5000

const isWeb = (url: string): boolean => /^https?:\/\//i.test(url)

interface HistoryData {
  nextId: number
  entries: HistoryEntry[] // newest first
}

export class HistoryStore {
  private store = new JsonStore<HistoryData>('history', { nextId: 1, entries: [] })
  private removedListeners: Array<(urls: string[]) => void> = []

  /** Told which pages no longer have any visit left after a delete or a clear. */
  onRemoved(l: (urls: string[]) => void): void {
    this.removedListeners.push(l)
  }

  /** Pages that were among `before` and have no entry in the history now. */
  private goneFrom(before: HistoryEntry[]): void {
    if (this.removedListeners.length === 0) return
    const left = new Set(this.store.value.entries.map((e) => e.url))
    const gone = [...new Set(before.map((e) => e.url))].filter((u) => !left.has(u))
    if (gone.length > 0) for (const l of this.removedListeners) l(gone)
  }

  /** The icon last seen for a page, if any visit has one. */
  faviconFor(url: string): string | null {
    return this.store.value.entries.find((e) => e.url === url && e.favicon)?.favicon ?? null
  }

  add(url: string, title: string): void {
    if (!isWeb(url)) return
    const d = this.store.value
    const top = d.entries[0]
    const now = Date.now()
    if (top && top.url === url && now - top.time < DUPLICATE_WINDOW_MS) {
      top.time = now // reload or redirect echo, not a new visit
    } else {
      d.entries.unshift({ id: d.nextId++, url, title, favicon: null, time: now })
      if (d.entries.length > MAX_ENTRIES) d.entries.length = MAX_ENTRIES
    }
    this.store.save()
  }

  /** Titles and favicons arrive after navigation commits, so patch the most recent visit. */
  updateMeta(url: string, meta: { title?: string; favicon?: string | null }): void {
    const entry = this.store.value.entries.slice(0, 5).find((e) => e.url === url)
    if (!entry) return
    if (meta.title) entry.title = meta.title
    if (meta.favicon) entry.favicon = meta.favicon
    this.store.save()
  }

  /** Every visit, newest first (read only). */
  all(): readonly HistoryEntry[] {
    return this.store.value.entries
  }

  list(query: string, limit: number, offset: number): HistoryEntry[] {
    const q = query.trim().toLowerCase()
    const all = this.store.value.entries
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
    this.removeMany(this.store.value.entries.filter((e) => e.url === url).map((e) => e.id))
  }

  removeMany(ids: number[]): void {
    const drop = new Set(ids)
    const d = this.store.value
    const before = d.entries
    d.entries = before.filter((e) => !drop.has(e.id))
    this.store.save()
    this.goneFrom(before.filter((e) => drop.has(e.id)))
  }

  /** Pages from another browser, kept at their own times. Returns how many were added. */
  importMany(pages: ImportedPage[]): number {
    const d = this.store.value
    const { items, nextId, added } = mergeByTime(
      d.entries,
      pages,
      (p, id) => ({ id, url: p.url, title: p.title, favicon: null, time: p.time }),
      d.nextId,
      MAX_ENTRIES
    )
    d.entries = items
    d.nextId = nextId
    this.store.save()
    return added
  }

  /** Clear everything, or only visits newer than `sinceMs` milliseconds ago. */
  clear(sinceMs: number | null): void {
    const d = this.store.value
    const cutoff = sinceMs === null ? Infinity : Date.now() - sinceMs
    const before = d.entries
    d.entries = sinceMs === null ? [] : before.filter((e) => e.time < cutoff)
    this.store.save()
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
