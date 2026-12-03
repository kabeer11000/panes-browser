import { ipcMain, powerMonitor, type BrowserWindow } from 'electron'
import {
  addOpen,
  addTime,
  cleanScreenTime,
  dayOf,
  emptyScreenTime,
  grantMore,
  holds,
  pausesNow,
  prune,
  setLimit,
  setPause,
  setPlan,
  siteOf,
  summarize,
  timeLeft,
  type ScreenSummary,
  type ScreenTime
} from '@shared/screenTime'
import { focusUntil, OpenTracker, pauseSeconds } from '@shared/wellbeing'
import { JsonStore } from './store'

/**
 * Screen time (shared/screenTime.ts), counted here: every TICK, the site of the page in front gets the time, while
 * Panes is the window in use and the person is there (input within IDLE_S, or a video playing). Private and Tor tabs
 * are never counted. The same tick finds opens (shared/wellbeing.ts) and sends a tab to a gate page when one applies:
 * past the site's daily limit, a site held by a focus session, or a paused site opened again in a checking loop.
 */
const TICK_MS = 5000
const IDLE_S = 120
/** A tab sent to a gate page is not sent again for its address this soon (the gate page may not have loaded yet). */
const RESEND_MS = 10_000

interface Deps {
  win: BrowserWindow
  /** The web page in front of the person (null when none: the board with no page open, a private tab...). */
  inFront: () => { id: number; url: string; playing: boolean } | null
  navigateTab: (id: number, url: string) => boolean
  /** Each tick's time, as it is counted (usage statistics). */
  onTime?: (site: string, seconds: number) => void
}

export class ScreenTimeService {
  private store = new JsonStore<ScreenTime>('screen-time', emptyScreenTime())
  private timer: NodeJS.Timeout | null = null
  /** The tab sent to a gate page last, with the address it left and when. */
  private sent = new Map<number, { url: string; at: number }>()
  private opens = new OpenTracker()

  constructor(private d: Deps) {
    this.store.value = prune(cleanScreenTime(this.store.value), dayOf(Date.now()))
  }

  start(): void {
    if (this.timer) return
    this.timer = setInterval(() => this.tick(), TICK_MS)
    this.timer.unref()
  }

  stop(): void {
    if (this.timer) clearInterval(this.timer)
    this.timer = null
  }

  private tick(): void {
    const w = this.d.win
    if (w.isDestroyed() || !w.isVisible() || w.isMinimized() || !w.isFocused()) return
    const f = this.d.inFront()
    if (!f) return
    if (!f.playing && powerMonitor.getSystemIdleTime() > IDLE_S) return
    const site = siteOf(f.url)
    if (!site) return
    const now = Date.now()
    const today = dayOf(now)
    let st = this.store.value
    if (!st.days[today]) st = prune(st, today) // a new day: old ones go
    st = addTime(st, today, site, TICK_MS / 1000)
    const opensInHour = this.opens.seen(site, now)
    if (opensInHour) st = addOpen(st, today, site)
    this.store.value = st
    this.d.onTime?.(site, TICK_MS / 1000)
    this.store.save()
    const gate = this.gate(st, today, site, f.url, opensInHour, now)
    const last = this.sent.get(f.id)
    if (!gate || (last && last.url === f.url && now - last.at < RESEND_MS)) return
    this.sent.set(f.id, { url: f.url, at: now })
    this.d.navigateTab(f.id, gate)
  }

  /** The gate page a site's tab goes to now, if any: time's up first, then focus, then the pause on a loop. */
  private gate(
    st: ScreenTime,
    today: string,
    site: string,
    url: string,
    opensInHour: number,
    now: number
  ): string | null {
    const left = timeLeft(st, today, site)
    if (left !== null && left <= 0) return gateUrl({ limit: site, back: url })
    if (st.focusUntil > now && holds(st, site))
      return gateUrl({ focus: site, until: String(st.focusUntil), back: url })
    if (opensInHour && pausesNow(st, site, opensInHour))
      return gateUrl({
        pause: site,
        opens: String(opensInHour),
        wait: String(pauseSeconds(opensInHour)),
        back: url
      })
    return null
  }

  summary(): ScreenSummary {
    return summarize(this.store.value, dayOf(Date.now()))
  }

  setLimit(site: string, minutes: number | null): void {
    this.store.value = setLimit(this.store.value, site, minutes)
    this.store.save()
  }

  setPlan(site: string, goal: number | null): void {
    this.store.value = setPlan(this.store.value, dayOf(Date.now()), site, goal)
    this.store.save()
  }

  setPause(site: string, on: boolean): void {
    this.store.value = setPause(this.store.value, site, on)
    this.store.save()
  }

  /** Past the pause: going back to the site is the same visit, not another open. */
  continue(site: string): void {
    this.opens.allow(site, Date.now())
  }

  /** A focus session of `minutes` started, or (anything else) ended. */
  focus(minutes: unknown): void {
    this.store.value = { ...this.store.value, focusUntil: focusUntil(minutes, Date.now()) }
    this.store.save()
  }

  more(site: string): void {
    this.store.value = grantMore(this.store.value, dayOf(Date.now()), site)
    this.store.save()
  }

  clear(): void {
    const { limits, plans, pauses, focusUntil } = this.store.value
    this.store.value = { ...emptyScreenTime(), limits, plans, pauses, focusUntil }
    this.store.save()
  }
}

/** The screen time page as a gate: `limit`, `focus` or `pause` names the site, `back` the address to return to. */
const gateUrl = (params: Record<string, string>): string =>
  `panes://screen-time/?${new URLSearchParams(params).toString()}`

const SITE_RE = /^[a-z0-9.-]{1,253}$/

/** The screen time page's questions; only that page may ask. */
export function registerScreenTimeIpc(svc: ScreenTimeService): void {
  const mine = (e: Electron.IpcMainInvokeEvent): boolean =>
    !!e.senderFrame?.url.startsWith('panes://screen-time')
  /** A handler for one site, asked by the page with a valid site. */
  const forSite = (channel: string, run: (site: string, value: unknown) => void): void => {
    ipcMain.handle(channel, (e, site: unknown, value: unknown) => {
      if (!mine(e) || typeof site !== 'string' || !SITE_RE.test(site)) return false
      run(site, value)
      return true
    })
  }
  const minutesOrNull = (v: unknown): number | null => (typeof v === 'number' ? v : null)
  ipcMain.handle('int:screen-time', (e) => (mine(e) ? svc.summary() : null))
  forSite('int:screen-time-limit', (site, minutes) => svc.setLimit(site, minutesOrNull(minutes)))
  forSite('int:screen-time-plan', (site, goal) => svc.setPlan(site, minutesOrNull(goal)))
  forSite('int:screen-time-pause', (site, on) => svc.setPause(site, on === true))
  forSite('int:screen-time-continue', (site) => svc.continue(site))
  forSite('int:screen-time-more', (site) => svc.more(site))
  ipcMain.handle('int:screen-time-focus', (e, minutes: unknown) => {
    if (!mine(e)) return false
    svc.focus(minutes)
    return true
  })
  ipcMain.handle('int:screen-time-clear', (e) => {
    if (!mine(e)) return false
    svc.clear()
    return true
  })
}
