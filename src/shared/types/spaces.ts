import type { LayoutNode } from '../layout'
import type { TabKind } from '../tabkind'
import type { CaptureState } from '../capture'
import type { SpaceAttention, TabAttention } from '../attention'
import type { TorState } from '../tor'
import type { TabGroup } from '../tabgroups'
import type { SpaceIcon } from '../spaceicons'

export type SpaceMode = 'system' | 'dark' | 'light'

/** How a space is browsed: tabs (sidebar or top bar) or the canvas board as the whole window. */
export type BrowseWith = 'tabs' | 'canvas'

export interface TabInfo {
  id: number
  url: string
  title: string
  favicon: string | null
  loading: boolean
  /** Opened as a private tab: no history, no saved session, its own in-memory cookies. */
  private: boolean
  /** A private tab that goes out through Tor. */
  tor: boolean
  /** Kept at the start of the list, small, and out of the way of accidental closing. */
  pinned: boolean
  /** What the page is capturing right now: camera, microphone, screen. */
  capture: CaptureState
  /** The sidebar group this tab belongs to, if any. */
  groupId: number | null
  /** This tab's page is out in a floating picture-in-picture window. */
  pip: boolean
  /** The page has been unloaded to save memory (or not loaded yet) and loads when shown. */
  unloaded: boolean
  /** When it was last on screen or open in the canvas preview (ms since epoch; 0: never): what the board's recent-use glow goes by. */
  usedAt: number
  /** When it was opened this run (ms since epoch); 0 for a tab restored from the last run. */
  openedAt: number
  /**
   * The tab it was opened from (a link on that tab's page, Ctrl+T while on it), until it is left for another: where
   * closing it goes back to, and where its card goes on the board (beside that tab's).
   */
  opener?: number
  /** The page is currently making sound. */
  audible: boolean
  /** Its media plays (sound or not, muted or not): what a play/pause button shows. Asked of the page itself. */
  playing?: boolean
  /** The tab's audio is muted by the user. */
  muted: boolean
  /** New messages or a call waiting for the person (cleared once they look at the tab). */
  attention: TabAttention
  /** A shorter title to show in place of `title` (AI titles, on), or null. Display only. */
  aiTitle: string | null
  bookmarked: boolean
  canGoBack: boolean
  canGoForward: boolean
}

/** Interface settings a space can override; anything unset falls back to the global setting. */
export interface SpaceUi {
  uiScale?: number
  pageZoom?: number
  density?: number
  sidebarWidth?: number
  pageMargin?: number
  addressSize?: number
  urlDisplay?: 'full' | 'host'
}

/** A named, themed set of tabs with its own sidebar and address bar configuration. */
export interface Space {
  id: number
  name: string
  /** Primary theme colour; also the colour of the space's chip. */
  color: string
  /** Optional second colour; with one set the window background is a gradient between the two. */
  color2: string | null
  /** How strongly the theme tints the window, 0 to 1. */
  tint: number
  /** Film grain over the tinted background, 0 to 1. */
  grain: number
  /** Glyph on the space's avatar. */
  icon: SpaceIcon
  /** Light or dark interface while in this space; 'system' follows the operating system. */
  mode: SpaceMode
  ui: SpaceUi
  /** Tabs or canvas for this space; null follows the global setting. */
  browseWith: BrowseWith | null
  /** Page recolouring for individual sites, only while browsing in this space. Keyed by siteKey(). */
  sites: Record<string, SiteTheme>
  /** Shared with others (tasks/shared-spaces.md); the room itself is kept by main, never sent here. */
  shared?: true
}

/** Someone else in a shared space. */
export interface SharePerson {
  /** Their id in the room (changes each time they join). */
  id: number
  name: string
  color: string
  /** Where their pointer is on the board (board coordinates); null when it is elsewhere. */
  cursor: { x: number; y: number } | null
  /** Their address at the relay, for a live tab's signals (see shared/share/live.ts); 0 until known. */
  rtc: number
  /** They take files sent straight to them (renderer/fileSend.ts): Panes, not a browser. */
  files: boolean
  /** The tab they show live, if they do. */
  live: { title: string; url: string } | null
}

/** A shared space's chat as the window gets it. */
export interface SpaceChat {
  messages: import('../share/chat').ChatMessage[]
  /** This person among the writers (their own messages are drawn on the right). */
  me: import('../share/chat').ChatMe
}

/** How a shared space is doing. */
export interface ShareState {
  status: 'connecting' | 'syncing' | 'live' | 'offline' | 'refused'
  people: SharePerson[]
  me: { name: string; color: string }
  /** The tab this person shows live in the space, if any (its host side runs in the window, LiveHosts.tsx). */
  liveTab: number | null
}

/** A boost: how one site's pages are restyled in one space. Colour, type, hidden parts and your own CSS. */
export interface SiteTheme {
  /** Invert the page into a dark version (pictures stay as they are). */
  dark: boolean
  /** The theme colour: pages are mapped from near-black to near-white along a gradient built from it. */
  tint: string | null
  /** How far the page moves toward the theme, 0 to 1. */
  strength: number
  /** 0.6 to 1.4; 1 leaves it alone. */
  brightness: number
  contrast: number
  /** 0 to 2; 1 leaves it alone. */
  saturation: number
  /** A key of BOOST_FONTS, or null for the site's own typeface. */
  font: string | null
  /** Selectors of elements to hide (zapped). */
  zap: string[]
  /** Your own CSS, applied last. */
  css: string
}

/** Fields of a space that can be edited; main validates every one. */
export interface SpacePatch {
  name?: string
  color?: string
  color2?: string | null
  tint?: number
  grain?: number
  icon?: SpaceIcon
  mode?: SpaceMode
  ui?: SpaceUi
  browseWith?: BrowseWith | null
}

/** A tab in the now-playing island, from any space (TabsState.nowPlaying). */
export interface PlayingTab {
  id: number
  spaceId: number
  url: string
  title: string
  aiTitle: string | null
  favicon: string | null
  private: boolean
  tor: boolean
  /** Making sound now (muted or not). */
  audible: boolean
  muted: boolean
  /** Its media plays (paused: false). */
  playing: boolean
  capture: TabInfo['capture']
}

export interface TabsState {
  tabs: TabInfo[]
  activeId: number | null
  /** Tiled group of tabs shown together, if any. */
  layout: LayoutNode | null
  spaces: Space[]
  activeSpaceId: number
  /** Groups in the active space, in no particular order (tab order says where each one sits). */
  tabGroups: TabGroup[]
  /** Sound in every space, not just this one: a space with a tab playing (or muted) shows it. */
  spaceAudio: Record<number, { playing: boolean; muted: boolean }>
  /** What is waiting in every space (only spaces with something): unread, unseen, a call and the tab it is in. */
  spaceAttention: Record<number, SpaceAttention>
  /** Now playing in every space, in the island's order (shared/nowPlaying.ts): calls, then what is heard, then the rest. */
  nowPlaying: PlayingTab[]
  /** Tor, for Tor tabs that wait on it and for the chip that says how it is doing. */
  tor: { state: TorState; progress: number; message: string; tabs: number }
  /** Something that just happened, said for a few seconds (a saved session). `id` tells one saying from the next. */
  notice: { id: number; text: string } | null
  /**
   * Whether what is on screen is a private or Tor page, which dresses the window: the active tab in the tab view; on
   * the board, the page open in its preview only (a private tab behind the board does not make the board private).
   */
  screenKind: TabKind
}

export interface Rect {
  x: number
  y: number
  width: number
  height: number
}

/** What is under a floating view's cards, for its frosted glass (main/backdrop.ts, renderer components/Backdrop.tsx).
 * Each floating view's preload exposes it as window.backdrop (its own copy: sandboxed preloads cannot share a module). */
export interface BackdropApi {
  layers(area: Rect): Promise<BackdropLayer[] | null>
}

/** What is under a floating view's card (main/backdrop.ts), a still picture placed in that view's own coordinates. */
export interface BackdropLayer extends Rect {
  /** The picture, small (it is blurred anyway), as a data: address. */
  image: string
  /** A page playing sound or video: what is under the card changes, so the card takes it again now and then. */
  live?: boolean
}

/** Commands main sends to the renderer UI (usually from keyboard shortcuts). */
/** What the canvas preview's page menu hands back for the board to do itself. */
export type PageMenuPick =
  'ask' | 'find' | 'site' | 'reader' | 'live' | 'close' | import('../ai/canvasMenu').ShareAct
/** Shortcuts main routes to the open canvas preview ('zoom': its page zoom changed, read it again). */
/** `back`: Ctrl+W closed the preview's page; the page it was opened from takes its place, else the preview closes. */
/** `new`, `new-private`, `new-tor`: Ctrl+T (Ctrl+Shift+N) over the preview: its search popover asks what to open. */
export type PreviewKey =
  'find' | 'address' | 'close' | 'zoom' | 'back' | 'new' | 'new-private' | 'new-tor'

export type UiCommand =
  | 'focus-address'
  /** Ctrl+T: keep what is typed until the field it is for appears (renderer/typeAhead.ts) */
  | 'type-ahead'
  | 'toggle-taskview'
  | 'toggle-sidebar'
  | 'find'
  | 'open-stack'
  | 'toggle-canvas'
  /** Ctrl+Shift+N and the menus' private and Tor tabs: the search, set to open what is typed in that kind of tab */
  | 'new-private'
  | 'new-tor'
  | 'toggle-chat'
