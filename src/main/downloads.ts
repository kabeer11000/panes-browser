import {
  app,
  BrowserWindow,
  clipboard,
  nativeImage,
  shell,
  type DownloadItem,
  type Session
} from 'electron'
import { existsSync, renameSync, statSync } from 'fs'
import { basename, dirname, extname, join } from 'path'
import type { DownloadAction, DownloadInfo } from '@shared/types'
import { canAlwaysOpen, downloadMenu, extensionOf, isActive } from '@shared/downloads'
import { PAGE_SCRIPT, type PageHints } from '@shared/ai/evidence'
import type { SettingsStore } from './settings'
import { JsonStore } from './store'
import { popupMenu } from './menuFloat'

/** "name (1).ext" style de-duplication so a download never overwrites an existing file. */
function uniquePath(dir: string, filename: string, taken: ReadonlySet<string>): string {
  const ext = extname(filename)
  const stem = basename(filename, ext)
  // a running download's file is not on disk under its name yet: a page saving several at once must not get one name
  const used = (p: string): boolean => existsSync(p) || taken.has(p.toLowerCase())
  let candidate = join(dir, filename)
  for (let n = 1; used(candidate); n++) candidate = join(dir, `${stem} (${n})${ext}`)
  return candidate
}

/** "name (2).ext": the first free name for a file renamed into a folder (the original file's own name is not counted). */
function freeName(dir: string, filename: string): string {
  const ext = extname(filename)
  const stem = basename(filename, ext)
  let candidate = join(dir, filename)
  for (let n = 2; existsSync(candidate); n++) candidate = join(dir, `${stem} (${n})${ext}`)
  return candidate
}

/** The page a download was started from, remembered while it runs. */
export interface DownloadPage {
  title: string
  url: string
  /** What the page says about the link that was clicked (og:title, h1, description, link text), read as the download started. */
  hints?: Promise<PageHints | null>
  mime?: string
}

/** Hints from the page a download was started on; null when the page is gone or does not answer. */
function readHints(wc: Electron.WebContents): Promise<PageHints | null> {
  if (wc.isDestroyed()) return Promise.resolve(null)
  return wc.executeJavaScript(PAGE_SCRIPT).catch(() => null)
}

const IMAGE_EXT = new Set(['.png', '.jpg', '.jpeg', '.gif', '.webp', '.bmp'])
const CHANGE_MS = 250 // how often progress is passed on while bytes arrive

const THUMB = 160
const SHOWN = 8 // downloads the bin can show: only these are given pictures
const PAGE_SHOWN = 40 // and the most the downloads page asks for at a time
const NOTE_MS = 2500 // how long a passing word ("Opening...") stands in for a row's status
const PREVIEW_AFTER_START_MS = 8000 // no file pictures made before this long after the start (see nextPreview)
const PREVIEW_GAP_MS = 150 // and this long between two
const startedAt = Date.now()

/**
 * A small picture of a finished file. An image is shrunk; anything else is asked for from the system's own
 * thumbnail cache (a film's frame, a document's first page) where there is one, which costs next to nothing;
 * failing that, the icon the system shows for the file.
 */
async function previewFor(path: string): Promise<string | null> {
  try {
    // Pictures too go through the system's thumbnails where there are any (made off main): decoding a downloaded
    // photo here held main for most of a second as the window opened, for the bin's last few downloads.
    if (IMAGE_EXT.has(extname(path).toLowerCase()) && process.platform === 'linux') {
      const img = nativeImage.createFromPath(path)
      if (!img.isEmpty()) return img.resize({ width: THUMB }).toDataURL()
    } else if (process.platform !== 'linux') {
      try {
        const thumb = await nativeImage.createThumbnailFromPath(path, {
          width: THUMB,
          height: THUMB
        })
        if (!thumb.isEmpty()) return thumb.toDataURL()
      } catch {
        // no thumbnail for this kind of file: its icon will do
      }
    }
    return (await app.getFileIcon(path, { size: 'large' })).toDataURL()
  } catch {
    return null
  }
}

export class DownloadManager {
  private previews = new Map<number, string>()
  private asked = new Set<number>()
  private changeListeners: Array<() => void> = []
  private startListeners: Array<(info: DownloadInfo) => void> = []
  private doneListeners: Array<(info: DownloadInfo, page: DownloadPage | undefined) => void> = []
  private pages = new Map<number, DownloadPage>()
  private changeTimer: ReturnType<typeof setTimeout> | null = null

  private store = new JsonStore<{
    nextId: number
    items: DownloadInfo[]
    /** Extensions (lowercase) whose files open by themselves when they finish ("Always open files of this type"). */
    alwaysOpen: string[]
  }>('downloads', {
    nextId: 1,
    items: [],
    alwaysOpen: []
  })
  private live = new Map<number, DownloadItem>()
  /** Files arriving another way (sent by someone in a shared space): where each goes, and how to stop it. */
  private outside = new Map<number, { path: string; cancel: () => void }>()
  /** Bytes a second of each running download, as Chromium last measured it. */
  private speeds = new Map<number, number>()
  /** A passing word shown in place of a row's status, and when it goes. */
  private notes = new Map<number, { text: string; until: number }>()

  constructor(
    private session: Session,
    private settings: SettingsStore
  ) {
    // Anything that was mid-download when the app closed will not resume.
    for (const d of this.store.value.items) {
      if (d.state === 'progressing' || d.state === 'paused') d.state = 'interrupted'
    }
    session.on('will-download', (e, item, wc) => {
      if (this.refuse()) return e.preventDefault()
      this.track(item, {
        title: wc?.getTitle() ?? '',
        url: wc?.getURL() ?? '',
        mime: item.getMimeType(),
        hints: wc && this.wantHints() ? readHints(wc) : undefined
      })
    })
  }

  /** Set by the tabs: a download the person driving a shared live tab started is refused (it never starts). */
  refuse: () => boolean = () => false

  /**
   * Private and Tor tabs' downloads: saved where the others go (or asked, as set), but never listed, since the list is
   * kept on disk and would outlive the private session. Without this they went nowhere and left their tab blank.
   */
  attachUnlisted(session: Session): void {
    session.on('will-download', (_e, item) => {
      const suggested = this.pathFor(item.getFilename())
      if (this.settings.get().downloadAsk) item.setSaveDialogOptions({ defaultPath: suggested })
      else item.setSavePath(suggested)
    })
  }

  /** Set by the AI features: whether to read the page's hints when a download starts. */
  wantHints: () => boolean = () => false

  list(): DownloadInfo[] {
    return this.store.value.items
  }

  /**
   * The list as it is shown: each with its speed and passing word, and for the bin a preview of each finished file
   * (kept in memory, never saved). panes://downloads polls this without the pictures, which are large and asked apart.
   */
  view(withPreviews = true): DownloadInfo[] {
    if (withPreviews) this.fetchPreviews()
    const now = Date.now()
    return this.store.value.items.map((d, i) => {
      const preview = withPreviews ? this.previews.get(d.id) : undefined
      // only the rows the bin shows are checked, so a long list costs nothing
      const missing = i < SHOWN && d.state === 'completed' && !existsSync(d.savePath)
      const speed = d.state === 'progressing' ? this.speeds.get(d.id) : undefined
      const n = this.notes.get(d.id)
      const note = n && n.until > now ? n.text : undefined
      return preview || missing || speed || note
        ? {
            ...d,
            ...(preview && { preview }),
            ...(missing && { missing }),
            ...(speed && { speed }),
            ...(note && { note })
          }
        : d
    })
  }

  /** What a drag out of the bin carries: the file and its picture, or null when either is not there. */
  async dragItem(id: number): Promise<{ file: string; icon: Electron.NativeImage } | null> {
    const d = this.store.value.items.find((x) => x.id === id)
    if (!d || d.state !== 'completed' || !existsSync(d.savePath)) return null
    const preview = this.previews.get(id)
    const pic = preview ? nativeImage.createFromDataURL(preview).resize({ width: 64 }) : null
    // a file with no picture of its own (a zip, an installer, a document) drags with the system's icon for its type
    const icon =
      pic && !pic.isEmpty()
        ? pic
        : await app.getFileIcon(d.savePath, { size: 'normal' }).catch(() => null)
    return icon && !icon.isEmpty() ? { file: d.savePath, icon } : null
  }

  /** Downloads from earlier sessions get their pictures the first time they are asked for: the ones the bin shows. */
  private fetchPreviews(): void {
    this.makePreviews(this.store.value.items.slice(0, SHOWN).map((d) => d.id))
  }

  private makePreviews(ids: number[]): void {
    for (const id of ids) {
      const d = this.store.value.items.find((x) => x.id === id)
      if (!d || d.state !== 'completed' || this.previews.has(id) || this.asked.has(id)) continue
      if (!existsSync(d.savePath)) continue
      this.asked.add(id)
      this.previewQueue.push({ id, path: d.savePath })
    }
    this.nextPreview()
  }

  /**
   * Pictures are made one at a time, a pause between them, and none in the first seconds of a start: the system's
   * thumbnails (a PDF's first page, a document's) are made on main, and the bin's eight at once as the window opened
   * held it for most of a second.
   */
  private previewQueue: Array<{ id: number; path: string }> = []
  private previewBusy = false
  private nextPreview(): void {
    if (this.previewBusy) return
    const next = this.previewQueue.shift()
    if (!next) return
    this.previewBusy = true
    const wait = Math.max(PREVIEW_GAP_MS, PREVIEW_AFTER_START_MS - (Date.now() - startedAt))
    setTimeout(() => {
      void previewFor(next.path)
        .then((preview) => {
          if (!preview) return
          this.previews.set(next.id, preview)
          this.changed()
        })
        .finally(() => {
          this.previewBusy = false
          this.nextPreview()
        })
    }, wait)
  }

  /** The pictures there are so far for these downloads (those not made yet are started, and asked for again later). */
  previewsFor(ids: number[]): Record<number, string> {
    const wanted = ids.slice(0, PAGE_SHOWN)
    this.makePreviews(wanted)
    const out: Record<number, string> = {}
    for (const id of wanted) {
      const p = this.previews.get(id)
      if (p) out[id] = p
    }
    return out
  }

  onChange(l: () => void): void {
    this.changeListeners.push(l)
  }

  onStart(l: (info: DownloadInfo) => void): void {
    this.startListeners.push(l)
  }

  /** Called when a download has finished (completed only), with the page it came from. */
  onComplete(l: (info: DownloadInfo, page: DownloadPage | undefined) => void): void {
    this.doneListeners.push(l)
  }

  /** A better name for a finished download, offered in the downloads page. Nothing on disk changes. */
  suggestName(id: number, name: string): void {
    const info = this.store.value.items.find((d) => d.id === id)
    if (!info || info.state !== 'completed' || name === info.filename) return
    info.suggestedName = name
    this.store.save()
    this.changed(true)
  }

  /** Carry out the offered rename on disk. A name taken in that folder gets " (2)". */
  private acceptName(info: DownloadInfo): void {
    const name = info.suggestedName
    delete info.suggestedName
    if (!name || info.state !== 'completed' || !existsSync(info.savePath)) return
    const target = freeName(dirname(info.savePath), name)
    try {
      renameSync(info.savePath, target)
    } catch (err) {
      console.warn('[downloads] rename failed:', err instanceof Error ? err.message : err)
      return
    }
    info.savePath = target
    info.filename = basename(target)
    this.store.save()
  }

  private changed(now = false): void {
    if (now) {
      if (this.changeTimer) clearTimeout(this.changeTimer)
      this.changeTimer = null
      for (const l of this.changeListeners) l()
    } else if (!this.changeTimer) {
      this.changeTimer = setTimeout(() => this.changed(true), CHANGE_MS)
    }
  }

  /** Where a new download goes: the folder picked in settings, or the system's Downloads if that one has gone. */
  private folder(): string {
    const { downloadDir } = this.settings.get()
    return downloadDir && existsSync(downloadDir) ? downloadDir : app.getPath('downloads')
  }

  /** A free path for `filename` in the download folder ("name (2).png" when it is taken). */
  pathFor(filename: string): string {
    return uniquePath(this.folder(), filename, this.claimed())
  }

  /** The paths of downloads still running (lowercase: Windows paths ignore case). */
  private claimed(): Set<string> {
    return new Set(
      [
        ...[...this.live.values()].map((item) => item.getSavePath()),
        ...[...this.outside.values()].map((o) => o.path)
      ].map((p) => p.toLowerCase())
    )
  }

  /**
   * A file Panes wrote itself (a board export), listed like a finished download: on the shelf, in panes://downloads,
   * and flying to the bin.
   */
  record(savePath: string): void {
    let size: number
    try {
      size = statSync(savePath).size
    } catch {
      return // nothing was written
    }
    const d = this.store.value
    const info: DownloadInfo = {
      id: d.nextId++,
      filename: basename(savePath),
      url: '',
      savePath,
      total: size,
      received: size,
      state: 'completed',
      time: Date.now()
    }
    d.items.unshift(info)
    for (const l of this.startListeners) l(info)
    this.store.save()
    this.changed(true)
    void previewFor(savePath).then((preview) => {
      if (!preview) return
      this.previews.set(info.id, preview)
      this.changed(true)
    })
  }

  /**
   * A file arriving another way (someone in a shared space sending it straight here), listed like a running download:
   * told how far it got, and how it ended. `cancel` is the row's Cancel.
   */
  incoming(
    savePath: string,
    total: number,
    cancel: () => void
  ): { progress: (received: number) => void; end: (ok: boolean) => void } {
    const d = this.store.value
    const info: DownloadInfo = {
      id: d.nextId++,
      filename: basename(savePath),
      url: '',
      savePath,
      total,
      received: 0,
      state: 'progressing',
      time: Date.now()
    }
    d.items.unshift(info)
    this.outside.set(info.id, { path: savePath, cancel })
    for (const l of this.startListeners) l(info)
    this.store.save()
    this.changed(true)
    let at = Date.now()
    let from = 0
    return {
      progress: (received) => {
        info.received = received
        const now = Date.now()
        if (now - at >= 1000) {
          this.speeds.set(info.id, ((received - from) * 1000) / (now - at))
          at = now
          from = received
        }
        this.changed()
      },
      end: (ok) => {
        if (!this.outside.delete(info.id)) return
        this.finish(info, ok ? 'completed' : 'cancelled', ok ? total : info.received)
      }
    }
  }

  private track(item: DownloadItem, page: DownloadPage): void {
    const { downloadAsk } = this.settings.get()
    const suggested = this.pathFor(item.getFilename())
    if (!downloadAsk) {
      item.setSavePath(suggested)
      this.begin(item, page)
      return
    }
    // Not setting a path makes Electron ask with the system's Save As dialog. Nothing is listed (and nothing flies to
    // the bin) until a place is chosen: progress events arrive while the dialog is still open, so the chosen path is
    // what says it has been answered. Cancelling the dialog ends the download with no path, and leaves no trace.
    item.setSaveDialogOptions({ defaultPath: suggested })
    let began = false
    const onProgress = (): void => {
      if (began || !item.getSavePath()) return
      began = true
      item.off('updated', onProgress)
      this.begin(item, page)
    }
    item.on('updated', onProgress)
    item.once('done', (_e, state) => {
      if (began || !item.getSavePath()) return
      this.finish(this.begin(item, page), state, item.getReceivedBytes()) // finished before any progress was seen (a tiny file)
    })
  }

  private begin(item: DownloadItem, page: DownloadPage): DownloadInfo {
    const d = this.store.value
    const savePath = item.getSavePath()
    const info: DownloadInfo = {
      id: d.nextId++,
      filename: basename(savePath),
      url: item.getURL(),
      savePath,
      total: item.getTotalBytes(),
      received: 0,
      state: 'progressing',
      time: Date.now()
    }
    d.items.unshift(info)
    this.live.set(info.id, item)
    this.pages.set(info.id, page)
    for (const l of this.startListeners) l(info)
    this.changed(true)

    item.on('updated', (_e, state) => {
      this.speeds.set(info.id, item.getCurrentBytesPerSecond())
      info.received = item.getReceivedBytes()
      info.total = item.getTotalBytes()
      info.state =
        state === 'interrupted' ? 'interrupted' : item.isPaused() ? 'paused' : 'progressing'
      this.changed()
    })
    item.once('done', (_e, state) => this.finish(info, state, item.getReceivedBytes()))
    this.store.save()
    return info
  }

  private finish(info: DownloadInfo, state: string, received: number): void {
    info.received = received
    info.state =
      state === 'completed' ? 'completed' : state === 'cancelled' ? 'cancelled' : 'interrupted'
    this.live.delete(info.id)
    this.speeds.delete(info.id)
    const openNow =
      info.state === 'completed' && (info.openWhenDone || this.alwaysOpens(info.filename))
    delete info.openWhenDone
    this.store.save()
    this.changed(true)
    const page = this.pages.get(info.id)
    this.pages.delete(info.id)
    if (info.state === 'completed') {
      if (openNow) this.openFile(info)
      for (const l of this.doneListeners) l(info, page)
      this.asked.add(info.id)
      void previewFor(info.savePath).then((preview) => {
        if (!preview) return
        this.previews.set(info.id, preview)
        this.changed(true)
      })
    }
  }

  act(id: number, action: DownloadAction): void {
    const info = this.store.value.items.find((d) => d.id === id)
    if (!info) return
    const item = this.live.get(id)
    if (action === 'accept-name') {
      this.acceptName(info)
      this.changed(true)
    } else if (action === 'dismiss-name') {
      delete info.suggestedName
      this.store.save()
      this.changed(true)
    } else if (action === 'open') {
      // Chrome: a click on one still coming means "open it when it is here"
      if (isActive(info)) this.act(id, 'open-when-done')
      else if (info.state === 'completed') this.openFile(info)
    } else if (action === 'open-when-done') {
      if (!isActive(info)) return
      info.openWhenDone = !info.openWhenDone
      this.store.save()
      this.changed(true)
    } else if (action === 'always-open') {
      if (!canAlwaysOpen(info.filename)) return
      const ext = extensionOf(info.filename)
      const list = this.store.value.alwaysOpen
      this.store.value.alwaysOpen = list.includes(ext)
        ? list.filter((e) => e !== ext)
        : [...list, ext]
      this.store.save()
      this.changed(true)
    } else if (action === 'copy-link') {
      if (info.url) clipboard.writeText(info.url)
    } else if (action === 'menu') this.menu(info)
    else if (action === 'show') shell.showItemInFolder(info.savePath)
    else if (action === 'cancel') {
      item?.cancel()
      this.outside.get(id)?.cancel()
    } else if (action === 'pause') item?.pause()
    else if (action === 'resume' && item?.canResume()) item.resume()
    else if (action === 'retry') {
      if (item?.canResume()) item.resume()
      else if (info.url) {
        this.act(id, 'remove')
        this.session.downloadURL(info.url)
      }
    } else if (action === 'remove') {
      item?.cancel()
      this.outside.get(id)?.cancel()
      this.store.value.items = this.store.value.items.filter((d) => d.id !== id)
      this.previews.delete(id)
      this.notes.delete(id)
      this.store.save()
      this.changed(true)
    }
  }

  /** Whether finished files like this one open by themselves (never a kind that runs code). */
  private alwaysOpens(filename: string): boolean {
    return canAlwaysOpen(filename) && this.store.value.alwaysOpen.includes(extensionOf(filename))
  }

  /** Open a finished file with its app, saying "Opening..." on its row meanwhile (or why it could not). */
  private openFile(info: DownloadInfo): void {
    if (!existsSync(info.savePath)) return this.note(info.id, 'File moved or deleted')
    this.note(info.id, 'Opening...')
    void shell.openPath(info.savePath).then((err) => {
      if (err) this.note(info.id, 'No app here opens this file')
    })
  }

  private note(id: number, text: string): void {
    this.notes.set(id, { text, until: Date.now() + NOTE_MS })
    this.changed(true)
    // the word goes again by itself: the lists are told once it is past
    setTimeout(() => {
      const n = this.notes.get(id)
      if (n && n.until <= Date.now()) {
        this.notes.delete(id)
        this.changed(true)
      }
    }, NOTE_MS + 50)
  }

  /** The download's right-click menu (Chrome's), in its own view over the window so it can reach past the view it was
   *  asked from (the dock, the bar). */
  private menu(info: DownloadInfo): void {
    const win = BrowserWindow.getFocusedWindow() ?? BrowserWindow.getAllWindows()[0]
    if (!win) return
    const items = downloadMenu(info, this.alwaysOpens(info.filename))
    popupMenu(
      win,
      items.map((it) =>
        it === 'separator'
          ? { type: 'separator' as const }
          : {
              label: it.label,
              enabled: it.enabled ?? true,
              ...(it.checked !== undefined && { type: 'checkbox' as const, checked: it.checked }),
              click: () => this.act(info.id, it.action)
            }
      )
    )
  }

  clear(): void {
    this.store.value.items = this.store.value.items.filter((d) => this.live.has(d.id))
    this.previews.clear()
    this.store.save()
    this.changed(true)
  }
}
