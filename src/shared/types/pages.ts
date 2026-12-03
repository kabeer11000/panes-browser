import type { UpdateState } from '../update'
import type { PermDecision, PermKind, SiteGrant } from '../permissions'
import type { TabDump } from '../dumps'
import type { Address, Card } from '../formFill'
import type { PasswordExportResult } from '../passwordExport'
import type { ReaderArticle } from '../reader'
import type { TorStatus } from '../tor'
import type { AiKeyInfo, AiStatus, CredentialProvider } from '../ai/types'
import type { Space, SpacePatch } from './spaces'
import type { OpenItem } from './panesApi'
import type { MemoryStats, SearchEngineId, Settings } from './settings'
import type { FormEntry } from './windows'

export interface HistoryEntry {
  id: number
  url: string
  title: string
  favicon: string | null
  time: number
}

export interface Bookmark {
  id: number
  url: string
  title: string
  favicon: string | null
  time: number
}

export type DownloadState = 'progressing' | 'paused' | 'completed' | 'cancelled' | 'interrupted'

export interface DownloadInfo {
  id: number
  filename: string
  url: string
  savePath: string
  total: number
  received: number
  state: DownloadState
  time: number
  /** A small picture of the file (a thumbnail of an image, else its icon) as a data URL, once it has finished. */
  preview?: string
  /** A finished download whose file is no longer there (moved or deleted). */
  missing?: boolean
  /** A better name for a file that came with a meaningless one (AI), offered once it has finished. */
  suggestedName?: string
  /** Opened by itself the moment it finishes (Chrome's "Open when done"). */
  openWhenDone?: boolean
  /** Bytes a second while it runs (not saved). */
  speed?: number
  /** A passing word in place of its status for a moment, such as "Opening..." (not saved). */
  note?: string
}

/** A download that has just begun, and where on the window the pointer was, for the flight to the downloads bin. */
export interface DownloadStart {
  download: DownloadInfo
  at: { x: number; y: number } | null
}

export type DownloadAction =
  | 'open'
  | 'show'
  | 'cancel'
  | 'pause'
  | 'resume'
  | 'retry'
  | 'remove'
  | 'accept-name'
  /** Put the finished file on the canvas board (the download shelf). */
  | 'canvas'
  | 'dismiss-name'
  /** Open the file the moment it finishes (toggles). */
  | 'open-when-done'
  /** Open every finished file of this one's kind by itself (toggles). */
  | 'always-open'
  | 'copy-link'
  /** Show the download's right-click menu. */
  | 'menu'
export type ClearKind = 'history' | 'cookies' | 'cache' | 'downloads'

/** API exposed to panes:// pages only. */
/** What the save-password bar asks the user. The password itself never leaves the main process. */
/** What the save prompt sends back besides the answer: the username and password as edited. A null password means unchanged. */
export interface LoginEdits {
  username: string
  password: string | null
}

export interface PasswordPrompt {
  origin: string
  username: string
  kind: 'save' | 'update'
}

export interface LoginSummary {
  id: number
  origin: string
  username: string
  updated: number
}

export interface LoginInput {
  origin: string
  username: string
  password: string
}

/** What the Software page shows about this build. */
export interface AboutInfo {
  version: string
  /** A newer version that failed to start, so Panes went back to `version`; null when nothing was rolled back. */
  rolledBackFrom: string | null
  electron: string
  chrome: string
  node: string
  platform: string
  arch: string
  /** QUIC is on in this run (the setting as it was at launch). */
  quic: boolean
}

export interface InternalApi {
  /** The page's colours, read synchronously as the page loaded; null if main did not answer (shared/pageTheme.ts). */
  theme: import('../pageTheme').PageTheme | null
  updateState(): Promise<UpdateState>
  updateCheck(): Promise<void>
  updateInstall(): Promise<void>
  about(): Promise<AboutInfo>
  /** Open the email app with a message to the developer. */
  sendFeedback(): Promise<void>
  historyList(query: string, limit: number, offset: number): Promise<HistoryEntry[]>
  /** Screen time (shared/screenTime.ts): today, the week, sites; daily limits; a few more minutes; clear it. */
  screenTime(): Promise<import('../screenTime').ScreenSummary | null>
  screenTimeLimit(site: string, minutes: number | null): Promise<boolean>
  screenTimeMore(site: string): Promise<boolean>
  /** A limit easing down week by week to `goal` minutes a day (null: none; shared/wellbeing.ts). */
  screenTimePlan(site: string, goal: number | null): Promise<boolean>
  /** The pause shown when a site is opened again and again within an hour, on or off. */
  screenTimePause(site: string, on: boolean): Promise<boolean>
  /** Past the pause: going back to the site is the same visit. */
  screenTimeContinue(site: string): Promise<boolean>
  /** A focus session of `minutes` started, or (null) ended. */
  screenTimeFocus(minutes: number | null): Promise<boolean>
  screenTimeClear(): Promise<boolean>
  historyRemove(id: number): Promise<void>
  historyRemoveMany(ids: number[]): Promise<void>
  /** Open pages in new tabs (web addresses only, at most BULK_OPEN_MAX): the first shown, the rest waiting. Resolves with how many opened. */
  openMany(items: OpenItem[]): Promise<number>
  bookmarksList(): Promise<Bookmark[]>
  bookmarkRemove(id: number): Promise<void>
  /** Saved sessions: sets of tabs to open again or send on. */
  /** Open the system's touchpad settings, where a gesture can be set to send a shortcut. */
  openTouchpadSettings(): Promise<void>
  torStatus(): Promise<TorStatus>
  /** Download if needed and start Tor; resolves when it is usable or has failed (see the status). */
  torStart(snowflake: boolean): Promise<void>
  torStop(): Promise<void>
  /** A private tab through Tor, once Tor is ready. */
  torNewTab(): Promise<void>
  privateNewTab(): Promise<void>
  dumpsList(): Promise<TabDump[]>
  /** Save this space's open tabs; `close` also closes them. Null when there was nothing to save. */
  dumpSave(close: boolean): Promise<TabDump | null>
  dumpOpen(id: number): Promise<void>
  dumpRename(id: number, name: string): Promise<void>
  dumpRemove(id: number): Promise<void>
  downloadsList(): Promise<DownloadInfo[]>
  downloadAction(id: number, action: DownloadAction): Promise<void>
  /** Drag a finished download's file out (to the desktop, a folder, another app). */
  downloadDrag(id: number): void
  /** Opens a folder picker; the chosen folder becomes the download folder and is returned, null if cancelled. */
  pickDownloadDir(): Promise<string | null>
  /** Pictures of finished downloads (data URLs), for the ones that have one yet; the rest are made in the background. */
  downloadPreviews(ids: number[]): Promise<Record<number, string>>
  /** Reader mode: the article kept under this key (null once forgotten, e.g. after a restart); `canvas` is false in private and Tor tabs. */
  readerGet(key: string): Promise<(ReaderArticle & { canvas: boolean }) | null>
  /** Back to the page the reader was opened on. */
  readerExit(): Promise<void>
  /** Put the article's page on the canvas board (opening it); false when that did not work. */
  readerToCanvas(key: string): Promise<boolean>
  aiStatus(): Promise<AiStatus>
  /** Fetch the local runtime and models (after confirmation in the page). */
  aiDownload(): Promise<void>
  aiCancelDownload(): Promise<void>
  /** Forget a failure (including a GPU one) and try again. */
  aiRetry(): Promise<void>
  /** Delete the downloaded runtime and models, keep the rest. */
  aiRemoveLocal(): Promise<void>
  /** Delete everything under the AI folder: models, runtime, index, caches. */
  aiRemoveData(): Promise<void>
  /** Open the folder the models are kept in. */
  aiOpenModelsDir(): Promise<string>
  /** Pick another folder for the models and move them there; null when the picker was cancelled. Rejects with why a move failed. */
  aiPickModelsDir(): Promise<string | null>
  /** Move the models back into the data folder. */
  aiResetModelsDir(): Promise<void>
  /** Store a key (encrypted in the main process). It is never sent back. */
  aiSetKey(provider: CredentialProvider, key: string): Promise<AiKeyInfo[]>
  aiRemoveKey(provider: CredentialProvider): Promise<AiKeyInfo[]>
  /** Open the provider's own sign-in page in the browser. Progress comes through aiStatus (signIn). */
  aiSignIn(provider: 'chatgpt' | 'openrouter'): Promise<void>
  aiCancelSignIn(): Promise<void>
  /** Open aistudio.google.com/apikey in the system browser (the one page that can be asked for). */
  aiOpenGeminiKeyPage(): Promise<void>
  aiSignOut(provider: CredentialProvider): Promise<AiKeyInfo[]>
  /** The models the signed-in ChatGPT account lists. */
  aiChatgptModels(): Promise<Array<{ slug: string; name: string }>>
  aiClearChats(): Promise<void>
  onAiChanged(cb: () => void): () => void
  getSettings(): Promise<Settings>
  setSettings(patch: Partial<Settings>): Promise<Settings>
  permissionsList(): Promise<SiteGrant[]>
  /** A decision for one site and kind, or null to ask again. */
  permissionSet(origin: string, kind: PermKind, decision: PermDecision | null): Promise<void>
  permissionRemove(origin: string, kind: PermKind): Promise<void>
  permissionsReset(): Promise<void>
  /** Saved decisions changed (here, in the site panel, or from a prompt): read them again. */
  onPermissionsChanged(cb: () => void): () => void
  memoryStats(): Promise<MemoryStats>
  memoryFree(): Promise<number>
  restart(): Promise<void>
  /** A shared-spaces server address: its origin when it answers as one, else null. */
  checkShareServer(url: string): Promise<string | null>
  /** The welcome page is finished: remember that, and close it. */
  onboardingDone(): Promise<void>
  /** Whether Panes is what the system opens web links with. */
  defaultBrowserStatus(): Promise<boolean>
  /** Ask the system to make it so (it may open the system's default apps page). */
  defaultBrowserRequest(): Promise<void>
  clearData(kinds: ClearKind[], sinceMs: number | null): Promise<void>
  spacesList(): Promise<Space[]>
  spaceCreate(): Promise<Space>
  spaceUpdate(id: number, patch: SpacePatch): Promise<void>
  spaceDelete(id: number): Promise<void>
  passwordsList(): Promise<LoginSummary[]>
  passwordReveal(id: number): Promise<string | null>
  /** Adds a login, or changes the password of the one with the same site and username. */
  passwordSave(login: LoginInput): Promise<boolean>
  passwordEdit(id: number, username: string, password: string): Promise<boolean>
  passwordRemove(id: number): Promise<void>
  /** Saved addresses and cards (shown in full here, as the passwords page shows a password on request). */
  formDataList(): Promise<FormEntry[]>
  /** Adds one, or changes the one with `id`; false when it cannot be kept (a bad card number, no keychain). */
  formDataSave(entry: {
    id?: number
    kind: 'address' | 'card'
    value: Address | Card
  }): Promise<boolean>
  formDataRemove(id: number): Promise<void>
  passwordsImport(csv: string): Promise<{ added: number; skipped: number }>
  passwordsExport(): Promise<string>
  passwordGenerate(): Promise<string>
  /** Browsers found on this computer, with their profiles; the system's default browser first. */
  importSources(): Promise<ImportSource[]>
  importRun(sourceId: string, profileDir: string, items: ImportItem[]): Promise<ImportResult>
  /**
   * One click: import the chosen items from every browser found (or only the ids in `only`, to retry one), streaming
   * progress through onImportProgress. A second call while one runs gets the running one's result.
   */
  importEverything(items: ImportItem[], only?: string[]): Promise<ImportAllResult>
  /** Per-source progress of the running importEverything; returns an unsubscribe. */
  onImportProgress(cb: (p: ImportProgress) => void): () => void
  /** Pick a password CSV export and import it; null when no file was picked. */
  importPasswordsFile(): Promise<{ added: number; skipped: number } | null>
  /**
   * Open the browser's own "export passwords" page and watch Downloads for the CSV it writes, then import and
   * delete it. The outcome arrives on onPasswordsImported. 'unsupported' when that browser cannot be guided.
   */
  importPasswordsFrom(sourceId: string): Promise<{ status: 'opened' | 'watching' | 'unsupported' }>
  /** Stop watching Downloads for a password export (the person moved on). */
  cancelPasswordsWatch(): void
  /** The result of a guided password export once the CSV has been imported and deleted; returns an unsubscribe. */
  onPasswordsImported(cb: (r: PasswordExportResult) => void): () => void
  /** Delete the CSV just imported (it holds every password in plain text). */
  deleteImportedPasswordsFile(): Promise<boolean>
  /** Pick a bookmarks HTML export and import it; null when no file was picked. */
  importBookmarksFile(): Promise<number | null>
  /** On the error page for an untrusted certificate: let this site through for the rest of the run. */
  certProceed(url: string): Promise<boolean>
  /** On a Tor tab's error page for a site with no https: load this host over http: from now on (its kind's tabs). */
  httpProceed(url: string): Promise<boolean>
  /** The window's colours changed while the page is open (the preload has already put them on <html>). */
  onTheme(cb: (theme: import('../pageTheme').PageTheme) => void): () => void
}

export type ImportItem = 'bookmarks' | 'history' | 'search' | 'tabs'

export interface ImportSource {
  id: string
  name: string
  profiles: Array<{ dir: string; name: string }>
  isDefault: boolean
  /** Its default search engine can be read (Chromium browsers). */
  canSearch: boolean
  /** How to export passwords from this browser, for the password step. */
  passwordExport: string
}

export type ImportResult =
  | {
      ok: true
      bookmarks: number
      history: number
      search: SearchEngineId | null
      tabs: number
      /** The browser is running and held its history: everything else came over. */
      historyLocked?: boolean
    }
  /** locked: the browser is running and holds its files; missing: the profile is gone. */
  | { ok: false; error: 'locked' | 'missing' | 'failed' }

/** One source's progress during importEverything: 'reading' as it starts, then a terminal state with counts. */
export interface ImportProgress {
  id: string
  name: string
  state: 'reading' | 'done' | 'locked' | 'failed'
  bookmarks: number
  history: number
  tabs: number
  /** Done, but the running browser held its history (close it and retry for that). */
  historyLocked?: boolean
}

/** The tally of a one-click import from every browser found, with the search engine taken from the default one. */
export interface ImportAllResult {
  sources: Array<{
    id: string
    name: string
    bookmarks: number
    history: number
    tabs: number
    historyLocked?: boolean
    /** Absent on success; set when nothing could be read from this source. */
    error?: 'locked' | 'missing' | 'failed'
  }>
  search: SearchEngineId | null
}
