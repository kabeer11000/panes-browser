import {
  app,
  BrowserWindow,
  dialog,
  ipcMain,
  net,
  Notification,
  protocol,
  shell,
  webContents,
  type IpcMainInvokeEvent,
  type OpenDialogOptions,
  type Session,
  type WebContents
} from 'electron'
import { is } from '@electron-toolkit/utils'
import { join, normalize } from 'path'
import { pathToFileURL } from 'url'
import { INTERNAL_PAGES } from '@shared/settings'
import { normalizeOrigin } from '@shared/passwords'
import type {
  ClearKind,
  DownloadAction,
  ImportItem,
  LoginInput,
  MemoryStats,
  Space,
  SpacePatch
} from '@shared/types'
import type { TabDump } from '@shared/dumps'
import type { OpenItem } from '@shared/types'
import type { TorStatus } from '@shared/tor'
import type { PageTheme } from '@shared/pageTheme'
import { appVersion, rolledBackVersion } from './layers'
import type { DownloadManager } from './downloads'
import type { Importer } from './importer'
import type { PasswordExport } from './passwordExport'
import { PasswordGuide } from './passwordGuide'
import type { BookmarkStore, HistoryStore } from './history'
import { newPassword, type PasswordStore } from './passwords'
import { isPermKind, originOf } from '@shared/permissions'
import type { PermissionStore } from './permissions'
import { flushAllStores } from './store'
import type { SettingsStore } from './settings'
import type { UpdateManager } from './updater'
import { serverOrigin } from '@shared/share/servers'

/** Must run before app is ready. */
export function registerInternalScheme(): void {
  protocol.registerSchemesAsPrivileged([
    { scheme: 'panes', privileges: { standard: true, secure: true, supportFetchAPI: true } },
    // tabs' pictures for the window (TabManager.thumbFor): CORS so the board can read them back into its small copies
    {
      scheme: 'panes-thumb',
      privileges: { standard: true, secure: true, supportFetchAPI: true, corsEnabled: true }
    },
    // sites' icons for the window, kept on disk (main/favicons.ts)
    { scheme: 'panes-icon', privileges: { standard: true, secure: true, supportFetchAPI: true } }
  ])
}

const STANDALONE: Record<string, string> = { error: '/error.html', welcome: '/welcome.html' }

/** panes://<page> serves the internal renderer entry; other paths are its assets. */
export function serveInternalPages(session: Session): void {
  const root = join(__dirname, '../renderer')
  session.protocol.handle('panes', (req) => {
    const url = new URL(req.url)
    // panes://error (a failed load) and panes://welcome (first run) have entries of their own, not the settings shell
    const own = STANDALONE[url.hostname]
    // panes://reader is drawn by the same entry as the settings pages (see internal/main.tsx)
    if (
      !own &&
      url.hostname !== 'reader' &&
      !(INTERNAL_PAGES as readonly string[]).includes(url.hostname)
    ) {
      return new Response('Not found', { status: 404 })
    }
    const entry = own ?? '/internal.html'
    const rel = url.pathname === '/' || url.pathname === '' ? entry : url.pathname
    const dev = process.env['ELECTRON_RENDERER_URL']
    if (is.dev && dev) return net.fetch(dev + rel + url.search) // keep ?import and friends, or Vite serves raw files instead of modules
    const file = normalize(join(root, rel))
    if (!file.startsWith(root)) return new Response('Forbidden', { status: 403 })
    return net.fetch(pathToFileURL(file).toString())
  })
}

interface Deps {
  updater: UpdateManager
  settings: SettingsStore
  permissions: PermissionStore
  history: HistoryStore
  bookmarks: BookmarkStore
  openMany: (items: OpenItem[]) => number
  dumps: {
    list: () => TabDump[]
    save: (close: boolean) => TabDump | null
    open: (id: number) => void
    rename: (id: number, name: unknown) => void
    remove: (id: number) => void
  }
  tor: {
    status: () => TorStatus
    start: (snowflake: boolean) => Promise<void>
    stop: () => void
    newTab: () => void
    newPrivateTab: () => void
  }
  downloads: DownloadManager
  passwords: PasswordStore
  importer: Importer
  passwordExport: PasswordExport
  spaces: {
    list: () => Space[]
    activeId: () => number
    create: () => Space
    update: (id: number, patch: SpacePatch) => void
    remove: (id: number) => void
  }
  memory: { stats: () => MemoryStats; free: () => number }
  onboardingDone: () => void
  feedback: () => void
  defaultBrowser: { status: () => boolean; request: () => void }
  clearBrowsingData: (kinds: ClearKind[], sinceMs: number | null) => Promise<void>
}

/** Panes' settings-shell pages (settings, history...), the ones that wear the window's colours. */
function isShellPage(url: string): boolean {
  if (!url.startsWith('panes://')) return false
  try {
    return (INTERNAL_PAGES as readonly string[]).includes(new URL(url).hostname)
  } catch {
    return false
  }
}

/**
 * The colours a panes:// page wears, worked out for that page (index.ts): a page in a tab wears its tab's (its space's
 * light or dark, or its private or Tor kind's), never the window's of the moment; a page in Panes' own windows wears
 * the window's. Its mode is always light or dark, never 'system': the page's own prefers-color-scheme follows the
 * window, which goes dark for a private or Tor tab in front.
 */
let pageThemeNow: ((wc: WebContents | null) => PageTheme) | null = null
export function setPageThemeSource(fn: (wc: WebContents | null) => PageTheme): void {
  pageThemeNow = fn
}
const pageThemeOf = (wc: WebContents | null): PageTheme =>
  pageThemeNow?.(wc) ?? { mode: 'system', vars: {} }

/**
 * Colours changed (a space, its mode, the system's, the accent, the kind of page in front): every open
 * settings-shell page is told its own again (a page whose colours did not change sets the same values).
 */
export function pushPageThemes(): void {
  if (!pageThemeNow) return
  for (const wc of webContents.getAllWebContents())
    if (!wc.isDestroyed() && isShellPage(wc.getURL())) wc.send('int:theme', pageThemeOf(wc))
}

/** Tell every open panes:// page that something it shows changed, so it reads it again instead of polling. */
export function notifyInternalPages(channel: string): void {
  for (const wc of webContents.getAllWebContents()) {
    if (!wc.isDestroyed() && wc.getURL().startsWith('panes://')) wc.send(channel)
  }
}

/** An IPC handler for panes:// pages: it refuses callers that are not on the panes:// scheme. */
export function handleInternal<A extends unknown[], R>(
  channel: string,
  fn: (...args: A) => R | Promise<R>
): void {
  ipcMain.handle(channel, (e: IpcMainInvokeEvent, ...args: unknown[]) => {
    if (!e.senderFrame?.url.startsWith('panes://')) throw new Error('forbidden')
    return fn(...(args as A))
  })
}

/** IPC for panes:// pages. Every handler refuses callers that are not on the panes:// scheme. */
export function registerInternalIpc(d: Deps): void {
  /** The steps beside another browser while it exports its passwords (passwordGuide.ts). */
  const passwordGuide = new PasswordGuide()
  const handle = handleInternal

  handle('int:update-state', () => d.updater.get())
  handle('int:update-check', () => d.updater.check())
  handle('int:update-install', () => void d.updater.install())
  handle('int:feedback', () => d.feedback())
  handle('int:about', () => ({
    version: appVersion(),
    rolledBackFrom: rolledBackVersion(),
    electron: process.versions.electron,
    chrome: process.versions.chrome,
    node: process.versions.node,
    platform: process.platform,
    arch: process.arch,
    quic: !app.commandLine.hasSwitch('disable-quic')
  }))
  handle('int:history-list', (q: string, limit: number, offset: number) =>
    d.history.list(String(q), Math.min(500, Number(limit) || 100), Math.max(0, Number(offset) || 0))
  )
  handle('int:history-remove', (id: number) => d.history.remove(id))
  handle('int:history-remove-many', (ids: number[]) =>
    d.history.removeMany(Array.isArray(ids) ? ids.filter((i) => Number.isInteger(i)) : [])
  )
  handle('int:open-many', (items: unknown) =>
    d.openMany(Array.isArray(items) ? (items as OpenItem[]) : [])
  )
  handle('int:bookmarks-list', () => d.bookmarks.list())
  handle('int:bookmark-remove', (id: number) => d.bookmarks.remove(id))
  handle('int:tor-status', () => d.tor.status())
  handle('int:tor-start', (snowflake: unknown) => d.tor.start(snowflake === true))
  handle('int:tor-stop', () => d.tor.stop())
  handle('int:tor-new-tab', () => d.tor.newTab())
  handle('int:private-new-tab', () => d.tor.newPrivateTab())
  handle('int:touchpad-settings', () => shell.openExternal('ms-settings:devices-touchpad'))
  handle('int:dumps-list', () => d.dumps.list())
  handle('int:dump-save', (close: unknown) => d.dumps.save(close === true))
  handle('int:dump-open', (id: number) => d.dumps.open(Number(id)))
  handle('int:dump-rename', (id: number, name: unknown) => d.dumps.rename(Number(id), name))
  handle('int:dump-remove', (id: number) => d.dumps.remove(Number(id)))
  handle('int:downloads-list', () => d.downloads.view(false))
  handle('int:download-action', (id: number, action: DownloadAction) => d.downloads.act(id, action))
  // a shared-spaces server typed in Settings: whether it answers as one (share/server's /health)
  handle('int:check-share-server', async (raw: unknown) => {
    const origin = typeof raw === 'string' ? serverOrigin(raw) : null
    if (!origin) return null
    try {
      const res = await fetch(`${origin}/health`, { signal: AbortSignal.timeout(6000) })
      return res.ok && (await res.text()).trim() === 'ok' ? origin : null
    } catch {
      return null
    }
  })
  handle('int:pick-download-dir', async () => {
    const win = BrowserWindow.getFocusedWindow()
    const opts: OpenDialogOptions = {
      title: 'Download folder',
      defaultPath: d.settings.get().downloadDir ?? app.getPath('downloads'),
      properties: ['openDirectory', 'createDirectory']
    }
    const { canceled, filePaths } = await (win
      ? dialog.showOpenDialog(win, opts)
      : dialog.showOpenDialog(opts))
    if (canceled || !filePaths[0]) return null
    d.settings.setDownloadDir(filePaths[0])
    return filePaths[0]
  })
  handle('int:download-previews', (ids: unknown) =>
    d.downloads.previewsFor(Array.isArray(ids) ? ids.filter(Number.isInteger) : [])
  )
  // (the page asking: its colours are its tab's, see setPageThemeSource)
  ipcMain.handle('int:settings-get', (e) => {
    if (!e.senderFrame?.url.startsWith('panes://')) throw new Error('forbidden')
    const t = pageThemeOf(e.sender)
    return { ...d.settings.get(), scheme: t.mode, chromeVars: t.vars }
  })
  // the same, synchronously, for the preload to put on <html> before the page first paints (shared/pageTheme.ts).
  // Only the settings-shell pages: reader, error and welcome keep their own colours.
  ipcMain.on('int:theme-sync', (e) => {
    e.returnValue = isShellPage(e.senderFrame?.url ?? '') ? pageThemeOf(e.sender) : null
  })
  handle('int:perms-list', () => d.permissions.list())
  handle('int:perm-set', (origin: unknown, kind: unknown, decision: unknown) => {
    const o = typeof origin === 'string' ? originOf(origin) : null
    if (!o || !isPermKind(kind)) return
    d.permissions.set(o, [kind], decision === 'allow' || decision === 'block' ? decision : null)
  })
  handle('int:perm-remove', (origin: unknown, kind: unknown) => {
    if (isPermKind(kind)) d.permissions.remove(String(origin), kind)
  })
  handle('int:perms-reset', () => d.permissions.reset())
  handle('int:memory-stats', () => d.memory.stats())
  handle('int:memory-free', () => d.memory.free())
  handle('int:default-status', () => d.defaultBrowser.status())
  handle('int:default-request', () => d.defaultBrowser.request())
  handle('int:onboarding-done', () => d.onboardingDone())
  handle('int:restart', () => {
    flushAllStores() // exit() skips before-quit, and writes are delayed: save what was just chosen
    app.relaunch()
    app.exit(0)
  })
  handle('int:settings-set', (patch: object) => d.settings.update(patch))
  handle('int:spaces-list', () => d.spaces.list())
  handle('int:space-create', () => d.spaces.create())
  handle('int:space-update', (id: number, patch: SpacePatch) => d.spaces.update(id, patch))
  handle('int:space-delete', (id: number) => d.spaces.remove(id))
  handle('int:passwords-list', () => d.passwords.list())
  handle('int:password-reveal', (id: number) => d.passwords.password(id))
  handle('int:password-save', (login: LoginInput) => {
    const origin = normalizeOrigin(String(login.origin))
    return origin
      ? d.passwords.upsert(origin, String(login.username), String(login.password)) !== null
      : false
  })
  handle('int:password-edit', (id: number, username: string, password: string) =>
    d.passwords.edit(id, String(username), String(password))
  )
  handle('int:password-remove', (id: number) => d.passwords.remove(id))
  handle('int:passwords-import', (csv: string) => d.passwords.importCsv(String(csv)))
  handle('int:passwords-export', () => d.passwords.exportCsv())
  handle('int:password-generate', () => newPassword())
  handle('int:import-sources', () => d.importer.sources())
  handle('int:import-run', (sourceId: unknown, profileDir: unknown, items: unknown) =>
    d.importer.run(
      String(sourceId),
      String(profileDir),
      Array.isArray(items) ? (items as ImportItem[]) : []
    )
  )
  // importAll streams per-source progress back to the page that called it, so this one needs the sender
  ipcMain.handle(
    'int:import-everything',
    (e: IpcMainInvokeEvent, items: unknown, only: unknown) => {
      if (!e.senderFrame?.url.startsWith('panes://')) throw new Error('forbidden')
      const sender = e.sender
      return d.importer.importAll(
        Array.isArray(items) ? (items as ImportItem[]) : [],
        (p) => {
          if (!sender.isDestroyed()) sender.send('int:import-progress', p)
        },
        Array.isArray(only) ? only.map(String) : undefined
      )
    }
  )
  handle('int:import-passwords-file', () => d.importer.passwordsFile())
  ipcMain.handle('int:passwords-from', (e: IpcMainInvokeEvent, sourceId: unknown) => {
    if (!e.senderFrame?.url.startsWith('panes://')) throw new Error('forbidden')
    const sender = e.sender
    const id = String(sourceId)
    const started = d.passwordExport.start(id, (r) => {
      // the guide beside the other browser says how it went, then goes
      passwordGuide.update(
        r.timedOut ? { kind: 'timeout' } : { kind: 'imported', added: r.added, deleted: r.deleted }
      )
      if (!sender.isDestroyed()) return sender.send('int:passwords-imported', r)
      // the page that asked is gone (the welcome tab closed on finish): the person still hears how it went
      if (!r.timedOut && Notification.isSupported())
        new Notification({
          title: r.added ? `${r.added} passwords imported` : 'No new passwords imported',
          body: r.deleted
            ? 'The exported file was deleted from Downloads.'
            : 'Delete the exported file in Downloads: it holds your passwords in plain text.'
        }).show()
    })
    // the browser opened at its export page: its steps, in a small window on top beside it
    void started.then((r) => r.status === 'opened' && passwordGuide.open(id))
    return started
  })
  // a finished download dragged out of the Downloads page: the system's drag, with the file (as the dock's)
  ipcMain.on('int:download-drag', (e, id: unknown) => {
    if (!e.senderFrame?.url.startsWith('panes://') || typeof id !== 'number') return
    void d.downloads.dragItem(id).then((item) => {
      if (item && !e.sender.isDestroyed()) e.sender.startDrag(item)
    })
  })
  ipcMain.on('int:passwords-watch-cancel', (e) => {
    if (!e.senderFrame?.url.startsWith('panes://')) return
    d.passwordExport.cancel()
    passwordGuide.close()
  })
  handle('int:import-passwords-delete', () => d.importer.deletePasswordsFile())
  handle('int:import-bookmarks-file', () => d.importer.bookmarksFile())
  handle('int:clear-data', (kinds: ClearKind[], sinceMs: number | null) =>
    d.clearBrowsingData(kinds, sinceMs)
  )
}
