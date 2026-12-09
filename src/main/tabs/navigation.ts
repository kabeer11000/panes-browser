import {
  clipboard,
  ClipboardItem,
  dialog,
  nativeImage,
  type Input,
  type WebContents,
  type WebFrameMain
} from 'electron'
import { stopCaptureIn } from '../permissions'
import { writeFileSync } from 'fs'
import { writeFile } from 'fs/promises'
import { pathToFileURL } from 'url'
import { groupAfterMove, TAB_GROUPS } from '@shared/tabgroups'
import { siteListed } from '@shared/memory'
import { siteKey } from '@shared/sitetheme'
import { isMuted, pageSilenced, toggledTabMute } from '@shared/mute'
import {
  holdCapture,
  mergeCapture,
  NO_HOLD,
  inCall,
  CAPTURE_PREFIX,
  parseCapture,
  sameCapture,
  type CaptureKind
} from '@shared/capture'
import { qrBitmap } from '@shared/qr'
import { internalUrl, type InternalPage } from '@shared/settings'
import { pdfFileName } from '@shared/print'
import {
  applyDrop,
  insertTab,
  leaf,
  leaves,
  normalizeLayout,
  removeTab,
  ROOT_TARGET,
  rowOf,
  setRatios,
  type Edge,
  type LayoutNode
} from '@shared/layout'
import type { Rect, SpacePatch } from '@shared/types'
import { homedir } from 'os'
import { resolveInput } from '@shared/url'
import type { SpaceStore } from '../spaces'
import {
  CAPTURE_RECHECK_MS,
  ZOOM_STEP,
  ZOOM_MIN,
  ZOOM_MAX,
  ESC_HOLD_MS,
  SOUND_HOLD_MS,
  VIDEO_PIP_SCRIPT,
  Tab,
  liveContents,
  UNMUTE_SCRIPT,
  askPlaying,
  inFrames
} from './common'
import { TabsLifecycle } from './lifecycle'
import { kindOf, type TabKind } from '@shared/tabkind'
import { opensInNormalTab } from '@shared/privacy'
import { siteListsFor, writeSiteLists } from '../privateSessions'

/** Part of TabManager (src/main/tabs.ts): Spaces, navigation and the split view. */
export abstract class TabsNavigation extends TabsLifecycle {
  // ---- spaces ----

  /** Park the current space's layout and active tab, then make `id` the active space (no tab activation). */
  protected enterSpace(id: number): void {
    this.layouts.set(this.activeSpaceId, this.layout)
    this.lastActive.set(this.activeSpaceId, this.activeId)
    this.activeSpaceId = id
    this.deps.spaces.setActive(id)
    this.layout = this.layouts.get(id) ?? null
    const own = this.own()
    const remembered = this.lastActive.get(id)
    this.activeId = remembered != null && own.includes(remembered) ? remembered : (own[0] ?? null)
  }

  protected settle(ms: number): void {
    this.settling = true
    if (this.settleTimer) clearTimeout(this.settleTimer)
    this.settleTimer = setTimeout(() => {
      this.settling = false
      this.settleTimer = null
      this.applyVisibility()
    }, ms)
    this.settleTimer.unref()
  }

  switchSpace(id: number): void {
    if (id === this.activeSpaceId || !this.deps.spaces.get(id)) return
    // what pages are told, not the window's (dark the whole time while a private or Tor tab is in front)
    const dark = this.deps.spaces.pageDark()
    this.enterSpace(id)
    // Going from a dark space to a light one (or back) repaints every page: do not show that happening.
    if (this.deps.spaces.pageDark() !== dark) this.settle(170)
    if (this.activeId === null) this.create()
    else this.activate(this.activeId)
  }

  /** Make a new space and switch to it. */
  createSpace(): ReturnType<SpaceStore['add']> {
    const space = this.deps.spaces.add()
    this.switchSpace(space.id)
    return space
  }

  updateSpace(id: number, patch: SpacePatch): void {
    this.deps.spaces.update(id, patch)
    this.refresh()
  }

  /** Delete a space and close every tab in it. The last space cannot be deleted. */
  deleteSpace(id: number): void {
    const list = this.deps.spaces.list()
    if (list.length <= 1 || !this.deps.spaces.get(id)) return
    if (id === this.activeSpaceId) {
      this.switchSpace((list.find((sp) => sp.id !== id) as { id: number }).id)
    }
    for (const [tid, t] of [...this.tabs]) {
      if (t.spaceId !== id) continue
      if (t.thumbTimer) clearTimeout(t.thumbTimer)
      this.tabs.delete(tid)
      this.destroyView(t)
      // as a closed tab's: the last private or Tor tab going takes its session's traces with it
      this.tabGone(t)
    }
    this.groupsDirty = true
    this.layouts.delete(id)
    this.lastActive.delete(id)
    this.deps.spaces.remove(id)
    this.refresh()
  }

  /** Move a tab to another space (it leaves any split it was in). */
  moveTabToSpace(tabId: number, spaceId: number): void {
    const tab = this.tabs.get(tabId)
    if (!tab || tab.spaceId === spaceId || !this.deps.spaces.get(spaceId)) return
    const wasActive = this.activeId === tabId
    if (this.layout) this.setLayout(removeTab(this.layout, tabId))
    tab.spaceId = spaceId
    tab.groupId = null // groups belong to one space
    this.groupsDirty = true
    if (wasActive) {
      this.activeId = null
      const next = this.own()[0]
      if (next !== undefined) this.activate(next)
      else this.create()
    } else {
      this.refresh()
    }
  }

  /** Dev aid: save a PNG of the active tab so layout problems can be inspected without a screen. */
  async debugShot(file: string): Promise<void> {
    const cur = this.current()
    console.log(
      '[debug] active',
      this.activeId,
      'url',
      cur?.view.webContents.getURL(),
      'bounds',
      JSON.stringify(cur?.view.getBounds()),
      'visible',
      cur?.view.getVisible(),
      'rects',
      JSON.stringify(this.rects),
      'overlay',
      this.overlay
    )
    const img = await cur?.view.webContents.capturePage()
    if (img) writeFileSync(file, img.toPNG())
    const ui = await this.win.webContents.capturePage()
    writeFileSync(file.replace('.png', '-ui.png'), ui.toPNG())
  }

  /**
   * Float the video of the page on screen (on the board, the one in the preview) in Chromium's picture-in-picture
   * window, as Chrome does, or bring it back. The page stays where it is; frames are tried in turn (an embedded
   * player is in its own).
   */
  togglePip(): void {
    if (this.pipId !== null) return this.exitPip()
    const wc = this.pageTab() && liveContents(this.pageTab()!)
    if (!wc) return
    void (async () => {
      for (const frame of wc.mainFrame.framesInSubtree) {
        const r = await frame.executeJavaScript(VIDEO_PIP_SCRIPT, true).catch(() => 'none')
        if (r !== 'none') return
      }
    })()
  }

  exitPip(): void {
    const tab = this.pipId === null ? undefined : this.tabs.get(this.pipId)
    const wc = tab && liveContents(tab)
    for (const frame of wc?.mainFrame.framesInSubtree ?? [])
      void frame
        .executeJavaScript(
          'document.pictureInPictureElement && document.exitPictureInPicture().catch(() => {})',
          true
        )
        .catch(() => undefined)
  }

  /**
   * A page's video went into picture in picture, or came out of it (preload/frame.ts). Out and still playing is the
   * floating window's "back to tab" (its close pauses): the tab is brought up, in whatever space, board included.
   */
  nativePip(wc: WebContents, on: boolean, playing = false): void {
    let id: number | null = null
    for (const [tid, t] of this.tabs) if (liveContents(t) === wc) id = tid
    if (id === null) return
    if (on) this.pipId = id
    else if (this.pipId === id) this.pipId = null
    else return
    this.refresh()
    if (!on && playing) this.showFromNotification(id)
  }

  /** Dev aid: the page of the current tab. */
  debugContents(): WebContents | undefined {
    return this.current()?.view.webContents
  }

  /** Dev aid: which tabs have actually started loading. */
  debugTabs(): Array<{ id: number; shownUrl: string; loaded: string; pending: boolean }> {
    return [...this.tabs].map(([id, t]) => ({
      id,
      shownUrl: this.state().tabs.find((x) => x.id === id)?.url ?? '(other space)',
      loaded: liveContents(t)?.getURL() ?? '',
      pending: !!t.pending
    }))
  }

  /** Dev aid: drag the theme picker's wheel with real mouse events and report whether the space changed. */
  async debugPicker(): Promise<void> {
    const wc = this.current()?.view.webContents
    if (!wc) return console.log('[picker] no tab')
    const spaces = (): Promise<string> =>
      wc.executeJavaScript('window.panesInternal.spacesList().then((l) => JSON.stringify(l[0]))')
    console.log('[picker] before', await spaces())
    const rect = JSON.parse(
      await wc.executeJavaScript(
        "(() => { const el = document.querySelector('.tp-wheel'); el.scrollIntoView({block:'center'}); const r = el.getBoundingClientRect(); return JSON.stringify({x:r.x,y:r.y,w:r.width,h:r.height}) })()"
      )
    )
    const cx = Math.round(rect.x + rect.w / 2)
    const cy = Math.round(rect.y + rect.h / 2)
    const at = (dx: number, dy: number): { x: number; y: number } => ({ x: cx + dx, y: cy + dy })
    wc.sendInputEvent({ type: 'mouseDown', ...at(60, 0), button: 'left', clickCount: 1 })
    for (const [dx, dy] of [
      [55, 10],
      [40, 40],
      [0, 60],
      [-40, 40]
    ]) {
      wc.sendInputEvent({ type: 'mouseMove', ...at(dx, dy), modifiers: ['leftbuttondown'] })
      await new Promise((r) => setTimeout(r, 40))
    }
    wc.sendInputEvent({ type: 'mouseUp', ...at(-40, 40), button: 'left', clickCount: 1 })
    await new Promise((r) => setTimeout(r, 500))
    console.log('[picker] after ', await spaces())
  }

  // ---- navigation ----

  /** Focus the tab already showing this internal page, or open it in a new tab. */
  /** `hash` scrolls the page to a section (settings: ai). */
  openInternal(page: InternalPage, hash?: string): void {
    const base = internalUrl(page)
    const url = hash ? `${base}#${hash}` : base
    for (const [id, t] of this.tabs) {
      const wc = liveContents(t)
      // only a normal tab: one of these pages in a private or Tor tab (from before) is not brought back to use
      if (t.private) continue
      if (t.spaceId === this.activeSpaceId && wc?.getURL().startsWith(base)) {
        if (hash)
          void wc
            .executeJavaScript(`location.hash = ${JSON.stringify(hash)}`)
            .catch(() => undefined)
        if (this.boardBrowsing()) return this.send('canvas:show-tab', id)
        return this.activate(id)
      }
    }
    this.create(url)
  }

  toggleBookmark(): void {
    const tab = this.pageTab()
    if (!tab) return
    const wc = tab.view.webContents
    if (!/^https?:/i.test(wc.getURL())) return
    this.deps.bookmarks.toggle(wc.getURL(), wc.getTitle(), tab.favicon)
    this.refresh()
  }

  find(text: string, forward = true): void {
    const wc = this.pageTab()?.view.webContents
    if (!wc) return
    if (!text) return this.stopFind()
    const isNew = text !== this.lastFind
    this.lastFind = text
    wc.findInPage(text, isNew ? {} : { forward, findNext: true })
  }

  stopFind(): void {
    this.lastFind = ''
    this.pageTab()?.view.webContents.stopFindInPage('clearSelection')
  }

  /** The keyboard back to the page find searched (the find bar closed). */
  focusPage(): void {
    const wc = this.pageTab()?.view.webContents
    if (wc && !wc.isDestroyed()) wc.focus()
  }

  /** The page find searches, and where it is in the window (content coordinates), or null when there is none. */
  findTarget(): { id: number; rect: Rect } | null {
    const id = this.pageTabId()
    const r = id === null ? undefined : this.rects[id]
    if (id === null || !r || r.width <= 0 || r.height <= 0) return null
    return {
      id,
      rect: { x: r.x + this.slideX, y: r.y + this.slideY, width: r.width, height: r.height }
    }
  }

  protected zoom(delta: number | null, tab = this.pageTab()): void {
    const wc = tab?.view.webContents
    if (!wc) return
    const base = this.defaultZoom(tab?.spaceId)
    const next = delta === null ? base : wc.getZoomLevel() + delta
    const level = Math.min(ZOOM_MAX, Math.max(ZOOM_MIN, next))
    wc.setZoomLevel(level)
    if (this.canvasMode && this.previewOpen) this.send('canvas:preview-key', 'zoom') // its bar shows the level
    // the zoom belongs to the site: it comes back whenever the site is opened (none kept when it is the default).
    // A private or Tor tab's stays with its kind, in memory, never in the settings file.
    const key = siteKey(wc.getURL())
    if (!key) return
    const kind = kindOf(tab)
    const rest = { ...siteListsFor(kind, this.deps.settings.get()).siteZoom }
    if (level === base) delete rest[key]
    else rest[key] = level
    writeSiteLists(kind, this.deps.settings, { siteZoom: rest })
  }

  /** How large pages start out in a space: its own setting, else the general one. */
  defaultZoom(spaceId?: number): number {
    const own = spaceId === undefined ? undefined : this.deps.spaces.get(spaceId)?.ui.pageZoom
    return own ?? this.deps.settings.get().pageZoom
  }

  /** Put each page at the zoom saved for its site (100% where none is saved). */
  applyZoom(): void {
    const settings = this.deps.settings.get()
    for (const tab of this.tabs.values()) {
      const wc = liveContents(tab)
      if (!wc || tab.unloaded) continue
      // a private or Tor tab goes by its kind's own zooms, never the normal profile's
      const saved = siteListsFor(kindOf(tab), settings).siteZoom
      const key = siteKey(wc.getURL())
      const level = key ? (saved[key] ?? this.defaultZoom(tab.spaceId)) : 0
      if (key && wc.getZoomLevel() !== level) wc.setZoomLevel(level)
    }
  }

  protected setFullscreen(id: number | null): void {
    this.fullscreenId = id
    this.win.setFullScreen(id !== null)
    this.applyVisibility()
    const tab = id === null ? undefined : this.tabs.get(id)
    if (tab) {
      let host = ''
      try {
        host = new URL(liveContents(tab)?.getURL() ?? '').host
      } catch {
        // not a URL: the notice just names no site
      }
      this.notice.show(host || 'This page', tab.keyLock)
    } else {
      this.notice.hide()
      this.cancelEscHold()
      for (const t of this.tabs.values()) t.keyLock = false
    }
  }

  /** A page asked to lock the keyboard (navigator.keyboard.lock): from now on leaving full screen takes a held Esc. */
  markKeyboardLock(wc: WebContents): void {
    for (const t of this.tabs.values()) if (liveContents(t) === wc) t.keyLock = true
  }

  protected cancelEscHold(): void {
    if (this.escHold) clearTimeout(this.escHold)
    this.escHold = null
  }

  /** Esc held for a second leaves full screen on a page that has the keyboard locked. */
  protected trackEscHold(input: Input): boolean {
    if (input.key !== 'Escape' || this.fullscreenId === null) return false
    const tab = this.tabs.get(this.fullscreenId)
    if (!tab?.keyLock) return false
    if (input.type === 'keyUp') this.cancelEscHold()
    else if (input.type === 'keyDown' && !input.isAutoRepeat && !this.escHold) {
      this.escHold = setTimeout(() => {
        this.escHold = null
        void liveContents(tab)
          ?.executeJavaScript('document.exitFullscreen()', true)
          .catch(() => {})
      }, ESC_HOLD_MS)
    }
    return true
  }

  /** Load an address or search in a given tab (the canvas preview's address field), without switching to it. */
  navigateTab(id: number, input: string): boolean {
    const tab = this.tabs.get(id)
    const url = resolveInput(input, this.deps.settings.searchUrl(), homedir())
    if (!tab || !url) return false
    // Panes' own pages typed in a private or Tor card open in a normal tab, as a new card
    if (opensInNormalTab(url, kindOf(tab))) {
      this.send('canvas:show-tab', this.create(url, false))
      return true
    }
    tab.hasUrl = true
    this.leave(tab, () => this.go(tab, url))
    this.refresh()
    return true
  }

  /**
   * The search field opened or closed. Opening, the window takes the keyboard then and there: after Ctrl+T in a page
   * (the board's preview) the page had it back once it was done with the key, and the field showed with no caret.
   */
  setSearchField(open: boolean): void {
    this.searchField = open
    if (open && !this.win.isDestroyed()) this.win.webContents.focus()
  }

  navigate(input: string): void {
    const url = resolveInput(input, this.deps.settings.searchUrl(), homedir())
    if (!url || this.inviteHandler?.(url)) return
    const tab = this.current()
    // Panes' own pages read and change the normal profile: typed in a private or Tor tab, they open in a normal one
    if (!tab || opensInNormalTab(url, kindOf(tab))) {
      this.create(url)
      return
    }
    tab.hasUrl = true
    this.leave(tab, () => this.go(tab, url))
    if (!this.canvasMode && !this.overlay) tab.view.webContents.focus()
    this.refresh()
  }

  /** Run a navigation Panes starts, remembering it (Tab.leaving) so a page's "Leave site?" can run it again. */
  protected leave(tab: Tab, act: () => void): void {
    tab.leaving = { at: Date.now(), again: act }
    act()
  }

  back(): void {
    const tab = this.pageTab()
    if (tab) this.leave(tab, () => tab.view.webContents.navigationHistory.goBack())
  }
  forward(): void {
    const tab = this.pageTab()
    if (tab) this.leave(tab, () => tab.view.webContents.navigationHistory.goForward())
  }
  reload(hard = false): void {
    const tab = this.pageTab()
    if (!tab) return
    const wc = tab.view.webContents
    // Reloading an error page means trying the address that failed, not showing the error again.
    if (tab.failed) void wc.loadURL(tab.failed.url).catch(() => {})
    else this.leave(tab, () => (hard ? wc.reloadIgnoringCache() : wc.reload()))
  }

  /** Back, forward or reload for one tab, whether or not it is the one on screen (the canvas preview's buttons). */
  navTab(id: number, what: 'back' | 'forward' | 'reload' | 'stop'): void {
    const tab = this.tabs.get(id)
    const wc = tab && liveContents(tab)
    if (!tab || !wc) return
    if (what === 'back') this.leave(tab, () => wc.navigationHistory.goBack())
    else if (what === 'forward') this.leave(tab, () => wc.navigationHistory.goForward())
    else if (what === 'stop') wc.stop()
    else if (tab.failed) void wc.loadURL(tab.failed.url).catch(() => {})
    else this.leave(tab, () => wc.reload())
  }

  /** Next or previous match of the last search, or open the find bar if there has been none. */
  protected findAgain(forward: boolean): void {
    if (this.lastFind) this.find(this.lastFind, forward)
    else this.command('find')
  }

  /** Move the current tab one place along the list (Ctrl+Shift+PageUp/Down). */
  protected moveActive(delta: 1 | -1): void {
    if (this.activeId === null) return
    const i = this.own().indexOf(this.activeId)
    const to = i + delta
    if (i === -1 || to < 0 || to >= this.own().length) return
    this.moveTab(this.activeId, delta > 0 ? to + 1 : to)
  }

  protected viewSource(
    url = this.pageTab()?.view.webContents.getURL(),
    from = this.pageTabId()
  ): void {
    if (!url || !/^https?:/i.test(url)) return
    // in a tab of the page's own kind: the source of a Tor page is fetched again, through Tor, never on the normal
    // session. On the board it opens as a card, shown in the preview (the board stays up).
    const id = this.createLike(from, '')
    if (!this.canvasMode) this.activate(id)
    void this.tabs.get(id)?.view.webContents.loadURL(`view-source:${url}`)
    if (this.canvasMode) this.send('canvas:show-tab', id)
  }

  /**
   * Save the page in front (Ctrl+S; the board preview's page while it is open) where the person picks: one file with
   * everything in it (.mhtml, opens in any Chromium browser), or the page with a folder of its files (.html).
   */
  protected async savePage(): Promise<void> {
    const t = this.pageTab()
    const wc = t && !t.unloaded ? liveContents(t) : null
    if (!wc || wc.isDestroyed() || !/^(https?|file):/i.test(wc.getURL())) return
    const name = (wc.getTitle() || 'page')
      .replace(/[\\/:*?"<>|]+/g, ' ')
      .trim()
      .slice(0, 80)
    const { canceled, filePath } = await dialog.showSaveDialog(this.win, {
      defaultPath: `${name}.mhtml`,
      filters: [
        { name: 'Web page, single file', extensions: ['mhtml'] },
        { name: 'Web page, complete', extensions: ['html', 'htm'] }
      ]
    })
    if (canceled || !filePath || wc.isDestroyed()) return
    const whole = /\.html?$/i.test(filePath)
    await wc.savePage(filePath, whole ? 'HTMLComplete' : 'MHTML').catch(() => {})
  }

  /** A QR code of a page's address on Panes' card (Chrome's "Create QR code"): copied or saved from there. */
  async showQr(id = this.activeId): Promise<void> {
    const tab = id === null ? undefined : this.tabs.get(id)
    const wc = tab && liveContents(tab)
    const url = wc?.getURL() ?? ''
    if (!wc || !this.confirm || !/^https?:/i.test(url) || url.length > 2000) return
    const { width, height, bgra } = qrBitmap(url)
    const img = nativeImage.createFromBitmap(Buffer.from(bgra), { width, height })
    const host = new URL(url).hostname
    // the window's, not the page's: asked from the board for a card's tab (a page not on screen), a page's card would
    // wait unseen until that page showed, then come up over its preview
    const pick = await this.confirm(
      {
        title: 'Scan to open this page',
        detail: new URL(url).host,
        image: img.toDataURL(),
        align: 'end',
        choices: [
          { label: 'Copy image' },
          { label: 'Save to Downloads' },
          { label: 'Done', tone: 'primary' }
        ]
      },
      null
    )
    if (pick === 0)
      await clipboard.write([
        new ClipboardItem({
          'image/png': new Blob([new Uint8Array(img.toPNG())], { type: 'image/png' })
        })
      ])
    else if (pick === 1 && this.savePath) {
      const file = this.savePath(`${host} QR code.png`)
      await writeFile(file, img.toPNG()).catch(() => undefined)
    }
  }

  /** Direct "Save as PDF" of the page on screen (the print dialog has its own; this is for the command bar). */
  protected async savePdf(): Promise<void> {
    const wc = this.current()?.view.webContents
    if (!wc || !/^(https?|file):/i.test(wc.getURL())) return
    const { canceled, filePath } = await dialog.showSaveDialog(this.win, {
      defaultPath: pdfFileName(wc.getTitle(), wc.getURL()),
      filters: [{ name: 'PDF', extensions: ['pdf'] }]
    })
    if (canceled || !filePath) return
    writeFileSync(filePath, await wc.printToPDF({ printBackground: true }))
  }

  /** Close every tab of this space except the page on screen and pinned tabs. */
  closeOthers(): void {
    for (const id of this.own()) {
      if (id !== this.activeId && !this.tabs.get(id)?.pinned) this.close(id)
    }
  }

  /**
   * An action from the command bar that the window's own UI does not handle itself (see ACTIONS in shared/search.ts).
   * Returns false for an id it does not know.
   */
  runAction(id: string): boolean {
    const tab = this.current()
    const active = this.activeId
    const settings =
      (hash: string): (() => void) =>
      () =>
        this.openInternal('settings', hash)
    const page =
      (p: InternalPage): (() => void) =>
      () =>
        this.openInternal(p)
    const run: Record<string, () => unknown> = {
      'new-tab': () => this.newTabOrCard(),
      'new-private': () => this.newPrivateTab(),
      'new-tor': () => this.newTorTab(),
      reopen: () => this.reopenClosed(),
      'close-tab': () => active !== null && this.close(active, true),
      'close-others': () => this.closeOthers(),
      duplicate: () => active !== null && this.duplicate(active),
      pin: () => tab && active !== null && this.setPinned(active, !tab.pinned),
      mute: () => active !== null && this.toggleMute(active),
      reader: () => this.onReader?.(),
      'ask-selection': () => this.onAskSelection?.(),
      circle: () => this.onCircle?.(),
      find: () => this.command('find'),
      bookmark: () => this.toggleBookmark(),
      reload: () => this.reload(),
      'hard-reload': () => this.reload(true),
      split: () => this.toggleSplit(),
      pip: () => this.togglePip(),
      fullscreen: () => this.win.setFullScreen(!this.win.isFullScreen()),
      'zoom-in': () => this.zoom(ZOOM_STEP),
      'zoom-out': () => this.zoom(-ZOOM_STEP),
      'zoom-reset': () => this.zoom(null),
      print: () => this.printPage(),
      'save-pdf': () => void this.savePdf(),
      'save-page': () => void this.savePage(),
      'qr-code': () => void this.showQr(),
      'open-file': () => void this.openFile(),
      'view-source': () => this.viewSource(),
      devtools: () => this.toggleDevTools(tab),
      'ai-setup': settings('ai'),
      passwords: page('passwords'),
      privacy: page('privacy'),
      software: page('software'),
      history: page('history'),
      'screen-time': page('screen-time'),
      bookmarks: page('bookmarks'),
      downloads: page('downloads'),
      settings: page('settings'),
      'settings-search': settings('search'),
      'settings-appearance': settings('appearance'),
      'settings-tabs': settings('tabs'),
      'settings-downloads': settings('downloads'),
      'settings-privacy': settings('privacy'),
      'settings-clear-data': settings('clear-data'),
      stack: () => this.command('open-stack'),
      grid: () => this.command('toggle-taskview'),
      'save-session': () => this.dumpTabs(),
      welcome: () => this.create('panes://welcome'),
      feedback: () => this.sendFeedback()
    }
    if (!Object.hasOwn(run, id)) return false
    run[id]()
    return true
  }

  protected async openFile(): Promise<void> {
    const { canceled, filePaths } = await dialog.showOpenDialog(this.win, {
      properties: ['openFile']
    })
    if (!canceled && filePaths[0]) this.create(pathToFileURL(filePaths[0]).href)
  }
  stop(): void {
    const tab = this.current()
    if (tab?.torTarget) {
      // cancel what a Tor tab is holding for Tor: back to the blank tab it was
      tab.torTarget = null
      tab.hasUrl = false
      this.refresh()
    }
    tab?.view.webContents.stop()
  }

  // ---- split view (tiling layout) ----

  /** Single place the layout changes: drops degenerate layouts and keeps a group contiguous in the tab list. */
  protected setLayout(next: LayoutNode | null): void {
    this.layout = normalizeLayout(next)
    const group = this.layout ? leaves(this.layout) : []
    if (group.length < 2) return
    const ids = [...this.tabs.keys()]
    const first = Math.min(...group.map((g) => ids.indexOf(g)))
    const rest = ids.filter((i) => !group.includes(i))
    const at = ids.slice(0, first).filter((i) => !group.includes(i)).length
    const ordered = [...rest.slice(0, at), ...group, ...rest.slice(at)]
    this.tabs = new Map(ordered.map((i) => [i, this.tabs.get(i)!]))
  }

  protected layoutWith(targetId: number): LayoutNode {
    return this.layout && leaves(this.layout).includes(targetId) ? this.layout : leaf(targetId)
  }

  /** Open id beside the active tab (to its right). */
  splitWith(id: number): void {
    if (this.activeId === null || id === this.activeId || !this.tabs.has(id)) return
    const base = this.layoutWith(this.activeId)
    this.setLayout(leaves(base).includes(id) ? base : insertTab(base, this.activeId, id, 'right'))
    this.activate(id)
  }

  /** Tile the picked tabs side by side, in list order, beside the tab on screen when it is one of them. */
  splitMany(ids: number[]): void {
    const order = [...this.tabs.keys()].filter((id) => ids.includes(id))
    if (order.length < 2) return
    const anchor =
      this.activeId !== null && order.includes(this.activeId) ? this.activeId : order[0]
    let next = this.layoutWith(anchor)
    if (next.type === 'leaf') next = rowOf(order)
    else {
      let prev = anchor
      for (const id of order) {
        if (leaves(next).includes(id)) continue
        next = insertTab(next, prev, id, 'right')
        prev = id
      }
    }
    this.setLayout(next)
    this.activate(anchor)
  }

  /** Dissolve the whole group; every tab stays open. */
  unsplit(keepId?: number): void {
    this.setLayout(null)
    if (keepId !== undefined && this.tabs.has(keepId)) this.activate(keepId)
    else this.refresh()
  }

  /**
   * Mute or unmute a whole site: its open tabs now, and any tab that goes there later. Per kind: a site muted from a
   * private or Tor tab is muted in that kind's tabs only, for as long as they last, and never saved.
   */
  setSiteMuted(key: string, muted: boolean, kind: TabKind = 'normal'): void {
    const rest = siteListsFor(kind, this.deps.settings.get()).mutedSites.filter((s) => s !== key)
    writeSiteLists(kind, this.deps.settings, { mutedSites: muted ? [...rest, key] : rest })
    for (const t of this.tabs.values()) {
      const wc = liveContents(t)
      if (!wc || kindOf(t) !== kind || siteKey(wc.getURL()) !== key) continue
      // muting the site silences its tabs, even one heard as an exception; a tab muted on its own stays muted
      if (muted && t.mute === 'off') t.mute = undefined
      this.applyMute(t)
    }
    this.refresh()
  }

  /** Whether this site is muted (Mute site) for tabs of this one's kind. */
  protected siteMuted(url: string, tab: { private: boolean; tor: boolean }): boolean {
    const site = siteKey(url)
    return (
      !!site && siteListed(site, siteListsFor(kindOf(tab), this.deps.settings.get()).mutedSites)
    )
  }

  /** Put the tab's sound as its own choice and its site say (shared/mute.ts), on the page it has now or is going to. */
  protected applyMute(tab: Tab, url?: string): void {
    const wc = liveContents(tab)
    if (!wc) return
    const muted = isMuted(tab.mute, this.siteMuted(url ?? wc.getURL(), tab))
    if (wc.audioMuted !== muted) wc.audioMuted = muted
  }

  /**
   * Work out what the tab shows from what its frames report, held through short gaps (see holdCapture), and send
   * state only when that changes: the badge neither blinks when a call swaps devices nor re-renders on every report.
   */
  protected showCapture(tab: Tab, was = tab.capture): void {
    if (tab.captureTimer) clearTimeout(tab.captureTimer)
    tab.captureTimer = null
    const wc = liveContents(tab)
    if (!wc || wc.isDestroyed()) {
      // no page any more (unloaded, closed): nothing can be capturing, whatever was last reported
      tab.captureFrames.clear()
      tab.captureHold = NO_HOLD
      tab.capture = NO_HOLD.shown
      if (!sameCapture(was, tab.capture)) this.refresh()
      return
    }
    // A frame that is gone reports nothing more: a call widget's iframe taken out of the page (no navigation, so
    // nothing else clears it) left its last "on" standing, and the call badge stuck until something else reported.
    const alive = new Set(wc.mainFrame.framesInSubtree.map((f) => f.frameTreeNodeId))
    for (const node of tab.captureFrames.keys())
      if (!alive.has(node)) tab.captureFrames.delete(node)
    const reported = mergeCapture(tab.captureFrames.values())
    const { hold, settleIn } = holdCapture(tab.captureHold, reported, Date.now())
    tab.captureHold = hold
    tab.capture = hold.shown
    // while something shows, look again now and then for frames that went away without a word
    const next = settleIn ?? (inCall(hold.shown) ? CAPTURE_RECHECK_MS : null)
    if (next !== null) tab.captureTimer = setTimeout(() => this.showCapture(tab), next)
    if (!sameCapture(was, hold.shown)) this.refresh()
  }

  /**
   * Whether a tab is making sound, for its speaker. Chromium reports the sound itself, which drops out in every quiet
   * moment of a film or a call; a tab whose media is playing and was audible a moment ago stays marked through them.
   */
  /** Whether anything in the page really plays now (any frame's audio or video), set on `tab.media`. */
  /** Ask the page whether anything plays; `fallback` is taken when it cannot say (no answer, or a private page). */
  protected checkPlaying(tab: Tab, wc: WebContents, fallback?: boolean): void {
    if (tab.private || tab.tor) return this.takePlaying(tab, wc, null, fallback) // no script into those pages for this
    void askPlaying(wc).then((v) => this.takePlaying(tab, wc, v, fallback))
  }

  /** What the page said plays (null: it could not say, so `fallback` is taken), kept on the tab. */
  protected takePlaying(
    tab: Tab,
    wc: WebContents,
    v: { p: boolean; q: boolean } | null,
    fallback?: boolean
  ): void {
    const now = v ? v.p : fallback
    if (now === undefined || wc.isDestroyed()) return
    const quiet = v ? v.q : now && tab.quiet
    if (tab.media === now && tab.quiet === quiet) return
    tab.media = now
    tab.quiet = quiet
    this.refresh()
  }

  /** Muted as the island shows it: the tab, or the page silencing all it plays (shared/mute pageSilenced). */
  protected silenced(tab: Tab, wc: WebContents): boolean {
    return (
      wc.audioMuted ||
      pageSilenced({
        mediaQuiet: !tab.unloaded && tab.media && tab.quiet,
        audible: wc.isCurrentlyAudible(),
        capturing: inCall(tab.capture)
      })
    )
  }

  protected sounding(tab: Tab, wc: WebContents): boolean {
    return wc.isCurrentlyAudible() || (tab.media && Date.now() - tab.lastSoundAt < SOUND_HOLD_MS)
  }

  /** The speaker on a space: silence what is playing in it, or bring back what was silenced. */
  toggleSpaceMute(spaceId: number): void {
    const own = [...this.tabs.values()].filter((t) => t.spaceId === spaceId)
    const playing = own.filter((t) => {
      const wc = liveContents(t)
      return !!wc && this.sounding(t, wc) && !wc.audioMuted
    })
    for (const t of playing.length > 0 ? playing : own) {
      const wc = liveContents(t)
      if (!wc || !(playing.length > 0 || wc.audioMuted)) continue
      t.mute = playing.length > 0 ? 'on' : 'off'
      this.applyMute(t)
    }
    this.refresh()
  }

  /** What a frame of a page captures now, as its preload reports it (see shared/capture.ts captureShim). */
  captureReport(wc: WebContents, frame: WebFrameMain | null, data: string): void {
    const state = parseCapture(CAPTURE_PREFIX + data)
    const node = frame && !frame.isDestroyed() ? frame.frameTreeNodeId : undefined
    if (!state || node === undefined) return
    for (const t of this.tabs.values()) {
      if (liveContents(t) !== wc) continue
      t.captureFrames.set(node, state)
      this.showCapture(t)
      return
    }
  }

  /** End what a page captures (the Stop sharing button): its tracks are stopped, which the page sees as the user ending it. */
  stopCapture(id: number, kinds: CaptureKind[]): void {
    const tab = this.tabs.get(id)
    const wc = tab && liveContents(tab)
    if (!wc) return
    stopCaptureIn(wc, kinds)
  }

  toggleMute(id: number): void {
    const tab = this.tabs.get(id)
    const wc = tab && liveContents(tab)
    if (!wc) return
    const flip = (): void => {
      tab.mute = toggledTabMute(tab.mute, this.siteMuted(wc.getURL(), tab))
      this.applyMute(tab)
      this.refresh()
    }
    if (wc.audioMuted || !tab.media || tab.unloaded || tab.private || tab.tor) return flip()
    // Something plays and the tab is not muted: the page is asked first whether it silenced it itself (Instagram's
    // mute button; the sound stopping is only reported a moment later). Then the speaker unmutes it in the page.
    void this.rouse(id)
      .then(() => askPlaying(wc))
      .then(async (v) => {
        if (wc.isDestroyed()) return
        this.takePlaying(tab, wc, v)
        // the page's own unmute only when it silences itself, never a call's muted picture of its own camera
        if (
          !pageSilenced({
            mediaQuiet: !!v?.q,
            audible: wc.isCurrentlyAudible(),
            capturing: inCall(tab.capture)
          })
        )
          return flip()
        await inFrames(wc, UNMUTE_SCRIPT)
        this.checkPlaying(tab, wc)
      })
  }

  /** Take one pane out of the group (the tab stays open). */
  closePane(id: number): void {
    if (!this.layout) return
    const group = leaves(this.layout)
    this.setLayout(removeTab(this.layout, id))
    const rest = group.filter((g) => g !== id)
    if (this.activeId === id && rest.length > 0) this.activate(rest[0])
    else this.refresh()
  }

  /** Take a pane out of the group and show it on its own, full size. */
  popOut(id: number): void {
    if (!this.layout || !this.tabs.has(id)) return
    this.setLayout(removeTab(this.layout, id))
    this.activate(id)
  }

  /** Load an address or search in a new tab and tile it beside the current one. */
  openInSplit(input: string): void {
    const base = this.activeId
    const id = this.createLike(base, input)
    if (base !== null) {
      this.activate(base)
      this.splitWith(id)
    }
  }

  toggleSplit(): void {
    if (this.activeId === null) return
    if (this.visibleIds().length > 1) return this.unsplit(this.activeId)
    const active = this.activeId
    // the partner is the next tab of the same kind: a private tab is never paired with an ordinary one, nor a Tor tab
    // with a private one, since they would share a window but not their cookies or their route
    const ids = this.own()
    const same = ids.filter((id) => id === active || this.sameKind(id, active))
    const partner =
      same.length > 1 ? same[(same.indexOf(active) + 1) % same.length] : this.createLike(active, '')
    this.splitWith(partner)
  }

  /** Whether two tabs are alike in how private they are: ordinary, private, or private through Tor. */
  protected sameKind(a: number, b: number): boolean {
    const x = this.tabs.get(a)
    const y = this.tabs.get(b)
    return !!x && !!y && x.private === y.private && x.tor === y.tor
  }

  /**
   * Open an address or a search in a new tab of the given kind, shown (circle to search's result from the page it was
   * started on: a Tor page's search goes through Tor, never into a normal tab).
   */
  openAs(input: string, kind: TabKind): void {
    if (kind === 'tor') return this.newTorTab(input)
    if (kind === 'private') return void this.newPrivateTab(input)
    this.create(input)
  }

  /** A new tab, not shown, of the same kind as another: a private tab opens a private one, a Tor tab a Tor one. */
  protected createLike(base: number | null, input: string): number {
    const from = base === null ? undefined : this.tabs.get(base)
    return this.create(input, false, this.activeSpaceId, undefined, !!from?.private, !!from?.tor)
  }

  /**
   * Drop a tab (from the sidebar or another pane) on an edge of the pane showing targetId.
   * Edges tile it beside that pane; centre swaps with it or replaces it.
   */
  dropTab(id: number, targetId: number, edge: Edge | 'center'): void {
    if (!this.tabs.has(id) || (targetId !== ROOT_TARGET && !this.tabs.has(targetId))) return
    // The target may belong to a group other than the active one (dragging in the overview).
    const next = applyDrop(this.layout, id, targetId, edge)
    if (next === this.layout) return
    this.setLayout(next)
    this.activate(id)
  }

  /** Move the focused pane one step in a direction by swapping with its nearest neighbour there. */
  movePane(dir: Edge): void {
    const id = this.activeId
    const me = id === null ? undefined : this.rects[id]
    if (id === null || !me || this.visibleIds().length < 2) return
    const cx = me.x + me.width / 2
    const cy = me.y + me.height / 2
    let best: number | null = null
    let bestDist = Infinity
    for (const other of this.visibleIds()) {
      const r = this.rects[other]
      if (other === id || !r) continue
      const dx = r.x + r.width / 2 - cx
      const dy = r.y + r.height / 2 - cy
      const ahead = dir === 'left' ? -dx : dir === 'right' ? dx : dir === 'top' ? -dy : dy
      if (ahead <= 0) continue
      const dist = ahead + (dir === 'left' || dir === 'right' ? Math.abs(dy) : Math.abs(dx)) * 2
      if (dist < bestDist) {
        best = other
        bestDist = dist
      }
    }
    if (best !== null) this.dropTab(id, best, 'center')
  }

  updateRatios(path: number[], ratios: number[]): void {
    if (!this.layout) return
    this.layout = setRatios(this.layout, path, ratios)
    this.refresh()
  }

  /** Reorder a tab in the sidebar. A tab in a group moves its whole group with it. */
  moveTab(id: number, index: number, groupId?: number | null): void {
    if (!this.tabs.has(id)) return
    // a tab in a tiled group moves with the group
    this.moveTogether(
      this.layout && leaves(this.layout).includes(id) ? leaves(this.layout) : [id],
      index,
      groupId,
      id
    )
  }

  /** Several tabs picked with Shift or Ctrl, dropped as one: they end up side by side at the drop, in list order. */
  moveTabs(ids: number[], index: number, groupId?: number | null): void {
    const own = this.own()
    const moving = own.filter((i) => ids.includes(i))
    if (moving.length > 0) this.moveTogether(moving, index, groupId, moving[0])
  }

  /** `lead` is the tab that was grabbed: whether it is pinned says which end of the list the drop belongs to. */
  protected moveTogether(
    group: number[],
    index: number,
    groupId: number | null | undefined,
    lead: number
  ): void {
    const own = this.own()
    const rest = own.filter((i) => !group.includes(i))
    const removedBefore = group.filter((g) => own.indexOf(g) < index).length
    // Pinned tabs keep to the start of the list and the others to what follows it.
    const pinnedRest = rest.filter((i) => this.tabs.get(i)?.pinned).length
    const mine = !!this.tabs.get(lead)?.pinned
    const raw = Math.max(0, Math.min(rest.length, index - removedBefore))
    const at = mine ? Math.min(raw, pinnedRest) : Math.max(raw, pinnedRest)
    rest.splice(at, 0, ...group)
    this.reorder(rest)
    // A tab dropped between two members of a sidebar group joins it; one dragged away leaves it.
    for (const gid of group) {
      const tab = this.tabs.get(gid)
      if (!tab) continue
      // the drop says which group (or none) it ends up in; without that, its neighbours decide
      const wanted =
        groupId === undefined
          ? groupAfterMove(rest, this.groupOf, gid)
          : groupId !== null && this.groups.get(groupId)?.spaceId === tab.spaceId
            ? groupId
            : null
      tab.groupId = tab.pinned || !TAB_GROUPS ? null : wanted
    }
    this.groupsDirty = true // a group may have lost its last tab to the drop
    this.setLayout(this.layout) // a loose tab dropped inside a split group gets pushed out of it
    this.refresh()
  }

  /** Write a new order for this space's tabs back into the slots they occupy in the global order. */
  protected reorder(order: number[]): void {
    const own = new Set(this.own())
    const global = [...this.tabs.keys()]
    let k = 0
    for (let i = 0; i < global.length; i++) if (own.has(global[i])) global[i] = order[k++]
    this.tabs = new Map(global.map((i) => [i, this.tabs.get(i)!]))
  }
}
