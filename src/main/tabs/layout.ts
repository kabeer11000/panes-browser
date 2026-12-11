import { Notification, type Session, type WebContents } from 'electron'
import { browseWith } from '@shared/browse'
import { leaves } from '@shared/layout'
import { asideSize, innerRect, keptSize, mostlyOnScreen, resized } from '@shared/geometry'
import { edgeRuns, NO_EDGES, sameEdges, type EdgeRun, type PageEdges } from '@shared/edgeColor'
import { keepStart } from '@shared/typeAhead'
import { noteNotification, RING_MS } from '@shared/attention'
import { NOTIFY_PREFIX, parseNotify } from '@shared/notify'
import type { WorkerNote } from '@shared/swNotify'
import { forgetPlaying } from '@shared/nowPlaying'
import { isOffscreen } from '../offscreenPage'
import { encodeJpeg } from '../jpegEncoder'
import { VIDEO_RECT_SCRIPT, videoRegion, type VideoRegion } from '@shared/ai/tabStream'
import type { OverlaySnapshot, Rect } from '@shared/types'
import type { TabKind } from '@shared/tabkind'
import { displayHost } from '@shared/url'
import {
  parkedSize,
  SNAPSHOT_TIMEOUT_MS,
  CHANGED_SNAPSHOT_MS,
  PAINTED_SCRIPT,
  liveCardsAllowed,
  VIEW_RADIUS,
  PARKED_X,
  HOLD_MAX_MS,
  Tab,
  liveContents
} from './common'
import { TabsNavigation } from './navigation'

/** Part of TabManager (src/main/tabs.ts): Attention, notifications, layout and overlays. */
export abstract class TabsLayout extends TabsNavigation {
  // ---- attention and notifications ----

  /** The person has this tab in front of them: on screen, nothing over it, in the focused window. */
  protected looking(id: number): boolean {
    return (
      !this.win.isDestroyed() &&
      this.win.isFocused() &&
      !this.overlay &&
      this.visibleIds().includes(id)
    )
  }

  /**
   * Put the notification hook into the tab's page if its site may notify (the script checks, and does nothing
   * otherwise). Runs at dom-ready and again when the tab leaves the screen, which covers a site allowed after load.
   */
  /**
   * A page's notification, or a click on its toast, as the frame preload reports it (see preload/frame.ts): the tab
   * is marked, or brought forward.
   */
  notifyReport(wc: WebContents, data: string): void {
    for (const [id, t] of this.tabs) {
      if (liveContents(t) !== wc) continue
      t.notes ??= new Set()
      this.onNotifyReport(id, t, NOTIFY_PREFIX + data)
      return
    }
  }

  protected onNotifyReport(id: number, tab: Tab, message: string): void {
    const report = parseNotify(message)
    // Reports count only from a document the hook is in: anything else printing the prefix is ignored.
    if (!report || !tab.notes) return // tab.notes: the reports of this document
    if (report.kind === 'click') {
      if (tab.notes.delete(report.id)) this.showFromNotification(id)
      return
    }
    tab.notes.add(report.id)
    if (tab.notes.size > 100) tab.notes.delete(tab.notes.values().next().value as number) // the oldest
    const before = tab.attention.ringUntil
    tab.attention = noteNotification(
      tab.attention,
      { title: report.title, body: report.body },
      this.looking(id),
      Date.now()
    )
    // a ringing call stops ringing on its own after a while: look again then
    if (tab.attention.ringUntil !== before) setTimeout(() => this.refresh(), RING_MS + 250)
    this.refresh()
  }

  /**
   * A site's service worker showed a notification (main/index.ts, allowed sites only): its newest tab is marked as a
   * page's own notification marks it, and the toast Electron would have dropped is shown; a click brings the tab up,
   * or opens where the notification points (the site, if it said nowhere) when no tab of it is open.
   */
  workerNotification(origin: string, note: WorkerNote): void {
    let tabId: number | null = null
    let newest = -1
    for (const [id, t] of this.tabs) {
      if (t.private || t.tor) continue
      const url = t.pending?.url || liveContents(t)?.getURL() || ''
      if (!url.startsWith(origin + '/') && url !== origin) continue
      if ((t.usedAt ?? 0) > newest) {
        newest = t.usedAt ?? 0
        tabId = id
      }
    }
    const tab = tabId === null ? undefined : this.tabs.get(tabId)
    if (tab && tabId !== null) {
      tab.attention = noteNotification(
        tab.attention,
        { title: note.title, body: note.body },
        this.looking(tabId),
        Date.now()
      )
      this.refresh()
    }
    if (!Notification.isSupported()) return
    const toast = new Notification({ title: note.title || displayHost(origin), body: note.body })
    this.workerToasts.add(toast)
    const done = (): void => void this.workerToasts.delete(toast)
    toast.on('close', done)
    toast.on('click', () => {
      done()
      if (tabId !== null && this.tabs.has(tabId)) return this.showFromNotification(tabId)
      const id = this.create(note.url ?? origin)
      this.showFromNotification(id)
    })
    toast.show()
  }

  /** The tab's page is in the board's preview (its own page or a split's other pane). */
  protected inPreview(id: number): boolean {
    return this.canvasMode && (id === this.liveId || this.companions.has(id))
  }

  /** Esc in the preview's page that the page left alone: the preview closes, as Esc anywhere on the board would. */
  protected onPreviewEsc(id: number): void {
    if (this.inPreview(id) && this.fullscreenId === null) this.send('canvas:preview-key', 'close')
  }

  /**
   * A toast from this tab was clicked: bring the window up and show the tab, in whatever space it is in. Through show:
   * on the board (or over its preview) the tab opens in the preview, as the board's own notification list opens it;
   * made only the active tab, it stayed behind the board and the click seemed to open nothing, or the wrong page.
   */
  protected showFromNotification(id: number): void {
    if (this.win.isDestroyed() || !this.tabs.has(id)) return
    if (this.win.isMinimized()) this.win.restore()
    this.win.show()
    this.win.focus()
    this.show(id)
  }

  /**
   * The preview's strip picked a pane of the split on screen: the keyboard goes to that pane's page, as a click in it
   * would (focusPane follows from its focus). Nothing else changes: no new preview, no reload of the split.
   */
  focusPreviewPane(id: number): void {
    if (!this.canvasMode || !(id === this.liveId || this.companions.has(id))) return
    const t = this.tabs.get(id)
    const wc = t ? liveContents(t) : null
    if (wc && !wc.isDestroyed()) wc.focus()
    this.focusPane(id)
  }

  /** A click inside a split pane moves focus (and the address bar) to that pane's tab. */
  protected focusPane(id: number): void {
    // a pane of the canvas preview (its page or a split's other page): page actions go to the one being used
    if (this.canvasMode && (id === this.liveId || this.companions.has(id))) {
      if (this.previewFocus === id) return
      this.previewFocus = id
      // the preview shows which pane has the keyboard (its ring, its address) and points its header there
      this.send('canvas:preview-focus', id)
      // a split of two kinds: the window's colours follow the pane with the keyboard, at once
      if (this.boardKind() !== this.shownKind) this.refresh()
      return
    }
    if (this.overlay || this.activeId === id || !this.visibleIds().includes(id)) return
    this.activeId = id
    this.refresh()
  }

  // ---- layout / overlay ----

  setRects(rects: Record<number, Rect>): void {
    const next: Record<number, Rect> = {}
    for (const [id, r] of Object.entries(rects)) {
      next[Number(id)] = innerRect(r)
    }
    this.rects = next
    this.applyVisibility()
  }

  setSlide(x: number, y: number): void {
    const nx = Math.max(0, Math.min(600, Math.round(x)))
    const ny = Math.max(0, Math.min(200, Math.round(y)))
    if (nx === this.slideX && ny === this.slideY) return
    this.slideX = nx
    this.slideY = ny
    // Every frame of a slide: only the views that ride it move, to where the last full pass put them plus the slide
    // (nothing else changes during one). A pass that has not run yet does all of it.
    if (this.slid.size === 0) return this.applyVisibility()
    for (const [view, r] of this.slid) {
      if (!view.webContents.isDestroyed()) view.setBounds({ ...r, x: r.x + nx, y: r.y + ny })
    }
  }

  /** The normal session (cookies and cache of ordinary tabs), for fetches the canvas makes for the person. */
  normalSession(): Session {
    return this.session
  }

  /** A tab's page for reading it (never a private or Tor one: the caller asks `private` and refuses). */
  pageFor(id: number): {
    wc: WebContents
    url: string
    title: string
    private: boolean
    tor: boolean
    unloaded: boolean
    loading: boolean
  } | null {
    const t = this.tabs.get(id)
    const wc = t && liveContents(t)
    if (!t || !wc) return null
    return {
      wc,
      url: wc.getURL() || t.pending?.url || '',
      title: wc.getTitle(),
      private: t.private,
      tor: t.tor,
      unloaded: t.unloaded,
      loading: wc.isLoading()
    }
  }

  /**
   * Show one tab's real page inside the canvas, exactly at `rect` (window coordinates, scale 1, never transformed),
   * or none (null). There is only ever one: the canvas hides every other view. A tab that is not loaded yet loads.
   */
  setLive(id: number | null, rect?: Rect): void {
    const prevId = this.liveId
    const changed = prevId !== id
    const prepared = this.preparedId !== null ? this.tabs.get(this.preparedId) : undefined
    if (prepared && !prepared.warming) prepared.warmSize = null
    if (
      prepared &&
      this.preparedId !== id &&
      !this.streaming.has(this.preparedId!) &&
      !this.companions.has(this.preparedId!)
    ) {
      const pw = liveContents(prepared)
      if (pw) pw.setBackgroundThrottling(true) // was readied for the preview, but never shown in it
    }
    this.preparedId = null
    if (changed) this.liveAside = false // a page newly in the preview is not stepped aside
    this.liveId = id
    this.liveRect = id !== null && rect ? rect : null
    // a video watched in the preview leaves it: its card takes the frame it was on
    if (prevId !== null && prevId !== id && this.canvasMode) this.grabStill(prevId)
    // a page still playing as it leaves the preview streams to its card from now on: hidden (and throttled) until the
    // board's next list, its video could be paused by Chromium and the card would show it stopped. The board's list
    // (setStreaming) has the last word a moment later.
    const leaving = prevId !== null && prevId !== id ? this.tabs.get(prevId) : undefined
    if (
      leaving?.media &&
      this.canvasMode &&
      !leaving.private &&
      !leaving.tor &&
      !leaving.unloaded &&
      liveCardsAllowed()
    )
      this.streaming.add(prevId!)
    if (
      prevId !== null &&
      prevId !== id &&
      !this.streaming.has(prevId) &&
      !this.companions.has(prevId)
    ) {
      const prevTab = this.tabs.get(prevId)
      const prevWc = prevTab && liveContents(prevTab)
      if (prevWc) prevWc.setBackgroundThrottling(true)
    }
    const t = id !== null ? this.tabs.get(id) : undefined
    // looked at in the preview (and the one just left was, until now): it counts as used, for pre-loading
    const prevTab = prevId !== null ? this.tabs.get(prevId) : undefined
    if (prevTab && changed) prevTab.usedAt = Date.now()
    if (changed) this.left(prevId)
    if (t) t.usedAt = Date.now()
    // the window's recent rows go by these times: it hears them now, not with whatever changes next
    if (changed) this.pushSoon()
    // a page of another kind went live in the preview: the window's colours follow it now
    if (changed && this.boardKind() !== this.shownKind) this.flushState()
    if (id !== null && t) {
      this.ensureLoaded(id, t)
      t.awaiting = false
      if (changed && !t.unloaded && !this.win.isDestroyed()) {
        if (!isOffscreen(t.view)) this.addPageView(t.view)
        this.onViewAdded?.()
      }
      const wc = liveContents(t)
      if (wc) wc.setBackgroundThrottling(false)
    }
    // the page leaving the preview has the keyboard (read before it is hidden)
    const hadKeys = id === null && !!prevTab && !!liveContents(prevTab)?.isFocused()
    this.applyVisibility()
    if (id !== null && t && !t.unloaded) {
      const wc = liveContents(t)
      if (wc) {
        wc.invalidate()
        if (changed) wc.focus()
      }
    } else if (hadKeys && !this.win.isDestroyed()) {
      // back to the board, or Delete, the arrows and the board's other keys would go to a page no longer shown
      this.win.webContents.focus()
    }
  }

  /**
   * The other panes of a split, live beside the preview's page (window coordinates at rest, like setLive). Each loads
   * if need be, is brought over the board and kept painting; one no longer listed goes back to hidden and throttled.
   * Of any kind: a split may mix normal, private and Tor tabs, and a pane left out stayed empty in the preview. (Only
   * cards stream live on the board, never a private or Tor one: setStreaming.)
   */
  /** The other pages of the split shown in the canvas preview. */
  companionIds(): number[] {
    return [...this.companions.keys()]
  }

  setCompanions(list: Array<{ id: number; rect: Rect }>): void {
    const next = new Map<number, Rect>()
    for (const { id, rect } of list) {
      const t = this.tabs.get(id)
      if (!t || id === this.liveId) continue
      next.set(id, rect)
    }
    for (const id of this.companions.keys()) {
      if (next.has(id) || id === this.liveId || this.streaming.has(id)) continue
      const t = this.tabs.get(id)
      const wc = t && liveContents(t)
      if (wc) wc.setBackgroundThrottling(true)
    }
    for (const [id, rect] of next) {
      const t = this.tabs.get(id)!
      const isNew = !this.companions.has(id)
      this.ensureLoaded(id, t)
      t.awaiting = false
      if (!t.unloaded && isNew && !this.win.isDestroyed()) {
        // last laid out at another size (or never): readied out of sight at this one first, then shown (warm), so
        // the pane is never seen laying itself out again; at the same size it is shown as it is, at once
        if (resized(t.view.getBounds(), rect)) void this.warm(id, rect)
        else t.view.setBounds(rect)
        // over the board, like the live page
        if (!isOffscreen(t.view)) this.addPageView(t.view)
        this.onViewAdded?.()
      }
      const wc = liveContents(t)
      if (wc) wc.setBackgroundThrottling(false)
    }
    this.companions = next
    this.applyVisibility()
  }

  /**
   * A split's other panes, about to be shown beside the page the preview is opening (see setCompanions): each starts
   * loading or wakes now and paints out of sight at its place's size, so it goes up with that page, laid out already.
   */
  prepareCompanions(page: number, list: Array<{ id: number; rect: Rect }>): void {
    // only the panes of `page`'s own split: a list measured for the page shown before would ready that one, at a size
    // that is not its place (a page just left reflowed as it went)
    const split = this.layout ? leaves(this.layout) : []
    if (!split.includes(page)) return
    for (const { id, rect } of list) {
      const t = this.tabs.get(id)
      if (!t || id === page || !split.includes(id) || id === this.liveId || this.companions.has(id))
        continue
      this.ensureLoaded(id, t)
      if (!t.unloaded && resized(t.view.getBounds(), rect)) void this.warm(id, rect)
    }
  }

  /** The tab whose page the canvas preview shows now (null: none). */
  liveTab(): number | null {
    return this.liveId
  }
  setOverlayLive(on: boolean): void {
    if (this.overlayLive === on) return
    this.overlayLive = on
    if (this.overlay) this.applyVisibility()
  }

  setLiveAside(on: boolean): void {
    if (this.liveAside === on) return
    this.liveAside = on
    this.applyVisibility()
  }

  /** Start loading a tab that is about to go live (an unloaded one would otherwise only start once shown). */
  prepareLive(id: number, rect?: Rect): void {
    const t = this.tabs.get(id)
    if (!t) return
    this.ensureLoaded(id, t)
    if (t.rest === 'frozen') void this.thaw(t) // running again before it is shown, so its first frame is ready
    const wc = liveContents(t)
    if (wc) wc.setBackgroundThrottling(false)
    // painting out of sight, at the slot's size, while the preview grows and the page loads: shown complete
    if (id !== this.liveId) {
      this.preparedId = id
      t.warmSize = rect ?? t.warmSize
      this.applyVisibility()
    }
  }

  /** The person took a paused tab off the now-playing island. */
  forgetPlaying(id: number): void {
    this.playing = forgetPlaying(this.playing, id)
    this.refresh()
  }

  /** The canvas preview opened, changed card or closed (see pageTab). */
  setPreview(open: boolean, tab: number | null): void {
    if (open && !this.previewOpen) this.onScreen?.('preview')
    // another card (or none): the keyboard is back on the card's own page until a pane is clicked
    if (!open || tab !== this.previewTab) this.previewFocus = null
    const changed = open !== this.previewOpen || (open ? tab : null) !== this.previewTab
    this.previewOpen = open
    this.previewTab = open ? tab : null
    // the preview opened on (or left) a private or Tor page: the window's colours change now, not with a later push
    if (this.boardKind() !== this.shownKind) this.refresh()
    // the page on screen changed without a push: what follows it (circle to interact's overlay) hears now
    else if (changed) this.onRefresh?.()
  }

  /**
   * Load a tab that was let go (restored, or unloaded by the memory saver) and wait until its page has loaded, for
   * something to be done in it (play on its canvas card). Its page, or null if it did not come back in time.
   */
  async wake(id: number): Promise<WebContents | null> {
    const t = this.tabs.get(id)
    if (!t) return null
    this.ensureLoaded(id, t)
    const until = Date.now() + 10_000
    while (!this.liveReady(id) && Date.now() < until) await new Promise((r) => setTimeout(r, 100))
    return this.liveReady(id) ? liveContents(t) : null
  }

  /**
   * Whether the live tab's page is there to show (the canvas waits for that before it swaps the snapshot out): its
   * own document has loaded. Frames inside it (ads, embeds, chat widgets) may load for a long while yet; waiting for
   * them kept a finished page behind its picture for seconds.
   */
  liveReady(id: number): boolean {
    const t = this.tabs.get(id)
    const wc = t && liveContents(t)
    return this.liveCommitted(id) && !!wc && !wc.isLoadingMainFrame()
  }

  /**
   * Whether the tab's page has committed: its own document (past the about:blank a new view starts with), not held
   * behind its picture until it paints (see load). The canvas preview shows it from its first paint (see painted).
   */
  liveCommitted(id: number): boolean {
    const t = this.tabs.get(id)
    const wc = t && liveContents(t)
    const u = wc ? wc.getURL() : ''
    return (
      !!t &&
      !t.unloaded &&
      !t.pending &&
      !t.awaiting &&
      !t.navUrl &&
      !!wc &&
      u !== '' &&
      u !== 'about:blank'
    )
  }

  /** Resolves once the tab's page has drawn its first content (Chrome's paint holding), or after `ms` at most. */
  async painted(id: number, ms: number): Promise<void> {
    const t = this.tabs.get(id)
    const wc = t && liveContents(t)
    if (!wc || ms <= 0) return
    await Promise.race([
      wc.executeJavaScript(PAINTED_SCRIPT, false).catch(() => {}),
      new Promise<void>((r) => setTimeout(r, ms))
    ])
  }

  /**
   * Ctrl+T: a new tab, or on the canvas board a new card where the person asks for it. `kind` (Ctrl+Shift+N, the menus'
   * private and Tor tabs): the search asks what to open, set to that kind of tab, so no blank tab is made first.
   */
  protected newTabOrCard(kind: TabKind = 'normal'): void {
    // first of all, so not a key typed straight after Ctrl+T is lost while the field it is for is still on its way:
    // from here every typing key goes to the window, in order, until it says the field has them (handleKey)
    this.typeAhead = keepStart(Date.now())
    this.send('ui:command', 'type-ahead')
    if (this.canvasMode) {
      // the keyboard is in a page view when Ctrl+T comes from one: the popover's field can only take typing once the
      // window's own page has it
      if (!this.win.isDestroyed()) this.win.webContents.focus()
      // the preview stays: its page steps aside for the popover, and the new tab takes its place in it (Expanded)
      if (this.previewOpen)
        this.send('canvas:preview-key', kind === 'normal' ? 'new' : `new-${kind}`)
      else this.send('canvas:new', kind)
    } else if (kind !== 'normal') this.send('ui:command', `new-${kind}`)
    else
      this.create(
        '',
        true,
        this.activeSpaceId,
        undefined,
        false,
        false,
        undefined,
        this.activeId ?? undefined
      )
  }

  /**
   * Open an address the assistant was asked to open, and show it. On the canvas board the person stays on the
   * board: the tab opens behind it, and the board shows its card in the preview, live (one click pops it out).
   */
  openForAssistant(url: string): number {
    if (!this.canvasMode) return this.create(url)
    const id = this.create(url, false)
    this.send('canvas:show-tab', id)
    return id
  }

  /** Canvas mode opened or closed (see main/ai/canvas.ts). */
  setCanvasMode(open: boolean): void {
    if (this.canvasMode === open) return
    this.onScreen?.(open ? 'board' : 'tabs')
    // the video being watched, as it is this moment: its card shows this frame until its stream comes in
    if (open && this.activeId !== null) this.grabStill(this.activeId)
    this.canvasMode = open
    if (!open) {
      this.startCanvas = false
      this.setLive(null) // its page goes back to being throttled, like any hidden one
      this.setCompanions([])
      this.setPreview(false, null)
      this.setStreaming([]) // the board's streams end with it: throttled and hidden again
    }
    this.refresh() // what counts as on screen changed: the tab view's tab loads again if it was let go
  }

  /**
   * The canvas cards showing their tab live (a tab stream into the board's own page). Those tabs keep painting and
   * are not throttled while hidden; the rest go back to normal. Never private or Tor tabs, whose cards show nothing.
   */
  setStreaming(ids: number[]): void {
    const next = new Set(
      ids.filter((id) => {
        const t = this.tabs.get(id)
        return this.canvasMode && !!t && !t.private && !t.tor && !t.unloaded && liveCardsAllowed()
      })
    )
    for (const id of new Set([...this.streaming, ...next])) {
      const t = this.tabs.get(id)
      const wc = t && liveContents(t)
      if (
        wc &&
        id !== this.liveId &&
        !this.companions.has(id) &&
        next.has(id) !== this.streaming.has(id)
      )
        wc.setBackgroundThrottling(!next.has(id))
    }
    const started = [...next].filter((id) => !this.streaming.has(id))
    this.streaming = next
    this.applyVisibility()
    // a page that was hidden has no new frame to send until it repaints: ask for one, so the stream starts at once
    for (const id of started) {
      const t = this.tabs.get(id)
      const wc = t && liveContents(t)
      if (wc && !wc.isDestroyed()) wc.invalidate()
    }
  }

  /**
   * A stream id of a streaming tab's page, registered to the window's own interface: only that renderer can open it,
   * and only for 10 seconds.
   */
  streamSource(id: number): string | null {
    const t = this.tabs.get(id)
    const wc = t && liveContents(t)
    // the preview's page under a popover; a page under the tab view's search or a card (setOverlayLive)
    const aside =
      (id === this.liveId && this.liveAside) ||
      (this.overlay && this.overlayLive && this.visibleIds().includes(id))
    if (!wc || (!this.streaming.has(id) && !this.liveShared.has(id) && !aside)) return null
    // a page with DevTools docked: the stream is the page alone, stretched over where DevTools were; its picture
    // (withDockedDevTools) shows the two as they are
    if (aside && !this.streaming.has(id) && !this.liveShared.has(id) && wc.isDevToolsOpened())
      return null
    try {
      return wc.getMediaSourceId(this.win.webContents)
    } catch {
      return null
    }
  }

  /** Where the playing video is in a streaming tab's page (null: none, so its card keeps its picture). */
  /**
   * The frame a playing video is on now, cut to the video, sent to the board as that card's picture
   * (`canvas:still`), so a card never shows an old poster while its live stream starts. Taken as the tab leaves the
   * screen (capturePage still draws a page that has just been hidden). Only a page whose media plays.
   */
  protected grabStill(id: number): void {
    const t = this.tabs.get(id)
    const wc = t && liveContents(t)
    if (!t || !wc || !t.media || t.private || t.tor || t.unloaded) return
    const b = t.view.getBounds()
    if (b.width < 50 || b.height < 50) return
    const size = { w: b.width, h: b.height }
    void this.videoRegion(id)
      .then(async (r) => {
        if (!r || wc.isDestroyed()) return
        const rect = {
          x: Math.max(0, Math.round(r.x * size.w)),
          y: Math.max(0, Math.round(r.y * size.h)),
          width: Math.round(r.w * size.w),
          height: Math.round(r.h * size.h)
        }
        if (rect.width < 40 || rect.height < 40) return
        const img = await wc.capturePage(rect)
        if (img.isEmpty() || wc.isDestroyed()) return
        // encoded off main (main/jpegEncoder.ts)
        const jpeg = await encodeJpeg(
          img,
          img.getSize().width > 640 ? { quality: 82, width: 640 } : { quality: 82 }
        )
        this.send('canvas:still', id, `data:image/jpeg;base64,${jpeg.toString('base64')}`)
      })
      .catch(() => undefined)
  }

  async videoRegion(id: number): Promise<VideoRegion | null> {
    const t = this.tabs.get(id)
    const wc = t && liveContents(t)
    if (!t || !wc || t.private || t.tor) return null
    try {
      return videoRegion(
        await Promise.race([
          wc.executeJavaScript(VIDEO_RECT_SCRIPT),
          new Promise((res) => setTimeout(() => res(null), 1500))
        ])
      )
    } catch {
      return null
    }
  }

  /** Something is drawn over the page (the space editor, the command bar, a tab being dragged). */
  /** The guided tour opened or closed (see tourOpen). */
  setTourOpen(open: boolean): void {
    this.tourOpen = open
  }

  overlayOpen(): boolean {
    return this.overlay
  }

  /** The canvas board is up (it holds the overlay for as long as it is open). */
  inCanvas(): boolean {
    return this.canvasMode
  }

  /**
   * The board is up in a space browsed with the canvas (not one opened by hand over tabs): what the person opens
   * shows on the board instead of taking the window as a tab.
   */
  protected boardBrowsing(spaceId = this.activeSpaceId): boolean {
    return (
      this.canvasMode &&
      spaceId === this.activeSpaceId &&
      browseWith(this.deps.settings.get().browseWith, this.deps.spaces.get(spaceId)) === 'canvas'
    )
  }

  /**
   * `snapshot`: true takes a fresh picture of every page on screen that changed since its last one. 'changed' (Search,
   * which leaves the page in view with a live stream landing over its picture) takes one only of a page whose
   * picture is missing, the wrong size or out of date, and waits less (CHANGED_SNAPSHOT_MS): the picture is seen for
   * a moment, and an old one showed an old scroll position, soft from being stretched.
   */
  async setOverlay(open: boolean, snapshot: OverlaySnapshot = true, sharp = false): Promise<void> {
    if (open && snapshot === 'after') {
      // started while the pages are still up (snapshot() takes none once they are parked) and not waited for: the
      // capture reads the page's own surface, which parking does not change, and lands a moment after the pages went
      for (const id of this.visibleIds()) {
        const t = this.tabs.get(id)
        if (t && (!t.thumb || (sharp && !t.thumbSharp) || !this.thumbFits(id, t) || t.dirty))
          void this.snapshot(id, sharp)
      }
    } else if (open && snapshot) {
      // The overlay shows the page as it was a moment ago, so a page on screen that changed since its last picture
      // (input, a load, sound, media playing) is taken again now, however recent that picture: an unchanged page
      // keeps it. The wait is capped (SNAPSHOT_TIMEOUT_MS); a capture that runs over updates the picture after.
      const quick = snapshot === 'changed'
      const stale = this.visibleIds().filter((id) => {
        const t = this.tabs.get(id)
        if (!t) return false
        if (quick) return !t.thumb || !this.thumbFits(id, t) || t.dirty
        return !t.thumb || (sharp && !t.thumbSharp) || !this.thumbFits(id, t) || t.dirty || t.media
      })
      if (stale.length > 0) {
        await Promise.race([
          Promise.all(stale.map((id) => this.snapshot(id, sharp))),
          new Promise((resolve) =>
            setTimeout(resolve, quick ? CHANGED_SNAPSHOT_MS : SNAPSHOT_TIMEOUT_MS)
          )
        ])
      }
    }
    this.overlay = open
    this.refresh()
    const cur = this.current()
    if (open) this.win.webContents.focus()
    else if (cur && !this.isBlank(cur)) cur.view.webContents.focus()
  }

  /**
   * Decide the hold for this pass (see hold): started when the pages on screen (one, or a split's) change, ended as
   * soon as the incoming ones are ready to show (painted, and placed by the window), or after HOLD_MAX_MS. Only the
   * pages leaving are held: one staying (a split's pane shown alone now) is shown as usual.
   */
  protected holdFor(on: number[] | null): Map<number, Rect> | null {
    const drop = (): null => {
      if (this.hold) clearTimeout(this.hold.timer)
      this.hold = null
      return null
    }
    if (on === null || on.length === 0) {
      this.onView = []
      return drop()
    }
    const prev = this.onView
    const changed = prev.length !== on.length || prev.some((id) => !on.includes(id))
    if (changed && !this.hold) {
      const rects = new Map<number, Rect>()
      for (const id of prev) {
        const t = this.tabs.get(id)
        if (on.includes(id) || !t || t.unloaded || t.awaiting || this.isBlank(t)) continue
        if (this.rects[id]) rects.set(id, this.rects[id])
      }
      if (rects.size > 0) {
        const timer = setTimeout(() => {
          if (this.hold?.timer !== timer) return
          this.hold = null
          this.onView = [] // not held again: the incoming pages show when they can, their pictures standing in meanwhile
          this.applyVisibility()
        }, HOLD_MAX_MS)
        this.hold = { rects, timer }
      }
    }
    // placed by the window: it has answered with these panes' places (a page alone goes to the single slot meanwhile)
    const keys = Object.keys(this.rects)
    const placed = keys.length === on.length && on.every((id) => !!this.rects[id])
    const ready = on.every((id) => {
      const t = this.tabs.get(id)
      return (
        !t ||
        ((placed || (on.length === 1 && !this.isBlank(t))) &&
          !t.warming &&
          (!t.awaiting || !!t.copy?.ready || t.unloaded))
      )
    })
    if (this.hold) {
      for (const id of [...this.hold.rects.keys()])
        if (on.includes(id) || !this.tabs.has(id)) this.hold.rects.delete(id)
      if (this.hold.rects.size === 0) drop()
    }
    if (!ready && this.hold) return this.hold.rects
    this.onView = on
    return drop()
  }

  /**
   * Position the visible tabs' views. While a UI overlay is open they are parked off-screen at full
   * size instead of hidden: a hidden view drops its picture and flashes black when it returns, a
   * parked one keeps it. Blank tabs show renderer UI instead of a view.
   */
  protected applyVisibility(): void {
    if (this.win.isDestroyed()) return
    const shown = this.visibleIds()
    const [w, h] = this.win.getContentSize()
    const single =
      !this.canvasMode && !this.overlay && this.fullscreenId === null && shown.length === 1
        ? shown[0]
        : null
    const hold = this.holdFor(
      !this.canvasMode && !this.overlay && this.fullscreenId === null ? shown : null
    )
    this.slid.clear()
    // while pages being left are held, the incoming ones wait out of sight too and all swap in one step: shown in
    // their slots at once, a held page (a video, say) showed through the gaps of a split it was not part of
    const holding = !!hold && hold.size > 0
    for (const [id, tab] of this.tabs) {
      const held = hold?.get(id)
      if (held) {
        // a page being left, kept in place until the incoming ones are ready (see hold)
        tab.view.setBounds({ ...held, x: held.x + this.slideX, y: held.y + this.slideY })
        tab.view.setVisible(true)
        this.slid.set(tab.view, held)
        continue
      }
      const normal = shown.includes(id)
        ? (this.rects[id] ?? (id === single ? this.singleRect : null))
        : null
      if (id === single && this.rects[id]) this.singleRect = this.rects[id]
      // HTML5 fullscreen (video etc.) takes the whole window for that tab only.
      const placed =
        this.fullscreenId !== null
          ? id === this.fullscreenId
            ? { x: 0, y: 0, width: w, height: h }
            : null
          : normal
      // a live page that went full screen (a video) is no longer held to the slot: it takes the window, whether it is
      // the preview's own page or the other pane of a split in it. The panes that did not go full screen step aside
      // meanwhile, instead of staying drawn over (or under) the full-screen one.
      const liveFull =
        this.canvasMode &&
        this.fullscreenId === id &&
        (id === this.liveId || this.companions.has(id))
      const otherFull = this.fullscreenId !== null && this.fullscreenId !== id
      const companion =
        this.canvasMode && !liveFull && !otherFull ? this.companions.get(id) : undefined
      const live =
        (this.canvasMode &&
          id === this.liveId &&
          this.liveRect !== null &&
          !liveFull &&
          !otherFull) ||
        !!companion
      // A tab streaming to its card must keep painting. Like captureHidden: shown with only its top-left pixels
      // inside the window's bottom-right corner, which its rounded corner leaves transparent, so none of it is seen.
      // a tab shown live to others keeps painting too, wherever it is (on screen in the tab view, it is just there)
      const sharedLive = this.liveShared.has(id) && !(placed && !this.canvasMode && !this.overlay)
      const streamed =
        !live &&
        !liveFull &&
        !tab.unloaded &&
        ((this.canvasMode && this.streaming.has(id)) || sharedLive)
      const pageRect = streamed ? (this.rects[id] ?? this.activeRect()) : null
      // the live rect is the slot at rest: it rides the hover sidebar's and top bar's slide like any page view
      const liveAt = companion ?? (id === this.liveId ? this.liveRect : null)
      const slides =
        (live && liveAt) || (!streamed && placed && !this.overlay && this.fullscreenId === null)
      // stepped aside for a popover over it: parked in the window's corner at its own size (as a streaming tab is),
      // so it keeps painting and the preview shows it live (a tab stream) under the popover, not a still picture
      const rect =
        live && liveAt && this.liveAside
          ? { x: w - 3, y: h - 3, width: liveAt.width, height: liveAt.height }
          : live && liveAt
            ? { ...liveAt, x: liveAt.x + this.slideX, y: liveAt.y + this.slideY }
            : streamed
              ? {
                  x: w - 3,
                  y: h - 3,
                  // playing on its card: at the size it has (a page that just left the preview keeps the preview's
                  // size, so it neither reflows now nor when it comes back); shown live to others, at their shape
                  ...(sharedLive
                    ? parkedSize(
                        Math.max(800, pageRect?.width ?? w),
                        Math.max(600, pageRect?.height ?? h),
                        this.liveAspect.get(id)
                      )
                    : keptSize(isOffscreen(tab.view) ? null : tab.view.getBounds(), {
                        width: Math.max(800, pageRect?.width ?? w),
                        height: Math.max(600, pageRect?.height ?? h)
                      }))
                }
              : placed && this.overlay && !liveFull
                ? this.overlayLive
                  ? { x: w - 3, y: h - 3, width: placed.width, height: placed.height }
                  : { ...placed, x: PARKED_X }
                : placed && this.fullscreenId === null
                  ? { ...placed, x: placed.x + this.slideX, y: placed.y + this.slideY }
                  : placed
      const wanted =
        rect !== null &&
        !this.isBlank(tab) &&
        !tab.torTarget &&
        !this.settling &&
        (live || liveFull || streamed || !this.canvasMode)
      const show = wanted && !tab.awaiting
      // its saved copy stands in for it, in its place, until the live page has drawn
      if (tab.copy) {
        const on = wanted && tab.awaiting && tab.copy.ready && rect !== null
        if (on) tab.copy.view.setBounds(rect)
        tab.copy.view.setVisible(on)
        if (on && slides && rect)
          this.slid.set(tab.copy.view, {
            ...rect,
            x: rect.x - this.slideX,
            y: rect.y - this.slideY
          })
      }
      // its saved copy standing in over an offline error page (offlineCopies.ts) sits where the page does
      const offline = isOffscreen(tab.view) ? null : this.offlineCopyOf?.(tab.view.webContents)
      if (offline) {
        offline.setVisible(show)
        if (show && rect) {
          offline.setBounds(rect)
          offline.setBorderRadius(this.fullscreenId === id ? 0 : VIEW_RADIUS)
          if (slides)
            this.slid.set(offline, { ...rect, x: rect.x - this.slideX, y: rect.y - this.slideY })
        }
      }
      // A full-screen page has no window edge to be rounded against.
      const flat = this.fullscreenId === id
      if (flat !== tab.flat && !tab.unloaded) {
        tab.flat = flat
        tab.view.setBorderRadius(flat ? 0 : VIEW_RADIUS)
      }
      // Painting out of sight before it is shown, at its real size, all but a corner pixel outside: a page coming back
      // (see warm), one loading for its place (see load: revealed once it has drawn), one the preview is about to show.
      const aside =
        tab.warming ||
        (holding && wanted && !this.canvasMode && shown.includes(id)) ||
        (tab.awaiting && (wanted || (!this.canvasMode && shown.includes(id)))) || // (its slot may not be known yet)
        (this.canvasMode && id === this.preparedId && id !== this.liveId)
      if (aside && !tab.unloaded) {
        // on the board a page is readied only for where the preview puts it (warmSize): its tab view slot is not
        // where it goes, and resized to it a page just left the preview laid itself out for nothing
        const size =
          tab.warmSize ?? (this.canvasMode ? null : (rect ?? this.rects[id] ?? this.activeRect()))
        tab.view.setBounds({
          x: w - 3,
          y: h - 3,
          // a place smaller than any page's is a card in flight (the preview opening over it), not where the page
          // goes: one laid out already keeps its size, instead of shrinking to it and growing back (twice laid out)
          ...asideSize(isOffscreen(tab.view) ? null : tab.view.getBounds(), size, {
            width: w,
            height: h
          })
        })
        tab.view.setVisible(true)
        continue
      }
      if (show) tab.view.setBounds(rect)
      tab.view.setVisible(show)
      if (show && slides && rect)
        this.slid.set(tab.view, { ...rect, x: rect.x - this.slideX, y: rect.y - this.slideY })
    }
    this.onLayout?.() // the floating find bar keeps to its page
    this.edgesSoon()
  }

  // ---- the colours along the pages' edges (shared/edgeColor.ts) ----

  private edgeTimer: NodeJS.Timeout | null = null
  private edgeSent: PageEdges = NO_EDGES
  /** Each sampling's number: one overtaken by a later one (the layout moved on mid-capture) sends nothing. */
  private edgeGen = 0

  /** The pages' edges beside the tabs, sampled soon (a burst of changes is sampled once). */
  edgesSoon(delay = 150): void {
    if (this.edgeTimer) return
    this.edgeTimer = setTimeout(() => {
      this.edgeTimer = null
      void this.sampleEdges()
    }, delay)
    this.edgeTimer.unref()
  }

  /** The edges last sent, for a window page that starts (or reloads) after they were sent. */
  edgeRunsNow(): PageEdges {
    return this.edgeSent
  }

  /**
   * The active tab is painted in the colour of the page it flows into: a strip two pixels wide down the left of each
   * page on screen that touches the sidebar (the left-most), and along the top of each page under the top tabs (the
   * top-most), as runs of one colour in window coordinates. Pages parked under an overlay, or none on screen (the
   * board, a blank tab), keep what was sent.
   */
  private async sampleEdges(): Promise<void> {
    if (this.win.isDestroyed() || this.canvasMode) return
    const gen = ++this.edgeGen
    const [w, h] = this.win.getContentSize()
    const shown: Array<{ wc: WebContents; b: Electron.Rectangle }> = []
    const ids = this.visibleIds()
    // a blank tab is drawn by the window itself (the new tab page): no page colour, the tab takes the background,
    // also while the command bar a new tab opens with is over it
    if (
      ids.length > 0 &&
      ids.every((id) => {
        const t = this.tabs.get(id)
        return !t || this.isBlank(t)
      })
    ) {
      if (this.edgeSent.left.length > 0 || this.edgeSent.top.length > 0) {
        this.edgeSent = NO_EDGES
        this.send('tabs:edge', NO_EDGES)
      }
      return
    }
    for (const id of ids) {
      const t = this.tabs.get(id)
      const wc = t && !t.unloaded ? liveContents(t) : null
      if (!t || !wc || wc.isDestroyed() || !t.view.getVisible()) continue
      const b = t.view.getBounds()
      // a page set aside to warm up (a sliver at the window's corner) is not beside the tabs
      if (mostlyOnScreen(b, w, h)) shown.push({ wc, b })
    }
    if (shown.length === 0) return
    const minX = Math.min(...shown.map((s) => s.b.x))
    const minY = Math.min(...shown.map((s) => s.b.y))
    const sample = async (
      wc: WebContents,
      rect: Electron.Rectangle,
      css: number,
      start: number,
      along: 'x' | 'y'
    ): Promise<EdgeRun[]> => {
      try {
        const img = await wc.capturePage(rect)
        if (img.isEmpty()) return []
        const size = img.getSize()
        const scale = (along === 'y' ? size.height : size.width) / css
        return edgeRuns(img.toBitmap(), size.width, size.height, scale, start, along)
      } catch {
        return [] // the page went away mid-capture: the next change samples again
      }
    }
    const left: EdgeRun[] = []
    const top: EdgeRun[] = []
    for (const { wc, b } of shown) {
      if (b.x <= minX + 2)
        left.push(
          ...(await sample(wc, { x: 0, y: 0, width: 2, height: b.height }, b.height, b.y, 'y'))
        )
      if (b.y <= minY + 2)
        top.push(
          ...(await sample(wc, { x: 0, y: 0, width: b.width, height: 2 }, b.width, b.x, 'x'))
        )
    }
    // a later sampling started while this one captured (the sidebar sliding in after a change of tab layout, rows
    // still moving): its geometry is the current one, so these runs, placed by bounds since left, are dropped
    if (gen !== this.edgeGen || (left.length === 0 && top.length === 0)) return
    left.sort((a, b) => a.from - b.from)
    top.sort((a, b) => a.from - b.from)
    const edges = { left, top }
    if (sameEdges(edges, this.edgeSent)) return
    this.edgeSent = edges
    this.send('tabs:edge', edges)
  }
}
