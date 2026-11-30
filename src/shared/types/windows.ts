import type { AskAction } from '../ask'
import type { PermKind } from '../permissions'
import type { MenuEntry } from '../menu'
import type { Address, Card } from '../formFill'
import type { PrintOptions } from '../print'
import type { ChatChoice } from '../ai/types'
import type { Conversation } from '../ai/chatConv'
import type { ChatTarget } from '../ai/policy'
import type { ChatBlock } from '../ai/chatState'
import type { Rect } from './spaces'
import type { SiteInfo, SitePatch } from './settings'
import type {
  DownloadAction,
  DownloadInfo,
  DownloadStart,
  LoginEdits,
  PasswordPrompt
} from './pages'

/** The address bar's rectangle in window coordinates, plus the colours the popover should wear. */
export interface PromptAnchor {
  x: number
  y: number
  width: number
  height: number
  theme: { scheme: 'dark' | 'light'; color: string; color2: string }
}

/** Where the hovered tab is in the window, and which side of it the card goes. */
export interface TabHoverAnchor extends Rect {
  side: 'below' | 'right'
}

/** What the hover card says about a tab. */
export interface TabCardInfo {
  title: string
  host: string
  /** Memory the tab's page process uses, or null when it cannot be read. */
  memoryMb: number | null
  /** Other tabs live in the same process, so the number is this tab's share of it. */
  shared: boolean
  unloaded: boolean
  audible: boolean
  muted: boolean
  private: boolean
  tor: boolean
}

/** How much of the downloads bin is showing: a sliver at the window's edge, or the bin out. */
export type DockMode = 'peek' | 'out'

/** What the fan view (a window-sized transparent view, shown only for a fan or a flight) tells the bin. */
export interface DockOverlayState {
  /** The fan is open. */
  open: boolean
  /** The fan is open or a file is on its way to the bin: the bin stays out and the fan view covers the window. */
  active: boolean
}

/**
 * What the downloads bin can do. Two transparent views above the page share it: the bin (a small view at the window's
 * bottom-right corner, only ever moved, never resized) and the fan (window-sized, shown only while it is needed).
 */
export interface DockApi {
  downloads(): Promise<DownloadInfo[]>
  onDownloads(cb: (list: DownloadInfo[]) => void): () => void
  onStart(cb: (start: DownloadStart) => void): () => void
  /** The pointer is resting in the corner (told by the main process, which can see it over the page). */
  onCorner(cb: (here: boolean) => void): () => void
  act(id: number, action: DownloadAction): void
  /** Start dragging a finished file out of the fan, into any app. */
  drag(id: number): void
  /** Open the downloads page. */
  openDownloads(): void
  /** Bin: say how much of it should show. */
  setMode(mode: DockMode): void
  /** Bin: it was clicked, so the fan opens or closes. */
  toggle(): void
  /** Bin: told what the fan is doing. */
  onOverlay(cb: (state: DockOverlayState) => void): () => void
  /** Bin: a file has landed in it. */
  onLanded(cb: () => void): () => void
  /** Fan: told the bin was clicked. */
  onToggle(cb: () => void): () => void
  /** Fan: say what it is doing, so the view is shown while it is needed. */
  report(state: DockOverlayState): void
  /** Fan: a file has landed in the bin. */
  landed(): void
  /** The bin is told to sink below the window's edge (before it goes), to wait there unseen, or to rise from it. */
  onSlide(cb: (kind: 'sink' | 'tuck' | 'rise') => void): () => void
}

/** What the tab hover card (a transparent view above the page) can do. */
export interface TabCardApi {
  state(): Promise<TabCardInfo | null>
  onState(cb: (info: TabCardInfo | null) => void): () => void
  /** Content height, so the main process can size the view to fit the card. */
  resize(height: number): void
}

/** What the save-password popover shows; null prompt means nothing to show. */
export interface PopoverState {
  prompt: PasswordPrompt | null
  theme: PromptAnchor['theme']
}

/** What the save-password popover (a transparent view above the page) can do. */
export interface PopoverApi {
  state(): Promise<PopoverState>
  onState(cb: (state: PopoverState) => void): () => void
  /** Content height, so the main process can size the view to fit the card. */
  resize(height: number): void
  answer(answer: 'save' | 'never' | 'dismiss', edits?: LoginEdits): void
  reveal(): Promise<string | null>
}

/** What the print dialog (a view of its own above the window) is given when it opens. */
export interface PrintInit {
  options: PrintOptions
  printers: Array<{ name: string; displayName: string; isDefault: boolean }>
  title: string
  url: string
  /** A small picture of the page as it is on screen (a data URL), for the dialog's backdrop. */
  snapshot: string | null
  /** Whether this page's choices are kept for next time (not in private and Tor tabs). */
  remembers: boolean
}

export interface PrintApi {
  init(): Promise<PrintInit | null>
  /** The whole page as a PDF (base64) with the layout options applied, and its page count. */
  preview(o: PrintOptions): Promise<{ pdf: string; pages: number } | null>
  /** Print or save; resolves with what to tell the user. */
  run(o: PrintOptions): Promise<{ ok: boolean; message?: string }>
  /** The system's own print dialog for the page as chosen here; resolves when it is done. */
  system(o: PrintOptions): Promise<{ ok: boolean; message?: string }>
  /** The window's own buttons, which the print view would otherwise cover. */
  windowControl(action: 'minimize' | 'maximize' | 'close'): void
  close(): void
  onOpen(cb: () => void): () => void
}

/** A screen or window a page may capture, as offered in the screen-sharing picker. */
export interface ScreenSource {
  id: string
  name: string
  kind: 'screen' | 'window'
  /** Data URL of a small preview; empty when the system gave none (a minimised window). */
  thumb: string
  /** The window's application icon, shown when there is no preview. */
  icon: string
}

/** What the permission card shows: a site asking for something, or a site asking to share the screen. */
export interface PermissionPromptState {
  /** Which question this is, so an answer can never land on another that took its place. */
  id: number
  origin: string
  /** Asked in a private or Tor tab: the answer is forgotten when Panes closes. */
  temporary?: boolean
  kinds: PermKind[]
  /** Present for screen sharing: what the page may capture, picked from a list instead of allowed or blocked. */
  sources?: ScreenSource[]
  /** The picker is open and the system has not listed what can be shared yet. */
  loading?: boolean
  /** The page asked for the system's sound as well (only whole screens can give it). */
  audio?: boolean
  /** The system itself is keeping apps from this device: the card says so and points to the switch. */
  blocked?: 'camera' | 'microphone'
  /** For opening an app: the name the system gives the app the link opens ("Zoom Meetings"). */
  app?: string
  /** Someone in a shared space asks to drive the tab this person presents: their name and colour. */
  drive?: { name: string; color: string }
  /**
   * A site (or a proxy) asks for a user name and password (HTTP authentication): `host` as it named itself, its
   * `realm` text (the site's own words), and `insecure` when the password would cross the network unencrypted.
   */
  login?: { host: string; realm: string; proxy: boolean; insecure: boolean; retry?: boolean }
  /** The site asks for a certificate that says who you are (client certificate): the ones this computer has. */
  certs?: Array<{ name: string; issuer: string; expires: number }>
  /**
   * Panes asks something of its own (instead of a system dialog): private tabs would close on a restart, a page has
   * unsaved changes, which device to connect. `choices` in order; the answer is { action: 'choose', index }.
   */
  confirm?: {
    title: string
    detail?: string
    choices: Array<{ label: string; tone?: 'primary' | 'danger' }>
    /** Many choices (devices): one per row instead of buttons side by side. */
    list?: boolean
    /** A text field to answer in (a page's prompt()), holding this to start with; its text comes back with the choice. */
    input?: string
    /** A picture shown under the words (a page's QR code), as a data: address. */
    image?: string
    /** Hung from the page's top right, under the top bar, as the site panel is (else the top left, as a site's). */
    align?: 'end'
  }
}

export type PermissionAnswer =
  | { action: 'allow' | 'once' | 'block' | 'cancel' | 'openSettings' }
  | { action: 'share'; sourceId: string; audio: boolean }
  | { action: 'login'; username: string; password: string }
  | { action: 'cert'; index: number }
  | { action: 'choose'; index: number; text?: string }

/** What the permission card (a transparent view above the page) can do. */
export interface PermissionApi {
  state(): Promise<PermissionPromptState | null>
  onState(cb: (state: PermissionPromptState | null) => void): () => void
  resize(height: number): void
  answer(id: number, answer: PermissionAnswer): void
}

/** What the site panel (a transparent view above the page) can do. */
export interface SitePanelApi {
  info(): Promise<SiteInfo | null>
  update(patch: SitePatch): Promise<SiteInfo | null>
  close(): void
  /** Let the user choose an element on the page to hide. */
  pick(): void
  /** The panel was opened (or a pick finished): start from its first screen. */
  onShow(cb: () => void): () => void
  /** The panel has been closed: throw the card away, so the next opening starts fresh. */
  onHide(cb: () => void): () => void
  /** Fresh state while the panel is open: the tab navigated or loaded, a setting changed elsewhere. */
  onInfo(cb: (info: SiteInfo | null) => void): () => void
}

/** One model the chat picker can offer. Unavailable ones are shown disabled, with the reason in `hint`. */
export interface ChatModelOption {
  id: string
  choice: ChatChoice
  /** ChatGPT: the model slug this option selects. */
  chatgptModel?: string
  group: string
  label: string
  available: boolean
  hint: string
  current: boolean
}

/** What the chat panel is told about where chat goes and why it cannot. No keys, no tokens. */
export interface ChatInfo {
  enabled: boolean
  target: ChatTarget | null
  /** The model in use, as the header shows it ("Local - Qwen3 1.7B"). */
  label: string
  /** The small local model: fewer tools, shorter pages. */
  weak: boolean
  limited: boolean
  reauth: boolean
  /** Why chat cannot answer (null when it can). */
  block: ChatBlock | null
  /** The local model is warming up. */
  starting: boolean
  models: ChatModelOption[]
}

/** What a "cannot chat" state's button can ask for. */
export type ChatAction = 'enable-ai' | 'download' | 'cancel-download' | 'retry' | 'settings'

export interface ChatSendRequest {
  turnId: string
  messages: Conversation['messages']
  chips: number[]
  /** Ids of attached files (from chatPickFiles / chatAttach). */
  files?: string[]
  /** The docked panel and the canvas board (both may act), or the read-only popover. */
  mode?: 'panel' | 'popover' | 'canvas'
  /** What the canvas knows that the model should too (the board, the open tabs, selected cards): sent with the
   * question but kept apart from it, so it can be fitted to the model and the question read as typed. */
  context?: string
}

export type ChatStreamEvent = { turnId: string } & (
  | { kind: 'text'; text: string }
  | {
      kind: 'tool'
      part: Extract<Conversation['messages'][number]['parts'][number], { type: 'tool' }>
    }
  | { kind: 'done'; stopped: boolean }
  | { kind: 'error'; message: string; retry: boolean }
)

/** What the ask-about-selection chip and answer card (two small views above the page) can do. */
export interface AskApi {
  /** Chip: start an action. Card: run Ask with a typed question. */
  run(action: AskAction, question?: string): void
  /** The page has mounted and is listening: main sends what to show. */
  ready(): void
  stop(): void
  /** Close and give the keyboard back to the page. */
  close(): void
  copy(): void
  continueInChat(): void
  /** Main shows or re-aims the view: which action the card is for, and a short preview of the selection. */
  onShow(cb: (s: AskShow) => void): () => void
  onEvent(cb: (e: ChatStreamEvent) => void): () => void
}

export interface AskShow {
  action: AskAction
  preview: string
  /** The card only: the answer is waiting for a typed question (Ask), or is being worked on. */
  needsQuestion: boolean
  /** Under the selection (the card then grows downward) or above it. */
  below: boolean
}

/** A Panes-drawn menu to show (main/menuFloat.ts), at a point in the window's content. */
export interface MenuShow {
  /** Which opening it is: what the view sends back names it, so a late answer for an old menu is let go. */
  seq: number
  x: number
  y: number
  title?: string
  /** It ends at the point (opened from a button low in the window). */
  up?: boolean
  items: MenuEntry[]
}

/** The menu view's bridge (preload/menu.ts). */
export interface MenuApi {
  /** null: the menu is gone (the window resized), drawn no longer. */
  onShow(cb: (m: MenuShow | null) => void): () => void
  pick(seq: number, id: string): void
  close(seq: number): void
}

/** A saved address or card (main/formData.ts), for panes://passwords and for filling a form. */
export type FormEntry =
  { id: number; kind: 'address'; address: Address } | { id: number; kind: 'card'; card: Card }

/** A saved address or card as a page's fill menu lists it (never a card's whole number). */
export interface FormEntrySummary {
  id: number
  label: string
  sub: string
}
