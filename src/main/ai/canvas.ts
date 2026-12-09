import { createHash, randomBytes } from 'crypto'
import { ipcMain, nativeImage, type BrowserWindow } from 'electron'
import { mkdir, readdir, readFile, stat, unlink, writeFile } from 'fs/promises'
import { basename, join } from 'path'
import { performance } from 'perf_hooks'
import { timeSlicer } from '@shared/slice'
import { jpegSize, PicFolder } from '@shared/tabPictures'
import {
  assignByCentroid,
  CANVAS_THRESHOLD,
  clusterable,
  forDisk,
  hostClusters,
  forThisBoard,
  liftSections,
  type CanvasState,
  type Group,
  type TabLite
} from '@shared/ai/canvas'
import {
  cleanGroupName,
  fallbackName,
  groupNamesPrompt,
  NAMES_PER_CALL,
  parseGroupNames
} from '@shared/ai/grouping'
import type { AiContext } from '@shared/ai/types'
import { cleanTitle } from '@shared/ai/titles'
import type { TopicTab } from '@shared/ai/topics'
import { isTabKind } from '@shared/tabkind'
import { fallbackSummary } from '@shared/ai/canvasPlace'
import { normalizeUrl } from '@shared/ai/urls'
import type { DownloadManager } from '../downloads'
import type { HistoryStore } from '../history'
import type { SettingsStore } from '../settings'
import { encodeJpeg, encodeJpegs, type JpegOutput } from '../jpegEncoder'
import type { TabManager } from '../tabs'
import { openBoardStore } from './boardStore'
import { groupVectors } from './groupVectors'
import { canvasBridge } from './canvasAssistant'
import { CanvasContent } from './canvasContent'
import { registerCanvasExport } from './canvasExport'
import { CanvasFinder } from './canvasFind'
import { GROUP_SYSTEM, GROUPS_SYSTEM } from './features'
import type { EmbeddingIndex } from './index'
import type { AiRouter } from './router'
import { aiRoot } from './runtime'
import groupByTopic from './topicWorker?nodeWorker'

const NORMAL: AiContext = { private: false, tor: false }
const THUMB_STALE_MS = 2 * 60_000
/** Pictures kept on disk are at most this wide: sharp on a card zoomed in to about twice its size, and 400 of them
 * (about 90 KB each) stay well inside THUMB_BYTES_MAX. One taken smaller is kept as it is. */
const THUMB_WIDTH = 960
const THUMB_FILES_MAX = 400
const THUMB_BYTES_MAX = 50 * 1024 * 1024
/** Main works through the board's tabs this long at most before letting input and painting in. */
const SLICE_MS = 4
/** Cache files read or written at once. */
const IO_AT_ONCE = 8
/** While a board is open, its new pictures are written to the cache at most this often (see pictureChanged). */
const CACHE_EVERY_MS = 60_000

/** Long loops on main pause here every few milliseconds (see timeSlicer). */
const slicer = (): (() => Promise<void> | undefined) =>
  timeSlicer(
    SLICE_MS,
    () => performance.now(),
    () => new Promise((res) => setImmediate(res))
  )

/**
 * A picture as the cache keeps it: as it is when it is narrow enough (no decode or encode, which was milliseconds of
 * main for each), else a copy THUMB_WIDTH wide (decoded on main, resized and encoded off it: main/jpegEncoder.ts).
 */
async function forCache(data: Buffer): Promise<Buffer | null> {
  const size = jpegSize(data)
  if (size && size.width <= THUMB_WIDTH) return data
  const image = nativeImage.createFromBuffer(data)
  if (image.isEmpty()) return null // not a picture nativeImage can read: nothing worth caching
  return encodeJpeg(
    image,
    image.getSize().width > THUMB_WIDTH ? { quality: 72, width: THUMB_WIDTH } : { quality: 72 }
  )
}

const isState = (v: unknown): v is CanvasState => {
  const s = v as Partial<CanvasState> | null
  return (
    !!s &&
    s.v === 1 &&
    Array.isArray(s.frames) &&
    Array.isArray(s.cards) &&
    Array.isArray(s.notes) &&
    s.frames.length < 2000 &&
    s.cards.length < 5000 &&
    s.notes.length < 2000
  )
}

/**
 * Canvas mode in main: the saved boards, the thumbnails the cards show, and the AI parts (clustering the open tabs,
 * naming a cluster, finding the frame a new tab belongs to). The layout itself is pure code in shared/ai/canvas.ts
 * and runs in the renderer. Private and Tor tabs are dropped here before anything reaches the index or a model:
 * they are never read, captured, cached or saved.
 */
export class CanvasService {
  /** The boards in SQLite, rows per card (see boardDb.ts); the board files of earlier versions are moved from once. */
  private boards = openBoardStore<CanvasState>((raw) => (isState(raw) ? raw : null))
  /** Tab ids restart with the app, so a saved board says which run it belongs to. */
  readonly boot = randomBytes(6).toString('hex')

  constructor(
    private deps: {
      tabs: TabManager
      index: EmbeddingIndex
      router: AiRouter
      settings: SettingsStore
    }
  ) {
    // the tabs did not come back as saved: the boards drop the cards of missing tabs on their first save, so the
    // boards as they were are kept beside them first
    if (deps.tabs.sessionRecovered) this.boards.keepCopy(`before-restore-${Date.now()}`)
    deps.tabs.onPicture = () => this.pictureChanged()
  }

  private cacheTimer: NodeJS.Timeout | null = null
  /**
   * A tab's picture changed while a board is open: its pictures are written to the cache within a minute. They were
   * written only as a board opened or closed, so quitting from the board lost the session's: at the next start those
   * cards stayed blank until their pages loaded and were pictured again. Only new pictures are written, a few at a time.
   */
  private pictureChanged(): void {
    if (this.cacheTimer || !this.opened) return
    this.cacheTimer = setTimeout(() => {
      this.cacheTimer = null
      if (this.opened) this.cacheThumbs(this.opened.spaceId)
    }, CACHE_EVERY_MS)
    this.cacheTimer.unref()
  }

  private get thumbDir(): string {
    return join(aiRoot(), 'thumbs')
  }

  private thumbFile(url: string): string | null {
    const key = normalizeUrl(url)
    if (!key) return null
    return join(this.thumbDir, createHash('sha1').update(key).digest('hex').slice(0, 24) + '.jpg')
  }

  load(spaceId: number): { state: CanvasState | null; boot: string } {
    const s = this.boards.get(String(spaceId))
    return { state: isState(s) ? forThisBoard(liftSections(s)) : null, boot: this.boot }
  }

  save(spaceId: number, state: unknown): void {
    if (!isState(state)) return
    this.saveQuiet(spaceId, state)
    // a shared space: what changed goes to the others (main/share.ts)
    this.onSave?.(spaceId, state)
  }

  /** Saved without telling the shared space (a board that came from it). */
  saveQuiet(spaceId: number, state: CanvasState): void {
    // stamped here, so the new tab can show the boards most recently used first
    this.boards.set(String(spaceId), { ...forDisk(state), usedAt: Date.now() })
    this.onSaved?.(spaceId)
  }

  /** Called with each board the window saves (main/share.ts sends what changed to a shared space's room). */
  onSave: ((spaceId: number, state: CanvasState) => void) | null = null

  /** Called after every board save (the widget alarms look again at what is due). */
  onSaved: ((spaceId: number) => void) | null = null

  /** Normal tabs of a space; private and Tor tabs are never in this list. */
  private normalTabs(spaceId: number): Array<TabLite & { title: string }> {
    return this.deps.tabs
      .canvasTabs(spaceId)
      .filter((t) => !t.private && !t.tor)
      .map((t) => ({ id: t.id, url: t.url, title: t.title, private: false }))
  }

  // ---- thumbnails ----

  /**
   * The board is opening: bring in pictures from disk at once, then (`captureAfter` ms on) take fresh ones of loaded
   * tabs whose picture is old. Only the captures wait for the board's entrance (they are GPU read-backs that cost it
   * frames): reading the pictures waited too, so a card opened at once after a cold start (a split view, most of all)
   * showed its name on a blank for most of a second, then its picture, then the page.
   */
  async refreshThumbs(spaceId: number, captureAfter = 0): Promise<void> {
    const { tabs } = this.deps
    // opened before the pictures are read in (that now takes turns): a board closed meanwhile clears it, and then
    // nothing is captured for it below
    this.opened = { spaceId, at: Date.now() }
    this.capturesFrom = Date.now() + captureAfter
    const missing = tabs.canvasTabs(spaceId).filter((t) => !t.private && !t.tor && !t.hasThumb)
    // read a few at a time without blocking main: a board of 1000 tabs after a restart read them all while main waited
    const pause = slicer()
    for (let at = 0; at < missing.length; at += IO_AT_ONCE) {
      await Promise.all(
        missing.slice(at, at + IO_AT_ONCE).map(async (t) => {
          const file = this.thumbFile(t.url)
          if (!file) return
          try {
            tabs.seedThumb(t.id, await readFile(file))
          } catch {
            // none cached, or an unreadable cache file: just no picture
          }
        })
      )
      await pause()
    }
    const left = this.capturesFrom - Date.now()
    if (left > 0) await new Promise((r) => setTimeout(r, left))
    await this.captureInView()
    this.cacheThumbs(spaceId)
  }

  /** No captures before this (ms since epoch): the board's entrance is playing. */
  private capturesFrom = 0
  /** The space whose board is open, and when it opened (pictures older than that are taken again in view). */
  private opened: { spaceId: number; at: number } | null = null
  private shown = new Set<number>()
  private capturing = false

  /** The cards on the open board's screen changed. */
  inView(spaceId: number, tabIds: number[]): void {
    if (!tabIds.length && this.opened?.spaceId === spaceId) this.opened = null
    this.shown = new Set(tabIds)
    void this.captureInView()
  }

  /**
   * Fresh pictures for old ones, of the cards on screen only, one at a time (each is a GPU read-back of a page made
   * to paint off-screen): on an older laptop a board of 200 tabs would otherwise read back 200 pages as it opens.
   * Cards scrolled to later get theirs then.
   */
  private async captureInView(): Promise<void> {
    // not during the board's entrance (see refreshThumbs, which captures once it is over)
    if (this.capturing || Date.now() < this.capturesFrom) return
    this.capturing = true
    const { tabs } = this.deps
    try {
      // The candidates are listed again only when the board or the cards on screen change, not twice a step:
      // listing asks every tab's page for its address and title, which with 1000 tabs cost main more than the capture.
      let listedOpened: object | null = null
      let listedShown: Set<number> | null = null
      let list: Array<{ id: number }> = []
      for (;;) {
        const o = this.opened
        if (!o) return
        if (listedOpened !== o || listedShown !== this.shown) {
          list = tabs
            .canvasTabs(o.spaceId)
            .filter((t) => !t.private && !t.tor && !t.unloaded && /^https?:/i.test(t.url))
          listedOpened = o
          listedShown = this.shown
        }
        // the picture's age is asked each step: a capture elsewhere (sharpen, a page that loaded) may have made it new
        const next = list.find(
          (t) => this.shown.has(t.id) && o.at - tabs.thumbAt(t.id) > THUMB_STALE_MS
        )
        if (!next) return
        const before = tabs.thumbAt(next.id)
        await tabs.captureHidden(next.id)
        // a page that cannot be pictured is not tried again until the board opens again
        if (tabs.thumbAt(next.id) === before) this.shown.delete(next.id)
      }
    } finally {
      this.capturing = false
    }
  }

  /** What the cache folder holds, read once (in the background) and kept up to date as files are written. */
  private folder: Promise<PicFolder> | null = null
  /** Spaces whose pictures are waiting to be cached, and whether a run is going. */
  private cacheWanted = new Set<number>()
  private caching = false

  /**
   * Write the pictures of normal tabs to the cache folder (small ones), so a restart still has them. Only those taken
   * since they were last written, a few at a time and without blocking main: a board of 1000 tabs closing decoded,
   * encoded and wrote every one of them, then listed the folder, while the window waited.
   */
  cacheThumbs(spaceId: number): void {
    this.cacheWanted.add(spaceId)
    if (this.caching) return
    this.caching = true
    void (async () => {
      try {
        while (this.cacheWanted.size > 0) {
          const [next] = this.cacheWanted
          this.cacheWanted.delete(next)
          try {
            await this.cacheSpace(next)
          } catch (err) {
            console.warn('[canvas] thumbnail cache:', err instanceof Error ? err.message : err)
          }
        }
      } finally {
        this.caching = false
      }
    })()
  }

  private async cacheSpace(spaceId: number): Promise<void> {
    const folder = await this.cacheFolder()
    const pause = slicer()
    // by file: two tabs of one address write it once (the last, as when they were written in turn)
    const due = new Map<string, { id: number; file: string }>()
    for (const t of this.deps.tabs.canvasTabs(spaceId)) {
      if (t.private || t.tor) continue
      const file = this.thumbFile(t.url)
      if (file && folder.wants(basename(file), t.thumbAt))
        due.set(basename(file), { id: t.id, file })
      await pause()
    }
    const work = [...due]
    for (let at = 0; at < work.length; at += IO_AT_ONCE) {
      await Promise.all(
        work.slice(at, at + IO_AT_ONCE).map(async ([name, { id, file }]) => {
          // when the picture read here was taken (read in the same turn): one taken while this writes is still due
          const takenAt = this.deps.tabs.thumbAt(id)
          const data = await this.deps.tabs.readThumbOf(id)
          if (!data) return
          const kept = await forCache(data)
          if (!kept) return
          try {
            await writeFile(file, kept)
            folder.put(name, takenAt, kept.length)
          } catch (err) {
            console.warn('[canvas] thumbnail cache:', err instanceof Error ? err.message : err)
          }
        })
      )
      await pause()
    }
    // oldest go first, until there are few enough files and they are small enough together
    for (const name of folder.prune(THUMB_FILES_MAX, THUMB_BYTES_MAX))
      await unlink(join(this.thumbDir, name)).catch(() => undefined)
  }

  private cacheFolder(): Promise<PicFolder> {
    this.folder ??= this.readFolder().catch((err) => {
      this.folder = null // read again next time
      throw err
    })
    return this.folder
  }

  private async readFolder(): Promise<PicFolder> {
    const folder = new PicFolder()
    await mkdir(this.thumbDir, { recursive: true })
    const names = await readdir(this.thumbDir)
    for (let at = 0; at < names.length; at += IO_AT_ONCE * 4) {
      await Promise.all(
        names.slice(at, at + IO_AT_ONCE * 4).map(async (name) => {
          try {
            const s = await stat(join(this.thumbDir, name))
            if (s.isFile()) folder.put(name, s.mtimeMs, s.size)
          } catch {
            // gone meanwhile
          }
        })
      )
    }
    return folder
  }

  // ---- AI ----

  /** Whether pages can be compared by meaning right now (else the board groups by site). */
  private semantic(): boolean {
    return this.deps.router.decide('embed', NORMAL) !== 'deny' && this.deps.index.size > 0
  }

  /**
   * Groups of the space's normal tabs: by meaning when the index has them; else by topic, from their titles and
   * addresses (Smart tidy, no model), or by site.
   */
  async cluster(spaceId: number): Promise<{ groups: Group[]; semantic: boolean }> {
    const tabs = clusterable(this.normalTabs(spaceId))
    if (!this.semantic()) return { groups: await this.withoutModel(tabs), semantic: false }
    const withVec: Array<{ id: number; url: string; title: string; vec: Float32Array }> = []
    const bare: TopicTab[] = []
    for (const t of tabs) {
      const vec = this.deps.index.vectorOf(t.url)
      if (vec) withVec.push({ id: t.id, url: t.url, title: '', vec })
      else bare.push(t)
    }
    const groups: Group[] = (await groupVectors(withVec, CANVAS_THRESHOLD)).map((ids) => ({
      ids,
      name: fallbackName(withVec.filter((w) => ids.includes(w.id)).map((w) => w.url))
    }))
    // pages the index has not read yet: grouped without the model
    return { groups: [...groups, ...(await this.withoutModel(bare))], semantic: true }
  }

  /** Tabs grouped without a model: by topic in a worker thread (Smart tidy), else by site. By site if the worker fails. */
  private withoutModel(tabs: TopicTab[]): Promise<Group[]> {
    if (!this.deps.settings.get().smartTidy || tabs.length < 2)
      return Promise.resolve(hostClusters(tabs))
    return new Promise<Group[]>((resolve) => {
      let done = false
      const worker = groupByTopic({ workerData: tabs })
      worker.once('message', (groups: Group[]) => {
        done = true
        void worker.terminate()
        resolve(groups)
      })
      const fail = (why: unknown): void => {
        if (done) return
        done = true
        console.warn('[canvas] topic grouping:', why instanceof Error ? why.message : why)
        resolve(hostClusters(tabs))
      }
      worker.once('error', fail)
      worker.once('exit', (code) => fail(`worker exited (${code})`))
    })
  }

  /**
   * Names for clusters from the model (2 or 3 words each, null where it had none), NAMES_PER_CALL clusters to a
   * call: one call for a whole tidy, not one per section (each call reads a prompt, which is most of its cost).
   */
  async names(spaceId: number, clusters: number[][]): Promise<(string | null)[]> {
    const own = new Map(this.normalTabs(spaceId).map((t) => [t.id, t]))
    const titlesOf = (ids: number[]): string[] =>
      ids
        .flatMap((id) =>
          own.has(id) ? [cleanTitle(own.get(id)!.title, own.get(id)!.url).title.slice(0, 80)] : []
        )
        .filter((t) => t.trim() !== '')
        .slice(0, 6)
    const out: (string | null)[] = clusters.map(() => null)
    // a cluster with fewer than two titles has nothing for the model to find in common
    const asked = clusters
      .map((ids, i) => ({ i, titles: titlesOf(ids) }))
      .filter((c) => c.titles.length >= 2)
    for (let at = 0; at < asked.length; at += NAMES_PER_CALL) {
      const part = asked.slice(at, at + NAMES_PER_CALL)
      const raw = await this.deps.router.generate({
        task: 'group-name',
        ctx: NORMAL,
        // a tidy the person pressed waits for these: ahead of the background titles, and not held while the board moves
        priority: 'high',
        system: part.length === 1 ? GROUP_SYSTEM : GROUPS_SYSTEM,
        prompt:
          part.length === 1
            ? part[0].titles.map((t) => `- ${t}`).join('\n')
            : groupNamesPrompt(part.map((c) => c.titles)),
        field: part.length === 1 ? 'name' : 'names'
      })
      const got = part.length === 1 ? [cleanGroupName(raw)] : parseGroupNames(raw, part.length)
      part.forEach((c, k) => (out[c.i] = got[k]))
    }
    return out
  }

  /** Key points of a page, as Markdown bullets; null when no model may or can answer. */
  async summarize(title: string, text: string): Promise<string | null> {
    const raw = await this.deps.router.generate({
      task: 'chat',
      ctx: NORMAL,
      system:
        'You summarise a web page for a note. Answer with JSON: {"summary": "..."}. The summary is 3 to 5 short Markdown bullets ("- ...") with the key points, in the language of the page.',
      prompt: `Title: ${title}\n\n${text}`,
      field: 'summary'
    })
    const t = raw?.trim()
    return t ? t.slice(0, 1200) : null
  }

  /** The frame (of those given, by their tab ids) a tab is closest to in meaning, or null: it goes to Other. */
  assign(spaceId: number, tabId: number, frames: Record<string, number[]>): string | null {
    if (!this.semantic()) return null
    const own = new Map(this.normalTabs(spaceId).map((t) => [t.id, t]))
    const t = own.get(tabId)
    const vec = t && this.deps.index.vectorOf(t.url)
    if (!vec) return null
    const list = Object.entries(frames).map(([id, ids]) => ({
      id,
      vectors: ids.flatMap((i) => {
        const m = own.get(i)
        const v = m && i !== tabId ? this.deps.index.vectorOf(m.url) : undefined
        return v ? [v] : []
      })
    }))
    return assignByCentroid(vec, list)
  }
}

export function registerCanvas(d: {
  win: BrowserWindow
  tabs: TabManager
  index: EmbeddingIndex
  router: AiRouter
  history: HistoryStore
  downloads: DownloadManager
  settings: SettingsStore
  content: CanvasContent
}): CanvasService {
  const svc = new CanvasService(d)
  canvasBridge.win = d.win
  canvasBridge.allowed = () => d.tabs.boardKind() === 'normal'
  registerCanvasExport(d.win, () => d.tabs.boardKind() === 'normal', d.downloads, d.settings)
  const mine = (e: { sender: unknown }): boolean => e.sender === d.win.webContents
  const num = (v: unknown): number => (typeof v === 'number' && Number.isFinite(v) ? v : -1)
  const ids = (v: unknown): number[] =>
    Array.isArray(v) ? v.filter((x): x is number => typeof x === 'number') : []
  ipcMain.handle('canvas:load', (e, spaceId: unknown) => (mine(e) ? svc.load(num(spaceId)) : null))
  ipcMain.on('canvas:save', (e, spaceId: unknown, state: unknown) => {
    if (mine(e)) svc.save(num(spaceId), state)
  })
  // Boards up. On a space switch the new board can open before the old one has closed (its exit still
  // running): canvas mode follows whether any board is up, so the old board's late close does not end the new one's.
  let boards = 0
  // the interface reloaded (or crashed) with a board up: that board never says it closed
  d.win.webContents.on('did-start-loading', () => {
    if (boards === 0) return // none up (or the first load, which may come back to the board)
    boards = 0
    d.tabs.setCanvasMode(false)
  })
  // a session restored onto the board that never shows one (it is turned off, say): back to the tabs, a while after
  // the interface has loaded (counting from start would give up while a slow first load is still going)
  d.win.webContents.once('did-finish-load', () => {
    setTimeout(() => {
      if (boards === 0 && d.tabs.inCanvas()) d.tabs.setCanvasMode(false)
    }, 8000).unref()
  })
  ipcMain.on('canvas:open', (e, spaceId: unknown) => {
    if (!mine(e)) return
    boards++
    d.tabs.setCanvasMode(true)
    // pictures from disk now; captures after the board's entrance (GPU read-backs that would cost it frames)
    void svc.refreshThumbs(num(spaceId), 700)
  })
  ipcMain.on('canvas:in-view', (e, spaceId: unknown, list: unknown) => {
    if (mine(e)) svc.inView(num(spaceId), ids(list).slice(0, 2000))
  })
  // Live tab streams on cards: only the board's own page may ask, and the stream id is bound to it.
  ipcMain.on('canvas:streaming', (e, list: unknown) => {
    if (mine(e)) d.tabs.setStreaming(ids(list).slice(0, 8))
  })
  ipcMain.handle('canvas:stream-source', (e, tabId: unknown) =>
    mine(e) ? d.tabs.streamSource(num(tabId)) : null
  )
  // cards zoomed in on, larger on screen than their pictures: sharper ones, at about their width (64 to 3840 px)
  ipcMain.on('canvas:sharpen', (e, list: unknown) => {
    if (!mine(e) || !Array.isArray(list)) return
    const want = list
      .slice(0, 8)
      .filter(
        (x): x is { id: number; width: number } =>
          !!x &&
          typeof x === 'object' &&
          typeof (x as { id?: unknown }).id === 'number' &&
          typeof (x as { width?: unknown }).width === 'number' &&
          Number.isFinite((x as { width: number }).width)
      )
      .map((x) => ({ id: x.id, width: Math.max(64, Math.min(3840, x.width)) }))
    if (want.length) d.tabs.sharpen(want)
  })
  // the board moves (pan, fling, zoom) or came to rest: main's heavy work for it waits meanwhile
  ipcMain.on('canvas:moving', (e, on: unknown) => {
    if (mine(e)) d.tabs.setBoardMoving(on === true)
  })
  ipcMain.handle('canvas:video-region', (e, tabId: unknown) =>
    mine(e) ? d.tabs.videoRegion(num(tabId)) : null
  )
  ipcMain.on('canvas:close', (e, spaceId: unknown) => {
    if (!mine(e)) return
    svc.inView(num(spaceId), [])
    boards = Math.max(0, boards - 1)
    // a board closing and another (or the same, remounted) opening at once is not leaving the board: wait a moment
    // before the tab view comes back, or its tab would load for nothing
    if (boards === 0)
      setTimeout(() => {
        if (boards === 0) d.tabs.setCanvasMode(false)
      }, 150)
    svc.cacheThumbs(num(spaceId))
  })
  ipcMain.handle('canvas:cluster', (e, spaceId: unknown) =>
    mine(e) ? svc.cluster(num(spaceId)) : { groups: [], semantic: false }
  )
  ipcMain.handle('canvas:names', (e, spaceId: unknown, list: unknown) =>
    mine(e) && Array.isArray(list) ? svc.names(num(spaceId), list.slice(0, 200).map(ids)) : []
  )
  ipcMain.handle('canvas:assign', (e, spaceId: unknown, tabId: unknown, frames: unknown) => {
    if (!mine(e) || !frames || typeof frames !== 'object') return null
    const clean: Record<string, number[]> = {}
    for (const [k, v] of Object.entries(frames)) clean[k] = ids(v)
    return svc.assign(num(spaceId), num(tabId), clean)
  })
  // ---- v2: content, search, the one live page ----
  const content = d.content
  const finder = new CanvasFinder({ ...d, content })
  const rectOf = (v: unknown): { x: number; y: number; width: number; height: number } | null => {
    const r = v as Record<string, unknown> | null
    if (!r || typeof r !== 'object') return null
    const n = (k: string): number =>
      typeof r[k] === 'number' && Number.isFinite(r[k]) ? (r[k] as number) : NaN
    const out = {
      x: Math.round(n('x')),
      y: Math.round(n('y')),
      width: Math.round(n('width')),
      height: Math.round(n('height'))
    }
    return Object.values(out).every((x) => Number.isFinite(x)) && out.width > 40 && out.height > 40
      ? out
      : null
  }
  /** A split's other panes as the window sent them (at most 4, each a tab and a rect); null when it sent none. */
  const companionsOf = (
    list: unknown
  ): Array<{
    id: number
    rect: { x: number; y: number; width: number; height: number }
  }> | null => {
    if (!Array.isArray(list)) return null
    const clean: Array<{
      id: number
      rect: { x: number; y: number; width: number; height: number }
    }> = []
    for (const it of list.slice(0, 4)) {
      const r = it as { id?: unknown; rect?: unknown } | null
      const rect = rectOf(r?.rect)
      if (r && typeof r.id === 'number' && rect) clean.push({ id: r.id, rect })
    }
    return clean
  }
  ipcMain.handle('canvas:content', (e, tabId: unknown) =>
    mine(e) ? content.card(num(tabId)) : null
  )
  ipcMain.handle('canvas:reader', (e, req: unknown) => {
    const r = (req ?? {}) as { tab?: unknown; url?: unknown }
    return mine(e)
      ? content.reader({
          tab: typeof r.tab === 'number' ? r.tab : undefined,
          url: typeof r.url === 'string' ? r.url : undefined
        })
      : null
  })
  // a file dropped or pasted onto the board: kept as a copy, never for a private or Tor window
  ipcMain.handle('canvas:store', (e, req: unknown) => {
    const r = (req ?? {}) as { path?: unknown; name?: unknown; data?: unknown }
    if (!mine(e) || d.tabs.boardKind() !== 'normal') return null
    return d.content.store({
      path: typeof r.path === 'string' ? r.path : undefined,
      name: typeof r.name === 'string' ? r.name : undefined,
      data: r.data instanceof Uint8Array ? r.data : undefined
    })
  })
  ipcMain.handle('canvas:bytes', (e, req: unknown) => {
    const r = (req ?? {}) as { url?: unknown; file?: unknown }
    return mine(e)
      ? content.bytes({
          url: typeof r.url === 'string' ? r.url : undefined,
          file: typeof r.file === 'string' ? r.file : undefined
        })
      : null
  })
  ipcMain.on(
    'canvas:find',
    (e, queryId: unknown, query: unknown, spaceId: unknown, classify: unknown) => {
      if (!mine(e) || typeof queryId !== 'string' || typeof query !== 'string') return
      void finder.run(d.win, {
        queryId: queryId.slice(0, 60),
        query: query.slice(0, 300),
        spaceId: num(spaceId),
        classify: classify === true
      })
    }
  )
  ipcMain.on('canvas:find-cancel', (e, queryId: unknown) => {
    if (mine(e) && typeof queryId === 'string') finder.cancel(queryId)
  })
  // Bumped by every open and hide: an open still waiting for its page shows it only if nothing came after it.
  let liveGen = 0
  // The one live page: made if it is a new address, readied out of sight at the rect's size (painting there, so its
  // first frame on screen is a finished one), then shown exactly at the rect, or (`defer`) left for the preview to
  // show with live-move once its panel is at rest. A page already live stays on screen meanwhile (a swap in place:
  // never an empty slot), for `hold` ms at most if the new one is slow; then its picture stands in.
  ipcMain.handle('canvas:live-open', async (e, req: unknown) => {
    const r = (req ?? {}) as {
      tab?: unknown
      url?: unknown
      rect?: unknown
      defer?: unknown
      hold?: unknown
      companions?: unknown
    }
    const rect = rectOf(r.rect)
    if (!mine(e) || !rect) return null
    let id = typeof r.tab === 'number' ? r.tab : null
    // a web address, or a file the board keeps or knows (a PDF dropped on it opens in the browser's own viewer)
    if (
      id === null &&
      typeof r.url === 'string' &&
      (/^https?:\/\//i.test(r.url) || content.mayOpen(r.url))
    ) {
      id = d.tabs.create(r.url, false)
    }
    if (id === null) return null
    const gen = ++liveGen
    const hold = typeof r.hold === 'number' ? Math.max(0, Math.min(3000, r.hold)) : 0
    const other = d.tabs.liveTab()
    let holdTimer: NodeJS.Timeout | undefined
    if (other !== null && other !== id) {
      // the page left goes with its split's other panes (kept up with it until now)
      const letGo = (): void => {
        d.tabs.setLive(null)
        d.tabs.setCompanions([])
        watchLive(null)
        keepAsThumb(other)
      }
      if (hold > 0)
        holdTimer = setTimeout(() => {
          if (gen !== liveGen || d.tabs.liveTab() !== other) return
          letGo()
          d.tabs.prepareLive(id, rect)
        }, hold)
      else letGo()
    }
    d.tabs.prepareLive(id, rect) // an unloaded tab starts loading now, and paints out of sight at the slot's size
    // a split's other panes too, at their places: shown with it, they are laid out at their size already
    const others = companionsOf(r.companions)
    if (others) d.tabs.prepareCompanions(id, others)
    // shown as Chrome shows a page: from its first paint, the rest loading in view (not behind the picture until the
    // whole page has loaded, unclickable for seconds)
    const until = Date.now() + 7000
    // shown the frame it is ready, not up to 80 ms later
    const poll = async (ready: () => boolean): Promise<void> => {
      while (!ready() && Date.now() < until && gen === liveGen)
        await new Promise((x) => setTimeout(x, 16))
    }
    await poll(() => d.tabs.liveCommitted(id))
    // never later than the page's load, as before: a page that cannot paint yet (frozen, hidden) does not hold it
    if (gen === liveGen)
      await Promise.race([d.tabs.painted(id, until - Date.now()), poll(() => d.tabs.liveReady(id))])
    clearTimeout(holdTimer)
    // closed (or another page asked for) while this one loaded: showing it now would leave a page over the board
    if (gen !== liveGen) return id
    if (r.defer !== true) {
      d.tabs.setLive(id, rect)
      watchLive(id)
    }
    return id
  })
  // The preview is opening onto this tab: it loads (or wakes) now, while the panel grows, not after
  ipcMain.on('canvas:live-prepare', (e, id: unknown) => {
    if (mine(e) && typeof id === 'number') d.tabs.prepareLive(id)
  })
  // The preview's address field: load it in the card's tab, or (a page found on the web) in a new background tab.
  ipcMain.handle('canvas:navigate', (e, tab: unknown, input: unknown) => {
    if (!mine(e) || typeof input !== 'string' || !input.trim()) return null
    const text = input.trim().slice(0, 4000)
    if (typeof tab === 'number') return d.tabs.navigateTab(tab, text) ? tab : null
    return d.tabs.create(text, false)
  })
  // A tab of the kind asked for, behind the board, for the board to show (Ctrl+T over the preview, the search
  // popover's private and Tor modes, a card's "Open in private tab"): opened from `opener`, its card goes beside that
  // tab's. Not made active and not shown by main: the preview switches to it itself, in place, with no blank tab and no
  // second popover on the way. A Tor tab with Tor not up yet waits for it (go(), which starts Tor).
  ipcMain.handle('canvas:open-kind', (e, input: unknown, kind: unknown, opener: unknown) => {
    if (!mine(e) || typeof input !== 'string' || !input.trim() || !isTabKind(kind)) return null
    const text = input.trim().slice(0, 4000)
    const from = typeof opener === 'number' ? opener : undefined
    return d.tabs.create(
      text,
      false,
      undefined,
      undefined,
      kind !== 'normal',
      kind === 'tor',
      undefined,
      from
    )
  })
  ipcMain.on('canvas:live-move', (e, id: unknown, rect: unknown, companions: unknown) => {
    const r = rectOf(rect)
    if (mine(e) && typeof id === 'number' && r) {
      const was = d.tabs.liveTab()
      d.tabs.setLive(id, r)
      // a split's other panes in the same step: sent apart, they moved a frame or more after the page
      const others = companionsOf(companions)
      if (others) d.tabs.setCompanions(others)
      // a split's page replaced by one alone: its other panes, kept up until now, go in the same step
      else if (was !== id) d.tabs.setCompanions([])
      if (was !== null && was !== id) keepAsThumb(was)
      watchLive(id)
    }
  })
  ipcMain.on('canvas:live-nav', (e, id: unknown, what: unknown) => {
    if (
      mine(e) &&
      typeof id === 'number' &&
      (what === 'back' || what === 'forward' || what === 'reload' || what === 'stop')
    )
      d.tabs.navTab(id, what)
  })
  ipcMain.on('canvas:focus-pane', (e, id: unknown) => {
    if (mine(e) && typeof id === 'number') d.tabs.focusPreviewPane(id)
  })
  ipcMain.on('canvas:live-aside', (e, on: unknown) => {
    if (mine(e)) d.tabs.setLiveAside(on === true)
  })
  ipcMain.on('canvas:live-hide', (e) => {
    if (!mine(e)) return
    liveGen++
    const was = d.tabs.liveTab()
    d.tabs.setLive(null)
    watchLive(null)
    keepAsThumb(was)
    // the split's other pages: a picture each as they were shown too (taken as they go, while still that size),
    // their cards' after the flight back. The split's card showed them from pictures of another size, squashed.
    for (const id of d.tabs.companionIds()) {
      const at = Date.now()
      void capture(id).then((img) => {
        if (img) thumbLater(id, img, at)
      })
    }
    d.tabs.setCompanions([])
  })
  // the other panes of a split shown in the preview, beside the live page
  ipcMain.on('canvas:live-companions', (e, list: unknown) => {
    const clean = companionsOf(list)
    if (mine(e) && clean) d.tabs.setCompanions(clean)
  })
  ipcMain.on('canvas:preview', (e, open: unknown, tab: unknown) => {
    if (mine(e)) d.tabs.setPreview(open === true, typeof tab === 'number' ? tab : null)
  })
  // The live page's latest picture, taken while the preview is open (see live-shot). It becomes the card's picture
  // once the preview has let the page go, after the flight back: the board drawing again mid-flight would cost frames.
  let kept: { id: number; img: Electron.NativeImage; at: number } | null = null
  /** A card's picture: at most 960 wide. Encoded off main (main/jpegEncoder.ts). */
  const cardOutput = (img: Electron.NativeImage): JpegOutput =>
    img.getSize().width > 960 ? { quality: 80, width: 960 } : { quality: 80 }
  /** The card gets the picture after the flight back (encoded meanwhile), as taken at `at`. */
  const thumbLater = (id: number, img: Electron.NativeImage, at: number): void => {
    const jpeg = encodeJpeg(img, cardOutput(img))
    setTimeout(() => void jpeg.then((b) => d.tabs.takeThumb(id, b, at)), 450)
  }
  const keepAsThumb = (id: number | null): void => {
    const k = kept
    if (!k || k.id !== id) return
    kept = null
    thumbLater(k.id, k.img, k.at)
  }
  const capture = async (tabId: number): Promise<Electron.NativeImage | null> => {
    const wc = d.tabs.contentsOf(tabId)
    const page = d.tabs.pageFor(tabId)
    // never a picture of a private or Tor page, whichever tab is active
    if (!wc || d.tabs.boardKind() !== 'normal' || !page || page.private || page.tor) return null
    try {
      const img = await wc.capturePage()
      return img.isEmpty() ? null : img
    } catch {
      return null
    }
  }
  // `thumb`: the picture is also its card's from now on; false for the pictures kept ready while it is open (the
  // card gets the last of those once the preview closes, see keepAsThumb)
  ipcMain.handle('canvas:live-shot', async (e, tabId: unknown, thumb: unknown) => {
    if (!mine(e) || typeof tabId !== 'number') return null
    const img = await capture(tabId)
    if (!img) return null
    const at = Date.now()
    if (thumb === false) kept = { id: tabId, img, at }
    // both encoded off main, from one copy of the pixels
    const [full, card] = await encodeJpegs(
      img,
      thumb !== false ? [{ quality: 82 }, cardOutput(img)] : [{ quality: 82 }]
    )
    if (card) d.tabs.takeThumb(tabId, card, at)
    return 'data:image/jpeg;base64,' + full.toString('base64')
  })
  // The live page used (scrolled, typed in, clicked) or loaded: a fresh picture once it has been still a moment,
  // pushed to the preview, so closing it shows the page as it is, without waiting for a capture.
  /** The page still this long after it was used before its picture is taken; the picture at most this wide. */
  const PIC_QUIET_MS = 700
  const PIC_MAX_W = 1600
  let watched: { id: number; wc: Electron.WebContents; off: () => void } | null = null
  const watchLive = (id: number | null): void => {
    if (watched?.id === id) return
    watched?.off()
    watched = null
    const wc = id !== null ? d.tabs.contentsOf(id) : null
    if (id === null || !wc) return
    let timer: NodeJS.Timeout | undefined
    const soon = (): void => {
      clearTimeout(timer)
      timer = setTimeout(async () => {
        if (d.tabs.liveTab() !== id) return
        const img = await capture(id)
        if (!img || d.tabs.liveTab() !== id || d.win.isDestroyed()) return
        const at = Date.now()
        kept = { id, img, at }
        // no wider than the preview ever shows it, and encoded off main (main/jpegEncoder.ts): a full-size picture
        // of a large window took ~16 ms of main to encode
        const jpeg = await encodeJpeg(
          img,
          img.getSize().width > PIC_MAX_W ? { quality: 82, width: PIC_MAX_W } : { quality: 82 }
        )
        // a newer picture (or none: the page left the preview) since this one was taken
        if (kept?.at !== at || d.tabs.liveTab() !== id || d.win.isDestroyed()) return
        d.win.webContents.send(
          'canvas:live-pic',
          id,
          'data:image/jpeg;base64,' + jpeg.toString('base64')
        )
      }, PIC_QUIET_MS)
    }
    const onInput = (_e: unknown, i: { type: string }): void => {
      if (!/^mouse(Move|Enter|Leave)$/.test(i.type)) soon()
    }
    wc.on('input-event', onInput)
    wc.on('did-stop-loading', soon)
    wc.on('did-navigate-in-page', soon)
    watched = {
      id,
      wc,
      off: () => {
        clearTimeout(timer)
        if (wc.isDestroyed()) return
        wc.off('input-event', onInput)
        wc.off('did-stop-loading', soon)
        wc.off('did-navigate-in-page', soon)
      }
    }
  }
  // A page as a note: key points from the model, or its first sentences when no model can say. Refused for private
  // and Tor (the reader never reads them, and nothing is asked of a model in such a window).
  ipcMain.handle('canvas:summarize', async (e, req: unknown) => {
    const r = (req ?? {}) as { tab?: unknown; url?: unknown }
    const asked = typeof r.tab === 'number' ? d.tabs.pageFor(r.tab) : null
    if (!mine(e) || d.tabs.boardKind() !== 'normal' || asked?.private || asked?.tor) return null
    const doc = await content.reader({
      tab: typeof r.tab === 'number' ? r.tab : undefined,
      url: typeof r.url === 'string' ? r.url : undefined
    })
    if (!doc) return null
    const text = doc.blocks
      .filter((b) => b.t !== 'img')
      .map((b) => (b as { text: string }).text)
      .join('\n')
      .slice(0, 6000)
    if (!text) return null
    const raw = await svc.summarize(doc.title, text)
    return raw ?? fallbackSummary(text)
  })
  ipcMain.on('canvas:reopen', (e, n: unknown) => {
    if (!mine(e)) return
    for (let i = 0; i < Math.min(50, num(n)); i++) d.tabs.reopenClosed()
  })
  return svc
}
