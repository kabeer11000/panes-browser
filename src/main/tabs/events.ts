import { tabPicWidth } from '@shared/tabPictures'
import {
  dialog,
  nativeImage,
  shell,
  webFrameMain,
  WebContentsView,
  type Event,
  type Input,
  type MouseWheelInputEvent,
  type NativeImage,
  type WebContents
} from 'electron'
import { joinDocked, type Bitmap } from '@shared/dockedShot'
import { pageScheme } from '@shared/pageScheme'
import { stageBackground } from '@shared/color'
import { siteKey } from '@shared/sitetheme'
import { muteAfterSiteChange } from '@shared/mute'
import { NO_HOLD } from '@shared/capture'
import { keepKey } from '@shared/typeAhead'
import { noteFavicon, noteTitle } from '@shared/attention'
import { PAGE_FIRST, shortcutOf, type KeyLike } from '@shared/pageKeys'
import { errorPageUrl, noteQuicFailure, quicLooksBlocked, HTTPS_UNAVAILABLE } from '@shared/errors'
import { KIND_THEME, kindOf } from '@shared/tabkind'
import { opensInNormalTab, otherKindLinkItem, PerKind, type PrivateKind } from '@shared/privacy'
import { fetchIconData } from '../privateSessions'
import { isOffscreen } from '../offscreenPage'
import { applyIdentity, followIdentity } from '../identity'
import { pageStays } from '../closingPage'
import { placeAfterOpener } from '@shared/tabOrder'
import { type Edge } from '@shared/layout'
import { showContextMenu } from '../contextMenu'
import { encodeJpeg } from '../jpegEncoder'
import { hostOf, httpsUpgrade } from '@shared/httpsFirst'
import { linkOpensBehind } from '@shared/linkOpen'
import {
  LEAVE_ASK_MS,
  PINCH_MAX,
  NO_WINDOW_DRAG,
  ZOOM_STEP,
  SOUND_HOLD_MS,
  STACK_STEP,
  OPEN_EXTERNALLY,
  TabView,
  Tab,
  liveContents
} from './common'
import { TabsLayout } from './layout'

/** A tab on screen whose page crashed is loaded again by itself at most once in this long (see render-process-gone). */
const CRASH_RELOAD_MS = 60_000

/** Part of TabManager (src/main/tabs.ts): Page events and thumbnails. */
export abstract class TabsEvents extends TabsLayout {
  // ---- events ----

  protected wire(id: number, tab: Tab): void {
    if (isOffscreen(tab.view)) tab.view.tabId = id // the board finds the page's canvas by its tab
    const wc = tab.view.webContents
    const refresh = (): void => this.refresh()
    // A page that takes the keyboard by itself while a search field is open in the window (a field it focuses as it
    // loads, window.focus()) gives it back: the search stayed open, but what was typed next went into the page. A
    // click in the page is the person's own choice, and stands.
    let pressedAt = 0
    wc.on('input-event', (_e, input) => {
      if (input.type === 'mouseDown' || input.type === 'touchStart') pressedAt = Date.now()
    })
    wc.on('focus', () => {
      if (this.searchField && Date.now() - pressedAt > 1000 && !this.win.isDestroyed())
        this.win.webContents.focus()
    })
    // A page that closes itself (window.close(), as many download pages do once the file has started) takes its tab
    // with it, as in Chrome. Left in place the tab held a page that was gone: a frozen picture, and every action on it
    // (reload, back) failed.
    // (Not when the window itself is going: its pages go after it, and closing their tabs then dropped them from
    // the session being saved, and touched the destroyed window.)
    wc.once('destroyed', () => {
      if (this.win.isDestroyed()) return
      if (!this.closedByUs.has(wc) && this.tabs.get(id) === tab) this.close(id)
    })
    // A page asking to stay (unsaved work in a form or an editor) as it is closed or left: Chrome's question. With
    // no answer here Electron keeps the page, so typing an address or a link did nothing at all.
    wc.on('will-prevent-unload', (e) => {
      if (this.win.isDestroyed()) return e.preventDefault()
      // Leave was picked on Panes' card: the navigation run again goes past the page's objection
      if (tab.passUnload) {
        tab.passUnload = false
        return e.preventDefault()
      }
      // A navigation Panes started (an address, Back, Forward, Reload): asked on Panes' own card. It is stopped for
      // now (not prevented), and on Leave it runs again. One the page started itself keeps the system question below.
      const leaving = tab.leaving
      if (
        leaving &&
        Date.now() - leaving.at < LEAVE_ASK_MS &&
        !this.unloadAsked.has(wc) &&
        this.confirm
      ) {
        tab.leaving = undefined
        void this.confirm(
          {
            title: 'Leave site?',
            detail: 'Changes you made may not be saved.',
            choices: [{ label: 'Stay' }, { label: 'Leave', tone: 'danger' }]
          },
          null
        ).then((i) => {
          if (i !== 1 || this.tabs.get(id) !== tab || wc.isDestroyed()) return
          tab.passUnload = true
          leaving.again()
          setTimeout(() => (tab.passUnload = false), LEAVE_ASK_MS) // never left set for a later navigation
        })
        return
      }
      // Closing the tab: asked on Panes' own card, not a system dialog. The page stays for now (not prevented) and the
      // tab closes only on Leave. A navigation away keeps the system's question: it is answered there and then.
      if (this.unloadAsked.has(wc) && this.confirm) {
        this.unloadStayed.add(wc) // the close's timer leaves it be while it is asked
        pageStays(wc)
        void this.confirm(
          {
            title: 'Leave site?',
            detail: 'Changes you made may not be saved.',
            choices: [{ label: 'Stay' }, { label: 'Leave', tone: 'danger' }]
          },
          null
        ).then((i) => {
          if (i === 1 && this.tabs.get(id) === tab) this.close(id)
        })
        return
      }
      const choice = dialog.showMessageBoxSync(this.win, {
        type: 'question',
        buttons: ['Leave', 'Stay'],
        defaultId: 0,
        cancelId: 1,
        noLink: true,
        title: 'Leave site?',
        message: 'Leave site?',
        detail: 'Changes you made may not be saved.'
      })
      if (choice === 0) e.preventDefault()
      else if (this.unloadAsked.has(wc)) {
        this.unloadStayed.add(wc)
        pageStays(wc)
      }
    })
    // A page whose renderer died (crashed, out of memory) shows a "this page crashed" page with Reload, as Chrome's
    // sad tab does, instead of its last frame frozen on screen.
    wc.on('render-process-gone', (_e, d) => {
      if (d.reason === 'clean-exit' || this.tabs.get(id) !== tab) return
      // Out of sight (the system took its memory while the computer sat idle, most often): put to sleep instead, so it
      // loads again when it is next shown, as Chrome does, rather than greeting the person with a crash page on their
      // return. Once the page is out of this event's way: unloading takes its view down.
      if (!tab.failed && !this.onScreenIds().includes(id) && /^(https?|file):/i.test(wc.getURL())) {
        setImmediate(() => {
          if (this.tabs.get(id) !== tab || tab.unloaded) return
          this.unload(id)
          refresh()
        })
        return
      }
      // On screen: loaded again once, by itself. Tabs of one site share a process (process-per-site, which keeps
      // memory down), so one page crashing takes every tab of its site with it, and the one in view was most often
      // not the page that crashed. Crashed again within a minute: it is this page, and the crash page says so.
      const now = Date.now()
      if (
        !tab.failed &&
        now - (tab.crashReloadAt ?? 0) > CRASH_RELOAD_MS &&
        /^(https?|file):/i.test(wc.getURL())
      ) {
        tab.crashReloadAt = now
        setImmediate(() => {
          if (this.tabs.get(id) === tab && !wc.isDestroyed()) wc.reload()
        })
        return
      }
      const url = tab.failed?.url ?? wc.getURL()
      tab.failed = { url, code: 0, desc: 'PAGE_CRASHED' }
      const theme = this.pageColours(tab) ?? undefined
      const back = wc.navigationHistory.canGoBack()
      void wc.loadURL(errorPageUrl(url, 0, 'PAGE_CRASHED', back, theme)).catch(() => {})
      refresh()
    })
    wc.on('did-navigate', (_e, url) => {
      // a new view commits about:blank first: that is not the page that was asked for
      if (url !== 'about:blank') {
        tab.navUrl = null
        tab.shownPage = true
      }
      // The icon stays as it was: Chromium tells of a page's icons only when they differ from the last page's, so a
      // reload or another page of the same site (one repository to the next) brings no word, and clearing the icon as
      // a navigation started left those tabs with none. A page with other icons (another site) tells of them.
      tab.newPage = true
      // Panes' own pages (settings, history, downloads...) count as screens; never a web address
      const page = /^panes:\/\/([a-z-]{1,30})/i.exec(url)?.[1]
      if (page) this.onScreen?.('page:' + page.toLowerCase())
    })

    if (process.env['PANES_DEBUG']) {
      wc.on('console-message', (e) =>
        console.log('[tab console]', e.message, e.sourceId + ':' + e.lineNumber)
      )
      wc.on('did-fail-load', (_e, code, desc, url) =>
        console.log('[tab fail-load]', code, desc, url)
      )
      wc.on('render-process-gone', (_e, d) => console.log('[tab gone]', d.reason))
      wc.on('preload-error', (_e, path, err) => console.log('[tab preload-error]', path, err))
    }
    this.pdf.attach(wc)
    const tabSession = this.sessionFor(tab)
    // WebRTC's address handling for private and Tor pages is set wherever their pages are made, pop-ups included
    // (main/privateSessions.ts), not here per tab.
    wc.on('did-create-window', (child, details) => {
      // A pop-up (Google sign-in, for one) is on its way to an address already: give it the identity that address wants
      // without loading anything, and keep it matched as it moves on. A Tor tab's pop-up says the Tor identity.
      const ids = this.identities(tab)
      void applyIdentity(child.webContents, ids, details.url, false)
      child.webContents.on('did-start-navigation', (d) => {
        if (d.isMainFrame && !d.isSameDocument) followIdentity(child.webContents, ids, d.url)
      })
      child.webContents.on('did-navigate', (_e, url) => {
        if (url !== 'about:blank') this.popupsShown.add(child.webContents)
      })
    })
    wc.on('did-start-loading', refresh)
    wc.on('dom-ready', () => {
      // A page's own `app-region: drag` (web apps mark title bars with it) would move the whole window: Panes is
      // frameless, and Electron honours it in any page it shows. A user style, so it outranks the page's !important.
      if (!wc.isDestroyed())
        void wc.insertCSS(NO_WINDOW_DRAG, { cssOrigin: 'user' }).catch(() => undefined)
      this.applyDarkening() // covers tabs created or restored after the theme last changed
      this.applyZoom()
      tab.boostKey = null // a new document starts without the old sheet
      void this.applyBoost(tab)
    })
    wc.on('audio-state-changed', () => {
      tab.dirty = true
      tab.lastSoundAt = Date.now()
      // what plays, and the page's own mute button (the island's speaker follows): asked on every change of sound, as
      // Chromium's media events do not always come for a page out of sight
      this.checkPlaying(tab, wc)
      refresh()
      // the speaker stays while the media plays on through a quiet stretch; when that grace runs out it goes
      setTimeout(refresh, SOUND_HOLD_MS + 250)
    })
    // these come per media element (an ad or a hover preview pausing says nothing of the main video): the page is
    // asked what plays after each, and that is what play/pause buttons show
    wc.on('media-started-playing', () => {
      tab.media = true
      refresh()
      this.checkPlaying(tab, wc)
    })
    // not "stopped" at once: the page's answer decides, so a card's stream does not stop and start again when an
    // ad or a hover preview pauses beside the main video. A page that cannot be asked takes the event's word.
    wc.on('media-paused', () => this.checkPlaying(tab, wc, false))
    wc.on('did-start-navigation', (_e, _url, _inPlace, isMainFrame) => {
      if (isMainFrame) tab.media = tab.quiet = false
    })
    wc.on('did-fail-load', (_e, code, desc, url, isMainFrame) => {
      // -3 is a navigation cut short (a redirect, a download, you clicking elsewhere): not a failure
      if (!isMainFrame || code === -3 || url.startsWith('panes://')) return
      // the https: tried first did not work (no https there, a bad certificate): the page as it was asked, on http:
      const up = tab.upgraded
      if (up && hostOf(url) === hostOf(up.to)) {
        tab.upgraded = undefined
        tab.fellBack = url
        // over Tor, never without asking: the exit relay could read and change a plain http: page
        if (tab.tor) return this.refuseHttp(tab, wc, up.from)
        this.httpOnlyOf(tab).add(hostOf(up.from))
        return void wc.loadURL(up.from).catch(() => {})
      }
      tab.failed = { url, code, desc }
      const back = wc.navigationHistory.canGoBack()
      const theme = this.pageColours(tab) ?? undefined
      // a QUIC error is the network's only when QUIC keeps failing on different sites (see describeError)
      let quicBlocked = false
      if (/QUIC/i.test(desc)) {
        const now = Date.now()
        let host = url
        try {
          host = new URL(url).hostname
        } catch {
          // not an address: counted as it is
        }
        this.quicFailures = noteQuicFailure(this.quicFailures, host, now)
        quicBlocked = quicLooksBlocked(this.quicFailures, now)
      }
      void wc.loadURL(errorPageUrl(url, code, desc, back, theme, quicBlocked)).catch(() => {})
    })
    wc.on('did-navigate', () => {
      tab.leaving = undefined // it went: nothing is left to ask about (see will-prevent-unload)
      tab.upgraded = undefined // the page is here (on https:, or where a redirect took it): nothing to fall back from
      // the failed https: try is no page of the person's: Back skips it, as in Chrome
      const failed = tab.fellBack
      tab.fellBack = undefined
      if (failed) {
        const h = wc.navigationHistory
        const i = h.getActiveIndex() - 1
        if (i >= 0 && h.getEntryAtIndex(i)?.url === failed) h.removeEntryAtIndex(i)
      }
      // Chromium keeps an entry for the address that failed, and the error page came after it: Back from the error
      // page went to that address, which failed again and brought the error page back, so Back did nothing. The
      // failed entry goes; Back leaves the error page for the page before it, as in Chrome.
      if (tab.failed && wc.getURL().startsWith('panes://error')) {
        const h = wc.navigationHistory
        const i = h.getActiveIndex() - 1
        if (i >= 0 && h.getEntryAtIndex(i)?.url === tab.failed.url) h.removeEntryAtIndex(i)
      }
      // The blank page a new view is primed with (identity.ts) is no page of the person's: going back reached it
      // (about:blank, after the first real page). Out of the history once a page has come after it, as in Chrome,
      // where back stops at the first page.
      const h = wc.navigationHistory
      if (h.getActiveIndex() > 0 && h.getEntryAtIndex(0)?.url === 'about:blank')
        h.removeEntryAtIndex(0)
      // A new document: the notifications told of so far were the old one's. Not on starting to navigate: a
      // navigation that turns into a download leaves the old document in place.
      tab.notes = null
      if (!wc.getURL().startsWith('panes://error')) tab.failed = null
      tab.keyLock = false
      if (!tab.private) {
        this.deps.history.add(wc.getURL(), wc.getTitle())
        // the icon kept from the page before is this one's too, unless the page tells of others (newPage)
        if (tab.favicon) this.deps.history.updateMeta(wc.getURL(), { favicon: tab.favicon })
      }
      this.lastFind = ''
      refresh()
    })
    wc.on('did-navigate-in-page', (_e, url, isMainFrame) => {
      if (isMainFrame) tab.dirty = true // an app that changes page without loading one (Gmail, YouTube)
      if (isMainFrame && !tab.private) this.deps.history.add(url, wc.getTitle())
      refresh()
    })
    wc.on('page-title-updated', (_e, title) => {
      tab.dirty = true
      if (!tab.private) this.deps.history.updateMeta(wc.getURL(), { title })
      tab.attention = noteTitle(tab.attention, title, this.looking(id))
      refresh()
    })
    wc.on('found-in-page', (_e, r) => {
      // the page find runs in: the active tab, or the canvas preview's
      if (this.pageTab() === tab) {
        const result = { active: r.activeMatchOrdinal, matches: r.matches }
        this.send('ui:find-result', result)
        this.onFindResult?.(result)
      }
    })
    wc.on('cursor-changed', (_e, type) => this.cursorOf.set(wc, type))
    wc.on('context-menu', (_e, params) =>
      [...this.liveRightAt].some(([, at]) => Date.now() - at < 600)
        ? undefined // the driver's right click: no native menu on the host's screen, where they cannot see it
        : showContextMenu(this.win, wc, params, {
            qr: () => void this.showQr(id),
            // "Open link in new tab" does what the setting says; the menu's other item opens it the other way
            // as a link clicked in the page does (openLink): of the page's kind, linked to it (its card is placed by it,
            // with an arrow, on the board), in its group. Made straight here, it opened unlinked, far from its page.
            openTab: (u, other = false) =>
              this.openLink(u, id, this.deps.settings.get().linksInBackground !== other),
            linksInBackground: this.deps.settings.get().linksInBackground,
            // a Tor page offers a new Tor tab, never a private one: that would take the link out of Tor
            otherKind: (() => {
              const item = otherKindLinkItem(kindOf(tab))
              return {
                label: item.label,
                open: (u: string) =>
                  item.kind === 'tor' ? this.newTorTab(u) : void this.newPrivateTab(u)
              }
            })(),
            onBoard: this.canvasMode,
            openSplit: (u) => {
              // on the board: beside the page in the preview (it then shows the two side by side), not the tab view's.
              // The new pane is of the page's own kind: a link from a Tor page never opens outside Tor.
              const base = this.canvasMode ? id : this.activeId
              const nid = this.createLike(id, u)
              if (base !== null) {
                this.activate(base)
                this.splitWith(nid)
              }
            },
            pip: () => this.togglePip(),
            print: () => this.printPage(),
            // chat never reads a private or Tor tab, so there is nothing to ask about there
            // AI turned off: no "Ask AI" in the page's menu (it would open a conversation that cannot answer)
            askAi:
              tab.private || tab.tor || !this.deps.settings.get().ai.enabled
                ? null
                : (text) => this.askAi(text),
            explain:
              tab.private ||
              tab.tor ||
              !this.deps.settings.get().ai.enabled ||
              !this.deps.settings.get().ai.selectionAsk
                ? null
                : () => this.onAskSelection?.(),
            circle: () => this.onCircle?.(),
            searchUrl: (t) => this.deps.settings.searchUrl() + encodeURIComponent(t),
            viewSource: () => this.viewSource(wc.getURL(), id)
          })
    )
    wc.on('enter-html-full-screen', () => this.setFullscreen(id))
    wc.on('leave-html-full-screen', () => this.setFullscreen(null))
    wc.on('did-stop-loading', () => {
      tab.dirty = true
      this.refresh()
      this.scheduleSnapshot(id)
      this.edgesSoon(300) // the loaded page's colour at its left edge, for the sidebar's tab
      // the canvas board has every view hidden: a page that loads there is pictured off-screen for its card
      if (this.canvasMode) {
        if (tab.thumbTimer) clearTimeout(tab.thumbTimer)
        tab.thumbTimer = setTimeout(() => void this.captureForCanvas(id), 500)
      }
    })
    wc.on('did-finish-load', () => {
      // Pinch to zoom magnifies the page where the fingers are, as on a Mac: the page keeps its layout and the view
      // zooms over it (Electron leaves it off). Ctrl+wheel and Ctrl+= stay the page zoom that re-lays the page out.
      void wc.setVisualZoomLevelLimits(1, PINCH_MAX).catch(() => undefined)
      if (tab.failed) return
      this.onPageLoaded?.({
        id,
        url: wc.getURL(),
        title: wc.getTitle(),
        private: tab.private,
        tor: tab.tor,
        wc
      })
    })
    wc.on('did-start-navigation', (details) => {
      if (!details.isMainFrame || details.isSameDocument) return
      if (this.tryHttps(tab, wc, details.url)) return
      followIdentity(wc, this.identities(tab), details.url)
      // the tab's own mute goes with it; a muted site is silent in any tab, and leaving one is heard again
      if (siteKey(details.url) !== siteKey(wc.getURL())) tab.mute = muteAfterSiteChange(tab.mute)
      this.applyMute(tab, details.url)
      // panes:// pages are separate documents, so the view shows its own background between
      // navigations. Match the page's stage colour so moving between them does not flash white.
      const c = this.pageColours(tab)
      tab.view.setBackgroundColor(
        details.url.startsWith('panes://') && c
          ? stageBackground(c.color, c.tint, c.dark)
          : '#ffffff'
      )
    })
    // Capture is reported per frame (a call widget can be an iframe; see captureReport). A page's capture ends with
    // its document, so it is cleared when a new one commits (not when a navigation merely starts: a download or a
    // 204 never replaces the page, which goes on capturing), and a frame's when that frame is replaced or removed.
    wc.on('did-frame-navigate', (_e, _url, _code, _status, isMainFrame, processId, routingId) => {
      const was = tab.capture
      if (isMainFrame) {
        tab.captureFrames.clear()
        tab.captureHold = NO_HOLD // a new page has captured nothing: no hold carries over to it
      } else {
        const node = webFrameMain.fromId(processId, routingId)?.frameTreeNodeId
        if (node === undefined || !tab.captureFrames.delete(node)) return
      }
      this.showCapture(tab, was)
    })
    wc.on('page-favicon-updated', (_e, favicons) => {
      // A page swapping one icon for another (not its first icon after loading) is drawing a badge into it.
      const next = favicons[0] ?? null
      if (tab.favicon && next && next !== tab.favicon && !tab.newPage && !wc.isLoading()) {
        tab.attention = noteFavicon(tab.attention, this.looking(id))
      }
      tab.favicon = next
      tab.newPage = false
      if (!tab.private && !tab.tor) {
        this.deps.history.updateMeta(wc.getURL(), { favicon: tab.favicon })
        this.deps.favicons?.allow(next)
      } else void this.privateIcon(tab, next)
      this.refresh()
    })
    wc.on('before-input-event', (e, input) => {
      if (input.type === 'keyDown') tab.dirty = true
      this.handleKey(e, input, tab)
    })
    wc.on('focus', () => this.focusPane(id))
    // Ctrl+wheel over a page drives the tab stack (page zoom is not wired up, so nothing fights it).
    wc.on('input-event', (_e, ev) => {
      if (ev.type === 'mouseDown' || ev.type === 'mouseWheel') tab.dirty = true
      if (ev.type === 'mouseDown') this.focusPane(id)
      if (ev.type !== 'mouseWheel') return
      // The built-in PDF viewer (and anything else in an extension frame) uses Ctrl+wheel to zoom: there the
      // stack opens on Shift+wheel instead (and Ctrl+Tab still works).
      const inExtension = wc.mainFrame.framesInSubtree.some((f) =>
        f.url.startsWith('chrome-extension://')
      )
      const wanted = inExtension ? ['shift'] : ['control', 'ctrl']
      if (!ev.modifiers?.some((m) => wanted.includes(m))) return
      if (!inExtension && !this.ctrlHeld()) return // a pinch, not Ctrl and scroll
      this.shiftStack = inExtension
      const { wheelTicksY = 0, deltaY = 0 } = ev as MouseWheelInputEvent
      // Chromium's wheel delta is positive for scroll-up; the renderer expects DOM units (down is positive).
      this.send('ui:stack-wheel', wheelTicksY !== 0 ? -wheelTicksY * 100 : -deltaY)
    })
    // a link DevTools opens (a source file, a request's address, "Open in new tab"): a tab of Panes', in the page's
    // space, instead of nothing at all
    // DevTools docked or put away change what the tab looks like: its picture is taken again (withDockedDevTools)
    wc.on('devtools-opened', () => (tab.dirty = true))
    wc.on('devtools-closed', () => (tab.dirty = true))
    wc.on('devtools-open-url', (_e, url) => {
      if (/^https?:\/\//i.test(url))
        this.create(url, true, tab.spaceId, undefined, tab.private, tab.tor)
    })
    wc.setWindowOpenHandler(({ url, features, disposition }) => {
      // Sign-in flows (Google, Figma, ...) open a popup and message the page that opened it, so a
      // real popup window must stay linked to its opener. Ordinary links still become tabs. An empty page
      // (about:blank) is one a script means to write into or navigate itself, so it too must keep its opener:
      // as a separate tab it would be cut off from the page that wanted it (and was once searched for).
      if (
        disposition === 'new-window' ||
        url === 'about:blank' ||
        url === '' ||
        /\b(width|height|popup)\b/i.test(features)
      ) {
        return {
          action: 'allow',
          overrideBrowserWindowOptions: this.popupOptions(features, tabSession)
        }
      }
      // Ctrl+click and a middle click ask for a tab behind this one; the setting sends every new tab behind
      const behind = linkOpensBehind(disposition, this.deps.settings.get().linksInBackground)
      // A tab like any other, but the page that opened it keeps hold of it, as in Chrome: window.open(url) hands
      // back the new window (sites took the null they got as "pop-up blocked"), and the two can talk.
      const adopted = this.adoptable(id, url)
      if (adopted) {
        return {
          action: 'allow',
          outlivesOpener: true,
          createWindow: (options) => this.adoptOpened(options, url, id, behind).webContents
        }
      }
      this.openLink(url, id, behind)
      return { action: 'deny' }
    })
    wc.on('will-navigate', (e, url) => {
      if (this.inviteHandler?.(url)) return e.preventDefault()
      // Panes' own pages (a link on one, a page sending itself there) never open in a private or Tor tab
      if (opensInNormalTab(url, kindOf(tab))) {
        e.preventDefault()
        return void this.create(url)
      }
      if (this.externalScheme(url)) {
        e.preventDefault()
        this.openLink(url, id)
      }
    })
  }

  /**
   * HTTPS-first: an http: page on a public host is asked over https: instead (Chrome's HTTPS upgrades). True when the
   * navigation was replaced. The https: page sending you back to http: (a site that has no https) is let through,
   * and so is every host whose https: failed before; did-fail-load goes back to http: when the https: one fails.
   */
  protected tryHttps(tab: Tab, wc: WebContents, url: string): boolean {
    const up = tab.upgraded
    if (up && url.startsWith('https:') && hostOf(url) === hostOf(up.to)) return false // the attempt itself
    tab.upgraded = undefined
    // always in a Tor tab: a plain http: page there can be read and changed by the exit relay
    if (!tab.tor && !this.deps.settings.get().httpsFirst) return false
    const host = hostOf(url)
    // straight back to http: from the https: just tried (within a few seconds): this site has no https
    if (up && host === hostOf(up.from) && url.startsWith('http:') && Date.now() - up.at < 10_000) {
      // a Tor tab asks first (refuseHttp), unless the person already chose to go on over http: here
      if (tab.tor && !this.httpOnlyOf(tab).has(host)) {
        setImmediate(() => this.refuseHttp(tab, wc, url))
        return true
      }
      this.httpOnlyOf(tab).add(host)
      return false
    }
    if (this.httpOnlyOf(tab).has(host)) return false
    const to = httpsUpgrade(url)
    if (!to) return false
    tab.upgraded = { from: url, to, at: Date.now() }
    // a tick later: a navigation started inside another's start fails at once (ERR_FAILED); this one replaces it
    setImmediate(() => {
      if (!wc.isDestroyed() && tab.upgraded?.to === to) void wc.loadURL(to).catch(() => {})
    })
    return true
  }

  /**
   * Hosts found to have no https: (HTTPS-first), one list per kind: what a private or Tor tab found out stays its own,
   * and goes with the kind's last tab. The normal profile's is `httpOnly`.
   */
  protected privateHttpOnly = new PerKind(() => new Set<string>())

  protected httpOnlyOf(tab: { private: boolean; tor: boolean }): Set<string> {
    const kind = kindOf(tab)
    return kind === 'normal' ? this.httpOnly : this.privateHttpOnly.of(kind)
  }

  /**
   * A Tor tab's page has no https: Panes' error page says so instead of loading it over http: without a word, and
   * offers to go on over http: (int:http-proceed, allowHttp), for this host, for as long as Tor tabs are open.
   */
  protected refuseHttp(tab: Tab, wc: WebContents, url: string): void {
    if (wc.isDestroyed()) return
    tab.failed = { url, code: 0, desc: HTTPS_UNAVAILABLE }
    const back = wc.navigationHistory.canGoBack()
    void wc
      .loadURL(errorPageUrl(url, 0, HTTPS_UNAVAILABLE, back, this.pageColours(tab) ?? undefined))
      .catch(() => {})
    this.refresh()
  }

  /** "Continue over http" on that error page: its tab's kind lets this host load on http: from now on. */
  allowHttp(wc: WebContents, url: string): boolean {
    const host = url.startsWith('http:') ? hostOf(url) : ''
    if (!host) return false
    for (const t of this.tabs.values()) {
      if (liveContents(t) !== wc) continue
      this.httpOnlyOf(t).add(host)
      return true
    }
    return false
  }

  /**
   * The colours a tab's own Panes pages wear (its error page, the background between panes:// pages): a private or
   * Tor tab's kind colours, always dark, never its space's. Null for a tab whose space is gone.
   */
  protected pageColours(tab: Tab): { color: string; tint: number; dark: boolean } | null {
    if (tab.private) {
      const k = KIND_THEME[kindOf(tab) as PrivateKind]
      return { color: k.color, tint: k.tint, dark: true }
    }
    const space = this.deps.spaces.get(tab.spaceId)
    if (!space) return null
    // the system's own (not the window's dark for a private or Tor tab in front)
    const dark = pageScheme(space.mode, this.deps.spaces.systemDark(), false) === 'dark'
    return { color: space.color, tint: space.tint, dark }
  }

  /** Icons private and Tor tabs were given, by address, while the kind lasts (dropped with its last tab). */
  protected privateIcons = new PerKind(() => new Map<string, string | null>())

  /** The kind's last tab is gone: what these tabs learnt about sites (no https:, their icons) goes with it. */
  protected override kindDone(kind: PrivateKind): void {
    this.privateHttpOnly.reset(kind)
    this.privateIcons.reset(kind)
    super.kindDone(kind)
  }

  /**
   * A private or Tor tab's icon, fetched by main through the tab's own session (Tor's proxy for a Tor tab), kept in
   * memory as a data: address. The window never loads the address itself: it would on the normal session, from this
   * computer's own address, into its disk cache.
   */
  protected async privateIcon(tab: Tab, url: string | null): Promise<void> {
    tab.iconData = null
    if (!url || !tab.private) return
    const cache = this.privateIcons.of(kindOf(tab) as PrivateKind)
    let data = cache.get(url)
    if (data === undefined) {
      data = await fetchIconData(this.sessionFor(tab), url)
      cache.set(url, data)
    }
    if (tab.favicon !== url || tab.iconData === data) return
    tab.iconData = data
    this.refresh()
  }

  /**
   * Whether a page opened from this tab can be adopted as a tab, still linked to its opener: not an address handed to
   * another app, not from a private or Tor tab (those open through their own paths), not with pages drawn off screen.
   */
  protected adoptable(from: number, url: string): boolean {
    const opener = this.tabs.get(from)
    if (!opener || opener.private || opener.tor || this.externalScheme(url)) return false
    return !this.deps.settings.get().offscreenPages
  }

  /** A page a script opened, as a tab (see adoptable): on the board, behind it with an arrow from its opener. */
  protected adoptOpened(
    options: Electron.BrowserWindowConstructorOptions,
    url: string,
    from: number,
    behind = false
  ): TabView {
    const view = this.placeView(
      new WebContentsView({
        webPreferences: options.webPreferences,
        // Electron's own contents for the new page, made with the opener link: adopted, not replaced
        webContents: (options as { webContents?: WebContents }).webContents
      })
    )
    const onBoard = this.canvasMode
    const id = this.create(
      '',
      !onBoard && !behind,
      this.activeSpaceId,
      undefined,
      false,
      false,
      { view, url },
      from
    )
    if (onBoard) this.send('canvas:link-opened', from, id, behind)
    const group = this.tabs.get(from)?.groupId ?? null
    if (group !== null) this.addToGroup(id, group)
    else this.nearOpener(id, from)
    return view
  }

  protected externalScheme(url: string): boolean {
    try {
      return OPEN_EXTERNALLY.has(new URL(url).protocol)
    } catch {
      return false
    }
  }

  /** mailto:/tel: go to the OS; everything else becomes a tab. */
  /** `behind`: the new tab opens without being switched to (Ctrl+click, the setting, the menu's background item). */
  protected openLink(url: string, from?: number, behind = false): void {
    if (this.inviteHandler?.(url)) return
    if (this.externalScheme(url)) {
      if (url.toLowerCase().startsWith('mailto:')) return this.openMailto(url)
      return void shell.openExternal(url)
    }
    const opener = from === undefined ? undefined : this.tabs.get(from)
    // on the canvas board the page opens behind it, as a card the board draws an arrow to, shown in the preview
    const onBoard = this.canvasMode && from !== undefined && !opener?.private && !opener?.tor
    const id = opener?.tor
      ? this.create(url, !behind, this.activeSpaceId, undefined, true, true)
      : opener?.private
        ? this.create(url, !behind, this.activeSpaceId, undefined, true)
        : onBoard
          ? this.create(url, false)
          : this.create(url, !behind)
    if (from !== undefined) this.setOpener(id, from)
    if (onBoard) this.send('canvas:link-opened', from, id, behind)
    // A link opened from a tab in a group joins that group, at its bottom; otherwise it goes beside its tab.
    const group = from === undefined ? null : (this.tabs.get(from)?.groupId ?? null)
    if (group !== null) this.addToGroup(id, group)
    else if (from !== undefined) this.nearOpener(id, from)
  }

  /** In the tab list, after the tab it came from and the ones already opened from it (shared/tabOrder.ts). */
  protected nearOpener(id: number, from: number): void {
    const own = this.own()
    if (!own.includes(from)) return
    if (this.tabs.get(from)?.pinned) {
      // not among the pinned tabs: just after them, as Chrome does
      const rest = own.filter((t) => t !== id)
      const pinned = rest.filter((t) => this.tabs.get(t)?.pinned).length
      rest.splice(pinned, 0, id)
      this.reorder(rest)
    } else this.reorder(placeAfterOpener(own, id, from, (t) => this.tabs.get(t)?.opener))
    this.refresh()
    this.persistSession()
  }

  /**
   * Whether a tab's page can report the shortcuts it left alone (the frame preload runs in it). Not in Panes' own
   * pages or the PDF viewer, nor a page that is not running: there Panes acts on them at once, as before.
   */
  private pageGoesFirst(tab: Tab): boolean {
    const wc = liveContents(tab)
    if (!wc || tab.unloaded || wc.isCrashed()) return false
    const frame = wc.mainFrame
    return (
      /^(https?|file):/i.test(frame.url) &&
      !frame.framesInSubtree.some((f) => f.url.startsWith('chrome-extension://'))
    )
  }

  /** A pop-up the blocker stopped, opened from its card (main/popups.ts): a tab from the page's tab, of its kind. */
  openBlockedPopup(wc: WebContents, url: string): void {
    const tab = [...this.tabs.entries()].find(([, t]) => liveContents(t) === wc)
    if (tab) this.openLink(url, tab[0])
  }

  /** A Panes shortcut a page saw and left alone (preload/pageKeys): Panes acts on it now. */
  pageKey(wc: WebContents, keys: KeyLike): void {
    const tab = [...this.tabs.entries()].find(([, t]) => liveContents(t) === wc)
    if (!tab || typeof keys?.key !== 'string') return
    const combo = shortcutOf(keys)
    if (combo === 'escape') return this.onPreviewEsc(tab[0])
    if (!PAGE_FIRST.has(combo)) return
    const input = {
      type: 'keyDown',
      key: keys.key,
      code: '',
      isAutoRepeat: false,
      isComposing: false,
      control: !!keys.ctrlKey,
      meta: !!keys.metaKey,
      shift: !!keys.shiftKey,
      alt: !!keys.altKey,
      location: 0,
      modifiers: []
    } as Input
    this.handleKey(new Event('page-key'), input)
  }

  /**
   * Browser shortcuts. Registered on every tab and the UI window so they work wherever focus is.
   * `page`: the tab whose page has the keyboard (its shortcuts are page-first, see shared/pageKeys).
   */
  handleKey(event: Event, input: Input, page?: Tab): void {
    // the real Ctrl key, as the keyboard says it (see ctrlHeld)
    if (input.type === 'keyDown' && (input.control || input.meta)) this.ctrlAt = Date.now()
    else if (input.type === 'keyUp' && (input.key === 'Control' || input.key === 'Meta'))
      this.ctrlAt = 0
    if (this.trackEscHold(input)) return // the page still sees the key; only the exit is timed
    if (input.type === 'keyUp' && (input.key === 'Control' || input.key === 'Meta')) {
      this.send('ui:stack-release')
      return
    }
    // a stack opened with Shift+wheel (over a PDF) is let go of with Shift
    if (input.type === 'keyUp' && input.key === 'Shift' && this.shiftStack) {
      this.shiftStack = false
      this.send('ui:stack-release')
      return
    }
    if (input.type !== 'keyDown') return
    // Typed just after Ctrl+T: the keys are the coming field's, wherever they land. In a page that still has the
    // keyboard (a busy machine, a heavy page) they would be its shortcuts (YouTube's k, f, m); in the window's own page
    // a busy window handles a key straight from the keyboard ahead of the messages queued for it, so it came before
    // the "start keeping keys" message and the keys sent before it (a board shortcut, the search out of order). Kept
    // from where they land and sent, numbered and in order, until the window says it has them (shared/typeAhead).
    const keys: KeyLike = {
      key: input.key,
      ctrlKey: !!input.control,
      metaKey: !!input.meta,
      shiftKey: !!input.shift,
      altKey: !!input.alt
    }
    const kept = keepKey(this.typeAhead, Date.now(), keys)
    this.typeAhead = kept.keep
    if (kept.seq !== null) {
      event.preventDefault()
      this.send('ui:type-ahead-key', input.key, kept.seq)
      return
    }
    const mod = input.control || input.meta
    const k = input.key.toLowerCase()
    // the tour asks for a shortcut and must see it, without the feature running under it (Ctrl+Shift+K would swap
    // the window for the board and end the tour): every modified key goes to the tour alone while it is up
    // (Alt+F4 still closes the window)
    if (this.tourOpen && (mod || input.alt || /^f\d+$/.test(k)) && !(input.alt && k === 'f4')) {
      this.send('ui:tour-key', keys)
      event.preventDefault()
      return
    }
    // the page has it first; what it leaves alone comes back through pageKey
    if (page && this.pageGoesFirst(page) && PAGE_FIRST.has(shortcutOf(keys))) return
    let handled = true

    if (mod && !input.alt && !input.shift) {
      if (k === 't') this.newTabOrCard()
      else if (k === 'w' && this.canvasMode) {
        // on the board: the page in the preview closes; the preview goes back to the page it was opened from (the
        // arrow into its card), or closes with it. With none open the board takes the
        // key (it closes the selected card's tab). Never the tab view's tab, which is not on screen.
        const id = this.previewOpen ? (this.pageTab() ? this.pageTabId() : null) : null
        if (id !== null) {
          // the preview's own page: the preview closes with it; a split's other pane: only that pane goes
          if (!this.companions.has(id)) this.send('canvas:preview-key', 'back')
          this.close(id, true)
        } else handled = false
      } else if (k === 'w' && this.activeId !== null) this.close(this.activeId, true)
      else if (k === 'f4' && this.activeId !== null) this.close(this.activeId, true)
      else if (k === 'l') this.command('focus-address')
      else if (k === 'r') this.reload()
      else if (k === 'f5') this.reload(true)
      else if (k === 'u') this.viewSource()
      else if (k === 'b') this.command('toggle-sidebar')
      else if (k === '\\') this.toggleSplit()
      else if (k === 'f') this.command('find')
      else if (k === 'g')
        this.findAgain(true) // as F3 (Chrome's Ctrl+G)
      // on the board Ctrl+D duplicates the selected cards (the board's own key handler)
      else if (k === 'd' && !this.canvasMode) this.toggleBookmark()
      else if (k === 'h') this.openInternal('history')
      else if (k === 'j') this.openInternal('downloads')
      else if (k === ',') this.openInternal('settings')
      else if (k === 'p') this.onPrint?.(false)
      else if (k === 's')
        void this.savePage() // the page has it first: an editor's own Ctrl+S saves its document
      else if (k === 'm') this.runAction('mute')
      else if (k === '=' || k === '+') this.zoom(ZOOM_STEP)
      else if (k === '-') this.zoom(-ZOOM_STEP)
      else if (k === '0') this.zoom(null)
      else if (k === 'tab')
        this.send('ui:stack-wheel', STACK_STEP) // hold Ctrl and tap Tab: fly through the stack, release to land
      else if (k === 'pagedown') this.step(1)
      else if (k === 'pageup') this.step(-1)
      else if (/^[1-9]$/.test(k)) this.activateIndex(Number(k) - 1)
      else handled = false
    } else if (mod && input.alt && !input.shift) {
      const target = /^[1-9]$/.test(k) ? this.deps.spaces.list()[Number(k) - 1] : undefined
      if (target) this.switchSpace(target.id)
      else handled = false
    } else if (mod && input.shift && !input.alt) {
      if (k === ' ') this.command('open-stack')
      else if (k === 'f12' && this.deps.settings.get().debugPanes)
        this.win.webContents.openDevTools({ mode: 'detach' }) // Panes' own interface (Settings, debugging)
      else if (k === 'r') this.reload(true)
      // the search, set to private: no blank tab first
      else if (k === 'n') this.newTabOrCard('private')
      else if (k === 'delete') this.openInternal('settings', 'clear-data')
      else if (k === 'b') this.openInternal('bookmarks')
      else if (k === 'g')
        this.findAgain(false) // as Shift+F3
      else if (k === 'j') this.devToolsAt(this.current(), 'console')
      else if (k === 'c') this.devToolsAt(this.current(), 'inspect')
      else if (k === 'pagedown') this.moveActive(1)
      else if (k === 'pageup') this.moveActive(-1)
      else if (k === 'tab') this.send('ui:stack-wheel', -STACK_STEP)
      else if (k === 'p') this.onPrint?.(true)
      else if (k === 'e') this.runAction('reader')
      else if (k === 'y') this.runAction('ask-selection')
      else if (k === 's') this.runAction('circle')
      else if (k === 'k') this.command('toggle-canvas')
      else if (k === 'l') this.command('toggle-chat')
      else if (k === 't') this.reopenClosed()
      else if (k === 'o') this.openInternal('bookmarks')
      else if (k === 'd') this.dumpTabs()
      else if (k === 'i') this.toggleDevTools(this.current())
      else if (k === '+') this.zoom(ZOOM_STEP)
      else handled = false
    } else if (input.alt && input.shift && !mod) {
      const dirs: Record<string, Edge> = {
        arrowleft: 'left',
        arrowright: 'right',
        arrowup: 'top',
        arrowdown: 'bottom'
      }
      if (dirs[k]) this.movePane(dirs[k])
      else handled = false
    } else if (input.alt && !mod && !input.shift) {
      if (k === 'arrowleft') this.back()
      else if (k === 'arrowright') this.forward()
      else if (k === 'p') this.togglePip()
      else if (k === 'd') this.command('focus-address')
      else handled = false
    } else if (k === 'f5' && !mod) {
      this.reload()
    } else if (k === 'f6' && !mod) {
      this.command('focus-address')
    } else if (k === 'f3' && !mod) {
      this.findAgain(!input.shift)
    } else if (k === 'f11' && !mod) {
      this.win.setFullScreen(!this.win.isFullScreen())
    } else if (k === 'f12' && !mod) {
      this.toggleDevTools(this.current())
    } else if (k === 'escape' && this.fullscreenId !== null) {
      this.setFullscreen(null)
    } else {
      handled = false
    }
    if (handled) event.preventDefault()
  }

  // ---- thumbnails ----

  protected scheduleSnapshot(id: number): void {
    const tab = this.tabs.get(id)
    if (!tab) return
    if (tab.thumbTimer) clearTimeout(tab.thumbTimer)
    tab.thumbTimer = setTimeout(() => void this.snapshot(id), 800)
  }

  /** Whether a tab's picture has the shape of the page as it is now (it is shown in its place). */
  protected thumbFits(id: number, t: Tab): boolean {
    const r = this.shownRect(id)
    if (!r || t.thumbSize.w === 0) return false
    return Math.abs(r.width - t.thumbSize.w) <= 3 && Math.abs(r.height - t.thumbSize.h) <= 3
  }

  /** `leaving`: it is going off screen this moment (a just-hidden page can still be captured). */
  protected async snapshot(id: number, sharp = false, leaving = false): Promise<void> {
    const tab = this.tabs.get(id)
    if (!tab || this.overlay || (!leaving && !this.visibleIds().includes(id)) || this.isBlank(tab))
      return
    const startedAt = Date.now()
    try {
      tab.dirty = false // before the capture: a change that lands while it runs marks it again
      // the shape it is taken at, read now: not the one it has once encoded, nor none once an overlay parked it (a
      // divider drag's picture lands after the pages stepped aside, see setOverlay)
      const at = this.shownRect(id)
      const img = await withDockedDevTools(tab.view, await tab.view.webContents.capturePage())
      if (img.isEmpty()) tab.dirty = true // nothing taken: the page still differs from its picture
      // a newer picture landed while this one was taken (the preview's, a load's): it is kept
      if (img.isEmpty() || !this.tabs.has(id) || tab.thumbAt > startedAt) return
      // encoded off main (main/jpegEncoder.ts); a newer picture may land meanwhile, and is kept
      const jpeg = await encodeJpeg(
        img,
        sharp
          ? { quality: 82 }
          : { quality: 72, width: tabPicWidth(this.deps.settings.get().sharpCardPictures ?? true) }
      )
      if (!this.tabs.has(id) || tab.thumbAt > startedAt) return
      tab.thumbSharp = sharp
      tab.thumbSize = at ? { w: at.width, h: at.height } : { w: 0, h: 0 }
      tab.thumbAt = Date.now()
      this.setThumb(id, tab, jpeg)
    } catch {
      tab.dirty = true // tab closed or view torn down mid-capture
    }
  }
}

/**
 * The view's picture as it is on screen: with DevTools docked in it, the page's own capture leaves them out (and,
 * drawn over the whole view, stretched the page across where they were), so their picture is joined beside it.
 */
export async function withDockedDevTools(view: TabView, page: NativeImage): Promise<NativeImage> {
  const wc = view.webContents
  const tools = wc.isDevToolsOpened() ? wc.devToolsWebContents : null
  if (!tools || tools.isDestroyed() || page.isEmpty() || isOffscreen(view)) return page
  const b = view.getBounds()
  const shot = await tools.capturePage().catch(() => null)
  if (!shot || shot.isEmpty() || b.height === 0) return page
  const sf = page.getScaleFactors()[0] ?? 1
  const ps = page.getSize(sf)
  const ts = shot.getSize(sf)
  // docked, DevTools take the whole view (the view's shape) and the page less of it; undocked (a window of its
  // own), they do not, and the page's picture is the view's
  const docked =
    Math.abs(ts.width / ts.height - b.width / b.height) < 0.02 &&
    (ps.width < ts.width - 2 || ps.height < ts.height - 2)
  if (!docked) return page
  const bits = (img: NativeImage, size: { width: number; height: number }): Bitmap => ({
    ...size,
    data: new Uint8Array(img.toBitmap({ scaleFactor: sf }))
  })
  const joined = joinDocked(bits(page, ps), bits(shot, ts))
  return nativeImage.createFromBitmap(Buffer.from(joined.data.buffer), {
    width: joined.width,
    height: joined.height,
    scaleFactor: sf
  })
}
