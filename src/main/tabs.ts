import { app, shell, type WebContents } from 'electron'
import { inCall } from '@shared/capture'
import { noteSeen } from '@shared/attention'
import { totalmem } from 'os'
import { availableMemory } from './availableMemory'
import { runningMode } from './performance'
import { trimProcess } from './trim'
import {
  KEEP_WARM,
  LIMIT_SOON_MS,
  overLoadedLimit,
  pickRests,
  pidsToTrim,
  budgetNeedMb,
  memoryNeedMb,
  memoryRoomy,
  pickUnloads,
  siteListed,
  type MemoryPolicy,
  type RestFacts,
  type TabFacts
} from '@shared/memory'
import type { MemoryStats, TabCardInfo, UiCommand } from '@shared/types'
import { displayHost } from '@shared/url'
import { feedbackMailto } from './feedback'
import { mailtoWebUrl } from '@shared/mailto'
import {
  WARM_AFTER_MS,
  PUSH_EVERY_MS,
  MOVING_PUSH_MS,
  Tab,
  liveContents,
  FREEZE_PAUSE_SCRIPT,
  inFrames,
  historyOf
} from './tabs/common'
import { TabsCanvas } from './tabs/canvas'
import { kindSites } from './privateSessions'
import { hasOpenConnection } from './openConnections'

/** A page found holding a live connection is not asked again (nor frozen) for this long. */
const CONNECTED_RECHECK_MS = 3 * 60_000

export class TabManager extends TabsCanvas {
  // ---- memory saver ----

  /**
   * Memory Panes holds outside Chromium's processes (the local AI servers), and how to give it back: told by index.ts
   * once the AI is up. Counted against Panes' own memory limit (Settings, memoryLimitMb).
   */
  private outside: { mb: () => number; relieve: () => void } = { mb: () => 0, relieve: () => {} }
  setOutsideMemory(o: { mb: () => number; relieve: () => void }): void {
    this.outside = o
  }
  /** Saving power (on battery, the processor held back, locked: main/power.ts): hidden tabs freeze sooner. */
  private restSoon: () => boolean = () => false
  setRestSoon(f: () => boolean): void {
    this.restSoon = f
  }

  /** At the last sweep, Panes was over its own memory limit. */
  private overBudget = false
  overMemoryLimit(): boolean {
    return this.overBudget
  }

  /**
   * How far over its own memory limit Panes is now, MB (0: under it, or no limit). Over it, the local AI servers left
   * idle go first (they come back in a second when asked), then the tabs make up the rest.
   */
  private budgetNeed(): number {
    const limit = this.deps.settings.get().memoryLimitMb
    if (limit <= 0) return 0
    let kb = 0
    for (const m of app.getAppMetrics()) kb += m.memory.privateBytes ?? m.memory.workingSetSize
    const chromium = kb / 1024
    if (chromium + this.outside.mb() > limit) this.outside.relieve()
    return budgetNeedMb(chromium + this.outside.mb(), limit)
  }

  protected memoryPolicy(): MemoryPolicy {
    const st = this.deps.settings.get()
    return {
      enabled: st.memorySaver,
      idleMin: st.unloadIdleMin,
      maxLoaded: st.maxLoadedTabs,
      otherSpaces: st.unloadOtherSpaces,
      neverSites: st.neverUnloadSites,
      keepWarm: KEEP_WARM
    }
  }

  /**
   * What the memory saver goes by, for the tabs that hold a page. An unloaded tab has nothing to unload, rest or trim
   * (every pick wants a loaded tab), so with thousands of tabs only the few loaded ones are looked at.
   */
  protected memoryFacts(): TabFacts[] {
    const facts: TabFacts[] = []
    const visible = new Set(this.onScreenIds())
    // each tab's share of its process's memory (tabs of one site share one), for the heaviest-first picks
    const kbOf = new Map<number, number>()
    for (const m of app.getAppMetrics())
      kbOf.set(m.pid, m.memory.privateBytes ?? m.memory.workingSetSize)
    const pidOf = new Map<number, number>()
    const sharing = new Map<number, number>()
    for (const [id, t] of this.tabs) {
      const wc = !t.unloaded && liveContents(t)
      if (!wc) continue
      const pid = wc.getOSProcessId()
      pidOf.set(id, pid)
      sharing.set(pid, (sharing.get(pid) ?? 0) + 1)
    }
    for (const [id, t] of this.tabs) {
      if (t.unloaded) continue
      const wc = liveContents(t)
      const pid = pidOf.get(id)
      const kb = pid === undefined ? undefined : kbOf.get(pid)
      const mb = kb === undefined ? undefined : kb / 1024 / (sharing.get(pid!) ?? 1)
      const url = t.unloaded || !wc ? '' : wc.getURL()
      const isWeb = /^(https?|file):/i.test(url)
      let host = ''
      try {
        host = new URL(url).hostname
      } catch {
        // not a URL: no host to match against the never-unload list
      }
      facts.push({
        id,
        loaded: isWeb && !t.unloaded && !t.awaiting,
        visible: visible.has(id),
        busy:
          // "keep this site loaded" from a private or Tor tab's site panel holds for its kind's tabs only
          (t.private &&
            siteListed(host, kindSites.of(t.tor ? 'tor' : 'private').neverUnloadSites)) ||
          (!!wc &&
            !t.unloaded &&
            (this.sounding(t, wc) ||
              wc.isLoading() ||
              wc.isDevToolsOpened() ||
              this.pipId === id ||
              this.fullscreenId === id ||
              this.liveShared.has(id) || // shown live to a shared space: unloaded or frozen, everyone's picture stops
              inCall(t.capture))), // in a call (even one only listened to): unloading or freezing it would hang up
        host,
        inActiveSpace: t.spaceId === this.activeSpaceId,
        lastShownAt: t.lastShownAt,
        // WhatsApp, Slack, mail: once it has notified or shown an unread count, it stays to tell of new ones
        messenger: (t.notes?.size ?? 0) > 0 || t.attention.count > 0 || t.attention.seenCount > 0,
        mb
      })
    }
    return facts
  }

  private limitTimer: NodeJS.Timeout | null = null
  /** A tab loaded: over the loaded-tab limit, the memory saver runs in a moment rather than at its next round. */
  limitSoon(): void {
    const st = this.deps.settings.get()
    if (this.limitTimer) return
    let loaded = 0
    for (const t of this.tabs.values()) if (!t.unloaded && !t.pending) loaded++
    if (!overLoadedLimit(loaded, st.maxLoadedTabs, st.memorySaver)) return
    this.limitTimer = setTimeout(() => {
      this.limitTimer = null
      this.sweepMemory()
    }, LIMIT_SOON_MS)
    this.limitTimer.unref()
  }

  /** Unload tabs the memory saver says are done with. `force` takes every tab that is safe to take. */
  sweepMemory(force = false): number {
    if (this.win.isDestroyed()) return 0
    const facts = this.memoryFacts()
    const freeMb = availableMemory() / 1024 ** 2
    const totalMb = totalmem() / 1024 ** 2
    const budget = force ? 0 : this.budgetNeed()
    this.overBudget = budget > 0
    const needMb = force ? 0 : Math.max(memoryNeedMb(freeMb, totalMb), budget)
    const roomy = !force && !this.overBudget && memoryRoomy(freeMb, totalMb)
    const ids = pickUnloads(facts, this.memoryPolicy(), Date.now(), force, needMb, roomy)
    for (const id of ids) this.unload(id)
    if (ids.length > 0) this.refresh()
    // The rest waits for turns of its own, so no one turn holds up input and drawing for all of it: the saved pages
    // go through every tab, resting asks each loaded page for its frames. Resting looks at the tabs afresh: one shown
    // or started playing in between must not be frozen (the ones just unloaded are not loaded any more).
    setImmediate(() => {
      if (this.win.isDestroyed()) return
      this.pruneSaved()
      if (force) return
      setImmediate(() => {
        if (!this.win.isDestroyed()) this.rest(this.memoryFacts())
      })
    })
    return ids.length
  }

  /** Saved pages of tabs that are gone go (none before the tabs are restored: they would all look gone). */
  private pruneSaved(): void {
    if (this.tabs.size === 0) return
    const keep = new Set<string>()
    for (const t of this.tabs.values()) {
      const url = t.pending?.url || liveContents(t)?.getURL()
      if (url) keep.add(url)
    }
    this.saved.prune(keep)
  }

  /**
   * Hidden tabs that stay loaded give back what they can, and stop running once they have been out of sight a while
   * (see pickRests). Nothing is reloaded: shown again, a page is exactly as it was, at once.
   */
  protected rest(facts: TabFacts[]): void {
    const framePids = (wc: WebContents): number[] => {
      try {
        return wc.mainFrame.framesInSubtree.map((f) => f.osProcessId)
      } catch {
        return [] // the page is going away
      }
    }
    const restFacts: RestFacts[] = []
    for (const f of facts) {
      const t = this.tabs.get(f.id)
      const wc = t && liveContents(t)
      if (!t || !wc || t.unloaded) continue
      restFacts.push({
        ...f,
        rest: t.rest,
        pid: wc.getOSProcessId(),
        notifies: this.notifies(wc.getURL()),
        framePids: framePids(wc)
      })
    }
    const { purge, freeze } = pickRests(
      restFacts,
      { ...this.memoryPolicy(), restSoon: this.restSoon() },
      Date.now()
    )
    const send = (t: Tab, method: string, params: object): Promise<unknown> => {
      const wc = liveContents(t)
      return wc?.debugger.isAttached()
        ? wc.debugger.sendCommand(method, params).catch(() => undefined)
        : Promise.resolve()
    }
    for (const id of purge) {
      const t = this.tabs.get(id)!
      t.rest = 'purged'
      void send(t, 'Memory.simulatePressureNotification', { level: 'moderate' }) // keeps decoded images: less to redo on return
    }
    const frozen: Promise<unknown>[] = []
    for (const id of freeze) {
      const t = this.tabs.get(id)!
      const wc = liveContents(t)
      t.rest = 'frozen'
      // A page holding a live connection (a chat, a dashboard) stays running, as Chrome keeps it: frozen, it cannot
      // answer its server's heartbeats and the server drops it, so coming back meant a reconnect and a stale page.
      const now = Date.now()
      const connected =
        t.connectedAt !== undefined && now - t.connectedAt < CONNECTED_RECHECK_MS
          ? Promise.resolve(true)
          : wc
            ? hasOpenConnection(wc)
            : Promise.resolve(false)
      // what plays (a silent video: a sounding page is never frozen) is paused first, and plays on when it wakes
      const pause = (): Promise<void> =>
        t.media && wc && !t.private && !t.tor
          ? inFrames(wc, FREEZE_PAUSE_SCRIPT).then((n) => {
              if (n.some((x) => typeof x === 'number' && x > 0)) t.frozePaused = true
            })
          : Promise.resolve()
      frozen.push(
        connected.then(async (live) => {
          if (live) {
            if (t.connectedAt === undefined || now - t.connectedAt >= CONNECTED_RECHECK_MS)
              t.connectedAt = now
            if (t.rest === 'frozen') t.rest = 'purged' // asked again once the answer is old
            return
          }
          await pause()
          // woken meanwhile (shown, the island): it stays running
          if (t.rest === 'frozen') await send(t, 'Page.setWebLifecycleState', { state: 'frozen' })
        })
      )
    }
    // a process all of whose pages are now frozen gives its memory back to Windows (main/trim.ts): shown again, the
    // tab carries on as it was, no reload
    if (freeze.length > 0)
      void Promise.all(frozen).then(() => {
        // only the pages actually frozen: one keeping its connection runs on
        const done = freeze.filter((id) => this.tabs.get(id)?.rest === 'frozen')
        for (const pid of pidsToTrim(restFacts, done)) trimProcess(pid)
      })
  }

  /** Throw a tab's page away, keeping its title, icon, snapshot and address so it comes back when shown. */
  protected unload(id: number): void {
    const tab = this.tabs.get(id)
    const wc = tab && liveContents(tab)
    if (!tab || !wc || tab.unloaded) return
    const url = wc.getURL()
    if (!/^(https?|file):/i.test(url)) return
    tab.pending = { url, title: wc.getTitle(), history: historyOf(wc) }
    tab.firstUrl = url
    tab.awaiting = false
    if (tab.thumbTimer) clearTimeout(tab.thumbTimer)
    tab.thumbTimer = null
    this.destroyView(tab)
    tab.view = this.inertView()
    tab.unloaded = true
    tab.darkened = false
  }

  /**
   * Open the same page again in a new tab beside this one, of the same kind (a private tab gives a private one).
   * `spaceId` (a paste): the copy is made in that space, not shown, and left for the caller to place.
   */
  duplicate(id: number, spaceId?: number): number | null {
    const t = this.tabs.get(id)
    const wc = t && liveContents(t)
    if (!t || !wc) return null
    const url = t.failed ? t.failed.url : wc.getURL() || t.pending?.url || t.firstUrl
    if (spaceId !== undefined) {
      if (!this.deps.spaces.get(spaceId)) return null
      return this.create(url, false, spaceId, undefined, t.private, t.tor)
    }
    const copy = this.create(url, true, t.spaceId, undefined, t.private, t.tor)
    this.moveTab(copy, this.own().indexOf(id) + 1)
    return copy
  }

  /** Feedback by email: the email app, or a Gmail page in a tab when there is no email app. */
  sendFeedback(): void {
    this.openMailto(feedbackMailto())
  }

  /**
   * A mailto: link: to the email app, or, if a web mail service is chosen in Settings (or the system has no email app
   * to give it to), to that service's compose page in a tab.
   */
  /** A mailto: address opened the way Settings says (the email app, or a web mail's compose page in a tab). */
  mail(link: string): void {
    this.openMailto(link)
  }

  protected openMailto(link: string): void {
    const handler = this.deps.settings.get().mailHandler
    const web = (h: 'gmail' | 'outlook' | 'yahoo'): void => {
      const url = mailtoWebUrl(link, h)
      if (url) this.create(url)
    }
    if (handler !== 'system') return web(handler)
    shell.openExternal(link).catch(() => web('gmail'))
  }

  /** What a tab's hover card shows. The process list is read here, once, when a card opens. */
  cardInfo(id: number): TabCardInfo | null {
    const t = this.tabs.get(id)
    const wc = t && liveContents(t)
    if (!t || !wc) return null
    const url = t.failed ? t.failed.url : wc.getURL() || t.pending?.url || t.firstUrl
    let memoryMb: number | null = null
    let shared = false
    if (!t.unloaded) {
      const pid = wc.getOSProcessId()
      const metric = app.getAppMetrics().find((m) => m.pid === pid)
      if (metric) {
        // tabs of one site can share a renderer: each is shown its share of it
        let sharing = 0
        for (const other of this.tabs.values()) {
          const ow = !other.unloaded && liveContents(other)
          if (ow && ow.getOSProcessId() === pid) sharing++
        }
        shared = sharing > 1
        const kb = metric.memory.privateBytes ?? metric.memory.workingSetSize
        memoryMb = Math.round(kb / 1024 / Math.max(1, sharing))
      }
    }
    return {
      title: wc.getTitle() || t.pending?.title || '',
      host: /^(https?|file|panes):/i.test(url) ? displayHost(url) : '',
      memoryMb,
      shared,
      unloaded: t.unloaded,
      audible: this.sounding(t, wc),
      muted: wc.audioMuted,
      private: t.private,
      tor: t.tor
    }
  }

  /** Memory Panes is using across all its processes, and how many tabs hold a page. */
  memoryStats(): MemoryStats {
    // each process's own memory (as Task Manager's and Chrome's): the working sets counted shared libraries and GPU
    // memory again in every process, so the sum read far above what Panes really holds
    const kb = app
      .getAppMetrics()
      .reduce((sum, m) => sum + (m.memory.privateBytes ?? m.memory.workingSetSize), 0)
    let unloaded = 0
    for (const t of this.tabs.values()) if (t.unloaded) unloaded++
    return {
      usedMb: Math.round(kb / 1024),
      loaded: this.tabs.size - unloaded,
      unloaded,
      runningMode: runningMode(),
      totalGb: Math.round((totalmem() / 1024 ** 3) * 10) / 10
    }
  }

  // ---- renderer sync ----

  /** Push the tabs' state to the window again (something it shows changed without a tab event). */
  refresh(): void {
    if (this.win.isDestroyed()) return
    // inside closeMany: once, at its end
    if (this.holdRefresh > 0) {
      this.refreshHeld = true
      return
    }
    this.pruneGroups()
    const visible = this.onScreenIds()
    const now = Date.now()
    // coming back after a while out of sight: painted out of sight first (lastShownAt is still when it left)
    for (const id of visible) {
      const t = this.tabs.get(id)
      if (
        t &&
        !this.shownBefore.has(id) &&
        (t.rest !== 'awake' || now - t.lastShownAt >= WARM_AFTER_MS)
      )
        void this.warm(id)
    }
    // A tab is "recently shown" while on screen and from the moment it leaves it, so idle time starts then.
    for (const id of new Set([...visible, ...this.shownBefore])) {
      const t = this.tabs.get(id)
      if (t) t.lastShownAt = now
      // and a sharp picture of it as it was, which stands in for it, full size, when it comes back (see warm)
      // and the page itself saved to disk, to show at once if it is unloaded or Panes restarts (see SavedPages)
      const wc = t && !visible.includes(id) && !t.private && !t.tor && liveContents(t)
      if (t && wc && !t.awaiting)
        void this.saved.save(wc, wc.getURL(), t.dirty || !this.saved.fresh(wc.getURL()))
      if (
        t &&
        !visible.includes(id) &&
        !this.canvasMode &&
        !t.unloaded &&
        (!t.thumbSharp || t.dirty)
      )
        void this.snapshot(id, true, true)
    }
    this.shownBefore = new Set(visible)
    for (const id of visible) {
      const t = this.tabs.get(id)
      if (t?.rest === 'frozen') void this.thaw(t) // Chromium wakes it as it is shown; this says so to the page too
      if (t) t.rest = 'awake'
      // a card only playing live on the board is on screen, not used: it would jump to the top of the recent rows
      if (t && !this.streaming.has(id)) t.usedAt = now
      if (t) this.ensureLoaded(id, t)
      if (t && this.looking(id)) t.attention = noteSeen(t.attention)
    }
    this.applyVisibility()
    this.persistSession()
    this.pushSoon()
    // the page in front changed kind (a private tab came up, the preview moved to a Tor page): the window's colours
    // follow now, not a batch later, so the theme never shows the kind that was there before
    if (this.boardKind() !== this.shownKind) this.flushState()
  }

  /**
   * Send the tabs' state to the window: at most once a frame. A page loading fires a burst of events (start, navigate,
   * title, favicon, stop) and a busy app retitles itself often; each push rebuilds every tab's state and re-renders the
   * whole interface, so a burst becomes one push. An event after a quiet spell still goes out at once.
   */
  protected pushSoon(): void {
    if (this.pushTimer) return
    const gap = this.boardMoving() ? MOVING_PUSH_MS : PUSH_EVERY_MS
    const wait = Math.max(0, this.pushedAt + gap - Date.now())
    this.pushTimer = wait > 0 ? setTimeout(this.pushNow, wait) : setImmediate(this.pushNow)
  }

  /** Send any state still waiting now, so what follows reaches the window after it (a new tab's id, say). */
  flushState(): void {
    if (this.pushTimer) this.pushNow()
  }

  /** Print... from a menu or the command bar: the same dialog as Ctrl+P. */
  printPage(): void {
    this.onPrint?.(false)
  }

  /** Open the chat panel, with `text` (a selection) in its box when given. */
  askAi(text: string | null): void {
    if (!this.win.isDestroyed()) this.win.webContents.focus()
    this.send('ui:ask-ai', text)
  }

  protected command(cmd: UiCommand): void {
    // The page view holds the keyboard when the shortcut is pressed; the find box can only take typing once the
    // window's own page does.
    if (cmd === 'find' && !this.win.isDestroyed()) this.win.webContents.focus()
    // the canvas preview has its own address and find box: these keys are its, not the board's or the top bar's
    if (this.canvasMode && this.previewOpen && (cmd === 'find' || cmd === 'focus-address')) {
      if (!this.win.isDestroyed()) this.win.webContents.focus()
      return this.send('canvas:preview-key', cmd === 'find' ? 'find' : 'address')
    }
    // the tab view's find floats over the page, in a view of its own (findFloat.ts)
    if (cmd === 'find' && this.onFind && !this.canvasMode) return this.onFind()
    this.send('ui:command', cmd)
  }

  protected send(channel: string, ...args: unknown[]): void {
    // What is sent may name a tab the window must already know. A picture only needs its tab to have gone out once:
    // flushing for each one pushed the whole state for every picture taken.
    if (channel !== 'tabs:thumb' || !this.patcher.knows(args[0] as number)) this.flushState()
    if (!this.win.isDestroyed()) this.win.webContents.send(channel, ...args)
  }
}
