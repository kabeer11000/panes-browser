import type { PerformanceMode, RunningMode } from '../performance'
import type { PermDecision, PermKind, PermSetting } from '../permissions'
import type { TabKind } from '../tabkind'
import type { CaptureState } from '../capture'
import type { YouTubeCodec, YouTubeQuality } from '../youtube'
import type { AiSettings } from '../ai/types'
import type { BrowseWith, SiteTheme } from './spaces'

export type SearchEngineId = 'duckduckgo' | 'google' | 'bing' | 'brave'

/** See Settings.touchpadSmoothing and shared/freeScroll.ts. */
export type TouchpadSmoothing = 'responsive' | 'balanced' | 'smooth'
/** See Settings.previewSwipe and shared/edgeSwipe.ts. */
export type PreviewSwipe = 'off' | 'edge' | 'easy'

export interface Settings {
  searchEngine: SearchEngineId
  adblock: boolean
  /** Sites (host names) where the ad blocker is off even though it is on everywhere else. */
  adblockOffSites: string[]
  /** Sites where requests are still blocked but the blocker leaves the page's own elements alone. */
  adblockCosmeticOffSites: string[]
  /**
   * Block a site's own requests and generic page elements too, not only other sites' ads and trackers
   * (Brave's "Aggressive" against its default "Standard").
   */
  adblockAggressive: boolean
  /** Sites blocked aggressively even while the global setting is Standard. */
  adblockAggressiveSites: string[]
  /** Reach Tor through Snowflake bridges (for networks that block Tor). */
  torSnowflake: boolean
  /** Ask where to save each download (the system's Save As dialog) instead of saving straight away. */
  downloadAsk: boolean
  /** Where downloads go, and where the Save As dialog opens; null is the system Downloads folder. Set only through the folder picker. */
  downloadDir: string | null
  /** Where the local AI models are kept; null: <userData>/ai/models. Set only by the main process. */
  aiModelsDir: string | null
  /** Sites whose tabs are always muted, subdomains included. */
  mutedSites: string[]
  /** Page zoom per site (host name to Chromium zoom level; 0 is 100%). */
  siteZoom: Record<string, number>
  startup: 'newtab' | 'restore'
  accent: string
  /** Scales text and icons in the sidebar and headers. */
  uiScale: number
  /** Scales heights and spacing, so lower is thinner. */
  density: number
  sidebarWidth: number
  /** Space around the page area in px. */
  pageMargin: number
  /** Scales the address bar's height and text. */
  addressSize: number
  /** How large pages start out, as a zoom level (0 is 100%). A site's own zoom wins. */
  pageZoom: number
  /** Show the full address, or just the site name, when the bar is not being edited. */
  urlDisplay: 'full' | 'host'
  /** A daily landscape photo behind the new tab page (fetched from picsum.photos; never in private or Tor tabs). */
  newTabPhoto: boolean
  /** The photo kept on the new tab page (an id from shared/photos); null follows the daily one. */
  newTabPhotoId: number | null
  /** The new tab photo as a two-tone dither in the space's colours (off: the photo as it is). */
  newTabDither: boolean
  /** Send what you type in the command bar to your search engine to get suggestions. */
  searchSuggestions: boolean
  /** Offer pages from your history and bookmarks in the command bar. */
  historySuggestions: boolean
  /** With the sidebar collapsed, hide the top bar until the pointer touches the top edge. */
  autoHideTopBar: boolean
  /** The board's bars and popovers translucent with a blur behind (off in efficient mode, whatever this says). */
  frostedGlass: boolean
  /** Motion in Panes' own interface (springs, fades, slides). Off: everything appears in its place at once. */
  animations: boolean
  /** Websites may draw frosted-glass backgrounds (backdrop-filter). Off: turned off in every page (main/sitePrefs.ts). */
  websiteBlur: boolean
  /** Websites' animations run. Off: their CSS animations and transitions end at once (main/sitePrefs.ts). */
  websiteAnimations: boolean
  /** Split view: a pane's header (its title, grip and close) shows only while the pointer is on its strip, or in a drag. */
  paneHeadsOnHover: boolean
  /** Panes' own tooltips on its buttons (and no system ones in their place when off). */
  tooltips: boolean
  /** Keyboard shortcuts listed beside the items in menus (right-click menus, the board's space list). Off by
   * default: the lists read cleaner, and the keys still work. */
  menuShortcuts: boolean
  /** Send usage statistics (counts and times, never contents) to Panes' relay; asked on the welcome tour. */
  usageStats: boolean
  /** The server new shared spaces go to (an origin); null: Panes' own (shared/share/servers.ts). */
  shareServer: string | null
  /** Servers whose spaces join without asking: added here, or said yes to once. */
  shareServersKnown: string[]
  /** A link to a space on a server not among those: ask once, join, or refuse. */
  shareServerPolicy: import('../share/servers').ServerPolicy
  /** A TURN server of the person's own, used for live tabs instead of the server's; null: the server's. */
  shareTurn: import('../share/servers').OwnTurn | null
  /** Offer saved addresses and cards in forms, and offer to save new ones (main/formData.ts). */
  formFill: boolean
  /** With the sidebar collapsed, open it when the pointer touches the left edge; it tucks away again when the pointer leaves. */
  sidebarHover: boolean
  /** Tabs down the side (a sidebar) or along the top. */
  tabLayout: 'vertical' | 'horizontal'
  /** Two-finger touchpad panning on the board (Windows): how far it moves for the same finger travel, x1 usual. */
  touchpadSpeed: number
  /** How long the board glides on after the fingers lift (its slowing time, ms); 0 stops it where they lifted. */
  touchpadGlide: number
  /** How far the board trails the fingers to move evenly: less is snappier, more is silkier. */
  touchpadSmoothing: TouchpadSmoothing
  /** Two fingers sliding down from the touchpad's top edge close the board's preview: off, from the very edge, or easier. */
  previewSwipe: PreviewSwipe
  /** Where the board's preview keeps its toolbar: above the page (as a window does) or below it, nearer the hand. */
  previewBar: 'top' | 'bottom'
  /**
   * How the board's preview looks: 'classic' (the page edge to edge, one full toolbar) or 'focus' (the page lifted in
   * a margin of the board, a minimal toolbar; recent tabs and the rest are in Ctrl+Tab and More).
   */
  previewStyle: 'classic' | 'focus'
  /** Tab view, Windows touchpad: two fingers sliding sideways on a page go back or forward. */
  swipeHistory: boolean
  /** Tab view, Windows touchpad: two fingers sliding in from the pad's left or right edge switch to the previous or next tab. */
  swipeTabs: boolean
  /** Browse with tabs or with the canvas board; each space can override it (Space.browseWith). */
  browseWith: BrowseWith
  /** With tabs along the top, the address bar spans the whole row rather than sitting in the middle of it. */
  fullWidthAddress: boolean
  /** Where the command bar appears: grown out of the address bar, or centred on the page. */
  searchStyle: 'dropdown' | 'center'
  /** Pane view (Ctrl and scroll): the tabs fill the page area, or a small strip down the right edge beside the page. */
  paneView: 'full' | 'side'
  /** Letting go of Ctrl in the pane view: open the tab it is on (as Alt+Tab does), or leave the view open. */
  paneViewRelease: 'select' | 'stay'
  /** What opens mailto: links (and the feedback message): the system's email app, or a web mail service. */
  mailHandler: 'system' | 'gmail' | 'outlook' | 'yahoo'
  /** In a dark space, darken pages that do not have a dark theme of their own. */
  darkenSites: boolean
  /** The welcome pages have been seen (or skipped). */
  onboarded: boolean
  /** Show the "make Panes your default browser" prompt until it is answered or dismissed. */
  askDefaultBrowser: boolean
  /** How Chromium is set up at launch: one process per tab, or tabs of a site sharing one. Applies after a restart. */
  performanceMode: PerformanceMode
  /**
   * Connect over QUIC (HTTP/3) where a site offers it. Off for networks that block or break it (many corporate
   * ones): everything then goes over TCP. Chromium's switch is for the whole browser, read at launch: after a restart.
   */
  quic: boolean
  /**
   * Global Privacy Control: every site is told not to sell or share your data (the Sec-GPC header and
   * navigator.globalPrivacyControl), a request some laws make binding. Every tab, private and Tor ones too.
   */
  privacySignal: boolean
  /** Ask http: pages over https: first, back to http: when a site has no https (Chrome's HTTPS upgrades). */
  httpsFirst: boolean
  /**
   * Get ready for the page you are about to open: connect to a link's site while the pointer rests on it, and to the
   * address bar's top suggestion while you type (main/prefetch.ts). Never in private or Tor tabs.
   */
  preloadPages: boolean
  /** A link that opens a new tab opens it behind the page you are on (Ctrl+click always does): shared/linkOpen.ts. */
  linksInBackground: boolean
  /** Unload background tabs to free memory. They reload when you open them. */
  memorySaver: boolean
  /** Playing videos show live on their board cards (a tab stream each); off, cards keep a still picture. */
  liveCards: boolean
  /**
   * Tidy groups the board's tabs by topic without a model, from their titles and addresses (shared/ai/topics.ts),
   * whether AI is on or off. Off, tabs the AI index has not read are grouped by site.
   */
  smartTidy: boolean
  /**
   * Board cards' pictures taken larger (shared/tabPictures.ts cardPicWidth) and kept larger by the board's GL layer:
   * cards stay sharp zoomed in. Off, smaller pictures for less memory.
   */
  sharpCardPictures: boolean
  /**
   * Experimental: pages are drawn off screen into the window itself (GPU textures, no copy) instead of in native views,
   * so the board can move and scale them like anything else. Applies to pages as they load.
   */
  offscreenPages: boolean
  /** Minutes a background tab can sit unused before it is unloaded. */
  unloadIdleMin: number
  /** Most tabs kept loaded at once; 0 means no limit. */
  maxLoadedTabs: number
  /** Most memory Panes itself may use, MB, its local AI included (MEMORY_LIMIT_CHOICES_MB); 0 means no limit. */
  memoryLimitMb: number
  /**
   * On battery or with the processor held back: lighter effects, background AI waits, hidden tabs rest sooner, the
   * low-power graphics (shared/power.ts).
   */
  savePowerOnBattery: boolean
  /** Websites get the camera mirrored, as a mirror shows you (shared/cameraMirror.ts). */
  mirrorCamera: boolean
  /** Tabs in spaces you are not using rest (stop running) after a couple of minutes, instead of the usual wait. */
  unloadOtherSpaces: boolean
  /** Sites whose tabs are never unloaded (host names; subdomains match too). */
  neverUnloadSites: string[]
  /** After a restart, this many recently used tabs load in the background so they open at once; 0 is off. */
  preloadTabs: number
  /** Debugging Panes itself: Ctrl+Shift+F12 opens DevTools on its interface, and React Scan shows re-renders. */
  debugPanes: boolean
  /** YouTube: hide Shorts shelves, the Shorts menu entry and Shorts in results. */
  youtubeHideShorts: boolean
  /** YouTube: hide the cards and end screen laid over a video. */
  youtubeHideEndCards: boolean
  youtubeHideComments: boolean
  /** YouTube: the speed each video starts at (1 leaves it to YouTube). */
  youtubeSpeed: number
  /** YouTube: the quality each video starts at, or the best below it (`auto` leaves it to YouTube). */
  youtubeQuality: YouTubeQuality
  /** YouTube: video formats to avoid, to save CPU and battery (`auto` avoids none). */
  youtubeCodec: YouTubeCodec
  /** YouTube: open videos in theater mode. */
  youtubeTheater: boolean
  /** YouTube: leave its "autoplay the next video" switch alone (false turns it off). */
  youtubeAutoplay: boolean
  /** Local AI and the quiet features built on it. Off by default. */
  ai: AiSettings
}

/** What the memory section of settings shows. */
export interface MemoryStats {
  usedMb: number
  loaded: number
  unloaded: number
  /** The mode this run actually started in (the setting may have changed since). */
  runningMode: RunningMode
  /** This computer's memory, which Auto decides by. */
  totalGb: number
}

/** The certificate a site last presented over HTTPS, as Chromium checked it. */
export interface SiteCert {
  subject: string
  issuer: string
  /** ms since epoch */
  validFrom: number
  validTo: number
  /** Chromium accepted it; false when the page was let through despite an error. */
  ok: boolean
}

/** One kind of access in the site settings: its setting, and how the page on screen stands with it. */
export interface SitePerm {
  kind: PermKind
  setting: PermSetting
  /** "Allow this time": when it lapses (ms since epoch), else null. */
  until: number | null
  /** What the page on screen was told when it last asked, or null if it has not asked since it loaded. */
  asked: 'granted' | 'refused' | null
}

/** What the site settings panel shows for the page you are on. */
export interface SiteInfo {
  key: string
  origin: string
  /** host[:port], as the panel names the site */
  host: string
  title: string
  favicon: string | null
  loading: boolean
  secure: boolean
  /** The certificate behind `secure`, when one has been seen this run. */
  cert: SiteCert | null
  /** A private or Tor tab: its answers and data last only until Panes closes. */
  tabKind: TabKind
  /** Cookies this site has set that the browser would send it. */
  cookies: number
  spaceName: string
  /** `global` is the main ad blocker switch; `off` is this site's exception. */
  adblock: {
    global: boolean
    off: boolean
    cosmetic: boolean
    blocked: number
    /** Aggressive everywhere (Settings) / on this site. */
    aggressiveGlobal: boolean
    aggressive: boolean
  }
  /** This site's boost in the current space, or null for none. */
  boost: SiteTheme | null
  keepLoaded: boolean
  /** The site's page zoom as a Chromium level: 0 is 100%, each step is one 1.2 times. */
  zoom: number
  /** Where its space starts pages out, a level: what the reset button returns to. */
  defaultZoom: number
  /** The site is muted wherever it is open. */
  muted: boolean
  /** Every kind, in PERM_KINDS order. */
  perms: SitePerm[]
  /** Kinds whose current setting the page will only see once it reloads. */
  reload: PermKind[]
  /** What the page is capturing right now. */
  capture: CaptureState
  /** The space's own colour, for the panel to wear. */
  theme: { color: string; tint: number }
}

/** One change from the panel; main validates every field. */
export interface SitePatch {
  adblockOff?: boolean
  /** Forget the site's cookies and stored data. */
  clearData?: boolean
  /** Reload the page, so it sees settings it could not be told about. */
  reload?: boolean
  /** Whether the blocker may hide elements on the page (requests stay blocked either way). */
  adblockCosmetic?: boolean
  /** Block aggressively on this site. */
  adblockAggressive?: boolean
  boost?: SiteTheme | null
  /** Hide one more element (its selector), or bring one back. */
  zapAdd?: string
  zapRemove?: string
  keepLoaded?: boolean
  muted?: boolean
  zoom?: number
  /** A decision for one kind of access, or null to ask again. */
  perm?: { kind: PermKind; decision: PermDecision | null }
  reset?: boolean
}

export interface FindResult {
  active: number
  matches: number
}

/** The find bar's own view (main/findFloat.ts), floating over the page's top right as Chrome's does. */
export interface FindApi {
  /** Search the page; again with the same text: the next (or previous) match. Empty text clears it. */
  find(text: string, forward?: boolean): void
  /** Clear the highlights and put the bar away. */
  close(): void
  onResult(cb: (result: FindResult) => void): () => void
  /** Shown again (Ctrl+F once more): select what is typed. */
  onFocus(cb: () => void): () => void
}
