import { contextBridge, ipcRenderer, webUtils } from 'electron'
import { isOffscreenTab, startOffscreenPages } from './osr'
import type { UpdateState } from '@shared/update'
import type { PageEdges } from '@shared/edgeColor'
import type { KeyLike } from '@shared/tour'
import type { CanvasFoundEvent } from '@shared/ai/canvasFind'
import type {
  FindResult,
  InitialData,
  PanesApi,
  Rect,
  Settings,
  TabsState,
  PasswordPrompt,
  PreviewKey,
  ShareState,
  SpaceChat,
  UiCommand
} from '@shared/types'
import type { CanvasState } from '@shared/ai/canvas'
import type { TabKind } from '@shared/tabkind'
import { TabsMirror, type TabsPatch } from '@shared/tabPatch'
import { MAC_BUTTONS_RIGHT_ARG, macButtonsWide } from '@shared/macButtons'

function subscribe<A extends unknown[]>(channel: string, cb: (...args: A) => void): () => void {
  const listener = (_e: unknown, ...args: unknown[]): void => cb(...(args as A))
  ipcRenderer.on(channel, listener)
  return () => ipcRenderer.removeListener(channel, listener)
}

/**
 * The tabs' state comes as patches (shared/tabPatch.ts). onTabsPatch hands them on as they are; onState is for
 * listeners that want the whole state, put together here from them (fetched whole when one was missed).
 */
const patchListeners = new Set<(p: TabsPatch) => void>()
const stateListeners = new Set<(s: TabsState) => void>()
const mirror = new TabsMirror()
let catchingUp = false
function catchUp(): void {
  if (catchingUp) return
  catchingUp = true
  void (ipcRenderer.invoke('tabs:get') as Promise<InitialData>)
    .then((d) => {
      if (mirror.take(d.state, d.v)) for (const cb of stateListeners) cb(mirror.state!)
    })
    .catch(() => undefined)
    .finally(() => (catchingUp = false))
}
ipcRenderer.on('tabs:patch', (_e, p: TabsPatch) => {
  for (const cb of patchListeners) cb(p)
  if (stateListeners.size === 0) {
    // no one wants the whole state: none is kept, and it is fetched again when someone does
    mirror.state = null
    return
  }
  const r = mirror.apply(p)
  if (r === 'gap') return catchUp()
  if (r === 'applied') for (const cb of stateListeners) cb(mirror.state!)
})
function listen<T>(set: Set<(x: T) => void>, cb: (x: T) => void): () => void {
  set.add(cb)
  return () => void set.delete(cb)
}

const api: PanesApi = {
  getState: () => ipcRenderer.invoke('tabs:get') as Promise<InitialData>,
  onState: (cb) => listen(stateListeners, cb),
  onTabsPatch: (cb) => listen(patchListeners, cb),
  getEdges: () => ipcRenderer.invoke('tabs:edge-get'),
  onEdges: (cb) => subscribe<[PageEdges]>('tabs:edge', cb),
  onThumb: (cb) => subscribe<[number, string]>('tabs:thumb', cb),
  onCommand: (cb) => subscribe<[UiCommand]>('ui:command', cb),
  onTypeAheadKey: (cb) => subscribe<[string, number]>('ui:type-ahead-key', cb),
  typeAheadDone: (seq) => ipcRenderer.send('ui:type-ahead-done', seq),
  onStackWheel: (cb) => subscribe<[number]>('ui:stack-wheel', cb),
  onStackRelease: (cb) => subscribe<[]>('ui:stack-release', cb),
  createTab: (input, opener) => ipcRenderer.send('tabs:create', input, opener),
  closeTab: (id) => ipcRenderer.send('tabs:close', id),
  setPinned: (id, pinned) => ipcRenderer.send('tabs:set-pinned', id, pinned),
  closeTabs: (ids) => ipcRenderer.send('tabs:close-many', ids),
  activateTab: (id) => ipcRenderer.send('tabs:activate', id),
  navigate: (input) => ipcRenderer.send('tabs:navigate', input),
  back: () => ipcRenderer.send('tabs:back'),
  forward: () => ipcRenderer.send('tabs:forward'),
  reload: () => ipcRenderer.send('tabs:reload'),
  stop: () => ipcRenderer.send('tabs:stop'),
  setContentBounds: (rects: Record<number, Rect>) => ipcRenderer.send('ui:bounds', rects),
  splitWith: (id) => ipcRenderer.send('tabs:split-with', id),
  splitMany: (ids) => ipcRenderer.send('tabs:split-many', ids),
  unsplit: (keepId) => ipcRenderer.send('tabs:unsplit', keepId),
  toggleSplit: () => ipcRenderer.send('tabs:toggle-split'),
  print: () => ipcRenderer.send('tabs:print'),
  runAction: (id) => ipcRenderer.send('tabs:action', id),
  onAskAi: (cb) => subscribe<[string | null]>('ui:ask-ai', cb),
  dropTab: (id, targetId, edge) => ipcRenderer.send('tabs:drop', id, targetId, edge),
  closePane: (id) => ipcRenderer.send('tabs:close-pane', id),
  tabMenu: (id, picked, share) => ipcRenderer.invoke('tabs:tab-menu', id, picked, share),
  pageMenu: (id, x, y, live, share) => ipcRenderer.invoke('tabs:page-menu', id, x, y, live, share),
  tabHover: (id, anchor) => ipcRenderer.send('tabs:hover', id, anchor),
  tabIntent: (id) => ipcRenderer.send('tabs:intent', id),
  hideDock: (hide) => ipcRenderer.send('ui:dock-hide', hide),
  sendFeedback: () => ipcRenderer.send('app:feedback'),
  toggleSitePanel: (anchor) => ipcRenderer.send('site:panel-toggle', anchor),
  addToGroup: (id, groupId) => ipcRenderer.send('tabs:add-to-group', id, groupId),
  siteInfo: () => ipcRenderer.invoke('site:info'),
  siteUpdate: (patch) => ipcRenderer.invoke('site:update', patch),
  groupMenu: (id) => ipcRenderer.send('tabs:group-menu', id),
  muteSpace: (id) => ipcRenderer.send('tabs:mute-space', id),
  newPrivateTab: (input) => ipcRenderer.send('tabs:new-private', input),
  newTorTab: (input) => ipcRenderer.send('tabs:new-tor', input),
  torReconnect: () => ipcRenderer.send('tor:reconnect'),
  appMenu: (x, y) => ipcRenderer.send('tabs:app-menu', x, y),
  menu: (items, x, y) => ipcRenderer.invoke('ui:menu', items, x, y),
  updateGroup: (id, patch) => ipcRenderer.send('tabs:group-update', id, patch),
  onRenameGroup: (cb) => subscribe<[number]>('ui:rename-group', cb),
  stopCapture: (id, kinds) => ipcRenderer.send('tabs:stop-capture', id, kinds),
  setNewTabPhoto: (id) => ipcRenderer.send('settings:newtab-photo', id),
  toggleMute: (id) => ipcRenderer.send('tabs:toggle-mute', id),
  forgetPlaying: (id) => ipcRenderer.send('tabs:forget-playing', id),
  mediaPlay: (id, action) => ipcRenderer.invoke('tabs:media', id, action),
  togglePip: () => ipcRenderer.send('pip:toggle'),
  exitPip: () => ipcRenderer.send('pip:exit'),
  watchTopBar: (enabled, barPx) => ipcRenderer.send('ui:bar-watch', enabled, barPx),
  onPeekBar: (cb) => subscribe<[boolean]>('ui:peek-bar', cb),
  watchPaneHeads: (enabled) => ipcRenderer.send('ui:pane-head-watch', enabled),
  onPaneHead: (cb) => subscribe<[number | null]>('ui:pane-head', cb),
  watchSidebar: (enabled, open, openedByHover, widthPx) =>
    ipcRenderer.send('ui:side-watch', enabled, open, openedByHover, widthPx),
  isDefaultBrowser: () => ipcRenderer.invoke('default:status'),
  setDefaultBrowser: () => ipcRenderer.invoke('default:request'),
  dismissDefaultBrowser: () => ipcRenderer.send('default:dismiss'),
  onSideHover: (cb) => subscribe<['open' | 'close']>('ui:side-hover', cb),
  suggestLocal: (q) => ipcRenderer.invoke('search:local', q),
  forgetSuggestion: (url) => ipcRenderer.invoke('search:forget', url),
  preconnect: (input) => ipcRenderer.send('preconnect:typed', input),
  setFormatFocus: (on) => ipcRenderer.send('ui:format-focus', on),
  newTabSmart: () => ipcRenderer.invoke('newtab:smart'),
  openBoard: (spaceId) => ipcRenderer.send('newtab:open-board', spaceId),
  suggestRemote: (q, kind) => ipcRenderer.invoke('search:remote', q, kind),
  suggestSemantic: (q, exclude) => ipcRenderer.invoke('search:semantic', q, exclude),
  aiWarm: () => ipcRenderer.send('ai:warm'),
  searchField: (open) => ipcRenderer.send('ui:search-field', !!open),
  chatInfo: () => ipcRenderer.invoke('ai:chat-info'),
  chatSend: (req) => ipcRenderer.invoke('ai:chat-send', req),
  chatPrime: (req) => ipcRenderer.send('ai:chat-prime', { ...req, mode: 'panel' }),
  chatPickFiles: () => ipcRenderer.invoke('ai:chat-pick-files'),
  chatAttach: (files) =>
    ipcRenderer.invoke(
      'ai:chat-attach',
      files.map((f) => webUtils.getPathForFile(f)).filter(Boolean)
    ),
  chatStop: (turnId) => ipcRenderer.send('ai:chat-stop', turnId),
  chatAnswer: (turnId, callId, ok) => ipcRenderer.send('ai:chat-answer', turnId, callId, ok),
  chatList: () => ipcRenderer.invoke('ai:chat-list'),
  chatLoad: (id) => ipcRenderer.invoke('ai:chat-load', id),
  chatSave: (conv, ephemeral) => ipcRenderer.send('ai:chat-save', conv, ephemeral),
  chatDelete: (id) => ipcRenderer.send('ai:chat-delete', id),
  chatAction: (action) => ipcRenderer.send('ai:chat-action', action),
  chatSetModel: (choice, chatgptModel) =>
    ipcRenderer.send('ai:chat-set-model', choice, chatgptModel),
  onChatChanged: (cb) => {
    const listener = (): void => cb()
    ipcRenderer.on('ai:chat-changed', listener)
    return () => ipcRenderer.removeListener('ai:chat-changed', listener)
  },
  onChatEvent: (cb) => {
    const listener = (_e: Electron.IpcRendererEvent, ev: Parameters<typeof cb>[0]): void => cb(ev)
    ipcRenderer.on('ai:chat-event', listener)
    return () => ipcRenderer.removeListener('ai:chat-event', listener)
  },
  onChatNamed: (cb) => {
    const listener = (_e: Electron.IpcRendererEvent, id: string): void => cb(id)
    ipcRenderer.on('ai:chat-named', listener)
    return () => ipcRenderer.removeListener('ai:chat-named', listener)
  },
  share: {
    start: (id) => ipcRenderer.invoke('share:start', id),
    link: (id) => ipcRenderer.invoke('share:link', id),
    reset: (id) => ipcRenderer.invoke('share:reset', id),
    join: (link) => ipcRenderer.invoke('share:join', link),
    stop: (id) => ipcRenderer.send('share:stop', id),
    state: (id) => ipcRenderer.invoke('share:state', id),
    onState: (cb) => subscribe<[number, ShareState]>('share:state', cb),
    cursor: (id, at) => ipcRenderer.send('share:cursor', id, at),
    took: (id, n) => ipcRenderer.send('share:took', id, n),
    clipboardInvite: () => ipcRenderer.invoke('share:clipboard'),
    showLive: (id, tab) => ipcRenderer.invoke('share:show-live', id, tab),
    liveTab: (id) => ipcRenderer.invoke('share:live-tab', id),
    ice: (id) => ipcRenderer.invoke('share:ice', id),
    pointer: (id) => ipcRenderer.invoke('share:pointer', id),
    pageCursor: (id) => ipcRenderer.invoke('share:page-cursor', id),
    liveVideo: (id) => ipcRenderer.invoke('share:live-video', id),
    liveAspect: (id, aspect) => ipcRenderer.send('share:live-aspect', id, aspect),
    askDrive: (id, name, color) => ipcRenderer.invoke('share:ask-drive', id, name, color),
    askDriveCancel: (id) => ipcRenderer.send('share:ask-drive-cancel', id),
    chat: (id) => ipcRenderer.invoke('share:chat', id),
    onChat: (cb) => subscribe<[number, SpaceChat]>('share:chat', cb),
    say: (id, text, file) => ipcRenderer.send('share:say', id, text, file),
    editChat: (id, msg, text) => ipcRenderer.send('share:chat-edit', id, msg, text),
    deleteChat: (id, msg) => ipcRenderer.send('share:chat-delete', id, msg),
    clearChat: (id) => ipcRenderer.send('share:chat-clear', id),
    signal: (id, to, data) => ipcRenderer.send('share:signal', id, to, data),
    onSignal: (cb) => subscribe<[number, number, string]>('share:signal', cb),
    recvAsk: (key, id, from, name, size) =>
      ipcRenderer.invoke('share:recv-ask', key, id, from, name, size),
    recvUnask: (key) => ipcRenderer.send('share:recv-unask', key),
    recvTake: (key, id, from, name, size) =>
      ipcRenderer.invoke('share:recv-take', key, id, from, name, size),
    recvChunk: (t, data) => ipcRenderer.send('share:recv-chunk', t, data),
    recvEnd: (t) => ipcRenderer.invoke('share:recv-end', t),
    recvAbort: (t) => ipcRenderer.send('share:recv-abort', t),
    onRecvCancel: (cb) => subscribe<[number]>('share:recv-cancel', cb),
    input: (id, event) => ipcRenderer.send('share:input', id, event),
    setName: (name) => ipcRenderer.send('share:name', name)
  },
  canvas: {
    load: (spaceId) => ipcRenderer.invoke('canvas:load', spaceId),
    save: (spaceId, state) => ipcRenderer.send('canvas:save', spaceId, state),
    open: (spaceId) => ipcRenderer.send('canvas:open', spaceId),
    inView: (spaceId, tabIds) => ipcRenderer.send('canvas:in-view', spaceId, tabIds),
    streaming: (tabIds) => ipcRenderer.send('canvas:streaming', tabIds),
    touchpad: (on) => ipcRenderer.invoke('canvas:touchpad', on),
    onTouchpad: (cb) => subscribe<[number, number, number, number, number]>('canvas:touchpad', cb),
    streamSource: (tabId) => ipcRenderer.invoke('canvas:stream-source', tabId),
    videoRegion: (tabId) => ipcRenderer.invoke('canvas:video-region', tabId),
    sharpen: (list) => ipcRenderer.send('canvas:sharpen', list),
    moving: (on) => ipcRenderer.send('canvas:moving', on),
    close: (spaceId) => ipcRenderer.send('canvas:close', spaceId),
    cluster: (spaceId) => ipcRenderer.invoke('canvas:cluster', spaceId),
    names: (spaceId, clusters) => ipcRenderer.invoke('canvas:names', spaceId, clusters),
    assign: (spaceId, tabId, frames) => ipcRenderer.invoke('canvas:assign', spaceId, tabId, frames),
    reopen: (n) => ipcRenderer.send('canvas:reopen', n),
    content: (tabId) => ipcRenderer.invoke('canvas:content', tabId),
    reader: (req) => ipcRenderer.invoke('canvas:reader', req),
    summarize: (req) => ipcRenderer.invoke('canvas:summarize', req),
    bytes: (req) => ipcRenderer.invoke('canvas:bytes', req),
    store: async (f) => {
      const path = webUtils.getPathForFile(f)
      return ipcRenderer.invoke(
        'canvas:store',
        path ? { path } : { name: f.name, data: new Uint8Array(await f.arrayBuffer()) }
      )
    },
    capture: (rect) => ipcRenderer.invoke('canvas:capture', rect),
    saveFile: (req) => ipcRenderer.invoke('canvas:save-file', req),
    find: (queryId, query, spaceId, classify) =>
      ipcRenderer.send('canvas:find', queryId, query, spaceId, classify),
    cancelFind: (queryId) => ipcRenderer.send('canvas:find-cancel', queryId),
    onFound: (cb) => subscribe<[CanvasFoundEvent]>('canvas:found', cb),
    liveOpen: (req) => ipcRenderer.invoke('canvas:live-open', req),
    liveMove: (tabId, rect, companions) =>
      ipcRenderer.send('canvas:live-move', tabId, rect, companions),
    liveHide: () => ipcRenderer.send('canvas:live-hide'),
    liveAside: (on) => ipcRenderer.send('canvas:live-aside', on),
    liveCompanions: (list) => ipcRenderer.send('canvas:live-companions', list),
    liveShot: (tabId, opts) => ipcRenderer.invoke('canvas:live-shot', tabId, opts?.thumb !== false),
    livePrepare: (tabId) => ipcRenderer.send('canvas:live-prepare', tabId),
    liveNav: (tabId, what) => ipcRenderer.send('canvas:live-nav', tabId, what),
    focusPane: (tabId) => ipcRenderer.send('canvas:focus-pane', tabId),
    preview: (open, tab) => ipcRenderer.send('canvas:preview', open, tab),
    onPreviewKey: (cb) => subscribe<[PreviewKey]>('canvas:preview-key', cb),
    onPreviewFocus: (cb) => subscribe<[number]>('canvas:preview-focus', cb),
    onLivePic: (cb) => subscribe<[number, string]>('canvas:live-pic', cb),
    navigate: (tab, input) => ipcRenderer.invoke('canvas:navigate', tab, input),
    openKind: (input, kind, opener) => ipcRenderer.invoke('canvas:open-kind', input, kind, opener),
    onTool: (cb) => subscribe<[string, string, unknown]>('canvas:tool', cb),
    toolResult: (id, text) => ipcRenderer.send('canvas:tool-result', id, text),
    onNew: (cb) => subscribe<[TabKind?]>('canvas:new', cb),
    onReopenAt: (cb) => subscribe<[number]>('canvas:reopen-at', cb),
    onShowTab: (cb) => subscribe<[number]>('canvas:show-tab', cb),
    onRemote: (cb) => subscribe<[number, CanvasState, number]>('canvas:remote', cb),
    onStill: (cb) => subscribe<[number, string]>('canvas:still', cb),
    onLinkOpened: (cb) => subscribe<[number, number, boolean]>('canvas:link-opened', cb)
  },
  openInSplit: (input) => ipcRenderer.send('tabs:open-in-split', input),
  switchSpace: (id) => ipcRenderer.send('spaces:switch', id),
  createSpace: () => ipcRenderer.send('spaces:create'),
  moveTabToSpace: (tabId, spaceId) => ipcRenderer.send('spaces:move-tab', tabId, spaceId),
  updateSpace: (id, patch) => ipcRenderer.send('spaces:update', id, patch),
  deleteSpace: (id) => ipcRenderer.send('spaces:delete', id),
  moveSpace: (id, to) => ipcRenderer.send('spaces:move', id, to),
  popOutPane: (id) => ipcRenderer.send('tabs:pop-out', id),
  setRatios: (path, ratios) => ipcRenderer.send('tabs:ratios', path, ratios),
  moveTab: (id, index, groupId) => ipcRenderer.send('tabs:move', id, index, groupId),
  moveTabs: (ids, index, groupId) => ipcRenderer.send('tabs:move-many', ids, index, groupId),
  duplicateTabs: (ids, spaceId) => ipcRenderer.invoke('tabs:duplicate', ids, spaceId),
  openTabs: (urls, spaceId) => ipcRenderer.invoke('tabs:open-many', urls, spaceId),
  setSlide: (x, y) => ipcRenderer.send('ui:slide', x, y),
  setTourOpen: (open) => ipcRenderer.send('ui:tour', open),
  onTourKey: (cb) => subscribe<[KeyLike]>('ui:tour-key', cb),
  setOverlay: (open, snapshot, sharp) =>
    ipcRenderer.invoke('ui:overlay', open, snapshot, sharp) as Promise<void>,
  setOverlayLive: (on) => ipcRenderer.send('ui:overlay-live', on === true),
  getSettings: () => ipcRenderer.invoke('settings:get') as Promise<Settings>,
  onSettings: (cb) => subscribe<[Settings]>('settings:changed', cb),
  openInternal: (page) => ipcRenderer.send('tabs:open-internal', page),
  toggleBookmark: () => ipcRenderer.send('tabs:toggle-bookmark'),
  find: (text, forward) => ipcRenderer.send('find:run', text, forward),
  stopFind: () => ipcRenderer.send('find:stop'),
  onFindResult: (cb) => subscribe<[FindResult]>('ui:find-result', cb),
  minimizeWindow: () => ipcRenderer.send('win:minimize'),
  toggleMaximizeWindow: () => ipcRenderer.send('win:maximize'),
  closeWindow: () => ipcRenderer.send('win:close'),
  setMacButtons: (y) => ipcRenderer.send('win:buttons', y),
  onFullScreen: (cb) => subscribe<[boolean]>('win:fullscreen', cb),
  onPasswordPrompt: (cb) => subscribe<[PasswordPrompt | null]>('pw:prompt', cb),
  answerPassword: (answer, edits) => ipcRenderer.send('pw:answer', answer, edits),
  onUpdateState: (cb) => subscribe<[UpdateState]>('ui:update', cb),
  getUpdateState: () => ipcRenderer.invoke('update:state') as Promise<UpdateState>,
  installUpdate: () => ipcRenderer.send('update:install'),
  revealPendingPassword: () => ipcRenderer.invoke('pw:reveal-pending') as Promise<string | null>,
  setPromptAnchor: (anchor) => ipcRenderer.send('pw:anchor', anchor),
  platform: process.platform,
  macButtonsRight: process.argv.includes(MAC_BUTTONS_RIGHT_ARG),
  macButtonsWide: process.platform === 'darwin' && macButtonsWide(process.getSystemVersion()),
  isOffscreenTab: (tabId) => typeof tabId === 'number' && isOffscreenTab(tabId)
}

contextBridge.exposeInMainWorld('api', api)
// pages drawn off screen (main/offscreenPage.ts) are drawn into this window's canvases
startOffscreenPages()
