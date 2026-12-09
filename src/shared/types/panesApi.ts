import type { LocalSuggestion } from '../search'
import type { PageEdges } from '../edgeColor'
import type { UpdateState } from '../update'
import type { Edge } from '../layout'
import type { CaptureKind } from '../capture'
import type { KeyLike } from '../tour'
import type { SmartNewTab } from '../newtab'
import type { TabGroup } from '../tabgroups'
import type { ChatChoice } from '../ai/types'
import type { ChatFile, Conversation } from '../ai/chatConv'
import type { CanvasState, Group } from '../ai/canvas'
import type { CanvasFoundEvent } from '../ai/canvasFind'
import type { VideoRegion } from '../ai/tabStream'
import type { TabsPatch } from '../tabPatch'
import type { TabKind } from '../tabkind'
import type { CanvasPageContent, CanvasReaderDoc } from '../ai/canvasItems'
import type {
  PageMenuPick,
  PreviewKey,
  Rect,
  ShareState,
  SpaceChat,
  SpacePatch,
  TabsState,
  UiCommand
} from './spaces'
import type { FindResult, Settings, SiteInfo, SitePatch } from './settings'
import type { LoginEdits, PasswordPrompt } from './pages'
import type {
  ChatAction,
  ChatInfo,
  ChatSendRequest,
  ChatStreamEvent,
  PromptAnchor,
  TabHoverAnchor
} from './windows'

/** What an overlay does about the pages' pictures as they step aside (see PanesApi.setOverlay). */
export type OverlaySnapshot = boolean | 'changed' | 'after'

/** One entry of a menu the interface asks for (PanesApi.menu). */
export type UiMenuItem = { id: string; label: string; enabled?: boolean } | { separator: true }

export interface PanesApi {
  /** Whether a tab's page is drawn off screen into this window (Settings, Draw pages inside the window). */
  isOffscreenTab?(tabId: number): boolean
  getState(): Promise<InitialData>
  /** The whole state on every push, put together in the preload from the patches. Prefer onTabsPatch for anything that runs often. */
  onState(cb: (state: TabsState) => void): () => void
  /** Each push as it comes: only what changed (shared/tabPatch.ts TabsMirror applies them). */
  onTabsPatch(cb: (patch: TabsPatch) => void): () => void
  /** The colours down the left edge of the pages beside the sidebar and along the top of the pages under the top tabs
   * (shared/edgeColor.ts): last sent, and pushes. */
  getEdges(): Promise<PageEdges>
  onEdges(cb: (edges: PageEdges) => void): () => void
  onThumb(cb: (id: number, dataUrl: string) => void): () => void
  onCommand(cb: (cmd: UiCommand) => void): () => void
  /**
   * A key typed just after Ctrl+T, kept by main from where it landed (this window or a page) and numbered: it belongs
   * to the field that is coming (renderer/typeAhead.ts).
   */
  onTypeAheadKey(cb: (key: string, seq: number) => void): () => void
  /** The keys main sent up to `seq` are handled and no more are wanted: main lets the keyboard be (keepDone). */
  typeAheadDone(seq: number): void
  /** Ctrl+wheel over a page. dy uses DOM units: positive = scroll down (deeper into the stack). */
  onStackWheel(cb: (dy: number) => void): () => void
  /** Ctrl key released (commit point for the tab stack). */
  onStackRelease(cb: () => void): () => void
  /** `opener`: the tab it is opened from (Ctrl+T from that tab's preview): see TabInfo.opener. */
  createTab(input?: string, opener?: number): void
  closeTab(id: number): void
  /** Pin a tab (it goes after the pinned ones) or unpin it, as the sidebar's tab menu does. */
  setPinned(id: number, pinned: boolean): void
  /** Close several at once: one update for them all (the board's bulk close). */
  closeTabs(ids: number[]): void
  activateTab(id: number): void
  navigate(input: string): void
  back(): void
  forward(): void
  reload(): void
  stop(): void
  /** Where each visible tab's native view goes, keyed by tab id. */
  setContentBounds(rects: Record<number, Rect>): void
  splitWith(id: number): void
  /** Tile several tabs side by side (the tabs picked with Shift or Ctrl). */
  splitMany(ids: number[]): void
  unsplit(keepId?: number): void
  toggleSplit(): void
  /** Ctrl+P: the print dialog for the page on screen. */
  print(): void
  /** An app action from the command bar that main performs (see ACTIONS in shared/search.ts). */
  runAction(id: string): void
  /** Open the chat panel, optionally with some text (a selection) put in its box. */
  onAskAi(cb: (text: string | null) => void): () => void
  /** Drop a tab on an edge (or the centre) of the pane showing targetId. */
  dropTab(id: number, targetId: number, edge: Edge | 'center'): void
  closePane(id: number): void
  /** Native right-click menus; their choices come back as state changes (and rename requests). */
  /**
   * A tab's menu. `share`: its place in a shared space, as the board knows it (the board's strip): the menu offers
   * sharing as a card's does, and the pick comes back for the board to run.
   */
  tabMenu(
    id: number,
    picked?: number[],
    share?: import('../ai/canvasMenu').ShareFacts
  ): Promise<import('../ai/canvasMenu').ShareAct | null>
  /** The usual page menu for one tab (native, over everything); what the caller does itself comes back. */
  pageMenu(
    id: number,
    x?: number,
    y?: number,
    live?: boolean,
    share?: import('../ai/canvasMenu').ShareFacts
  ): Promise<PageMenuPick | null>
  /** The pointer rests on a tab (with where it is) or has left it (null): show or hide its card. */
  tabHover(id: number | null, anchor?: TabHoverAnchor): void
  /** The pointer rests on a tab or its card: main gets it ready (wakes or loads it) before it is opened. */
  tabIntent(id: number): void
  /** Open the email app with a message to the developer. */
  sendFeedback(): void
  /** Take the downloads bin off the window (the pane view is open over its edge), or let it back. */
  hideDock(hide: boolean): void
  /** Open or close the site panel under the address bar's site button. */
  toggleSitePanel(anchor: Rect): void
  addToGroup(id: number, groupId: number): void
  siteInfo(): Promise<SiteInfo | null>
  siteUpdate(patch: SitePatch): Promise<SiteInfo | null>
  groupMenu(id: number): void
  /** Mute what is playing in a space, or (when nothing is) unmute what was muted. */
  muteSpace(id: number): void
  /** A private tab, loading `input` (an address or search) when given. */
  newPrivateTab(input?: string): void
  /** Start Tor again (it dropped, or could not connect). */
  torReconnect(): void
  /** A Tor tab, loading `input` once Tor is up when given. */
  newTorTab(input?: string): void
  /** The browser menu (pages, sessions, settings) at a point, for when there is no sidebar to hold those buttons. */
  appMenu(x: number, y: number): void
  /** Panes' own menu over everything, at a point in the window (the pointer when left out): the picked id, or null. */
  menu(items: UiMenuItem[], x?: number, y?: number): Promise<string | null>
  updateGroup(id: number, patch: Partial<Pick<TabGroup, 'name' | 'color' | 'collapsed'>>): void
  onRenameGroup(cb: (id: number) => void): () => void
  /** End what a tab is capturing (camera, microphone or screen). */
  stopCapture(id: number, kinds: CaptureKind[]): void
  toggleMute(id: number): void
  /** Take a paused tab off the now-playing island (shared/nowPlaying.ts). */
  forgetPlaying(id: number): void
  /** Play or pause the video or audio on a tab's page, wherever it is; null when it has none. */
  mediaPlay(id: number, action: 'toggle' | 'play' | 'pause'): Promise<{ paused: boolean } | null>
  /** Keep this photo on the new tab page (null goes back to the daily one). */
  setNewTabPhoto(id: number | null): void
  /** Float the current tab's video in a small window (or bring it back). */
  togglePip(): void
  exitPip(): void
  /** Ask main to watch the cursor and report when it touches the top edge (auto-hidden top bar). */
  watchTopBar(enabled: boolean, barPx: number): void
  /** Tell main whether the left-edge sidebar trigger is wanted and where the sidebar stands. */
  watchSidebar(enabled: boolean, open: boolean, openedByHover: boolean, widthPx: number): void
  /** Whether Panes is the default browser, for the sidebar prompt. */
  isDefaultBrowser(): Promise<boolean>
  setDefaultBrowser(): Promise<void>
  /** Stop asking about the default browser. */
  dismissDefaultBrowser(): void
  onSideHover(cb: (action: 'open' | 'close') => void): () => void
  onPeekBar(cb: (show: boolean) => void): () => void
  /** Split view headers on hover: main watches the cursor at the top of the split's pages while this is on. */
  watchPaneHeads(enabled: boolean): void
  /** The pane (its tab) whose header the pointer asks for now, or null for none. */
  onPaneHead(cb: (tabId: number | null) => void): () => void
  suggestLocal(query: string): Promise<LocalSuggestion[]>
  /** Remove a history suggestion: every visit to that address leaves the history. */
  forgetSuggestion(url: string): Promise<void>
  /** The address bar's pick settled on this (an address or a search): main connects to its site ahead of Enter. */
  preconnect(input: string): void
  /** A chat box that takes formatting keys has the keyboard (or lost it): main lets Ctrl+B, Ctrl+U... through. */
  setFormatFocus(on: boolean): void
  /** Boards, articles to go back to and a usual site for a blank tab; null while AI is off (shared/newtab.ts). */
  newTabSmart(): Promise<SmartNewTab | null>
  /** Switch to the space and open its canvas board. */
  openBoard(spaceId: number): void
  /** The search engine's suggestions. `kind`: the kind of page typed for; main answers only for a normal one. */
  suggestRemote(query: string, kind: 'normal'): Promise<string[]>
  /** Pages from history that match by meaning (AI). Empty when AI is off or it takes too long. */
  suggestSemantic(query: string, exclude: string[]): Promise<LocalSuggestion[]>
  /** The command bar opened: get the embedding model ready. */
  aiWarm(): void
  /** A search field opened in the window (true) or went (false): no page may take the keyboard from it meanwhile. */
  searchField(open: boolean): void
  /** The chat panel: where it is answered (no keys or tokens), and the turn, saved conversations and events. */
  chatInfo(): Promise<ChatInfo>
  chatSend(req: ChatSendRequest): Promise<{ dropped: number[] }>
  /** The local model reads the next turn's start (instructions, pages, conversation) ahead, while the person types. */
  chatPrime(req: Pick<ChatSendRequest, 'messages' | 'chips' | 'files'>): void
  /** Pick files to attach (a system dialog). */
  chatPickFiles(): Promise<{ files: ChatFile[]; failed: string[] }>
  /** Attach files dropped on the chat (File objects; their paths are read in the preload). */
  chatAttach(files: File[]): Promise<{ files: ChatFile[]; failed: string[] }>
  chatStop(turnId: string): void
  chatAnswer(turnId: string, callId: string, ok: boolean): void
  chatList(): Promise<Array<{ id: string; title: string; updated: number }>>
  chatLoad(id: string): Promise<Conversation | null>
  /** Keep a conversation; `ephemeral` ones (started on a private or Tor tab) are never kept. */
  chatSave(conv: Conversation, ephemeral: boolean): void
  chatDelete(id: string): void
  chatAction(action: ChatAction): void
  /** Pick the model chat uses: the same setting as Settings, Cloud AI, Chat uses. */
  chatSetModel(choice: ChatChoice, chatgptModel?: string): void
  /** Something that decides where chat goes changed (settings, a download, a sign-in): ask chatInfo again. */
  onChatChanged(cb: () => void): () => void
  onChatEvent(cb: (e: ChatStreamEvent) => void): () => void
  /** A kept conversation got its name from the model (the list should be read again). */
  onChatNamed(cb: (id: string) => void): () => void
  /** Shared spaces (tasks/shared-spaces.md): share one, join from a link, see who is there. */
  share?: {
    /** Share a space: the invite link (null if it could not be shared). */
    start(spaceId: number): Promise<string | null>
    link(spaceId: number): Promise<string | null>
    /** A new invite link: the old one stops working and everyone who had it is cut off. */
    reset(spaceId: number): Promise<string | null>
    /** Join from an invite link: the new space's id, or null when it is not an invite. */
    join(link: string): Promise<number | null>
    stop(spaceId: number): void
    state(spaceId: number): Promise<ShareState | null>
    onState(cb: (spaceId: number, state: ShareState) => void): () => void
    /** Where this person's pointer is on the board (board coordinates), or null. */
    cursor(spaceId: number, at: { x: number; y: number } | null): void
    /** The board took board `n` sent with onRemote (0: it opened from disk); its saves are made from it from now on. */
    took(spaceId: number, n: number): void
    /**
     * Show a tab live to everyone in a shared space (null stops). The tab keeps painting; its title and address
     * go to the others. False when it cannot be shown.
     */
    showLive(spaceId: number, tabId: number | null): Promise<boolean>
    /** The tab this person shows live in a space, if any. */
    liveTab(spaceId: number): Promise<number | null>
    /** ICE servers for live tab calls in a shared space (its relay's STUN and TURN); null: use the built-in STUN. */
    ice(spaceId: number): Promise<RTCIceServer[] | null>
    /** Where the pointer is over this person's live tab on screen, as page fractions (null: not over it). */
    pointer(spaceId: number): Promise<{ x: number; y: number } | null>
    /** The live tab's page cursor (a CSS cursor name), for whoever drives it. */
    pageCursor(spaceId: number): Promise<string | null>
    /** Where the live tab's main video is (x, y, w, h as fractions of its page), or null. */
    liveVideo(spaceId: number): Promise<[number, number, number, number] | null>
    /** The shape the watchers see the live tab in (width / height): while the host is not looking at it, it takes it. */
    liveAspect(spaceId: number, aspect: number): void
    /**
     * Ask this person whether someone may drive their live tab, on a card above every page (the permission card).
     * True: let them. False: no, or the question was taken back (askDriveCancel: they left, or asked elsewhere).
     */
    askDrive(spaceId: number, name: string, color: string): Promise<boolean>
    askDriveCancel(spaceId: number): void
    /** A shared space's chat (shared/share/chat.ts): the latest messages, and this person's id among the writers. */
    chat(spaceId: number): Promise<SpaceChat | null>
    onChat(cb: (spaceId: number, chat: SpaceChat) => void): () => void
    /** With `file`: offer that file in the chat (renderer/fileSend.ts keeps it while Panes is open). */
    say(spaceId: number, text: string, file?: import('../share/chat').ChatFile): void
    /** Change one's own message's words; take back a message (one's own, or anyone's for the owner); clear (owner). */
    editChat(spaceId: number, id: string, text: string): void
    deleteChat(spaceId: number, id: string): void
    clearChat(spaceId: number): void
    /** A WebRTC signal to someone in the room (by their relay address), and the ones that come. */
    signal(spaceId: number, to: number, data: string): void
    onSignal(cb: (spaceId: number, from: number, data: string) => void): () => void
    /**
     * A file someone offers to send straight here (shared/share/transfer.ts): asked on a card; the transfer's number
     * when it is taken, else null. `key` names the offer, to take the question back (`recvUnask`).
     */
    recvAsk(
      key: string,
      spaceId: number,
      from: number,
      name: string,
      size: number
    ): Promise<number | null>
    recvUnask(key: string): void
    /** As recvAsk, for a file this person chose to download (from the chat): no card. */
    recvTake(
      key: string,
      spaceId: number,
      from: number,
      name: string,
      size: number
    ): Promise<number | null>
    /** A piece of it, in order; then the end (true: all there and kept) or giving up. */
    recvChunk(t: number, data: Uint8Array): void
    recvEnd(t: number): Promise<boolean>
    recvAbort(t: number): void
    /** The person cancelled a file coming here (its downloads row). */
    onRecvCancel(cb: (t: number) => void): () => void
    /** Input from the person driving the tab shown live (checked again in main). */
    input(spaceId: number, event: unknown): void
    /** An invite link on the clipboard for a space not joined yet, or null. */
    clipboardInvite(): Promise<string | null>
    /** The name the others in shared spaces see. */
    setName(name: string): void
  }
  /** Canvas mode (AI phase 3): the saved board, thumbnails, and the AI parts of arranging it. */
  canvas: {
    load(spaceId: number): Promise<{ state: CanvasState | null; boot: string } | null>
    save(spaceId: number, state: CanvasState): void
    /** The board opens: refresh old thumbnails in the background. */
    open(spaceId: number): void
    close(spaceId: number): void
    /** The cards on screen now: only their old pictures are taken again (each is a GPU read-back). */
    inView(spaceId: number, tabIds: number[]): void
    /** The tabs whose cards play live now (main keeps those pages painting); [] when none. */
    streaming(tabIds: number[]): void
    /** A shared space's board changed elsewhere: the board as it is now (this person's own parts kept). */
    onRemote?(cb: (spaceId: number, state: CanvasState, n: number) => void): () => void
    /** Ask for raw touchpad frames while the board is open (Windows only; false when they will not come). */
    touchpad(on: boolean): Promise<boolean>
    /** Two-finger touchpad motion in mm, how many fingers are down, their mean height from the pad's top edge (mm),
     * and when main read it (ms since the epoch: performance.timeOrigin + performance.now()). */
    onTouchpad(
      cb: (dx: number, dy: number, fingers: number, y: number, at: number) => void
    ): () => void
    /** A tab-capture id of a streaming tab for getUserMedia (valid 10 s, this page only); null if not allowed. */
    streamSource(tabId: number): Promise<string | null>
    /** Where the playing video is in a tab's page; null when nothing plays there. */
    videoRegion(tabId: number): Promise<VideoRegion | null>
    /** Sharper pictures of these tabs' pages, about `width` px wide (cards zoomed in on); optional for older preloads. */
    sharpen?(list: Array<{ id: number; width: number }>): void
    /**
     * The board started or stopped moving (pan, fling, zoom), said again every second while it moves: main holds
     * pictures, hover loads and frequent state pushes meanwhile. Optional for older preloads.
     */
    moving?(on: boolean): void
    cluster(spaceId: number): Promise<{ groups: Group[]; semantic: boolean }>
    /** Model names for clusters of tab ids, one per cluster in order (null where none). */
    names(spaceId: number, clusters: number[][]): Promise<(string | null)[]>
    assign(spaceId: number, tabId: number, frames: Record<string, number[]>): Promise<string | null>
    /** Bring back the last n closed tabs (the undo of closing tabs from the board). */
    reopen(n: number): void
    /** What an open tab's page says about itself (null for private, Tor or unloaded tabs). */
    content(tabId: number): Promise<CanvasPageContent | null>
    /** The article of an open tab or of an address, as blocks. */
    reader(req: { tab?: number; url?: string }): Promise<CanvasReaderDoc | null>
    /** Key points of a page for a note (a model's, else its first sentences); null for private or Tor. */
    summarize(req: { tab?: number; url?: string }): Promise<string | null>
    /** A model's call on how to place a page the rules could not place. */
    /** The bytes of a PDF or picture, from the web or from a finished download. */
    bytes(req: { url?: string; file?: string }): Promise<{ mime: string; data: Uint8Array } | null>
    /** Keep a copy of a file dropped or pasted onto the board; its path is then readable with `bytes`. */
    store(file: File): Promise<{ file: string; name: string } | null>
    /** A PNG of part of the window (the board, fitted, its controls hidden). */
    capture(rect: Rect): Promise<Uint8Array | null>
    /** Save an export through a save dialog: a PNG, the PNG as a one-page PDF, or Markdown text. */
    saveFile(req: {
      kind: 'png' | 'pdf' | 'md'
      name: string
      data?: Uint8Array
      text?: string
    }): Promise<boolean>
    /** Search for what the prompt holds: results arrive as `onFound` events. */
    find(queryId: string, query: string, spaceId: number, classify: boolean): void
    cancelFind(queryId: string): void
    onFound(cb: (e: CanvasFoundEvent) => void): () => void
    /**
     * Show one tab's real page at a rect (window coordinates); returns its tab id once it has painted there.
     * `defer`: get it ready (painting out of sight at the rect's size) but leave showing it to a later liveMove.
     * `hold`: the page live now stays on screen this many ms at most while the new one gets ready (a swap in place).
     */
    liveOpen(req: {
      tab?: number
      url?: string
      rect: Rect
      defer?: boolean
      hold?: number
      /** A split's other panes: readied out of sight at their places meanwhile, to show with it, laid out already. */
      companions?: Array<{ id: number; rect: Rect }>
    }): Promise<number | null>
    /** `companions`: a split's other panes, placed in the same step (the panes never move a frame apart). */
    liveMove(tabId: number, rect: Rect, companions?: Array<{ id: number; rect: Rect }>): void
    liveHide(): void
    /** The live page steps aside for a popover over it (parked, still showing to itself), or comes back. */
    liveAside(on: boolean): void
    /** The other panes of a split, live beside the preview's page; [] takes them away. */
    liveCompanions(list: Array<{ id: number; rect: Rect }>): void
    /** A picture of a tab's live page as it is now (stands in for it while it steps aside); null when it has none. */
    liveShot(tabId: number, opts?: { thumb?: boolean }): Promise<string | null>
    /** The preview is about to show this tab live: load or wake it now, while the panel grows. */
    livePrepare(tabId: number): void
    /** Back, forward or reload in the live page of the preview. */
    liveNav(tabId: number, what: 'back' | 'forward' | 'reload' | 'stop'): void
    /** Move the keyboard to a pane of the split open in the preview (its ring and header follow). */
    focusPane(tabId: number): void
    /** The preview opened, moved to another card (its tab, if any) or closed: page shortcuts follow it. */
    preview(open: boolean, tab: number | null): void
    /** A page shortcut meant for the open preview (pressed in its live page, or anywhere while it is open). */
    onPreviewKey(cb: (key: PreviewKey) => void): () => void
    /** A pane of the preview's split was clicked or typed in: page actions go to that tab from here on. */
    onPreviewFocus(cb: (tabId: number) => void): () => void
    /** A fresh picture of the preview's live page, taken once it was still after being used or loaded. */
    onLivePic(cb: (tabId: number, pic: string) => void): () => void
    /** Load an address or search in a card's tab (null: a new background tab); the tab's id, or null. */
    navigate(tab: number | null, input: string): Promise<number | null>
    /**
     * Open `input` in a new tab of that kind behind the board, opened from `opener` (its card goes beside that one);
     * the tab's id, or null. The board shows it (the preview, or a card's menu).
     */
    openKind(input: string, kind: TabKind, opener?: number): Promise<number | null>
    /** The assistant asks the board to do something; answer with `toolResult`. */
    onTool(cb: (id: string, name: string, args: unknown) => void): () => void
    toolResult(id: string, text: string): void
    /** New tab (Ctrl+T, the menu) while the board is open: the board asks where and what instead. */
    onNew(cb: (kind?: TabKind) => void): () => void
    /** A closed tab is coming back (Ctrl+Shift+T): its card goes where the card of tab `id` was. */
    onReopenAt(cb: (id: number) => void): () => void
    /** The assistant opened a tab for the person while the board is up: show its card in the preview, live. */
    onShowTab(cb: (tabId: number) => void): () => void
    /** A playing video's frame, taken as its tab left the screen: the card's picture until its stream comes in. */
    onStill(cb: (tabId: number, src: string) => void): () => void
    /** A page on the board opened a link in a new tab: `from` is the page, `tabId` the new tab (behind the board). */
    /** A page on the board opened a link: `behind` when it was meant for the background (middle or Ctrl-click). */
    onLinkOpened(cb: (from: number, tabId: number, behind: boolean) => void): () => void
  }
  openInSplit(input: string): void
  switchSpace(id: number): void
  createSpace(): void
  moveTabToSpace(tabId: number, spaceId: number): void
  updateSpace(id: number, patch: SpacePatch): void
  deleteSpace(id: number): void
  /** Put a space at index `to` in the order the spaces are shown. */
  moveSpace(id: number, to: number): void
  /** Take a pane out of the split and show it alone at full size. */
  popOutPane(id: number): void
  setRatios(path: number[], ratios: number[]): void
  /** Move a tab to an insertion index (counted with the tab still in the list). */
  /** `groupId`: the group the tab ends up in (null for none); left out, it is worked out from its neighbours. */
  moveTab(id: number, index: number, groupId?: number | null): void
  /** Move several picked tabs together to the drop slot. */
  moveTabs(ids: number[], index: number, groupId?: number | null): void
  /** Copies of these tabs made in a space, not shown; ids in the same order (null: that one could not be copied). */
  duplicateTabs(ids: number[], spaceId: number): Promise<Array<number | null>>
  /** Open web addresses as tabs in a space, not shown; the new ids. */
  openTabs(urls: string[], spaceId: number): Promise<number[]>
  /** The guided tour is up (true) or gone: while up, main hands it the modified keys instead of acting on them. */
  setTourOpen(open: boolean): void
  /** A modified key pressed while the tour is up (see setTourOpen). */
  onTourKey(cb: (e: KeyLike) => void): () => void
  /**
   * Hide the native page view (so renderer overlays can show); snapshots the pages on screen first. 'changed' takes a
   * picture only of a page that changed since its last one, with a short wait (Search, which leaves the page in view).
   * 'after' starts the pictures as the pages step aside but does not wait for them (a divider drag: the pages must be
   * out of the pointer's way at once, and the fresh pictures land a moment later).
   */
  setOverlay(open: boolean, snapshot?: OverlaySnapshot, sharp?: boolean): Promise<void>
  /**
   * What is over the pages leaves them in view (the search popover, a card): they wait in the window's corner, still
   * painting, so the interface can stream them under it instead of showing pictures (PaneStream).
   */
  setOverlayLive(on: boolean): void
  /** Shift the page views right by x and down by y pixels, keeping their size (the hover sidebar or top bar sliding out). */
  setSlide(x: number, y: number): void
  minimizeWindow(): void
  toggleMaximizeWindow(): void
  closeWindow(): void
  /** macOS: put the window's own buttons at y (macButtons.ts), or hide them with null (nothing hosts them). */
  setMacButtons(y: number | null): void
  /** macOS: the window went into full screen or came out (its buttons are then in the bar macOS slides down). */
  onFullScreen(cb: (on: boolean) => void): () => void
  getSettings(): Promise<Settings>
  onSettings(cb: (settings: Settings) => void): () => void
  openInternal(
    page: 'history' | 'bookmarks' | 'downloads' | 'passwords' | 'settings' | 'privacy' | 'software'
  ): void
  /** A login was submitted that is worth saving; null clears the prompt. */
  onPasswordPrompt(cb: (prompt: PasswordPrompt | null) => void): () => void
  answerPassword(answer: 'save' | 'never' | 'dismiss', edits?: LoginEdits): void
  /** Where the app is with updating itself; pushed as it changes. */
  onUpdateState(cb: (state: UpdateState) => void): () => void
  getUpdateState(): Promise<UpdateState>
  /** Restart into a downloaded update. */
  installUpdate(): void
  /** The password waiting in the save prompt, fetched only when the user asks to see it. */
  revealPendingPassword(): Promise<string | null>
  /** Where the save-password popover should hang, or null to hide it. Only used with the sidebar closed. */
  setPromptAnchor(anchor: PromptAnchor | null): void
  toggleBookmark(): void
  find(text: string, forward?: boolean): void
  stopFind(): void
  onFindResult(cb: (result: FindResult) => void): () => void
  platform: NodeJS.Platform
  /** macOS: the window's buttons are at its right (a right-to-left language, shared/macButtons.ts). */
  macButtonsRight: boolean
  /** macOS 26 and later: the window's buttons are bigger and further apart (shared/macButtons.ts) */
  macButtonsWide: boolean
}

/** A page to open from a list: its address, and the title and icon its tab shows until it is visited. */
export interface OpenItem {
  url: string
  title: string
  favicon: string | null
}

export interface InitialData {
  state: TabsState
  /** The number of the patch `state` is at (shared/tabPatch.ts): the window carries on from the next one. */
  v: number
  thumbs: Record<number, string>
  /** Panes was closed on the canvas board: the interface opens it again at once (asked once, at start). */
  canvas?: boolean
}
