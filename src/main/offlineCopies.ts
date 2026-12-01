import { app, net, type BaseWindow, type Session, type WebContents, type WebContentsView } from 'electron'
import { copyKeys, offlineBanner, offlineFailure, ONLINE_CHECK_MS } from '@shared/offlineCopies'
import type { SavedPages } from './savedPages'

interface Shown {
  view: WebContentsView
  /** The address that failed, which the tab goes back to once the network is. */
  url: string
  /** Drawn and scrolled where the page was left: only then shown (see TabsLayout's offlineCopyOf). */
  ready: boolean
}

/**
 * A normal tab's page that fails for want of a network shows its saved copy (SavedPages) instead of the error page,
 * with a quiet "Offline, saved at ..." banner. The error page still loads underneath, so Back, the address and the
 * tab's history are exactly as they would be without the copy, and the copy goes as soon as the tab commits any other
 * page. Panes checks every ONLINE_CHECK_MS whether the site can be reached again (net.isOnline, then a name lookup in
 * the tab's own session) and loads the live page by itself when it can. Private and Tor tabs have no saved copies
 * (and their sessions are not watched).
 */
export class OfflineCopies {
  private shown = new Map<WebContents, Shown>()
  private timer: NodeJS.Timeout | null = null

  constructor(
    private deps: {
      win: BaseWindow
      /** The normal tabs' session: only its pages are watched. */
      tabSession: Session
      saved: () => SavedPages
      /** Lay the pages out again: a copy has drawn, or gone. */
      relayout: () => void
    }
  ) {
    app.on('web-contents-created', (_e, wc) => {
      if (wc.session === deps.tabSession) this.watch(wc)
    })
  }

  /** The copy standing in for this page, once it has drawn (TabsLayout places it where the page is). */
  copyOf = (wc: WebContents): WebContentsView | null => {
    const s = this.shown.get(wc)
    return s?.ready ? s.view : null
  }

  /** Back on top of the pages after a page view was put above it (a tab shown again, the preview). */
  raise(): void {
    if (this.deps.win.isDestroyed()) return
    for (const s of this.shown.values()) this.deps.win.contentView.addChildView(s.view)
  }

  private watch(wc: WebContents): void {
    wc.on('did-fail-load', (_e, code, desc, url, isMainFrame) => {
      // -3 is a navigation cut short, not a failure; Panes' own pages have no copies
      if (!isMainFrame || code === -3 || !/^https?:/i.test(url) || !offlineFailure(desc)) return
      const saved = this.deps.saved()
      const key = copyKeys(url).find((k) => saved.has(k))
      if (!key) return this.drop(wc)
      if (this.shown.get(wc)?.url === url) return // failed again while standing in: the copy stays
      this.drop(wc)
      this.show(wc, url, key)
    })
    // another page committed (the live one, or one the person went to): the copy goes once it has drawn
    wc.on('did-navigate', (_e, url) => {
      if (url.startsWith('panes://error') || !this.shown.has(wc)) return
      const s = this.shown.get(wc)
      const gone = (): void => {
        clearTimeout(max)
        if (this.shown.get(wc) === s) this.drop(wc)
      }
      const max = setTimeout(gone, 3000)
      wc.once('dom-ready', gone)
    })
    wc.once('destroyed', () => this.drop(wc))
  }

  private show(wc: WebContents, url: string, key: string): void {
    const saved = this.deps.saved()
    const at = saved.savedAt(key)
    const note = at === null ? 'Offline' : offlineBanner(at, Date.now())
    let entry: Shown | null = null
    const opened = saved.open(
      key,
      () => {
        if (!entry || this.shown.get(wc) !== entry) return
        entry.ready = true
        this.deps.relayout()
      },
      note
    )
    if (!opened || this.deps.win.isDestroyed()) return
    this.deps.win.contentView.addChildView(opened.view)
    entry = { view: opened.view, url, ready: false }
    this.shown.set(wc, entry)
    this.watchNetwork()
  }

  private drop(wc: WebContents): void {
    const s = this.shown.get(wc)
    if (!s) return
    this.shown.delete(wc)
    if (!this.deps.win.isDestroyed()) this.deps.win.contentView.removeChildView(s.view)
    if (!s.view.webContents.isDestroyed()) s.view.webContents.close()
    if (this.shown.size === 0 && this.timer) {
      clearInterval(this.timer)
      this.timer = null
    }
    this.deps.relayout()
  }

  /**
   * While any copy stands in: is its site reachable again? The error page underneath also comes back by itself on
   * the page's `online` event, but that misses a network that was up all along with names failing, or one back
   * after sleep without the event.
   */
  private watchNetwork(): void {
    if (this.timer) return
    this.timer = setInterval(() => {
      if (!net.isOnline()) return
      for (const [wc, s] of this.shown) {
        if (wc.isDestroyed() || !wc.getURL().startsWith('panes://error')) continue
        let host: string
        try {
          host = new URL(s.url).hostname
        } catch {
          continue
        }
        void this.deps.tabSession
          .resolveHost(host)
          .then(() => {
            // still on the error page (the person may have gone elsewhere meanwhile)
            if (wc.isDestroyed() || this.shown.get(wc) !== s) return
            if (!wc.getURL().startsWith('panes://error')) return
            return wc.executeJavaScript(`location.replace(${JSON.stringify(s.url)})`, false)
          })
          .catch(() => undefined) // not yet: the next check
      }
    }, ONLINE_CHECK_MS)
    this.timer.unref()
  }
}
