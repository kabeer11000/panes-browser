import { clipboard, screen, type MenuItemConstructorOptions, type WebContents } from 'electron'
import { popupMenu } from '../menuFloat'
import {
  GROUP_COLORS,
  GROUP_COLOR_NAMES,
  nextGroupColor,
  placeInGroup,
  sanitizeGroupPatch,
  TAB_GROUPS
} from '@shared/tabgroups'
import { kindOf } from '@shared/tabkind'
import { siteKey } from '@shared/sitetheme'
import { inCall } from '@shared/capture'
import { driverKeyAllowed, electronKey, pointerOver, type RemoteInput } from '@shared/share/live'
import { dumpableTabs, type TabDump } from '@shared/dumps'
import { type InternalPage } from '@shared/settings'
import { shareItems, type ShareAct, type ShareFacts } from '@shared/ai/canvasMenu'
import { bulkOpenList } from '@shared/selection'
import type { OpenItem, PageMenuPick } from '@shared/types'
import { pageCaps, zoomPercent } from '@shared/ai/previewBar'
import { cardPicWidth, thumbAddress } from '@shared/tabPictures'
import { holdUnseen } from '../unseen'
import { encodeJpeg } from '../jpegEncoder'
import {
  LIVE_VIDEO_SCRIPT,
  PW_CHECK_MS,
  CANVAS_THUMB_WIDTH,
  ZOOM_STEP,
  Tab,
  liveContents
} from './common'
import { TabsEvents } from './events'

/** Part of TabManager (src/main/tabs.ts): The canvas board, dark websites and tab groups. */
/**
 * How much of the page's width its vertical scrollbar takes (0 to 0.05), read from an isolated world so the page
 * cannot answer for it; 0 when the page has none, overlays it, or does not answer in time (a busy page).
 */
async function scrollbarShare(wc: WebContents): Promise<number> {
  const read = wc
    .executeJavaScriptInIsolatedWorld(1013, [
      { code: '(innerWidth - document.documentElement.clientWidth) / innerWidth' }
    ])
    .catch(() => 0)
  const v = await Promise.race([read, new Promise<number>((r) => setTimeout(() => r(0), 120))])
  return typeof v === 'number' && v > 0 && v <= 0.05 ? v : 0
}

export abstract class TabsCanvas extends TabsEvents {
  // ---- canvas (main/ai/canvas.ts): pictures of tabs that are not on screen ----

  /** The tabs of a space with what the canvas needs to know about their pictures. */
  canvasTabs(spaceId: number): Array<{
    id: number
    url: string
    title: string
    private: boolean
    tor: boolean
    unloaded: boolean
    thumbAt: number
    hasThumb: boolean
  }> {
    const out: ReturnType<TabsCanvas['canvasTabs']> = []
    for (const [id, t] of this.tabs) {
      if (t.spaceId !== spaceId) continue
      const wc = liveContents(t)
      out.push({
        id,
        url: t.pending?.url ?? wc?.getURL() ?? t.firstUrl,
        title: t.pending?.title || wc?.getTitle() || '',
        private: t.private,
        tor: t.tor,
        unloaded: t.unloaded,
        thumbAt: t.thumbAt,
        hasThumb: !!t.thumb
      })
    }
    return out
  }

  /** A fresh picture of a loaded tab that may be hidden. Never for a private or Tor tab. */
  /** A page that loaded while the canvas is up: its picture, tried a few times (the first capture can fail). */
  protected async captureForCanvas(id: number): Promise<void> {
    for (let i = 0; i < 3; i++) {
      const before = this.tabs.get(id)?.thumbAt
      await this.captureHidden(id)
      const t = this.tabs.get(id)
      if (!t || !this.canvasMode || t.thumbAt !== before) return
      await new Promise((res) => setTimeout(res, 500 + i * 500))
    }
  }

  /**
   * Sharper pictures for cards shown larger than their picture (the board zoomed in on them), at about the width they
   * take on screen: one tab at a time (each is shown out of sight for a moment), the newest ask first.
   */
  sharpen(list: Array<{ id: number; width: number }>): void {
    for (const { id, width } of list) this.sharpWant.set(id, width)
    if (this.sharpening) return
    this.sharpening = true
    void (async () => {
      try {
        while (this.sharpWant.size > 0 && this.canvasMode) {
          const [id, width] = [...this.sharpWant].pop()!
          this.sharpWant.delete(id)
          // a picture at the page's own size is as sharp as it gets: a card shown wider than the page is not taken
          // again on every pan of the board
          const t = this.tabs.get(id)
          if (t?.thumbSharp && !t.dirty) continue
          await this.captureHidden(id, width)
        }
      } finally {
        this.sharpWant.clear()
        this.sharpening = false
      }
    })()
  }
  /** How wide a card's picture is taken (the sharper card pictures setting). */
  protected cardPicW(): number {
    return cardPicWidth(this.deps.settings.get().sharpCardPictures ?? true)
  }
  captureHidden(id: number, width = this.cardPicW()): Promise<void> {
    const running = this.hiddenShots.get(id)
    if (running) return running
    const p = this.captureHiddenNow(id, width).finally(() => this.hiddenShots.delete(id))
    this.hiddenShots.set(id, p)
    return p
  }

  protected async captureHiddenNow(id: number, width: number): Promise<void> {
    // never while the canvas board moves: showing the page out of sight and back costs main a frame, and a board of
    // pages loading took one picture per page mid-pan. Taken once it rests.
    await this.whenStill()
    const startedAt = Date.now()
    const tab = this.tabs.get(id)
    const wc = tab && liveContents(tab)
    if (!tab || !wc || tab.private || tab.tor || tab.unloaded || tab.failed || this.isBlank(tab)) {
      return
    }
    try {
      // A hidden view draws nothing, and one that was never on screen (opened while the canvas is up) has no size
      // either. Off the window it counts as hidden too, so it is shown with only its top-left pixel inside the
      // window's bottom-right corner, which its own rounded corner leaves transparent: nothing shows, yet it paints.
      // The page must not learn it was shown (sites take it as read, see shared/unseen.ts): held first.
      let hidden = !tab.view.getVisible()
      if (hidden) {
        await holdUnseen(wc, true)
        hidden = this.tabs.has(id) && !tab.view.getVisible() // (shown, or closed, meanwhile)
        if (!hidden) void holdUnseen(wc, false, tab.view.getVisible())
      }
      if (hidden) {
        const b = tab.view.getBounds()
        const [w, h] = this.win.getContentSize()
        const r = this.activeRect()
        tab.view.setBounds({
          x: w - 3,
          y: h - 3,
          width: b.width >= 64 ? b.width : Math.max(800, r?.width ?? w),
          height: b.height >= 64 ? b.height : Math.max(600, r?.height ?? h)
        })
        tab.view.setVisible(true)
        wc.invalidate()
        await new Promise((res) => setTimeout(res, 400))
      }
      let shot: { jpeg: Buffer; sharp: boolean } | null
      tab.dirty = false // before the capture, as in snapshot: a change that lands while it runs marks it again
      try {
        // a page that never draws must not hold the card up: give up after a while (the card keeps its words)
        shot = await Promise.race([
          this.cardPicture(wc, Math.max(this.cardPicW(), Math.round(width))),
          new Promise<null>((res) => setTimeout(() => res(null), 2500))
        ])
      } finally {
        // back out of sight unless it became the page on screen (or the live page) meanwhile
        if (hidden && this.tabs.has(id)) {
          this.applyVisibility()
          void holdUnseen(wc, false, tab.view.getVisible())
        }
      }
      if (!shot) tab.dirty = true // nothing taken: still differs from its picture
      if (!shot || !this.tabs.has(id) || tab.thumbAt > startedAt) return
      tab.thumbSharp = shot.sharp
      tab.thumbSize = { w: 0, h: 0 }
      tab.thumbAt = Date.now()
      this.setThumb(id, tab, shot.jpeg)
    } catch {
      // closed mid-capture
    }
  }

  /**
   * A JPEG of what a painting page shows, `want` px wide at most (`sharp`: as wide as the page is drawn), or null.
   * Taken with capturePage, never CDP Page.captureScreenshot with a clip: Chromium draws a clipped, scaled shot by
   * emulating that scale on the page itself until the frame arrives, so the page on screen flashed a quarter of its
   * size in a black page area, and stayed so when the frame never came (a hidden page, a tab shown mid-capture).
   */
  protected async cardPicture(
    wc: WebContents,
    want: number
  ): Promise<{ jpeg: Buffer; sharp: boolean } | null> {
    const quality = want > CANVAS_THUMB_WIDTH ? 80 : 70
    if (wc.isDestroyed()) return null
    const bar = await scrollbarShare(wc)
    const shot = await wc.capturePage(undefined, { stayHidden: true })
    if (shot.isEmpty()) return null
    // without the page's scrollbar: a grey bar down the card's right edge is the window's, not the page
    const size = shot.getSize()
    const img =
      bar > 0
        ? shot.crop({ x: 0, y: 0, width: Math.round(size.width * (1 - bar)), height: size.height })
        : shot
    const full = img.getSize().width
    const w = Math.min(full, want)
    // encoded off main (main/jpegEncoder.ts)
    return {
      jpeg: await encodeJpeg(img, w < full ? { quality, width: w } : { quality }),
      sharp: w >= full
    }
  }

  /**
   * Show a tab live to the others in a shared space, or stop: it is loaded, kept painting and unthrottled while it is.
   * False when it cannot be (no such tab, private or Tor).
   */
  setLiveShared(id: number, on: boolean): boolean {
    const t = this.tabs.get(id)
    if (on && (!t || t.private || t.tor)) return false
    if (on) {
      this.liveShared.add(id)
      if (t!.rest === 'frozen') void this.thaw(t!) // a frozen page sends no frames: the watchers would see it stopped
      this.ensureLoaded(id, t!)
    } else {
      this.liveShared.delete(id)
      this.liveDrivenAt.delete(id)
      this.liveInputs.delete(id)
      this.liveButtons.delete(id)
      this.liveRightAt.delete(id)
      this.liveAspect.delete(id)
      this.livePw.delete(id)
    }
    const wc = t && liveContents(t)
    if (wc && !wc.isDestroyed())
      wc.setBackgroundThrottling(!on && id !== this.activeId && !this.streaming.has(id))
    this.applyVisibility()
    return true
  }

  /**
   * Where the person's pointer is over a tab shown live, as fractions of its page; null when it is not over the page
   * on screen (tab capture draws no cursor, so the host's window sends it to the watchers itself).
   */
  pointerIn(id: number): { x: number; y: number } | null {
    const t = this.tabs.get(id)
    if (!t || this.win.isDestroyed() || !this.win.isFocused() || !t.view.getVisible()) return null
    const [w, h] = this.win.getContentSize()
    return pointerOver(
      screen.getCursorScreenPoint(),
      this.win.getContentBounds(),
      t.view.getBounds(),
      {
        w,
        h
      }
    )
  }

  /** The tab's address and title, for those it is shown to. */
  liveInfo(id: number): { url: string; title: string } | null {
    const t = this.tabs.get(id)
    const wc = t && liveContents(t)
    if (!t || !wc || wc.isDestroyed()) return null
    return { url: wc.getURL(), title: wc.getTitle() }
  }

  /**
   * Someone the person let take control of a tab shown live (main/share.ts) moved, clicked, scrolled or typed: done to
   * the page as if here. Positions come as fractions of the page, so the two need not be the same size.
   */
  setLiveAspect(id: number, aspect: number): void {
    if (!this.liveShared.has(id) || Math.abs((this.liveAspect.get(id) ?? 0) - aspect) < 0.02) return
    this.liveAspect.set(id, aspect)
    this.applyVisibility()
  }

  /** The live tab's page cursor (CSS name, as Chromium says it), for whoever drives it. */
  /**
   * Where the main video of a live tab's page is, for the watchers' Focus on video: the biggest one with a picture,
   * as the picture itself (its own black bars left out), clipped to the page, in fractions of the page; null when
   * there is none worth it. Videos inside frames are not looked for (ponytail: embedded players show the whole page).
   */
  async liveVideo(id: number): Promise<[number, number, number, number] | null> {
    const t = this.tabs.get(id)
    const wc = t && this.liveShared.has(id) ? liveContents(t) : undefined
    if (!wc || wc.isDestroyed()) return null
    try {
      const r: unknown = await wc.executeJavaScript(LIVE_VIDEO_SCRIPT)
      return Array.isArray(r) && r.length === 4 ? (r as [number, number, number, number]) : null
    } catch {
      return null
    }
  }

  liveCursor(id: number): string {
    const t = this.tabs.get(id)
    const wc = t && liveContents(t)
    return (wc && !wc.isDestroyed() && this.cursorOf.get(wc)) || 'default'
  }

  remoteInput(id: number, ev: RemoteInput): void {
    // the driver drives the page, never the host's browser: no browser shortcuts, no paste of the host's clipboard,
    // no middle click (a new tab in the host's browser)
    if (ev.t === 'key' && !driverKeyAllowed(ev.key, ev.mods)) return
    if ((ev.t === 'down' || ev.t === 'up') && ev.b === 'middle') return
    this.liveDrivenAt.set(id, Date.now())
    // the pointer at once (a click, a drag, a scroll must not wait behind keys); keys in order, after their check
    if (ev.t !== 'key' && ev.t !== 'char') return void this.applyRemoteInput(id, ev)
    const next = (this.liveInputs.get(id) ?? Promise.resolve()).then(() =>
      this.applyRemoteInput(id, ev)
    )
    this.liveInputs.set(
      id,
      next.catch(() => {})
    )
  }

  /**
   * Keys never reach a password field for the person driving: true when one has the focus in any frame of the page.
   * Errs closed (a frame that cannot be asked counts as no, but any frame saying yes blocks).
   */
  protected async passwordFocused(wc: WebContents): Promise<boolean> {
    const probe =
      "(() => { const a = document.activeElement; return !!a && a.tagName === 'INPUT' && a.type === 'password' })()"
    const frames = wc.mainFrame.framesInSubtree.filter((f) => !f.isDestroyed())
    const said = await Promise.all(frames.map((f) => f.executeJavaScript(probe).catch(() => false)))
    return said.some((v) => v === true)
  }

  protected async applyRemoteInput(id: number, ev: RemoteInput): Promise<void> {
    if (!this.liveShared.has(id)) return
    const t = this.tabs.get(id)
    const wc = t && liveContents(t)
    if (!t || !wc || wc.isDestroyed()) return
    if (ev.t === 'key' || ev.t === 'char') {
      const pw = this.livePw.get(id)
      let yes = pw?.yes ?? false
      if (!pw || Date.now() - pw.at > PW_CHECK_MS) {
        yes = await this.passwordFocused(wc)
        this.livePw.set(id, { at: Date.now(), yes })
      }
      if (yes) return
    }
    if (wc.isDestroyed() || !this.liveShared.has(id)) return
    const { width, height } = t.view.getBounds()
    const at = (v: number, size: number): number => Math.round(Math.min(1, Math.max(0, v)) * size)
    let held = this.liveButtons.get(id)
    if (!held) this.liveButtons.set(id, (held = new Set()))
    switch (ev.t) {
      case 'move':
      case 'down':
      case 'up': {
        const b = ev.b ?? 'left'
        if (ev.t === 'down') {
          held.add(b)
          this.livePw.delete(id) // a click may move the focus: the next key asks again
          if (b === 'right') this.liveRightAt.set(id, Date.now())
        }
        if (ev.t === 'up') held.delete(b)
        wc.sendInputEvent({
          type: ev.t === 'move' ? 'mouseMove' : ev.t === 'down' ? 'mouseDown' : 'mouseUp',
          x: at(ev.x, width),
          y: at(ev.y, height),
          // a move with a button held is a drag (selecting text, a slider, a scrollbar)
          button: ev.t === 'move' ? ([...held][0] ?? 'left') : b,
          clickCount: ev.n ?? 1,
          modifiers: [...held].map((h) => `${h}buttondown` as const)
        })
        break
      }
      case 'wheel':
        wc.sendInputEvent({
          type: 'mouseWheel',
          x: at(ev.x, width),
          y: at(ev.y, height),
          deltaX: -ev.dx,
          deltaY: -ev.dy,
          canScroll: true,
          hasPreciseScrollingDeltas: true
        })
        break
      case 'key':
        wc.sendInputEvent({
          type: ev.up ? 'keyUp' : 'keyDown',
          keyCode: electronKey(ev.key),
          modifiers: ev.mods
        })
        break
      case 'char':
        wc.sendInputEvent({ type: 'char', keyCode: ev.text })
        break
    }
  }

  /** When a tab's picture was taken (0 when it has none). */
  thumbAt(id: number): number {
    const t = this.tabs.get(id)
    return t && t.thumb ? t.thumbAt || 1 : 0 // one from the disk cache (a restored tab) counts as old, not none
  }

  /** The picture a normal tab has (null for private and Tor tabs, which are never kept or shown elsewhere). */
  thumbOf(id: number): Buffer | null {
    const t = this.tabs.get(id)
    return t && !t.private && !t.tor && t.thumb ? this.pics.get(id) : null
  }

  /** thumbOf without blocking main (a picture may be on disk), and without keeping it in memory over shown ones. */
  readThumbOf(id: number): Promise<Buffer | null> {
    const t = this.tabs.get(id)
    return t && !t.private && !t.tor && t.thumb
      ? this.pics.read(id, null, false)
      : Promise.resolve(null)
  }

  /**
   * The picture a panes-thumb:// address names (main/index.ts), read without blocking main: a small copy when it
   * asks for a width. Null when the tab has none.
   */
  thumbFor(url: string): Promise<Buffer | null> {
    const at = thumbAddress(url)
    return at ? this.pics.read(at.id, at.width) : Promise.resolve(null)
  }

  /** Give a tab with no picture one from the disk cache (an unloaded tab after a restart). */
  /** A picture of the page as it is right now (the canvas preview's, as it closes): the tab's picture from now on. */
  takeThumb(id: number, jpeg: Buffer, takenAt = Date.now()): void {
    const t = this.tabs.get(id)
    // never over a newer one (a picture kept from the preview is handed over a moment after it was taken)
    if (!t || t.private || t.tor || t.thumbAt > takenAt) return
    t.thumbAt = takenAt
    t.thumbSharp = false
    t.dirty = false
    this.setThumb(id, t, jpeg)
  }

  seedThumb(id: number, jpeg: Buffer): void {
    const t = this.tabs.get(id)
    if (!t || t.private || t.tor || t.thumb) return
    this.setThumb(id, t, jpeg)
  }

  // ---- dark websites ----

  /**
   * Pages already follow a dark space through prefers-color-scheme (main/sitePrefs.ts, the space's own mode).
   * This also asks Chromium to darken the pages that have no dark theme of their own, which it leaves
   * alone on pages that do. Needs the DevTools protocol; cheap, and only attached while it is wanted.
   */
  protected setDarkening(tab: Tab, on: boolean): void {
    const wc = liveContents(tab)
    if (!wc || tab.unloaded || tab.darkened === on) return
    tab.darkened = on
    const dbg = wc.debugger
    void (async () => {
      try {
        if (on) {
          if (!dbg.isAttached()) dbg.attach('1.3')
          await dbg.sendCommand('Emulation.setAutoDarkModeOverride', { enabled: true })
        } else if (dbg.isAttached()) {
          await dbg.sendCommand('Emulation.setAutoDarkModeOverride', {})
          // stays attached: the Chrome identity override lives on the same debugger
        }
      } catch {
        tab.darkened = !on // the page went away mid-call; the next sweep retries
      }
    })()
  }

  /**
   * Bring every tab in line with the current theme and the setting. Panes' own pages are left alone: they are drawn
   * for the scheme already, and Chromium's darkening would wipe out their light-on-dark surfaces and buttons.
   */
  applyDarkening(): void {
    // as the pages are told (the space's light or dark), not the window's dark for a private or Tor tab in front:
    // normal tabs were darkened behind a Tor tab and lightened again on the way back. Never a Tor tab (told light).
    const on = this.deps.settings.get().darkenSites && this.deps.spaces.pageDark()
    for (const t of this.tabs.values()) {
      const own = liveContents(t)?.getURL().startsWith('panes://') ?? false
      this.setDarkening(t, on && !own && !t.tor)
    }
  }

  // ---- tab groups ----

  /** A group with no tabs left is gone. */
  protected pruneGroups(): void {
    // runs on every refresh: walks the tabs only when a group may have emptied (groupsDirty)
    if (!this.groupsDirty) return
    this.groupsDirty = false
    if (this.groups.size === 0) return
    const used = new Set([...this.tabs.values()].map((t) => t.groupId))
    for (const id of this.groups.keys()) if (!used.has(id)) this.groups.delete(id)
  }

  /** Take a tab out of its group, parking it just after the group so the group stays one run. */
  protected leaveGroup(id: number): void {
    const tab = this.tabs.get(id)
    const old = tab?.groupId
    if (!tab || old == null) return
    tab.groupId = null
    this.groupsDirty = true
    this.reorder(placeInGroup(this.own(), this.groupOf, id, old))
  }

  /** Pin a tab (it moves to the end of the pinned ones) or unpin it (to just after them). */
  setPinned(id: number, pinned: boolean): void {
    const tab = this.tabs.get(id)
    if (!tab || tab.pinned === pinned) return
    tab.pinned = pinned
    if (pinned) {
      tab.groupId = null // a pinned tab stands alone
      this.groupsDirty = true
    }
    const own = this.own().filter((i) => i !== id)
    const pinnedCount = own.filter((i) => this.tabs.get(i)?.pinned).length
    own.splice(pinnedCount, 0, id)
    this.reorder(own)
    this.refresh()
    this.persistSession()
  }

  /** Save what is open in this space as a session; `close` also closes those tabs (a quick clear-out). */
  dumpTabs(close = false): TabDump | null {
    const open = this.state().tabs.filter((t) => !t.private)
    const dump = this.deps.dumps.add(dumpableTabs(open))
    if (dump && close) {
      const saved = new Set(dump.tabs.map((t) => t.url))
      for (const t of open) if (saved.has(t.url)) this.close(t.id)
    }
    const n = dump?.tabs.length ?? 0
    this.say(
      dump
        ? `Saved ${n} ${n === 1 ? 'tab' : 'tabs'} as "${dump.name}"${close ? ' and closed them' : ''}`
        : 'There are no web pages open to save'
    )
    return dump
  }

  /**
   * Open pages from a list (the history page's selection): the first becomes the tab you are on, and the rest wait
   * unloaded, with their title and icon, until they are visited, so opening fifty pages does not start fifty
   * processes. The page is not trusted: only web addresses, once each, and a capped number get through.
   */
  openMany(items: OpenItem[]): number {
    const list = bulkOpenList(items)
    list.forEach((it, i) => {
      const lazy =
        i === 0
          ? undefined
          : {
              title: typeof it.title === 'string' ? it.title.slice(0, 500) : '',
              favicon: typeof it.favicon === 'string' ? it.favicon : null
            }
      this.create(it.url, i === 0, this.activeSpaceId, lazy)
    })
    return list.length
  }

  /**
   * Open another browser's open tabs (an import) in the active space: each one unloaded, so a hundred tabs
   * start a hundred titles and not a hundred pages, all gathered into one group named after the browser. The
   * person is not moved onto them (the welcome page keeps the focus), so none is activated. A page already open
   * in the space is not opened again, and an import run twice fills the group of that name rather than making a
   * second one. How many tabs opened.
   */
  addImportedTabs(groupName: string, imported: { url: string; title: string }[]): number {
    const open = new Set<string>()
    for (const t of this.tabs.values()) {
      if (t.spaceId !== this.activeSpaceId) continue
      const wc = t.unloaded ? null : liveContents(t)
      const url = t.pending?.url || wc?.getURL() || t.firstUrl
      if (url) open.add(url)
    }
    const ids: number[] = []
    for (const t of imported) {
      if (typeof t.url !== 'string' || open.has(t.url)) continue
      open.add(t.url)
      const title = typeof t.title === 'string' ? t.title.slice(0, 500) : ''
      ids.push(this.create(t.url, false, this.activeSpaceId, { title, favicon: null }))
    }
    if (!ids.length) return 0
    const existing = [...this.groups.values()].find(
      (g) => g.spaceId === this.activeSpaceId && g.name === groupName
    )
    let groupId = existing?.id ?? null
    if (groupId === null) {
      this.createGroup(ids[0], groupName)
      groupId = this.tabs.get(ids[0])?.groupId ?? null
    }
    if (groupId !== null)
      for (const tid of ids)
        if (this.tabs.get(tid)?.groupId !== groupId) this.addToGroup(tid, groupId)
    return ids.length
  }

  /** Open a saved session as a new group of tabs, named after it. */
  openDump(id: number): void {
    const dump = this.deps.dumps.get(id)
    if (!dump || dump.tabs.length === 0) return
    const ids = dump.tabs.map((t, i) => this.create(t.url, i === 0))
    this.createGroup(ids[0], dump.name)
    for (const tid of ids.slice(1)) this.addToGroup(tid, this.tabs.get(ids[0])?.groupId ?? -1)
  }

  /** The group a tab is in, if any. */
  groupIdOf(tabId: number): number | null {
    return this.tabs.get(tabId)?.groupId ?? null
  }

  createGroup(tabId: number, name = ''): void {
    const tab = this.tabs.get(tabId)
    if (!TAB_GROUPS || !tab || tab.pinned) return
    this.leaveGroup(tabId)
    const used = [...this.groups.values()]
      .filter((g) => g.spaceId === tab.spaceId)
      .map((g) => g.color)
    const id = this.nextGroupId++
    this.groups.set(id, {
      id,
      spaceId: tab.spaceId,
      name,
      color: nextGroupColor(used),
      collapsed: false
    })
    tab.groupId = id
    this.refresh()
    if (!name) this.send('ui:rename-group', id) // a new group is named straight away
  }

  addToGroup(tabId: number, groupId: number): void {
    const tab = this.tabs.get(tabId)
    const group = this.groups.get(groupId)
    if (
      !TAB_GROUPS ||
      !tab ||
      tab.pinned ||
      !group ||
      group.spaceId !== tab.spaceId ||
      tab.groupId === groupId
    )
      return
    this.leaveGroup(tabId)
    tab.groupId = groupId
    this.reorder(placeInGroup(this.own(), this.groupOf, tabId, groupId))
    this.refresh()
  }

  removeFromGroup(tabId: number): void {
    this.leaveGroup(tabId)
    this.refresh()
  }

  updateGroup(id: number, raw: unknown): void {
    const group = this.groups.get(id)
    if (!group) return
    Object.assign(group, sanitizeGroupPatch(raw))
    this.refresh()
  }

  protected ungroup(id: number): void {
    for (const t of this.tabs.values()) if (t.groupId === id) t.groupId = null
    this.groupsDirty = true
    this.refresh()
  }

  protected closeGroup(id: number): void {
    const members = [...this.tabs].filter(([, t]) => t.groupId === id).map(([tid]) => tid)
    for (const tid of members) this.close(tid)
  }

  tabMenu(
    id: number,
    picked: number[] = [],
    share: ShareFacts | null = null
  ): Promise<ShareAct | null> {
    return new Promise((resolve) => this.showTabMenu(id, picked, share, resolve))
  }

  protected showTabMenu(
    id: number,
    picked: number[],
    share: ShareFacts | null,
    resolve: (pick: ShareAct | null) => void
  ): void {
    const tab = this.tabs.get(id)
    if (!tab) return resolve(null)
    if (picked.length > 1 && picked.includes(id)) {
      // several tabs picked with Shift or Ctrl: the actions that make sense for all of them
      popupMenu(
        this.win,
        [
          { label: `Add ${picked.length} tabs to split view`, click: () => this.splitMany(picked) },
          {
            label: `Duplicate ${picked.length} tabs`,
            click: () => picked.forEach((t) => this.duplicate(t))
          },
          { type: 'separator' },
          {
            label: `Close ${picked.length} tabs`,
            click: () => picked.forEach((t) => this.close(t))
          }
        ],
        { callback: () => resolve(null) }
      )
      return
    }
    const others = [...this.groups.values()].filter(
      (g) => g.spaceId === tab.spaceId && g.id !== tab.groupId
    )
    const items: MenuItemConstructorOptions[] = [
      ...this.newTabItems(),
      { type: 'separator' },
      {
        label: tab.pinned ? 'Unpin tab' : 'Pin tab',
        click: () => this.setPinned(id, !tab.pinned)
      },
      { label: 'Duplicate tab', click: () => this.duplicate(id) },
      ...(() => {
        if (tab.private || tab.tor) return []
        // on the board, its sharing as its card's menu has it (the board runs the pick); elsewhere, presenting
        const items: MenuItemConstructorOptions[] = share
          ? shareItems(share).map((i) => ({
              label: i.label,
              click: () => resolve(i.id as ShareAct)
            }))
          : [this.liveMenu?.(id, tab.spaceId)].filter((x): x is MenuItemConstructorOptions => !!x)
        return items.length ? [{ type: 'separator' } as MenuItemConstructorOptions, ...items] : []
      })(),
      ...(TAB_GROUPS
        ? [
            { type: 'separator' } as MenuItemConstructorOptions,
            {
              label: 'Add to new group',
              click: () => this.createGroup(id),
              enabled: !tab.pinned
            }
          ]
        : [])
    ]
    const saveItems: MenuItemConstructorOptions[] = [
      { label: 'Save all tabs as a session', click: () => this.dumpTabs() },
      { label: 'Save all tabs and close them', click: () => this.dumpTabs(true) }
    ]
    if (TAB_GROUPS && others.length > 0) {
      items.push({
        label: 'Add to group',
        submenu: others.map((g) => ({
          label: g.name || 'Unnamed group',
          click: () => this.addToGroup(id, g.id)
        }))
      })
    }
    if (TAB_GROUPS && tab.groupId !== null) {
      items.push({ label: 'Remove from group', click: () => this.removeFromGroup(id) })
    }
    const wcOf = liveContents(tab)
    const key = wcOf ? siteKey(wcOf.getURL()) : null
    const siteMuted = !!key && !!wcOf && this.siteMuted(wcOf.getURL(), tab)
    items.push(
      { type: 'separator' },
      {
        label: wcOf?.audioMuted ? 'Unmute tab' : 'Mute tab',
        enabled: !!wcOf,
        click: () => this.toggleMute(id)
      },
      {
        label: siteMuted ? 'Unmute site' : 'Mute site',
        enabled: !!key,
        click: () => key && this.setSiteMuted(key, !siteMuted, kindOf(tab))
      },
      ...saveItems,
      { type: 'separator' },
      {
        label: tab.unloaded ? 'Tab is unloaded' : inCall(tab.capture) ? 'In a call' : 'Unload tab',
        // the page on screen cannot be thrown away; pages that are not web pages have nothing to reload from; and a
        // call would be hung up
        enabled: !tab.unloaded && id !== this.activeId && !inCall(tab.capture),
        click: () => {
          this.unload(id)
          this.refresh()
        }
      },
      { label: 'Close tab', click: () => this.close(id, true) }
    )
    popupMenu(this.win, items, { callback: () => resolve(null) })
  }

  /** New tab, private and Tor: the same three wherever a menu offers them (the app menu, a tab's menu). */
  protected newTabItems(): MenuItemConstructorOptions[] {
    return [
      { label: 'New tab', accelerator: 'CmdOrCtrl+T', click: () => this.newTabOrCard() },
      // the search, set to that kind: what is typed opens in it (no blank tab, no second popover)
      {
        label: 'New private tab',
        accelerator: 'CmdOrCtrl+Shift+N',
        click: () => this.newTabOrCard('private')
      },
      { label: 'New Tor tab', click: () => this.newTabOrCard('tor') }
    ]
  }

  /** The browser's own pages and actions, for layouts with no sidebar footer to hold them. */
  appMenu(x: number, y: number): void {
    const page = (label: string, to: InternalPage): MenuItemConstructorOptions => ({
      label,
      click: () => this.openInternal(to)
    })
    popupMenu(
      this.win,
      [
        ...this.newTabItems(),
        {
          label: 'Reopen closed tab',
          accelerator: 'CmdOrCtrl+Shift+T',
          click: () => this.reopenClosed()
        },
        { type: 'separator' },
        page('Bookmarks', 'bookmarks'),
        page('History', 'history'),
        page('Downloads', 'downloads'),
        page('Passwords', 'passwords'),
        page('Private and Tor', 'privacy'),
        page('Screen time', 'screen-time'),
        { type: 'separator' },
        { label: 'Find in page', accelerator: 'CmdOrCtrl+F', click: () => this.command('find') },
        { label: 'Print...', accelerator: 'CmdOrCtrl+P', click: () => this.printPage() },
        { label: 'Save all tabs as a session', click: () => this.dumpTabs() },
        { label: 'Save page as...', click: () => void this.savePage() },
        { label: 'Open file...', click: () => void this.openFile() },
        { label: 'View page source', accelerator: 'CmdOrCtrl+U', click: () => this.viewSource() },
        { type: 'separator' },
        {
          label: 'Canvas',
          accelerator: 'CmdOrCtrl+Shift+K',
          click: () => this.command('toggle-canvas')
        },
        ...(this.deps.settings.get().ai.enabled
          ? [
              {
                label: 'Chat',
                accelerator: 'CmdOrCtrl+Shift+L',
                click: () => this.command('toggle-chat')
              }
            ]
          : []),
        { type: 'separator' },
        {
          label: 'Settings',
          accelerator: 'CmdOrCtrl+,',
          click: () => this.openInternal('settings')
        },
        { label: 'AI settings', click: () => this.openInternal('settings', 'ai') },
        page('About and updates', 'software'),
        { label: 'Welcome tour', click: () => this.create('panes://welcome') },
        { label: 'Send feedback', click: () => this.sendFeedback() }
      ],
      { x, y }
    )
  }

  /**
   * The usual things to do with a page, for one tab wherever it is shown (the canvas preview): a native menu, so it
   * draws over the live page. What the board does itself (pop out, ask) comes back as the picked item's id.
   */
  pageMenu(
    id: number,
    x?: number,
    y?: number,
    live?: boolean,
    share: ShareFacts | null = null
  ): Promise<PageMenuPick | null> {
    const tab = this.tabs.get(id)
    const wc = tab && liveContents(tab)
    if (!tab || !wc) return Promise.resolve(null)
    const url = wc.getURL()
    const priv = tab.private || tab.tor
    const caps = pageCaps(url, priv)
    const shown = live === true
    const sep: MenuItemConstructorOptions = { type: 'separator' }
    const when = (
      ok: boolean,
      ...items: MenuItemConstructorOptions[]
    ): MenuItemConstructorOptions[] => (ok ? items : [])
    return new Promise((resolve) => {
      // what the board does itself comes back at once: on some platforms the click lands after the close callback
      const pick = (what: PageMenuPick) => (): void => resolve(what)
      const items: MenuItemConstructorOptions[] = [
        {
          label: 'Back',
          accelerator: 'Alt+Left',
          enabled: wc.navigationHistory.canGoBack(),
          click: () => wc.navigationHistory.goBack()
        },
        {
          label: 'Forward',
          accelerator: 'Alt+Right',
          enabled: wc.navigationHistory.canGoForward(),
          click: () => wc.navigationHistory.goForward()
        },
        { label: 'Reload', accelerator: 'CmdOrCtrl+R', click: () => this.navTab(id, 'reload') },
        sep,
        // in a shared space: present it, share it, as its card's menu does (the board runs the pick)
        ...(share && !priv
          ? [
              ...shareItems(share).map((i) => ({
                label: i.label,
                click: pick(i.id as ShareAct)
              })),
              sep
            ]
          : []),
        ...when(caps.bookmark, {
          label: this.deps.bookmarks.has(url) ? 'Remove bookmark' : 'Bookmark this page',
          accelerator: 'CmdOrCtrl+D',
          click: () => {
            this.deps.bookmarks.toggle(url, wc.getTitle(), tab.favicon)
            this.refresh()
          }
        }),
        ...when(caps.copy, { label: 'Copy link', click: () => clipboard.writeText(url) }),
        ...when(caps.copy && /^https?:/i.test(url), {
          label: 'QR code for this page',
          click: () => void this.showQr(id)
        }),
        ...when(shown, {
          label: 'Find in page...',
          accelerator: 'CmdOrCtrl+F',
          click: pick('find')
        }),
        ...when(shown, {
          label: `Zoom (${zoomPercent(wc.getZoomLevel())}%)`,
          submenu: [
            {
              label: 'Zoom in',
              accelerator: 'CmdOrCtrl+=',
              click: () => this.zoom(ZOOM_STEP, tab)
            },
            {
              label: 'Zoom out',
              accelerator: 'CmdOrCtrl+-',
              click: () => this.zoom(-ZOOM_STEP, tab)
            },
            { label: 'Actual size', accelerator: 'CmdOrCtrl+0', click: () => this.zoom(null, tab) }
          ]
        }),
        sep,
        ...when(caps.site, { label: 'Site settings...', click: pick('site') }),
        { label: wc.audioMuted ? 'Unmute tab' : 'Mute tab', click: () => this.toggleMute(id) },
        sep,
        ...when(live !== undefined, {
          label: shown ? 'Show as reader' : 'Show the live page',
          click: pick(shown ? 'reader' : 'live')
        }),
        ...when(!priv && this.deps.settings.get().ai.enabled, {
          label: 'Ask about this page',
          click: pick('ask')
        }),
        ...when(caps.source, sep, {
          label: 'View page source',
          accelerator: 'CmdOrCtrl+U',
          click: () => this.viewSource(url, id)
        }),
        sep,
        {
          label: 'Settings',
          accelerator: 'CmdOrCtrl+,',
          click: () => this.openInternal('settings')
        },
        { label: 'Close preview', accelerator: 'Esc', click: pick('close') }
      ]
      // a point low in the window (the preview's toolbar set at the bottom): the menu ends there instead of starting
      // there, so it rises from the button rather than running off the window
      const [, winH] = this.win.getContentSize()
      popupMenu(this.win, items, {
        ...(x !== undefined && y !== undefined && { x: Math.round(x), y: Math.round(y) }),
        up: y !== undefined && y > winH * 0.6,
        callback: () => resolve(null)
      })
    })
  }

  groupMenu(id: number): void {
    const group = this.groups.get(id)
    if (!group) return
    popupMenu(this.win, [
      { label: 'Rename', click: () => this.send('ui:rename-group', id) },
      {
        label: group.collapsed ? 'Expand' : 'Collapse',
        click: () => this.updateGroup(id, { collapsed: !group.collapsed })
      },
      {
        label: 'Colour',
        submenu: GROUP_COLORS.map((color, i) => ({
          label: GROUP_COLOR_NAMES[i],
          type: 'radio' as const,
          checked: group.color.toLowerCase() === color,
          click: () => this.updateGroup(id, { color })
        }))
      },
      { type: 'separator' },
      { label: 'Ungroup', click: () => this.ungroup(id) },
      { label: 'Close group', click: () => this.closeGroup(id) }
    ])
  }
}
