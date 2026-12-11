import { gotLock } from './singleInstance' // first: see there
import { flushTrace, mark } from './startupTrace'
import {
  app,
  BrowserWindow,
  clipboard,
  dialog,
  ipcMain,
  nativeTheme,
  powerMonitor,
  screen,
  session,
  shell,
  webContents
} from 'electron'
import type { CaptureKind } from '@shared/capture'
import { parseWorkerNote } from '@shared/swNotify'
import { isFormatKey } from '@shared/noteMarks'
import {
  MAC_BUTTONS_RIGHT_ARG,
  MAC_BUTTONS_X,
  macButtonsRight,
  macButtonsY
} from '@shared/macButtons'
import { createServer } from 'http'
import { existsSync, statSync } from 'fs'
import { pathToFileURL } from 'url'
import type { AddressInfo } from 'net'
import { readFileSync, writeFileSync } from 'fs'
import { join } from 'path'
import { electronApp, optimizer, is } from '@electron-toolkit/utils'
import { DEFAULT_SETTINGS, type InternalPage } from '@shared/settings'
import { originOf } from '@shared/permissions'
import { privateTabsWarning } from '@shared/update'
import {
  DIALOG_TEXT_MAX,
  dialogAllowed,
  dialogAnswered,
  dialogResult,
  NO_PACE,
  type DialogPace
} from '@shared/jsDialogs'
import { linksFromArgv } from '@shared/launch'
import type { Edge } from '@shared/layout'
import type { ClearKind, Rect, SpacePatch } from '@shared/types'
import { Adblock } from './adblock'
import { YouTube } from './youtube'
import { applyPerformance, offscreenTest, runningMode } from './performance'
import { registerUiFx } from './uiFx'
import { PowerWatch } from './power'
import { uiEffects } from '@shared/power'
import { registerSitePrefs } from './sitePrefs'
import { FindFloat } from './findFloat'
import { loadAi } from './ai/sdk'
import { rewriteClientHints } from './identity'
import { torIdentity } from '@shared/identity'
import { guardPrivateSession, kindSites } from './privateSessions'
import { DownloadManager } from './downloads'
import { BookmarkStore, HistoryStore } from './history'
import { compactInWorker } from './historyCompactor'
import { Importer } from './importer'
import { PasswordExport } from './passwordExport'
import { DumpStore } from './dumps'
import { FaviconCache } from './favicons'
import { TorManager } from './tor'
import { chromeVars } from '@shared/color'
import { KIND_THEME, WELCOME_THEME } from '@shared/tabkind'
import { registerDock } from './dock'
import { registerTabCard } from './tabcard'
import { setChromeThemeSource } from './chromeTheme'
import type { TabKind } from '@shared/tabkind'
import { remoteSuggestAllowed } from '@shared/privacy'
import { PasswordStore, registerPasswordIpc } from './passwords'
import { FormDataStore, registerFormData } from './formData'
import {
  notifyInternalPages,
  pushPageThemes,
  registerInternalIpc,
  setPageThemeSource,
  registerInternalScheme,
  serveInternalPages
} from './internal'
import icon from '../../resources/icon.png?asset'
import { PermissionManager, PermissionStore } from './permissions'
import { AskSelection } from './askSelection'
import { CircleSearch } from './circle'
import { Reader } from './reader'
import { continueReading, habits, pickBoards, type SmartNewTab } from '@shared/newtab'
import { SitePanel } from './sitePanel'
import { PrintDialog } from './print'
import { forgetCertificates, SiteSettings, watchCertificates } from './sites'
import { SettingsStore } from './settings'
import { registerPrefetch } from './prefetch'
import { OfflineCopies } from './offlineCopies'
import { SpaceStore } from './spaces'
import { UpdateManager } from './updater'
import { appVersion, noteLayerHealthy } from './layers'
import { Suggester } from './suggest'
import { registerAi } from './ai/ipc'
import { registerCanvas } from './ai/canvas'
import { WidgetAlarms } from './widgetAlarms'
import { media } from './ai/automation'
import { addFileToBoard } from './ai/canvasAssistant'
import { flushAllStores, flushOnQuit } from './store'
import { askMenu, showEditMenu } from './contextMenu'
import { popupMenu, prepareMenus } from './menuFloat'
import { registerBackdrop } from './backdrop'
import { TabManager } from './tabs'
import { PRELOAD_IDLE_S } from './tabs/common'
import { registerTouchpad } from './touchpad'
import { NavGestures } from './gestures'
import { registerMacButtons } from './macButtons'
import { askDevicesWith, installBluetoothPicker, installDevicePickers } from './devices'
import { registerPopupBlocker } from './popups'
import { forgetCertExceptions, installCertBypass } from './certs'
import { registerScreenTimeIpc, ScreenTimeService } from './screenTime'
import { parseShareData, type ShareData } from '@shared/webShare'
import { registerShare, SHARE_RELAY } from './share'
import { registerReceived } from './received'
import { totalmem } from 'os'
import { availableMemory, watchAvailableMemory } from './availableMemory'
import { memoryRoomy } from '@shared/memory'
import { registerOffscreenInput } from './offscreenPage'
import { countBoot, countIpc, countScreen, countSite, startUsage } from './usage'
import { startCrashDumps, watchProcesses, watchWindow } from './processLog'
import { parseShareFacts } from '@shared/ai/canvasMenu'
import { paneHeadAt, stepPaneHead } from '@shared/paneHead'

mark('modules') // every import above has run
applyPerformance() // Chromium's switches only count before the app is ready
startCrashDumps() // before ready too, so every process is covered (kept locally, never uploaded)
countIpc() // before any register* call (usage statistics, only counted when the person said yes)

/** Where links and files handed to Panes go once its window exists; until then they wait in `pending`. */
let openLinks: ((urls: string[]) => void) | null = null
const pending: string[] = []
const fromCommandLine = (argv: readonly string[]): string[] =>
  linksFromArgv(
    argv,
    (p) => pathToFileURL(p).toString(),
    (p) => {
      try {
        return existsSync(p) && statSync(p).isFile()
      } catch {
        return false
      }
    }
  )
/** Whole numbers from a value that came over IPC; anything else is dropped. */
const numbers = (v: unknown): number[] => (Array.isArray(v) ? v.filter(Number.isInteger) : [])

const deliver = (urls: string[]): void => {
  if (urls.length === 0) return
  if (openLinks) openLinks(urls)
  else pending.push(...urls)
}

/** Whether Panes is what the system opens web links with. */
const isDefaultBrowser = (): boolean =>
  app.isDefaultProtocolClient('http') && app.isDefaultProtocolClient('https')

/** Ask the system to make Panes the default; Windows will not let an app decide this alone, so show its page. */
function requestDefaultBrowser(): void {
  if (!app.isPackaged) return // a development build would register the wrong program
  app.setAsDefaultProtocolClient('http')
  app.setAsDefaultProtocolClient('https')
  if (process.platform === 'win32') {
    void shell.openExternal('ms-settings:defaultapps?registeredAppUser=Panes')
  }
}
registerInternalScheme()

/**
 * The user agent every page sees: Chromium's own, without the Electron and app-name tokens (Snapchat, Google sign-in
 * and others refuse a browser that names Electron), with only the major version, as Chrome reduces it.
 */
function chromeUserAgent(): string {
  return (
    app.userAgentFallback
      .replace(/\sElectron\/\S+/, '')
      .replace(new RegExp(`\\s${app.getName()}\\/\\S+`, 'i'), '')
      // Chrome shows only its major version in the user agent ("Chrome/152.0.0.0"); the rest is in client hints
      .replace(/Chrome\/(\d+)\.\d+\.\d+\.\d+/, 'Chrome/$1.0.0.0')
  )
}

/** See offscreenTest: left of the leftmost screen, and showing or focusing it never takes the foreground. */
function parkOffscreen(win: BrowserWindow): void {
  const left = Math.min(...screen.getAllDisplays().map((d) => d.bounds.x))
  win.setPosition(left - win.getBounds().width - 200, 0)
  win.show = () => win.showInactive()
  win.focus = () => undefined
  // focusing a page view activates its window on Windows: unfocusable, nothing here can take the foreground
  win.setFocusable(false)
}

// Camera/mic are allowed so video calls work; location, notifications etc. are denied until there is a prompt UI.
function createWindow(): void {
  const isMac = process.platform === 'darwin'
  mark('window-start')
  const win = new BrowserWindow({
    width: 1400,
    height: 900,
    minWidth: 720,
    minHeight: 480,
    show: false,
    icon,
    // opaque, no Mica: a see-through window costs compositing memory and work under every frame. Its colour is only
    // seen before the interface paints (the interface paints its own background, see --bg)
    backgroundColor: isMac ? '#00000000' : nativeTheme.shouldUseDarkColors ? '#14141a' : '#eeeef4',
    ...(isMac
      ? {
          titleBarStyle: 'hidden' as const,
          vibrancy: 'under-window' as const,
          // the default sidebar's place until the interface says where its bar is (win:buttons)
          trafficLightPosition: {
            x: MAC_BUTTONS_X,
            y: macButtonsY('sidebar', { s: 1, d: 1, addr: 1 })
          }
        }
      : { frame: false }),
    webPreferences: {
      preload: join(__dirname, '../preload/index.js'),
      sandbox: true,
      // the buttons are at the right in a right-to-left language: the interface leaves room there instead
      additionalArguments: isMac && macButtonsRight(app.getLocale()) ? [MAC_BUTTONS_RIGHT_ARG] : []
    }
  })
  if (offscreenTest) parkOffscreen(win)
  watchWindow(win)
  // The interface page is asked for now, not after everything below has been set up: its own process starts, loads
  // and runs React while this one goes on setting up. Safe because nothing the page sends (IPC) or the window emits
  // (ready-to-show, did-finish-load) is handled before this function returns, by which time every handler exists.
  // Debugging Panes itself (Settings): the page starts React Scan before React when its address says so. Read from the
  // file, as the settings store is not up yet; a change later reloads the page (see below).
  const loadUi = (debug: boolean): void => {
    const query = debug ? '?debug=1' : ''
    if (is.dev && process.env['ELECTRON_RENDERER_URL']) {
      void win.loadURL(process.env['ELECTRON_RENDERER_URL'] + query)
    } else {
      void win.loadFile(
        join(__dirname, '../renderer/index.html'),
        debug ? { query: { debug: '1' } } : {}
      )
    }
  }
  let uiDebug = false
  try {
    uiDebug =
      JSON.parse(readFileSync(join(app.getPath('userData'), 'settings.json'), 'utf8'))
        ?.debugPanes === true
  } catch {
    // no settings yet: off
  }
  loadUi(uiDebug)
  mark('page-requested')

  // every other session and worker too: nothing Panes loads names Electron
  app.userAgentFallback = chromeUserAgent()
  const tabSession = session.fromPartition('persist:panes')
  // languages only: Chromium adds the q-values itself (given them too, the header read "en;q=0.9;q=0.9")
  tabSession.setUserAgent(chromeUserAgent(), 'en-US,en')
  rewriteClientHints(tabSession, chromeUserAgent(), () => settings.get().privacySignal)
  serveInternalPages(tabSession)
  // Spell check follows the system language; if that is not one it has a dictionary for, use English.
  if (tabSession.getSpellCheckerLanguages().length === 0)
    tabSession.setSpellCheckerLanguages(['en-US'])

  // Private tabs: an in-memory session (no `persist:` prefix), set up like the main one but never saving anything.
  const privateSession = session.fromPartition('private')
  privateSession.setUserAgent(chromeUserAgent(), 'en-US,en')
  rewriteClientHints(privateSession, chromeUserAgent(), () => settings.get().privacySignal)
  serveInternalPages(privateSession)
  guardPrivateSession(privateSession, 'private')

  // Tor tabs: another in-memory session, whose only way out is Tor's local proxy. Until Tor is up (and after it
  // stops) the proxy points nowhere, so a Tor tab can fail but can never go out directly.
  const tor = new TorManager()
  const torSession = session.fromPartition('tor')
  // one identity for every Panes Tor user (shared/identity.ts torIdentity), from the very first request
  const torId = torIdentity(process.versions.chrome)
  torSession.setUserAgent(torId.userAgent, torId.acceptLanguage)
  rewriteClientHints(torSession, chromeUserAgent(), () => settings.get().privacySignal, torId)
  serveInternalPages(torSession)
  guardPrivateSession(torSession, 'tor')
  const DEAD_PROXY = 'socks5://127.0.0.1:1'
  // `<-loopback>`: Chromium otherwise sends localhost and 127.0.0.1 straight past any proxy, so a Tor page could
  // reach services on this computer (privateSessions.ts refuses the local network outright as well)
  const NO_BYPASS = '<-loopback>'
  void torSession.setProxy({ proxyRules: DEAD_PROXY, proxyBypassRules: NO_BYPASS })
  tor.onChange((st) => {
    // Tor tabs waiting on Tor load only once the proxy is pointing at it.
    void torSession
      .setProxy({
        proxyRules: st.state === 'ready' ? `socks5://127.0.0.1:${tor.socksPort}` : DEAD_PROXY,
        proxyBypassRules: NO_BYPASS
      })
      .then(() => tabs.torChanged())
  })

  // Login pages would otherwise open the Windows passkey dialog by themselves as they load (shared/passkeys.ts).
  for (const s of [tabSession, privateSession, torSession])
    s.registerPreloadScript({ type: 'frame', filePath: join(__dirname, '../preload/frame.js') })

  const settings = new SettingsStore()
  const history = new HistoryStore(compactInWorker)
  const bookmarks = new BookmarkStore()
  const downloads = new DownloadManager(tabSession, settings)
  downloads.attachUnlisted(privateSession)
  downloads.attachUnlisted(torSession)
  // a tab opened only to fetch a file closes once the download starts (tabs is made below; it is there by then)
  for (const s of [tabSession, privateSession, torSession])
    s.on('will-download', (e, _item, wc) => {
      if (!e.defaultPrevented) setImmediate(() => tabs.downloadStarted(wc))
    })
  downloads.refuse = () => tabs.refuseDrivenDownload()
  const passwords = new PasswordStore()
  const passwordPopover = registerPasswordIpc(win, passwords)
  // tabs is made below; it is there by the time a page asks
  passwordPopover.live = (wc) => tabs.isLiveShared(wc)
  const adblock = new Adblock(tabSession)
  adblock.attach(privateSession)
  // a private tab's ad blocker exceptions are its own, in memory (main/privateSessions.ts)
  adblock.listsFor = (s) => (s === privateSession ? kindSites.of('private') : null)
  adblock.configure(settings.get())
  // YouTube's in-page ad defences and options go wherever the blocker does (not into Tor tabs).
  const youtube = new YouTube(settings, adblock)
  youtube.attach(tabSession)
  youtube.attach(privateSession)
  // on battery, the processor held back, locked, integrated graphics: Panes does less (main/power.ts)
  const power = new PowerWatch(() => settings.get().savePowerOnBattery)
  settings.onChange(() => power.recheck())
  // efficient mode and frosted glass, on every one of Panes' own pages (uiFx.ts); saving power lightens them too
  const uiFx = registerUiFx(() => ({
    ...uiEffects({
      efficient: runningMode() === 'efficient',
      lightFx: power.plan().lightFx,
      glass: settings.get().frostedGlass
    }),
    gpu: power.plan().gpu,
    tips: settings.get().tooltips,
    keys: settings.get().menuShortcuts,
    // efficient mode turns Panes' own animations off, as it does frosted glass
    motion: (settings.get().animations ?? true) && runningMode() !== 'efficient'
  }))
  // animations off and blur off reach websites too (not Tor's), and every page is told the space's light or dark, never
  // the dark the window wears for a private or Tor tab (main/sitePrefs.ts). `spaces` is made below, before any page.
  const sitePrefs = registerSitePrefs([tabSession, privateSession], torSession, () => ({
    // efficient mode: sites told to calm their motion and their blur turned off (stopping their animations outright
    // stays its own choice: it can change how a site behaves)
    motion: (settings.get().animations ?? true) && runningMode() !== 'efficient',
    siteMotion: settings.get().websiteAnimations ?? true,
    blur: (settings.get().websiteBlur ?? true) && runningMode() !== 'efficient',
    mode: spaces.pageMode(),
    systemDark: spaces.systemDark()
  }))
  settings.onChange((s) => {
    uiFx.refresh()
    sitePrefs.refresh()
    pushPageThemes() // the accent, worn by the open panes:// pages too
    if (s.debugPanes !== uiDebug) {
      uiDebug = s.debugPanes
      if (!uiDebug && win.webContents.isDevToolsOpened()) win.webContents.closeDevTools()
      loadUi(uiDebug) // React Scan only starts before React: the interface reloads (tabs are kept)
    }
    adblock.configure(s)
    youtube.update()
    tabs.applyDarkening()
    tabs.sweepMemory() // a stricter memory setting applies at once, not at the next sweep
    if (!win.isDestroyed()) win.webContents.send('settings:changed', s)
  })

  const spaces = new SpaceStore()
  const suggester = new Suggester({ history, bookmarks, settings })
  const dumps = new DumpStore()
  // sites' icons, kept on disk so they show at once after a restart (fetched as a normal tab would)
  const favicons = new FaviconCache((url) =>
    tabSession.fetch(url, { signal: AbortSignal.timeout(10_000) })
  )
  session.defaultSession.protocol.handle('panes-icon', (req) => favicons.serve(req.url))
  // a page failing for want of a network shows its saved copy (offlineCopies.ts); watching starts before any tab
  // exists, and `tabs` is made just below (it is there before any page can fail)
  const offline = new OfflineCopies({
    win,
    tabSession,
    saved: () => tabs.savedPages(),
    relayout: () => tabs.refresh()
  })
  const tabs = new TabManager(win, tabSession, privateSession, {
    settings,
    favicons,
    history,
    bookmarks,
    spaces,
    dumps,
    tor,
    torSession,
    chromeUa: chromeUserAgent(),
    icon
  })
  new FindFloat(win, tabs) // Ctrl+F in the tab view: a bar over the page's top right (findFloat.ts)

  const ai = registerAi({
    settings,
    tabs,
    history,
    downloads,
    holdBackground: () => power.plan().holdBackgroundAi
  })
  tabs.setRestSoon(() => power.plan().restSoon)
  power.onChange(() => uiFx.refresh())
  // the local AI servers count against Panes' own memory limit, and go first when it is passed
  tabs.setOutsideMemory({
    mb: () => ai.runtime.memoryMb(),
    relieve: () => ai.runtime.relieve(false)
  })
  // files from a shared space's room, opened in a tab: sandboxed (CanvasContent.serveShared)
  tabSession.protocol.handle('panes-shared', (req) => ai.content.serveShared(req.url))
  suggester.setSemantic((q, exclude) => ai.features.semantic(q, exclude))
  registerTouchpad()
  const gestures = new NavGestures(win, tabs, settings)
  const canvas = registerCanvas({
    win,
    tabs,
    index: ai.index,
    router: ai.router,
    history,
    downloads,
    settings,
    content: ai.content
  })
  // shared spaces: a board saved here goes to its room; one changed there comes back (main/share.ts)
  const share = registerShare({
    files: ai.content,
    win,
    spaces,
    canvas,
    refresh: () => tabs.refresh(),
    createSpace: () => tabs.createSpace(),
    tabTitle: (id) => tabs.tabTitle(id),
    tabUrl: (id, spaceId) => tabs.tabUrl(id, spaceId),
    tabsOf: (spaceId) =>
      tabs
        .canvasTabs(spaceId)
        .filter((t) => !t.private && !t.tor)
        .map(({ id, url }) => ({ id, url })),
    thumbOf: (id) => tabs.thumbOf(id),
    thumbAt: (id) => tabs.thumbAt(id),
    setLiveShared: (id, on) => tabs.setLiveShared(id, on),
    liveInfo: (id) => tabs.liveInfo(id),
    remoteInput: (id, ev) => tabs.remoteInput(id, ev),
    pointerIn: (id) => tabs.pointerIn(id),
    cursorIn: (id) => tabs.liveCursor(id),
    videoIn: (id) => tabs.liveVideo(id),
    setLiveAspect: (id, aspect) => tabs.setLiveAspect(id, aspect),
    askDrive: (name, color) => permissionManager.askDrive(name, color),
    servers: () => {
      const s = settings.get()
      return {
        newServer: s.shareServer,
        known: s.shareServersKnown,
        policy: s.shareServerPolicy,
        turn: s.shareTurn
      }
    },
    rememberServer: (origin) =>
      settings.update({ shareServersKnown: [...settings.get().shareServersKnown, origin] }),
    confirm: (c) => permissionManager.confirm(c),
    openBoard: (id) => {
      if (win.isDestroyed()) return
      if (win.isMinimized()) win.restore()
      win.show()
      win.focus()
      if (id !== spaces.activeId()) tabs.switchSpace(id)
      if (!tabs.inCanvas()) win.webContents.send('ui:command', 'toggle-canvas')
    }
  })
  canvas.onSave = (spaceId, state) => share.onLocalSave(spaceId, state)
  // an invite link, however it is opened (typed, clicked, from another app): the space is joined and shown
  tabs.inviteHandler = (url) => {
    if (!share.isInvite(url)) return false
    void share.join(url).then((id) => id !== null && tabs.switchSpace(id))
    return true
  }
  share.init()
  // live tab sharing from the tab itself (not only the board's card menu): a space not shared yet is shared first,
  // its invite link copied, so one click is all it takes
  tabs.liveMenu = (tabId, spaceId) => {
    const space = spaces.get(spaceId)
    if (!space) return null
    if (share.liveTabOf(spaceId) === tabId)
      return { label: 'Stop presenting', click: () => share.showLive(spaceId, null) }
    if (space.shared) return { label: 'Present live', click: () => share.showLive(spaceId, tabId) }
    return {
      label: 'Present live (shares this space, copies the invite link)',
      click: () => {
        const link = share.start(spaceId)
        if (!link) return
        clipboard.writeText(link)
        share.showLive(spaceId, tabId)
      }
    }
  }
  powerMonitor.on('resume', () => share.wake())
  // board timers and reminders notify from here, board open or not (looked at once the window is up)
  const alarms = new WidgetAlarms({
    canvas,
    spaces,
    icon,
    open: (spaceId) => {
      if (win.isDestroyed() || !spaces.get(spaceId)) return
      if (win.isMinimized()) win.restore()
      win.show()
      win.focus()
      if (spaceId !== spaces.activeId()) tabs.switchSpace(spaceId)
      if (!tabs.inCanvas()) win.webContents.send('ui:command', 'toggle-canvas')
    }
  })
  canvas.onSaved = (spaceId) => alarms.check(spaceId)
  prepareMenus(win)
  registerBackdrop(win)
  win.once('ready-to-show', () => setTimeout(() => alarms.check(), 2000).unref())
  // the AI SDK loads on first use (ai/sdk.ts); with AI on, it is loaded here, once the window is up and settled, and
  // only while the person is not using the computer: loading it holds main for about 300 ms (its modules resolved and
  // compiled), a stutter in whatever they were doing a few seconds after opening Panes
  const warmAi = (): void => {
    if (!ai.router.settings().enabled) return
    if (powerMonitor.getSystemIdleTime() < PRELOAD_IDLE_S) setTimeout(warmAi, 1000).unref()
    else void loadAi()
  }
  win.once('ready-to-show', () => setTimeout(warmAi, 4000).unref())
  win.once('closed', () => alarms.dispose())
  const permissions = new PermissionStore()
  // A site's service worker showing a notification (a push, its tab in the background): shown and marked here, only
  // for a site allowed notifications (the worker's own call is replaced, and with it Chromium's check)
  tabSession.registerPreloadScript({
    type: 'service-worker',
    filePath: join(__dirname, '../preload/sw.js')
  })
  const hookedWorkers = new WeakSet<Electron.ServiceWorkerMain>()
  tabSession.serviceWorkers.on('running-status-changed', ({ versionId, runningStatus }) => {
    if (runningStatus !== 'starting' && runningStatus !== 'running') return
    const worker = tabSession.serviceWorkers.getWorkerFromVersionID(versionId)
    if (!worker || hookedWorkers.has(worker)) return
    hookedWorkers.add(worker)
    worker.ipc.on('sw:notify', (_e, data: unknown) => {
      const note = parseWorkerNote(data)
      let origin: string
      try {
        origin = new URL(worker.scope).origin
      } catch {
        return
      }
      if (note && permissions.get(origin, 'notifications') === 'allow')
        tabs.workerNotification(origin, note)
    })
  })
  // Popover views (site panel, permission and password cards) wear the window's colours too.
  /** The colours of one kind of page: a private or Tor kind's, else the active space's. */
  const kindColours = (kind: TabKind, dark: boolean, welcome = false): Record<string, string> => {
    const accent = settings.get().accent
    const theme = welcome
      ? WELCOME_THEME
      : kind !== 'normal'
        ? KIND_THEME[kind]
        : (spaces.get(spaces.activeId()) ?? { color: accent, color2: null, tint: 0 })
    return chromeVars(theme, dark, accent, DEFAULT_SETTINGS.accent)
  }
  setChromeThemeSource(() => {
    const dark = nativeTheme.shouldUseDarkColors
    // the page in front, as the window itself goes by (boardKind): not the tab left active behind the board
    return {
      scheme: dark ? 'dark' : 'light',
      vars: kindColours(tabs.boardKind(), dark, tabs.activeIsWelcome())
    }
  })
  // panes:// pages: one in a tab wears its tab's colours (a private or Tor tab's, dark; else the space's own light or
  // dark), so it never changes behind the window's back; one in Panes' own windows wears the window's
  setPageThemeSource((wc) => {
    const kind: TabKind | null =
      wc?.session === torSession
        ? 'tor'
        : wc?.session === privateSession
          ? 'private'
          : wc?.session === tabSession
            ? 'normal'
            : null
    if (kind === null) {
      const dark = nativeTheme.shouldUseDarkColors
      return {
        mode: dark ? 'dark' : 'light',
        vars: kindColours(tabs.boardKind(), dark, tabs.activeIsWelcome())
      }
    }
    const dark = kind !== 'normal' || spaces.pageDark()
    return { mode: dark ? 'dark' : 'light', vars: kindColours(kind, dark) }
  })
  const permissionManager = new PermissionManager({
    win,
    // the page on screen: on the board, the one live in the preview (the tab view's place is not on screen there)
    anchor: () => tabs.pageRect(),
    onKeyboardLock: (wc) => tabs.markKeyboardLock(wc),
    hidden: (wc) => tabs.isHidden(wc)
  })
  permissionManager.install(tabSession, permissions)
  // files sent straight here by someone in a shared space (main/received.ts)
  registerReceived({
    win,
    downloads,
    confirm: (c) => permissionManager.confirmOrCancel(c),
    personOf: (spaceId, rtc) => share.state(spaceId)?.people.find((p) => p.rtc === rtc) ?? null
  })
  // addresses and cards: offered in forms, and saved on the card above (formData.ts)
  registerFormData(new FormDataStore(), {
    permissions: permissionManager,
    live: (wc) => tabs.isLiveShared(wc),
    on: () => settings.get().formFill
  })
  // a site allowed to notify is never frozen while hidden: it could not tell of anything new
  tabs.notifies = (url) => {
    const origin = originOf(url)
    return !!origin && permissions.get(origin, 'notifications') === 'allow'
  }
  // Private and Tor tabs ask the same questions, but what they are told is kept in memory only, each session
  // apart, and never reaches the normal profile's saved answers.
  const privatePerms = new PermissionStore(false)
  const torPerms = new PermissionStore(false)
  permissionManager.install(privateSession, privatePerms)
  permissionManager.install(torSession, torPerms)
  // The last private (or Tor) tab closed: what main keeps for that kind goes too (its session is cleared in
  // tabs/lifecycle.ts kindDone): the answers its sites were given, the certificates let through or seen, the site
  // panel's choices. Tor gets a new identity: the next Tor tab is not linkable to the ones before by its circuits.
  tabs.onKindDone = (kind) => {
    const s = kind === 'tor' ? torSession : privateSession
    ;(kind === 'tor' ? torPerms : privatePerms).reset()
    forgetCertExceptions(s)
    forgetCertificates(s)
    kindSites.reset(kind)
    if (kind === 'tor') void tor.newIdentity()
  }
  // the kind of the page in front changed: open panes:// pages wear the new colours now (not just the next one opened)
  tabs.onFrontKind = () => pushPageThemes()
  // what web pages follow changed (a space switched, its mode picked, the system's): each page told only if its own
  // changed (sitePrefs), sites' darkening and the pages' edge colours follow, and the panes:// pages' colours
  spaces.onPageTheme = () => {
    sitePrefs.refresh()
    tabs.pageThemeChanged()
    pushPageThemes()
  }
  // a Tor tab's page with no https: the person chose to go on over http: (main/tabs/events.ts refuseHttp)
  ipcMain.handle('int:http-proceed', (e, url: unknown) =>
    typeof url === 'string' && !!e.senderFrame?.url.startsWith('panes://error')
      ? tabs.allowHttp(e.sender, url)
      : false
  )
  // USB, HID, serial and Bluetooth devices: Chrome's chooser, in every session tabs use
  askDevicesWith((c, wc) => permissionManager.confirm(c, wc))
  tabs.confirm = (c, wc) => permissionManager.confirm(c, wc)
  tabs.savePath = (name) => downloads.pathFor(name)
  // A page's alert(), confirm() and prompt() (preload/frame.ts, shared/jsDialogs.ts): asked on Panes' card, for the
  // page that asked (it shows when that page is on screen), instead of a Windows dialog. The page waits, as it does
  // for the real ones. A page that keeps throwing them up gets Cancel at once past a few (dialogAllowed).
  const dialogPace = new WeakMap<Electron.WebContents, DialogPace>()
  ipcMain.on('dialog:js', (e, kind: unknown, message: unknown, value: unknown) => {
    const k = kind === 'alert' || kind === 'confirm' || kind === 'prompt' ? kind : null
    if (!k) return void (e.returnValue = null)
    const wc = e.sender
    const gate = dialogAllowed(dialogPace.get(wc) ?? NO_PACE, Date.now())
    dialogPace.set(wc, gate.pace)
    if (!gate.allow) return void (e.returnValue = dialogResult(k, null))
    let host = ''
    try {
      host = new URL(e.senderFrame?.origin ?? '').host
    } catch {
      // no origin to name: "This page"
    }
    const text = String(message ?? '').slice(0, DIALOG_TEXT_MAX)
    void permissionManager
      .confirmWith(
        {
          title: host ? `${host} says` : 'This page says',
          ...(text ? { detail: text } : {}),
          choices:
            k === 'alert'
              ? [{ label: 'OK', tone: 'primary' }]
              : [{ label: 'Cancel' }, { label: 'OK', tone: 'primary' }],
          ...(k === 'prompt' ? { input: String(value ?? '').slice(0, DIALOG_TEXT_MAX) } : {})
        },
        e.sender
      )
      .then((r) => {
        dialogPace.set(wc, dialogAnswered(dialogPace.get(wc) ?? NO_PACE, Date.now()))
        e.returnValue = dialogResult(k, r)
      })
  })
  for (const ses of [tabSession, privateSession, torSession]) installDevicePickers(ses)
  installBluetoothPicker()
  // a page asks, as it opens the camera, whether to mirror it (shared/cameraMirror.ts)
  ipcMain.handle('camera:mirror', () => settings.get().mirrorCamera)
  // pop-ups opened without a click: blocked unless the site is allowed, and offered on the card (main/popups.ts)
  registerPopupBlocker(permissionManager, (wc, url) => tabs.openBlockedPopup(wc, url))
  installCertBypass()
  // HTTP authentication (a site's or a proxy's user name and password): asked on the permission card. Without a
  // handler Electron cancels, and such sites only ever showed "401 Unauthorized".
  // A site asking which certificate says who you are: picked on the card, never sent without asking.
  app.on('select-client-certificate', (event, wc, url, list, callback) => {
    event.preventDefault()
    if (list.length === 0 || !wc) return callback() // no page to ask on: none sent
    void permissionManager
      .askCertificate(wc, url, list)
      .then((i) => callback(i === null ? undefined : list[i]))
  })
  app.on('login', (event, wc, details, authInfo, callback) => {
    event.preventDefault()
    if (!wc && !authInfo.isProxy) return callback()
    void permissionManager
      .askLogin(wc, details.url, authInfo, !details.firstAuthAttempt)
      .then((c) => {
        if (c) callback(c.username, c.password)
        else callback()
      })
  })
  // tabs' pictures for the window's own pages (default session only: web pages cannot ask for them)
  // Read without blocking main (most pictures wait on disk, see tabPics.ts). `?w=<px>`: a small copy at most that wide,
  // for previews that show a picture far smaller than it was taken.
  session.defaultSession.protocol.handle('panes-thumb', async (req) => {
    const bytes = await tabs.thumbFor(req.url)
    if (!bytes)
      return new Response(null, { status: 404, headers: { 'access-control-allow-origin': '*' } })
    // the Buffer as it is: Response copies its body anyway, so a copy here was a second one. The cast only narrows
    // the backing store's type (a Buffer's is never a SharedArrayBuffer), as in favicons.ts
    return new Response(bytes as Uint8Array<ArrayBuffer>, {
      headers: {
        'content-type': 'image/jpeg',
        // a new picture is a new address (its version), so one address never changes
        'cache-control': 'private, max-age=31536000, immutable',
        'access-control-allow-origin': '*'
      }
    })
  })
  // screen time: the site in front gets the time; past a daily limit its tab shows the time's-up page
  const screenTime = new ScreenTimeService({
    win,
    inFront: () => tabs.inFront(),
    navigateTab: (id, url) => tabs.navigateTab(id, url),
    onTime: countSite
  })
  startUsage({ on: () => settings.get().usageStats, version: appVersion(), relay: SHARE_RELAY })
  registerScreenTimeIpc(screenTime)
  screenTime.start()
  for (const s of [tabSession, privateSession, torSession]) watchCertificates(s)
  const sites = new SiteSettings({
    settings,
    spaces,
    permissions: permissionManager,
    active: () => tabs.activeSite(),
    blocked: (id) => adblock.blockedOn(id),
    muteSite: (key, muted, kind) => tabs.setSiteMuted(key, muted, kind),
    defaultZoom: (spaceId) => tabs.defaultZoom(spaceId),
    reload: () => tabs.reload(),
    changed: () => {
      tabs.applyBoosts()
      tabs.applyZoom()
    }
  })

  // Private and Tor tabs are never saved, so Restart to update would close them for good: ask first.
  const updater = new UpdateManager(async () => {
    const warning = privateTabsWarning(tabs.privateTabCount())
    if (!warning) return true
    // Panes' own card, as a site's question is asked, not a system dialog
    const picked = await permissionManager.confirm({
      title: warning.message,
      detail: warning.detail,
      choices: [{ label: 'Later' }, { label: 'Restart', tone: 'danger' }]
    })
    return picked === 1
  })
  updater.onChange((s) => {
    if (!win.isDestroyed()) win.webContents.send('ui:update', s)
  })
  updater.start()
  ipcMain.handle('update:state', () => updater.get())
  ipcMain.on('update:install', () => void updater.install())

  registerInternalIpc({
    updater,
    settings,
    permissions,
    history,
    bookmarks,
    openMany: (items) => tabs.openMany(items),
    tor: {
      status: () => tor.get(),
      start: (snowflake) => tor.start(snowflake),
      stop: () => tor.stop(),
      newTab: () => tabs.newTorTab(),
      newPrivateTab: () => void tabs.newPrivateTab()
    },
    dumps: {
      list: () => dumps.list(),
      save: (close) => tabs.dumpTabs(close),
      open: (id) => tabs.openDump(id),
      rename: (id, name) => dumps.rename(id, name),
      remove: (id) => dumps.remove(id)
    },
    downloads,
    passwords,
    passwordExport: new PasswordExport({ passwords }),
    importer: new Importer({
      win,
      history,
      bookmarks,
      settings,
      passwords,
      addImportedTabs: (groupName, importedTabs) => tabs.addImportedTabs(groupName, importedTabs)
    }),
    spaces: {
      list: () => spaces.list(),
      activeId: () => spaces.activeId(),
      create: () => tabs.createSpace(),
      update: (id, patch) => tabs.updateSpace(id, patch),
      remove: (id) => tabs.deleteSpace(id)
    },
    memory: { stats: () => tabs.memoryStats(), free: () => tabs.sweepMemory(true) },
    defaultBrowser: { status: isDefaultBrowser, request: requestDefaultBrowser },
    feedback: () => tabs.sendFeedback(),
    onboardingDone: () => {
      settings.update({ onboarded: true })
      tabs.closeInternal('welcome')
    },
    clearBrowsingData: async (kinds: ClearKind[], sinceMs: number | null) => {
      if (kinds.includes('history')) history.clear(sinceMs)
      if (kinds.includes('downloads')) downloads.clear()
      if (kinds.includes('cookies')) {
        await tabSession.clearStorageData({
          storages: ['cookies', 'localstorage', 'indexdb', 'serviceworkers', 'cachestorage']
        })
      }
      if (kinds.includes('cache')) await tabSession.clearCache()
      // the pages saved to disk show what was browsed: they go with the history or the cache
      if (kinds.includes('history') || kinds.includes('cache')) await tabs.clearSavedPages()
    }
  })

  // a chat box with the keyboard (renderer formatFocus.ts): its formatting keys are its own, not the window's
  // shortcuts (Ctrl+B toggles the sidebar, Ctrl+U shows the page source)
  let formatFocus = false
  ipcMain.on('ui:format-focus', (e, on: unknown) => {
    if (e.sender === win.webContents) formatFocus = on === true
  })
  const noFormatFocus = (): void => {
    formatFocus = false
  }
  win.on('blur', noFormatFocus)
  win.webContents.on('did-start-loading', noFormatFocus)
  win.webContents.on('render-process-gone', noFormatFocus)
  win.webContents.on('before-input-event', (e, input) => {
    if (formatFocus && input.type === 'keyDown' && isFormatKey(input)) return
    tabs.handleKey(e, input)
  })
  win.webContents.on('context-menu', (_e, p) => showEditMenu(win, win.webContents, p))
  ipcMain.handle('ui:menu', (e, items: unknown, x: unknown, y: unknown) =>
    e.sender === win.webContents ? askMenu(win, items, x, y) : null
  )
  win.webContents.on('will-navigate', (e) => e.preventDefault())
  win.webContents.setWindowOpenHandler(() => ({ action: 'deny' }))

  // Auto-hidden top bar: the page cannot see the pointer over a drag region or a native page view,
  // so the main process watches the real cursor and says when the bar should show.
  // Something over the page keeps a hover-revealed sidebar or top bar out (the pointer heading into a space editor
  // must not shut it). Neither watcher runs on the canvas board (the window shows no tabs chrome there), so the
  // overlay the board holds for its whole life never pins anything.
  const chromePinned = (): boolean => tabs.overlayOpen()
  const REVEAL_EDGE_PX = 6 // how close to the top of the window the cursor must be
  // the pointer has to rest at the edge a moment: passing over it on the way somewhere does not bring the bar out
  const REVEAL_DWELL_MS = 220
  const HIDE_DELAY_MS = 350
  let watchTimer: NodeJS.Timeout | null = null
  let peeking = false
  let outSince = 0
  let edgeSince = 0
  const setPeek = (show: boolean): void => {
    if (show === peeking || win.isDestroyed()) return
    peeking = show
    win.webContents.send('ui:peek-bar', show)
  }
  ipcMain.on('ui:bar-watch', (_e, enabled: boolean, barPx: number) => {
    const reach = (Number(barPx) || 36) + 10 // stay revealed while the cursor is over the bar itself
    if (!enabled) {
      if (watchTimer) clearInterval(watchTimer)
      watchTimer = null
      setPeek(false)
      return
    }
    if (watchTimer) return
    watchTimer = setInterval(() => {
      if (win.isDestroyed() || !win.isFocused()) return setPeek(false)
      const p = screen.getCursorScreenPoint()
      const b = win.getContentBounds()
      const y = p.y - b.y
      const inside = p.x >= b.x && p.x <= b.x + b.width && y >= 0 && y <= b.height
      const atEdge = inside && y <= REVEAL_EDGE_PX
      if (!atEdge) edgeSince = 0
      else edgeSince ||= Date.now()
      const wanted =
        inside && (peeking ? y <= reach : atEdge && Date.now() - edgeSince >= REVEAL_DWELL_MS)
      if (wanted) {
        outSince = 0
        setPeek(true)
      } else if (peeking && chromePinned()) {
        // A space editor dropped from the bar (or anything else open over the page) keeps it out: the pointer
        // moving down into the editor must not fade the bar, and the editor inside it, away.
        outSince = 0
      } else if (peeking) {
        outSince ||= Date.now()
        if (Date.now() - outSince >= HIDE_DELAY_MS) setPeek(false)
      }
    }, 50)
  })
  win.on('closed', () => {
    if (watchTimer) clearInterval(watchTimer)
  })

  // Split view headers on hover (shared/paneHead.ts): a hidden header takes no room, and the pointer over the top of
  // a page (a native view) cannot be seen by the window's page, so main watches the real cursor here and says which
  // pane's header to show. Only while the window asks (the setting is on) and a split is on screen.
  let headTimer: NodeJS.Timeout | null = null
  let head = { shown: null as number | null, askedAt: 0, leftAt: 0, asked: null as number | null }
  const sendHead = (id: number | null): void => {
    if (!win.isDestroyed()) win.webContents.send('ui:pane-head', id)
  }
  ipcMain.on('ui:pane-head-watch', (e, enabled: unknown) => {
    if (e.sender !== win.webContents) return
    if (enabled !== true) {
      if (headTimer) clearInterval(headTimer)
      headTimer = null
      if (head.shown !== null) sendHead(null)
      head = { shown: null, askedAt: 0, leftAt: 0, asked: null }
      return
    }
    if (headTimer) return
    headTimer = setInterval(() => {
      if (win.isDestroyed()) return
      const pages = tabs.splitPageRects()
      let at: number | null = null
      if (pages.length > 0 && win.isFocused()) {
        const p = screen.getCursorScreenPoint()
        const b = win.getContentBounds()
        at = paneHeadAt({ x: p.x - b.x, y: p.y - b.y }, pages, head.shown)
      }
      const before = head.shown
      head = stepPaneHead(head, at, Date.now())
      if (head.shown !== before) sendHead(head.shown)
    }, 30)
  })
  win.on('closed', () => {
    if (headTimer) clearInterval(headTimer)
  })

  // Left-edge sidebar: like the top bar, the page cannot see the pointer over a native page view, so
  // main watches the real cursor. It asks the window to open the sidebar when the pointer rests at the
  // left edge, and to close it again (only if the pointer opened it) once the pointer has left it.
  const SIDE_EDGE_PX = 4
  const SIDE_DWELL_MS = 220 // a rest at the edge, not a pass over it on the way to something
  const SIDE_LEAVE_MS = 450
  const SIDE_REACH_PX = 28
  let sideTimer: NodeJS.Timeout | null = null
  const side = { open: true, byHover: false, widthPx: 252 }
  ipcMain.on(
    'ui:side-watch',
    (_e, enabled: boolean, open: boolean, openedByHover: boolean, widthPx: number) => {
      side.open = !!open
      side.byHover = !!openedByHover
      side.widthPx = Number(widthPx) || 252
      if (!enabled) {
        if (sideTimer) clearInterval(sideTimer)
        sideTimer = null
        return
      }
      if (sideTimer) return
      let dwellSince = 0
      let outSince = 0
      sideTimer = setInterval(() => {
        if (win.isDestroyed() || !win.isFocused() || win.isFullScreen()) {
          dwellSince = 0
          outSince = 0
          return
        }
        const p = screen.getCursorScreenPoint()
        const b = win.getContentBounds()
        const x = p.x - b.x
        const y = p.y - b.y
        const inside = x >= 0 && x <= b.width && y >= 0 && y <= b.height
        if (!side.open) {
          outSince = 0
          if (inside && x <= SIDE_EDGE_PX) {
            dwellSince ||= Date.now()
            if (Date.now() - dwellSince >= SIDE_DWELL_MS) {
              dwellSince = 0
              win.webContents.send('ui:side-hover', 'open')
            }
          } else dwellSince = 0
        } else if (side.byHover) {
          dwellSince = 0
          // A space editor (or anything else) open over the page keeps the sidebar out: the pointer wandering off
          // it, say to drag the colour wheel or look at the page, must not shut the sidebar and the editor with it.
          if (chromePinned()) outSince = 0
          else if (!inside || x > side.widthPx + SIDE_REACH_PX) {
            outSince ||= Date.now()
            if (Date.now() - outSince >= SIDE_LEAVE_MS) {
              outSince = 0
              win.webContents.send('ui:side-hover', 'close')
            }
          } else outSince = 0
        } else {
          dwellSince = 0
          outSince = 0
        }
      }, 30)
    }
  )
  win.on('closed', () => {
    if (sideTimer) clearInterval(sideTimer)
  })

  ipcMain.handle('tabs:get', () => tabs.initialData())
  ipcMain.handle('tabs:edge-get', () => tabs.edgeRunsNow())
  ipcMain.on('tabs:create', (_e, input?: string, opener?: number) =>
    tabs.create(
      input,
      undefined,
      undefined,
      undefined,
      false,
      false,
      undefined,
      typeof opener === 'number' ? opener : undefined
    )
  )
  ipcMain.on('tabs:close', (_e, id: number) => tabs.close(id, true))
  ipcMain.on('tabs:set-pinned', (_e, id: unknown, pinned: unknown) => {
    if (typeof id === 'number' && typeof pinned === 'boolean') tabs.setPinned(id, pinned)
  })
  ipcMain.on('tabs:close-many', (_e, ids: unknown) => {
    if (Array.isArray(ids)) tabs.closeMany(ids.filter((id): id is number => typeof id === 'number'))
  })
  ipcMain.on('tabs:activate', (_e, id: number) => tabs.show(id))
  ipcMain.on('tabs:navigate', (_e, input: string) => tabs.navigate(input))
  ipcMain.on('tabs:back', () => tabs.back())
  ipcMain.on('tabs:forward', () => tabs.forward())
  ipcMain.on('tabs:reload', () => tabs.reload())
  ipcMain.on('tabs:stop', () => tabs.stop())
  // what to open in it, when given (the search popover's private and Tor modes): never a blank tab to type into after
  const kindInput = (v: unknown): string => (typeof v === 'string' ? v.trim().slice(0, 4000) : '')
  ipcMain.on('tabs:new-private', (_e, input: unknown) => void tabs.newPrivateTab(kindInput(input)))
  ipcMain.on('tabs:new-tor', (_e, input: unknown) => tabs.newTorTab(kindInput(input)))
  ipcMain.on('tor:reconnect', (e) => {
    if (e.sender === win.webContents) void tor.start(settings.get().torSnowflake)
  })
  ipcMain.on('tabs:open-internal', (_e, page: InternalPage) => tabs.openInternal(page))
  ipcMain.on('tabs:toggle-bookmark', () => tabs.toggleBookmark())
  ipcMain.on('find:run', (_e, text: string, forward?: boolean) => tabs.find(text, forward))
  ipcMain.on('find:stop', () => tabs.stopFind())
  ipcMain.on('settings:newtab-photo', (_e, id: unknown) =>
    settings.update({ newTabPhotoId: typeof id === 'number' ? id : null })
  )
  ipcMain.handle('settings:get', () => settings.get())
  ipcMain.on('win:minimize', () => win.minimize())
  ipcMain.on('win:maximize', () => (win.isMaximized() ? win.unmaximize() : win.maximize()))
  ipcMain.on('win:close', () => win.close())
  registerMacButtons(win)
  ipcMain.on('ui:bounds', (_e, rects: Record<number, Rect>) => tabs.setRects(rects))
  ipcMain.on('tabs:split-with', (_e, id: number) => tabs.splitWith(id))
  ipcMain.on('tabs:split-many', (_e, ids: unknown) => tabs.splitMany(numbers(ids)))
  ipcMain.on('tabs:unsplit', (_e, keepId?: number) => tabs.unsplit(keepId))
  ipcMain.on('tabs:toggle-split', () => tabs.toggleSplit())
  ipcMain.on('tabs:print', () => tabs.printPage())
  // a page's navigator.share (shared/webShare.ts): Panes' share menu at the pointer; true when something was picked
  ipcMain.handle('web:share', (e, raw: unknown) => {
    let data: ShareData | null
    try {
      data = typeof raw === 'string' ? parseShareData(JSON.parse(raw)) : null
    } catch {
      data = null
    }
    if (!data || win.isDestroyed() || e.sender === win.webContents) return false
    const shared = data
    const link = shared.url || shared.text
    return new Promise<boolean>((resolve) => {
      let picked = false
      const pick = (run: () => void) => (): void => {
        picked = true
        run()
      }
      const subject = encodeURIComponent(shared.title || 'A link')
      const body = encodeURIComponent(
        [shared.text, shared.url].filter(Boolean).join(String.fromCharCode(10, 10))
      )
      popupMenu(
        win,
        [
          {
            label: shared.title ? `Share “${shared.title.slice(0, 50)}”` : 'Share',
            enabled: false
          },
          { type: 'separator' },
          {
            label: shared.url ? 'Copy link' : 'Copy text',
            click: pick(() => clipboard.writeText(link))
          },
          {
            label: 'Email',
            click: pick(() => tabs.mail(`mailto:?subject=${subject}&body=${body}`))
          }
        ],
        { callback: () => resolve(picked) }
      )
    })
  })
  ipcMain.on('tabs:action', (_e, id: unknown) => typeof id === 'string' && tabs.runAction(id))
  ipcMain.on('tabs:drop', (_e, id: number, targetId: number, edge: Edge | 'center') =>
    tabs.dropTab(id, targetId, edge)
  )
  ipcMain.on('tabs:pop-out', (_e, id: number) => tabs.popOut(id))
  ipcMain.on('spaces:switch', (_e, id: number) => tabs.switchSpace(id))
  ipcMain.on('spaces:create', () => tabs.createSpace())
  ipcMain.on('spaces:update', (_e, id: number, patch: SpacePatch) => {
    tabs.updateSpace(id, patch)
    // a shared space's name, colour and icon reach the others (only those changed here)
    share.writeMeta(id, Object.keys(patch ?? {}))
  })
  ipcMain.on('spaces:delete', (_e, id: number) => {
    share.forget(id)
    tabs.deleteSpace(id)
  })
  // dragged to another place among the spaces (a space picker): the window is told the new order at once
  ipcMain.on('spaces:move', (_e, id: unknown, to: unknown) => {
    if (typeof id !== 'number' || typeof to !== 'number') return
    if (spaces.move(id, to)) tabs.refresh()
  })
  ipcMain.on('spaces:move-tab', (_e, tabId: number, spaceId: number) =>
    tabs.moveTabToSpace(tabId, spaceId)
  )
  ipcMain.on('pip:toggle', () => tabs.togglePip())
  // a page's media played, paused or was muted by the page (preload/frame.ts): what plays is asked again
  ipcMain.on('media:changed', (e) => tabs.mediaChanged(e.sender))
  ipcMain.on('keys:unclaimed', (e, keys) => tabs.pageKey(e.sender, keys))
  ipcMain.on('pip:native', (e, on: unknown, playing: unknown) =>
    tabs.nativePip(e.sender, on === true, playing === true)
  )
  // connecting early to the page about to open: a link the pointer rests on, the address bar's pick (prefetch.ts)
  registerPrefetch({
    tabSession,
    settings,
    ui: () => (win.isDestroyed() ? null : win.webContents)
  })
  // a page's frame asks, as it starts, whether to say Global Privacy Control (preload/frame.ts)
  ipcMain.on('privacy:signal', (e) => {
    e.returnValue = settings.get().privacySignal
  })
  ipcMain.on('capture:report', (e, data: unknown) => {
    if (typeof data === 'string' && data.length < 200)
      tabs.captureReport(e.sender, e.senderFrame, data)
  })
  ipcMain.on('notify:report', (e, data: unknown) => {
    if (typeof data === 'string' && data.length < 4000) tabs.notifyReport(e.sender, data)
  })
  ipcMain.on('pip:exit', () => tabs.exitPip())
  ipcMain.on('tabs:close-pane', (_e, id: number) => tabs.closePane(id))
  const sitePanel = new SitePanel({ win, sites, pickElement: (done) => tabs.pickElement(done) })
  const printDialog = new PrintDialog({
    win,
    target: () => {
      // the page in front: on the board, the preview's page, not the tab left active behind it
      const wc = tabs.frontContents()
      return wc ? { wc, persist: tabs.boardKind() === 'normal' } : null
    }
  })
  tabs.onPrint = (system) => (system ? printDialog.openSystem() : printDialog.open())
  const askSelection = new AskSelection({
    win,
    chat: ai.chat,
    host: (wc) => tabs.selectionHost(wc),
    active: () => tabs.activeContents(),
    enabled: () => {
      const info = ai.chat.info()
      return info.enabled && !!info.target && settings.get().ai.selectionAsk
    },
    continueInChat: (draft) => tabs.askAi(draft)
  })
  tabs.onAskSelection = () => askSelection.offerNow()
  const circle = new CircleSearch({
    win,
    target: () => tabs.circleTarget(),
    open: (input, kind) => tabs.openAs(input, kind),
    ask: (text) => tabs.askAi(text),
    aiOn: () => settings.get().ai.enabled,
    savePath: (name) => downloads.pathFor(name)
  })
  tabs.onCircle = () => void circle.start()
  // a loop drawn with the right button over the page on screen, seen before the page has the mouse; circle acts only
  // for the page in front
  for (const wc of webContents.getAllWebContents()) circle.watch(wc)
  app.on('web-contents-created', (_e, wc) => circle.watch(wc))
  const reader = new Reader({
    win,
    active: () => tabs.activeContents(),
    inCanvas: () => tabs.inCanvas(),
    normal: () => tabs.activeKind() === 'normal'
  })
  tabs.onReader = () => void reader.toggle()
  ipcMain.on('site:panel-toggle', (e, raw: unknown) => {
    const r = raw as Partial<Rect> | null
    if (e.sender !== win.webContents || !r) return
    const ok = [r.x, r.y, r.width, r.height].every(
      (n) => typeof n === 'number' && Number.isFinite(n)
    )
    if (ok) sitePanel.toggle(r as Rect)
  })
  ipcMain.handle('site:info', () => sites.info())
  ipcMain.handle('site:update', (_e, patch: unknown) => sites.update(patch))
  ipcMain.on('tabs:add-to-group', (_e, id: number, groupId: number) => tabs.addToGroup(id, groupId))
  ipcMain.handle('tabs:tab-menu', (_e, id: number, picked?: unknown, share?: unknown) =>
    tabs.tabMenu(id, numbers(picked), parseShareFacts(share))
  )
  ipcMain.on('tabs:group-menu', (_e, id: number) => tabs.groupMenu(id))
  ipcMain.handle(
    'tabs:page-menu',
    (_e, id: unknown, x: unknown, y: unknown, live: unknown, share: unknown) =>
      typeof id === 'number'
        ? tabs.pageMenu(
            id,
            typeof x === 'number' ? x : undefined,
            typeof y === 'number' ? y : undefined,
            typeof live === 'boolean' ? live : undefined,
            parseShareFacts(share)
          )
        : null
  )
  // the downloads bin, at the window's bottom-right corner
  const dock = registerDock(
    win,
    downloads,
    () => tabs.openInternal('downloads'),
    (path, name) => {
      if (!tabs.inCanvas()) win.webContents.send('ui:command', 'toggle-canvas')
      void addFileToBoard(path, name)
    }
  )
  // page views made later would otherwise cover these (the canvas preview's page over a waiting screen picker)
  tabs.offlineCopyOf = offline.copyOf
  tabs.onViewAdded = () => {
    offline.raise() // a saved copy standing in for an offline page stays over that page
    dock.raise()
    permissionManager.sync()
  }
  tabs.onScreen = countScreen // usage statistics, while the person allows them (main/usage.ts)
  tabs.onRefresh = () => {
    share.tabsMoved() // the others' copies of this person's tabs follow (a tab closed, went elsewhere)
    askSelection.sync() // the offer follows the page it was made for
    permissionManager.sync() // the same, and a question waiting for its tab shows once the tab is on screen
    sitePanel.refresh() // the open panel follows the tab as it navigates, loads, or starts capturing
    circle.follow() // put away if the page it was over left the screen, moved or resized
  }
  // Answers changed or a page was told something: the open panel and any panes://settings page re-read them.
  permissionManager.onChange(() => {
    sitePanel.refresh()
    notifyInternalPages('int:perms-changed')
  })
  settings.onChange(() => sitePanel.refresh())
  ipcMain.on('app:feedback', (e) => {
    if (e.sender === win.webContents) tabs.sendFeedback()
  })
  ipcMain.on('ui:dock-hide', (e, hide: unknown) => {
    if (e.sender === win.webContents) dock.setHidden(hide === true)
  })
  const tabCard = registerTabCard(win, (id) => tabs.cardInfo(id))
  registerOffscreenInput(win) // input for pages drawn off screen (OffscreenPage)
  // helper views unused a while give back their renderer processes when memory is short (releaseHelper)
  setInterval(() => {
    // over Panes' own memory limit counts as short, as the computer being short does
    const roomy =
      memoryRoomy(availableMemory() / 1024 ** 2, totalmem() / 1024 ** 2) && !tabs.overMemoryLimit()
    for (const h of [tabCard, sitePanel, passwordPopover]) h.release(roomy)
    ai.runtime.relieve(roomy) // the local AI servers too (~650 MB embedder, ~2 GB chat)
  }, 60_000).unref()
  // the screen-share picker opens with its list already there, not half a second to a second and a half later
  setTimeout(() => permissionManager.warm(), 6_000).unref()
  // the pointer rests on a tab or a card: it is likely to be opened next, so it gets ready now
  ipcMain.on('tabs:intent', (e, id: unknown) => {
    if (e.sender === win.webContents && typeof id === 'number') tabs.prewarm(id)
  })
  ipcMain.on('tabs:mute-space', (_e, id: unknown) => {
    if (typeof id === 'number') tabs.toggleSpaceMute(id)
  })
  ipcMain.on('tabs:app-menu', (_e, x: unknown, y: unknown) => {
    if (typeof x === 'number' && typeof y === 'number') tabs.appMenu(Math.round(x), Math.round(y))
  })
  ipcMain.on('tabs:group-update', (_e, id: number, patch: unknown) => tabs.updateGroup(id, patch))
  ipcMain.on('tabs:stop-capture', (_e, id: number, kinds: CaptureKind[]) =>
    tabs.stopCapture(id, kinds)
  )
  ipcMain.on('tabs:toggle-mute', (_e, id: number) => tabs.toggleMute(id))
  ipcMain.on('tabs:forget-playing', (_e, id: unknown) => {
    if (typeof id === 'number') tabs.forgetPlaying(id)
  })
  // play or pause what a tab plays, from its card on the board (the tab stays where it is)
  ipcMain.handle('tabs:media', async (_e, id: unknown, action: unknown) => {
    if (typeof id !== 'number' || (action !== 'toggle' && action !== 'play' && action !== 'pause'))
      return null
    // play on a tab that was let go: it loads first, then plays (nothing to pause in a page that is not there)
    const asleep = tabs.pageFor(id)?.unloaded === true
    if (asleep && action === 'pause') return null
    const wc = asleep ? await tabs.wake(id) : tabs.contentsOf(id)
    if (!wc) return null
    // a frozen page is woken first (what freezing paused plays on), never played into while frozen
    await tabs.rouse(id)
    const m = await media(wc, action, 0)
    tabs.recheckPlaying(id)
    return m ? { paused: m.paused } : null
  })
  ipcMain.on('tabs:ratios', (_e, path: number[], ratios: number[]) =>
    tabs.updateRatios(path, ratios)
  )
  ipcMain.on('tabs:move', (_e, id: number, index: number, groupId?: number | null) =>
    tabs.moveTab(id, index, groupId)
  )
  ipcMain.on('tabs:move-many', (_e, ids: unknown, index: number, groupId?: number | null) =>
    tabs.moveTabs(numbers(ids), index, groupId)
  )
  // paste (sidebar and board): copies made in a space without showing them, ids in the order asked (null: not made)
  ipcMain.handle('tabs:duplicate', (_e, ids: unknown, spaceId: unknown) =>
    typeof spaceId === 'number' ? numbers(ids).map((id) => tabs.duplicate(id, spaceId)) : []
  )
  ipcMain.handle('tabs:open-many', (_e, urls: unknown, spaceId: unknown) =>
    Array.isArray(urls) && typeof spaceId === 'number' && spaces.get(spaceId)
      ? urls
          .filter((u): u is string => typeof u === 'string' && /^https?:\/\//i.test(u))
          .slice(0, 20)
          .map((u) => tabs.create(u, false, spaceId))
      : []
  )
  ipcMain.on('ui:slide', (_e, x: unknown, y: unknown) => {
    if (
      typeof x === 'number' &&
      Number.isFinite(x) &&
      typeof y === 'number' &&
      Number.isFinite(y)
    ) {
      tabs.setSlide(x, y)
    }
  })
  ipcMain.on('ui:tour', (e, open: unknown) => {
    if (e.sender === win.webContents) tabs.setTourOpen(open === true)
  })
  // a reload (or a crash) of the window's page takes the tour with it: keys go back to their features
  win.webContents.on('did-start-loading', () => tabs.setTourOpen(false))
  win.webContents.on('render-process-gone', () => tabs.setTourOpen(false))
  ipcMain.handle('ui:overlay', (_e, open: boolean, snapshot?: unknown, sharp?: boolean) =>
    tabs.setOverlay(
      open,
      snapshot === 'changed' || snapshot === 'after' ? snapshot : snapshot !== false,
      sharp === true
    )
  )
  ipcMain.on('ui:overlay-live', (e, on: unknown) => {
    if (e.sender === win.webContents) tabs.setOverlayLive(on === true)
  })
  ipcMain.handle('search:local', (_e, q: string) => suggester.local(String(q)))
  ipcMain.handle('search:forget', (_e, url: unknown) => suggester.forget(String(url)))
  // the smart part of a blank tab (shared/newtab.ts): only with AI on, worked out here from history and saved boards
  ipcMain.handle('newtab:smart', (e): SmartNewTab | null => {
    if (e.sender !== win.webContents || !settings.get().ai.enabled) return null
    const now = Date.now()
    const all = history.all()
    const open = spaces.list().flatMap((s) => tabs.canvasTabs(s.id).map((t) => t.url))
    const boards = spaces.list().map((s) => {
      const st = canvas.load(s.id).state
      const things = st
        ? st.notes.length + Object.keys(st.items).length + (st.marks?.length ?? 0)
        : 0
      return { spaceId: s.id, name: s.name, color: s.color, things, usedAt: st?.usedAt }
    })
    return {
      boards: pickBoards(boards, spaces.activeId()),
      reading: continueReading(all, open, now),
      next: habits(all, open, now)
    }
  })
  ipcMain.on('newtab:open-board', (e, spaceId: unknown) => {
    if (e.sender !== win.webContents || typeof spaceId !== 'number' || !spaces.get(spaceId)) return
    if (spaceId !== spaces.activeId()) tabs.switchSpace(spaceId)
    win.webContents.send('ui:command', 'toggle-canvas')
  })
  // What is typed goes to the search engine only for a normal page: the palette says which kind it types for, and
  // the page in front must be normal too, whatever the window says (the request leaves on the normal session).
  ipcMain.handle('search:remote', (e, q: string, kind: unknown) =>
    e.sender === win.webContents && remoteSuggestAllowed(kind, tabs.boardKind())
      ? suggester.remote(String(q))
      : []
  )
  ipcMain.handle('search:semantic', (_e, q: unknown, exclude: unknown) =>
    suggester.semantic(
      String(q),
      Array.isArray(exclude) ? exclude.filter((u): u is string => typeof u === 'string') : []
    )
  )
  ipcMain.on('ui:search-field', (e, open: unknown) => {
    if (e.sender === win.webContents) tabs.setSearchField(open === true)
  })
  ipcMain.on('ui:type-ahead-done', (e, seq: unknown) => {
    if (e.sender === win.webContents && typeof seq === 'number') tabs.typeAheadDone(seq)
  })
  // the window's page reloading takes any open search field with it, and what it was keeping keys for
  win.webContents.on('did-start-loading', () => {
    tabs.searchField = false
    tabs.typeAheadDone(Infinity)
  })
  ipcMain.on('ai:warm', (e) => {
    if (e.sender === win.webContents) ai.features.warm()
  })
  ai.chat.attach(win)
  ipcMain.on('tabs:open-in-split', (_e, input: string) => tabs.openInSplit(String(input)))

  // the test driver reaches these over the main process inspector (scripts/drive.ts main)
  if (offscreenTest)
    Object.assign(globalThis, {
      panesTest: {
        win,
        tabs,
        spaces,
        settings,
        permissions,
        permissionManager,
        loadAi,
        updater,
        gestures,
        share
      }
    })
  win.on('close', () => tabs.shutdown())
  // a restart by app.exit (Settings) closes no window: the session's last moments are written with the stores
  win.once('closed', flushOnQuit({ flush: () => tabs.flushSession() }))
  win.on('ready-to-show', () => {
    mark('ready-to-show')
    win.show()
    tabs.focusActive() // showing gave the keyboard to the window's own page; the welcome tour or a restored page wants it
  })

  // On a machine running in efficient mode the interface stops animating its layout: sliding the sidebar or
  // the top bar in resizes every page view on every frame, which low-end hardware shows as a shift.
  win.webContents.on('did-finish-load', () => {
    mark('page-loaded')
    countBoot(performance.now())
    flushTrace()
    noteLayerHealthy() // the code running now works: a new app layer is not rolled back
    youtube.probeDecoders(win.webContents)
  })
  mark('setup-done')
  tabs.restoreOrNew(UpdateManager.takeRestoreFlag())
  // First run: open the welcome page before anything else is shown.
  if (!settings.get().onboarded && !process.env['PANES_DEBUG']) tabs.create('panes://welcome')
  openLinks = (urls) => {
    for (const url of urls) if (!tabs.inviteHandler?.(url)) tabs.create(url)
    if (win.isMinimized()) win.restore()
    win.focus()
  }
  deliver(fromCommandLine(process.argv.slice(1)).filter((u) => !pending.includes(u)))
  if (pending.length > 0) openLinks(pending.splice(0))
  win.on('closed', () => {
    openLinks = null
  })
  ipcMain.handle('default:status', () => isDefaultBrowser())
  ipcMain.handle('default:request', () => requestDefaultBrowser())
  ipcMain.on('default:dismiss', () => settings.update({ askDefaultBrowser: false }))
  const debugPage = process.env['PANES_DEBUG']
  if (debugPage) {
    win.webContents.on('console-message', (e) =>
      console.log('[ui console]', e.message, e.sourceId + ':' + e.lineNumber)
    )
    win.webContents.on('preload-error', (_e, path, err) =>
      console.log('[ui preload-error]', path, err)
    )
  }
  if (debugPage) {
    if (debugPage === 'passwords') {
      const page =
        '<form id=f onsubmit="return false"><input id=u type=text name=user>' +
        '<input id=p type=password name=pass><button type=submit>Sign in</button></form>'
      const server = createServer((_req, res) => res.end(`<!doctype html>${page}`))
      server.listen(0, '127.0.0.1', async () => {
        const origin = `http://127.0.0.1:${(server.address() as AddressInfo).port}`
        const sleep = (ms: number): Promise<void> => new Promise((r) => setTimeout(r, ms))
        const ui = (code: string): Promise<unknown> => win.webContents.executeJavaScript(code)
        const tab = (code: string): Promise<unknown> | undefined =>
          tabs.debugContents()?.executeJavaScript(code, true)
        const say = (tag: string, v: unknown): void => console.log(`[pw] ${tag}`, JSON.stringify(v))
        await sleep(2500)
        tabs.create(origin + '/')
        await sleep(2500)
        await ui('window.__p = []; window.api.onPasswordPrompt((p) => window.__p.push(p)); 0')
        const submit = (user: string, pass: string): Promise<unknown> | undefined =>
          tab(
            `u.value = ${JSON.stringify(user)}; p.value = ${JSON.stringify(pass)}; f.requestSubmit()`
          )
        await submit('ana', 'hunter22')
        await sleep(500)
        say('prompt after first submit', await ui('window.__p'))
        await ui("window.api.answerPassword('save')")
        await sleep(300)
        say(
          'saved',
          passwords.list().map((l) => [l.origin, l.username])
        )
        flushAllStores()
        const raw = readFileSync(join(app.getPath('userData'), 'passwords.json'), 'utf8')
        say('plaintext on disk', raw.includes('hunter22'))
        await submit('ana', 'hunter22')
        await sleep(400)
        say('prompts after identical resubmit', await ui('window.__p.length'))
        await submit('ana', 'newpass99')
        await sleep(400)
        say('prompt for changed password', await ui('window.__p.at(-1)'))
        await ui("window.api.answerPassword('dismiss')")
        tabs.debugContents()?.reload()
        await sleep(2000)
        await tab('p.focus()')
        await sleep(600)
        const box = await tab(
          "(() => { const h = document.documentElement.lastElementChild; const r = h.getBoundingClientRect(); return h.style.position === 'fixed' ? { x: r.x, y: r.y } : null })()"
        )
        say('dropdown', box)
        if (box) {
          const { x, y } = box as { x: number; y: number }
          const wc = tabs.debugContents()
          wc?.sendInputEvent({ type: 'mouseMove', x: x + 20, y: y + 16 })
          wc?.sendInputEvent({
            type: 'mouseDown',
            x: x + 20,
            y: y + 16,
            button: 'left',
            clickCount: 1
          })
          wc?.sendInputEvent({
            type: 'mouseUp',
            x: x + 20,
            y: y + 16,
            button: 'left',
            clickCount: 1
          })
          await sleep(600)
          say('filled', await tab('[u.value, p.value]'))
        }
        say('cross-site credentials', passwords.credentials('http://evil.test', 1))
        app.quit()
      })
    } else if (debugPage === 'close') {
      setTimeout(() => tabs.create('https://example.com/'), 2500)
      setTimeout(() => tabs.create('https://example.org/'), 3000)
      setTimeout(() => {
        console.log('[close] closing window')
        app.once('quit', () => console.log('[close] app quit'))
        win.close()
      }, 7000)
    } else if (debugPage === 'restore') {
      setTimeout(
        () => console.log('[restore] after startup', JSON.stringify(tabs.debugTabs())),
        7000
      )
      setTimeout(() => tabs.activate(2), 8000)
      setTimeout(
        () => console.log('[restore] after opening tab 2', JSON.stringify(tabs.debugTabs())),
        9500
      )
    } else if (debugPage === 'popover') {
      setTimeout(() => tabs.openInternal('history'), 2500)
      setTimeout(() => win.webContents.send('ui:command', 'focus-address'), 9000)
      setTimeout(async () => {
        const out = await win.webContents.executeJavaScript(`(() => {
          const r = (e) => { if (!e) return null; const b = e.getBoundingClientRect(); return [Math.round(b.x), Math.round(b.y), Math.round(b.width), Math.round(b.height)] }
          const bar = [...document.querySelectorAll('.address')].find((e) => e.getBoundingClientRect().height > 0)
          const b = bar && bar.getBoundingClientRect()
          const pt = b ? document.elementsFromPoint(b.x + 40, b.y + b.height / 2).map((e) => e.className || e.tagName).slice(0, 8) : []
          const pal = document.querySelector('.pal')
          const cs = pal ? getComputedStyle(pal) : null
          return JSON.stringify({
            bar: r(bar), pal: r(pal), input: r(document.querySelector('.pal-input')), inputEl: r(document.querySelector('.pal-input input')),
            list: r(document.querySelector('.pal-list')), rows: [...document.querySelectorAll('.pal-row')].slice(0, 3).map(r),
            stackAtBar: pt, palBg: cs && cs.backgroundColor, palOpacity: cs && cs.opacity, palPos: cs && cs.position,
            inputValue: document.querySelector('.pal-input input')?.value, win: [innerWidth, innerHeight]
          })
        })()`)
        console.log('[popover]', out)
      }, 11000)
    } else if (debugPage === 'dnd') {
      setTimeout(() => {
        tabs.openInternal('history')
        tabs.openInternal('bookmarks')
        tabs.openInternal('settings')
      }, 2000)
      setTimeout(() => {
        tabs.activate(2)
        tabs.splitWith(3)
      }, 7000)
      setTimeout(async () => {
        const q = (sel: string): string =>
          `(() => { const e = document.querySelector('${sel}'); if (!e) return null; const r = e.getBoundingClientRect(); return {x:r.x,y:r.y,w:r.width,h:r.height} })()`
        console.log(
          '[dnd] dom',
          await win.webContents.executeJavaScript(
            'JSON.stringify({ids: [...document.querySelectorAll(".tab-row[data-tab-id]")].map((e) => e.dataset.tabId), panes: [...document.querySelectorAll(".pane")].map((e) => e.dataset.tabId)})'
          )
        )
        const row = await win.webContents.executeJavaScript(q('.tab-row[data-tab-id="4"]'))
        const pane = await win.webContents.executeJavaScript(q('.pane[data-tab-id="3"]'))
        console.log('[dnd] row', JSON.stringify(row), 'pane', JSON.stringify(pane))
        if (!row || !pane) return
        const rx = Math.round(row.x + row.w / 2)
        const ry = Math.round(row.y + row.h / 2)
        const wc = win.webContents
        wc.sendInputEvent({ type: 'mouseDown', x: rx, y: ry, button: 'left', clickCount: 1 })
        const tx = Math.round(pane.x + pane.w - 24)
        const ty = Math.round(pane.y + pane.h / 2)
        for (let i = 1; i <= 10; i++) {
          wc.sendInputEvent({
            type: 'mouseMove',
            x: Math.round(rx + ((tx - rx) * i) / 10),
            y: Math.round(ry + ((ty - ry) * i) / 10),
            modifiers: ['leftbuttondown']
          })
          await new Promise((r) => setTimeout(r, 40))
        }
        await new Promise((r) => setTimeout(r, 700))
        console.log(
          '[dnd] mid',
          await wc.executeJavaScript(
            `JSON.stringify({ panes: document.querySelector('.panes')?.getBoundingClientRect().width, stage: document.querySelector('.stage')?.getBoundingClientRect().width, wrap: document.querySelector('.stage-wrap')?.getBoundingClientRect().width, win: innerWidth, scrollW: document.documentElement.scrollWidth, items: [...document.querySelectorAll('.pane')].map((e) => { const r = e.getBoundingClientRect(); return [e.dataset.tabId, Math.round(r.x), Math.round(r.width)] }) })`
          )
        )
        wc.sendInputEvent({ type: 'mouseUp', x: tx, y: ty, button: 'left', clickCount: 1 })
        await new Promise((r) => setTimeout(r, 900))
        const after = await wc.capturePage()
        writeFileSync(join(app.getAppPath(), '.debug-dnd-after.png'), after.toPNG())
      }, 10500)
    } else if (debugPage === 'picker') {
      setTimeout(() => tabs.openInternal('settings'), 2000)
      setTimeout(() => void tabs.debugPicker(), 6000)
    } else if (debugPage === 'overlays') {
      setTimeout(() => {
        tabs.openInternal('history')
        tabs.openInternal('bookmarks')
        tabs.openInternal('settings')
        tabs.create('https://example.com')
      }, 2000)
      setTimeout(() => win.webContents.send('ui:command', 'toggle-taskview'), 6000)
      setTimeout(() => void tabs.debugShot(join(app.getAppPath(), '.debug-grid.png')), 7500)
      setTimeout(() => win.webContents.send('ui:command', 'toggle-taskview'), 8500)
      setTimeout(() => win.webContents.send('ui:stack-wheel', 160), 10000)
      setTimeout(() => void tabs.debugShot(join(app.getAppPath(), '.debug-stackview.png')), 11500)
    } else if (debugPage === 'stack') {
      setTimeout(() => {
        tabs.openInternal('history')
        tabs.openInternal('bookmarks')
        tabs.openInternal('settings')
      }, 2000)
      setTimeout(() => {
        tabs.activate(2)
        tabs.splitWith(3)
        tabs.dropTab(4, 3, 'bottom')
      }, 3500)
      setTimeout(() => win.webContents.send('ui:stack-wheel', 160), 5000)
      setTimeout(() => void tabs.debugShot(join(app.getAppPath(), '.debug-stack.png')), 6500)
      setTimeout(() => win.webContents.send('ui:stack-release'), 7000)
    } else if (debugPage === 'layout') {
      setTimeout(() => {
        tabs.openInternal('history')
        tabs.openInternal('bookmarks')
        tabs.openInternal('settings')
      }, 2000)
      setTimeout(() => {
        tabs.activate(2)
        tabs.splitWith(3)
        tabs.dropTab(4, 3, 'bottom')
      }, 3500)
    } else {
      setTimeout(() => tabs.openInternal(debugPage as InternalPage), 2500)
    }
    setTimeout(() => void tabs.debugShot(join(app.getAppPath(), '.debug-shot.png')), 7500)
  }
}

app.on('second-instance', (_e, argv) => {
  const win = BrowserWindow.getAllWindows().find((w) => !w.isDestroyed())
  if (!win) return
  if (win.isMinimized()) win.restore()
  win.focus()
  deliver(fromCommandLine(argv.slice(1)))
})
// macOS hands links and files over as events, possibly before the window exists
app.on('open-url', (e, url) => {
  e.preventDefault()
  deliver(fromCommandLine([url]))
})
app.on('open-file', (e, path) => {
  e.preventDefault()
  deliver(fromCommandLine([path]))
})

if (gotLock)
  app.whenReady().then(() => {
    watchAvailableMemory() // macOS: what it can hand out, not only its few truly free pages
    mark('ready')
    watchProcesses()
    electronApp.setAppUserModelId('pk.procheck.panes')
    // panes://join links (a shared space's invite page) open Panes; a development build would register the wrong program
    if (app.isPackaged && !app.isDefaultProtocolClient('panes'))
      app.setAsDefaultProtocolClient('panes')
    app.on('browser-window-created', (_, window) => optimizer.watchWindowShortcuts(window))
    createWindow()
    app.on('activate', () => {
      if (BrowserWindow.getAllWindows().length === 0) createWindow()
    })
  })

let quitting = false
app.on('before-quit', () => {
  quitting = true
  flushAllStores()
})

// While the app quits (an update restarting it, say) late callbacks can touch windows and pages that are
// already gone. That is harmless, so it must not become an error popup. Anything else still is one.
// Panes started with its output pipe closed (a launcher or script that exits) throws EPIPE on the first console
// line, e.g. from the updater. Nothing is lost by dropping log lines nobody can read.
for (const stream of [process.stdout, process.stderr]) stream?.on('error', () => {})

process.on('uncaughtException', (err) => {
  console.error('[main] uncaught:', err)
  const message = String((err as Error)?.message ?? err)
  if (quitting || /Object has been destroyed/.test(message)) return
  dialog.showErrorBox('Panes ran into a problem', String((err as Error)?.stack ?? message))
})

app.on('window-all-closed', () => {
  if (process.platform !== 'darwin') app.quit()
})
