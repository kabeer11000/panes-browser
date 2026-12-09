import {
  LOOP_OPENS,
  newPlan,
  SUGGEST_OPENS,
  weanedLimit,
  weeksToGoal,
  type WeanPlan
} from './wellbeing'

/**
 * Screen time (tasks/polish-3.md): how long each site was in front of the person, day by day, kept on this computer
 * only. Counted while Panes is the window in use and its page is on screen (not idle, or playing a video), by the
 * site's host without "www.". Daily limits per site: past one, the site's tab shows a "time's up" page, with a way to
 * take a few more minutes.
 */

export interface ScreenTime {
  /** Seconds per host, per day ("2026-11-23"). */
  days: Record<string, Record<string, number>>
  /** Daily limits in minutes, per host. */
  limits: Record<string, number>
  /** Minutes added today past a limit ("2026-11-23|example.com"). */
  extra: Record<string, number>
  /** Times each site was opened, per day (shared/wellbeing.ts: back in front after a while away). */
  opens: Record<string, Record<string, number>>
  /** Limits easing down week by week, per host; a site has a plan or a fixed limit, not both. */
  plans: Record<string, WeanPlan>
  /** Sites that show a short pause when opened again and again (a checking loop). */
  pauses: Record<string, true>
  /** When the focus session ends (ms); 0 with none. */
  focusUntil: number
}

export const emptyScreenTime = (): ScreenTime => ({
  days: {},
  limits: {},
  extra: {},
  opens: {},
  plans: {},
  pauses: {},
  focusUntil: 0
})

/** How many days are kept. */
export const KEEP_DAYS = 60
/** What "a few more minutes" is. */
export const MORE_MINUTES = 15

/** The day a moment falls on, in local time ("2026-11-23"). */
export function dayOf(ms: number): string {
  const d = new Date(ms)
  const p = (n: number): string => String(n).padStart(2, '0')
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}`
}

/** The site a page counts for: its host without "www."; null for what is not a web page. */
export function siteOf(url: string): string | null {
  try {
    const u = new URL(url)
    if (u.protocol !== 'http:' && u.protocol !== 'https:') return null
    return u.hostname.replace(/^www\./, '').toLowerCase() || null
  } catch {
    return null
  }
}

/** Time spent on a site added to a day (whole seconds, a tick at a time). */
export function addTime(st: ScreenTime, day: string, site: string, seconds: number): ScreenTime {
  if (!(seconds > 0)) return st
  const d = st.days[day] ?? {}
  return {
    ...st,
    days: { ...st.days, [day]: { ...d, [site]: (d[site] ?? 0) + Math.round(seconds) } }
  }
}

/** One more open of a site on a day. */
export function addOpen(st: ScreenTime, day: string, site: string): ScreenTime {
  const d = st.opens[day] ?? {}
  return { ...st, opens: { ...st.opens, [day]: { ...d, [site]: (d[site] ?? 0) + 1 } } }
}

/** Days older than KEEP_DAYS before `today` dropped, and grants of extra time from other days. */
export function prune(st: ScreenTime, today: string, keep = KEEP_DAYS): ScreenTime {
  const cut = dayBefore(today, keep)
  const recent = <T>(byDay: Record<string, T>): Record<string, T> =>
    Object.fromEntries(Object.entries(byDay).filter(([d]) => d > cut))
  const extra: ScreenTime['extra'] = {}
  for (const [k, v] of Object.entries(st.extra)) if (k.startsWith(today + '|')) extra[k] = v
  return { ...st, days: recent(st.days), opens: recent(st.opens), extra }
}

/** The day `n` days before another. */
const dayBefore = (day: string, n: number): string =>
  dayOf(new Date(`${day}T12:00:00`).getTime() - n * 86400_000)

/** The days of the week ending `today`, oldest first. */
export function weekOf(today: string): string[] {
  const t = new Date(`${today}T12:00:00`).getTime()
  return Array.from({ length: 7 }, (_, i) => dayOf(t - (6 - i) * 86400_000))
}

const total = (d: Record<string, number> | undefined): number =>
  Object.values(d ?? {}).reduce((a, b) => a + b, 0)

export interface ScreenSummary {
  today: string
  /** Seconds today, all sites. */
  todayTotal: number
  /** The week ending today: each day's total seconds. */
  week: Array<{ day: string; seconds: number }>
  /** Total seconds of the seven days before this week. */
  lastWeekTotal: number
  /** Opens of all sites today. */
  checksToday: number
  /** The site opened most often this week, with its opens per day (over the days it was opened). */
  mostChecked: { site: string; perDay: number } | null
  /** When the focus session ends (ms), 0 with none; and how many sites it holds (those limited or paused). */
  focusUntil: number
  holds: number
  /**
   * Sites by time, today and over the week (seconds), with their limits (minutes, this week's for a plan) when set.
   * `extra`: minutes taken past the limit today ("15 more minutes"). `opens`: times opened today. `plan`: the goal of
   * a limit easing down and the weeks left to it. `often`: opened often enough to suggest a pause.
   */
  sites: Array<{
    site: string
    today: number
    week: number
    limit: number | null
    extra: number
    opens: number
    plan: { goal: number; weeksLeft: number } | null
    pause: boolean
    often: boolean
  }>
}

interface SiteWeek {
  today: number
  week: number
  weekOpens: number
  /** Days of the week the site was opened on. */
  openDays: number
}

export function summarize(st: ScreenTime, today: string): ScreenSummary {
  const week = weekOf(today)
  const perSite = new Map<string, SiteWeek>()
  const entry = (site: string): SiteWeek => {
    let cur = perSite.get(site)
    if (!cur) perSite.set(site, (cur = { today: 0, week: 0, weekOpens: 0, openDays: 0 }))
    return cur
  }
  for (const day of week) {
    for (const [site, s] of Object.entries(st.days[day] ?? {})) {
      const cur = entry(site)
      cur.week += s
      if (day === today) cur.today += s
    }
    for (const [site, n] of Object.entries(st.opens[day] ?? {})) {
      const cur = entry(site)
      cur.weekOpens += n
      if (n > 0) cur.openDays++
    }
  }
  for (const site of [
    ...Object.keys(st.limits),
    ...Object.keys(st.plans),
    ...Object.keys(st.pauses)
  ])
    entry(site)
  let mostChecked: ScreenSummary['mostChecked'] = null
  for (const [site, v] of perSite)
    if (v.weekOpens > 0) {
      const perDay = Math.round(v.weekOpens / v.openDays)
      if (!mostChecked || perDay > mostChecked.perDay) mostChecked = { site, perDay }
    }
  return {
    today,
    todayTotal: total(st.days[today]),
    week: week.map((day) => ({ day, seconds: total(st.days[day]) })),
    lastWeekTotal: weekOf(dayBefore(today, 7)).reduce((a, day) => a + total(st.days[day]), 0),
    checksToday: total(st.opens[today]),
    mostChecked,
    focusUntil: st.focusUntil,
    holds: [...perSite.keys()].filter((site) => holds(st, site)).length,
    sites: [...perSite]
      .map(([site, v]) => {
        const plan = st.plans[site]
        return {
          site,
          today: v.today,
          week: v.week,
          limit: limitOf(st, today, site),
          extra: st.extra[`${today}|${site}`] ?? 0,
          opens: st.opens[today]?.[site] ?? 0,
          plan: plan ? { goal: plan.goal, weeksLeft: weeksToGoal(plan, today) } : null,
          pause: !!st.pauses[site],
          often: v.openDays > 0 && v.weekOpens / v.openDays >= SUGGEST_OPENS
        }
      })
      .sort((a, b) => b.today - a.today || b.week - a.week || a.site.localeCompare(b.site))
  }
}

/** A site's daily limit on a day, in minutes: its plan's for that week, else the fixed one; null with neither. */
export function limitOf(st: ScreenTime, today: string, site: string): number | null {
  const plan = st.plans[site]
  return plan ? weanedLimit(plan, today) : (st.limits[site] ?? null)
}

/** Whether a focus session holds a site: one with a limit (fixed or easing down) or a pause. */
export function holds(st: ScreenTime, site: string): boolean {
  return site in st.limits || site in st.plans || !!st.pauses[site]
}

/** A daily limit set (minutes, at least 1) or taken off (null). It replaces a plan easing the limit down. */
export function setLimit(st: ScreenTime, site: string, minutes: number | null): ScreenTime {
  const limits = { ...st.limits }
  const plans = { ...st.plans }
  delete plans[site]
  if (minutes === null || !Number.isFinite(minutes)) delete limits[site]
  else limits[site] = Math.max(1, Math.min(24 * 60, Math.round(minutes)))
  return { ...st, limits, plans }
}

/**
 * A limit easing down to `goal` minutes a day (null: none). It starts at the site's daily average over the week
 * before today (the days it was used on), and replaces a fixed limit.
 */
export function setPlan(
  st: ScreenTime,
  today: string,
  site: string,
  goal: number | null
): ScreenTime {
  const plans = { ...st.plans }
  const limits = { ...st.limits }
  delete limits[site]
  if (goal === null || !Number.isFinite(goal)) delete plans[site]
  else {
    const used = weekOf(dayBefore(today, 1))
      .map((day) => st.days[day]?.[site] ?? 0)
      .filter((s) => s > 0)
    const average = used.length ? used.reduce((a, b) => a + b, 0) / used.length / 60 : 0
    plans[site] = newPlan(average, Math.min(24 * 60, goal), today)
  }
  return { ...st, limits, plans }
}

/** The pause on a checking loop turned on or off for a site. */
export function setPause(st: ScreenTime, site: string, on: boolean): ScreenTime {
  const pauses = { ...st.pauses }
  if (on) pauses[site] = true
  else delete pauses[site]
  return { ...st, pauses }
}

/** Whether opening a site now (its `opensInHour`th open this hour) shows the pause first. */
export function pausesNow(st: ScreenTime, site: string, opensInHour: number): boolean {
  return !!st.pauses[site] && opensInHour >= LOOP_OPENS
}

/** A few more minutes on a site today, past its limit. */
export function grantMore(
  st: ScreenTime,
  today: string,
  site: string,
  minutes = MORE_MINUTES
): ScreenTime {
  const k = `${today}|${site}`
  return { ...st, extra: { ...st.extra, [k]: (st.extra[k] ?? 0) + minutes } }
}

/** Seconds left on a site today under its limit (extra time included); null when it has no limit. */
export function timeLeft(st: ScreenTime, today: string, site: string): number | null {
  const limit = limitOf(st, today, site)
  if (limit === null) return null
  const allowed = (limit + (st.extra[`${today}|${site}`] ?? 0)) * 60
  return allowed - (st.days[today]?.[site] ?? 0)
}

/** "1 h 5 min", "12 min", "under a minute". */
export function formatDuration(seconds: number): string {
  const m = Math.floor(seconds / 60)
  // a figure, not a phrase: it is also the page's big number ("0 min", not "under a minute")
  if (m < 1) return seconds < 1 ? '0 min' : '< 1 min'
  const h = Math.floor(m / 60)
  const r = m % 60
  return h ? (r ? `${h} h ${r} min` : `${h} h`) : `${m} min`
}

/** A stored screen time, checked (it is read back from disk). */
export function cleanScreenTime(v: unknown): ScreenTime {
  const o = v as Partial<ScreenTime> | null
  const st = emptyScreenTime()
  if (!o || typeof o !== 'object') return st
  const num = (x: unknown): x is number => typeof x === 'number' && Number.isFinite(x) && x >= 0
  const isDay = (d: unknown): d is string => typeof d === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(d)
  const byDay = (from: unknown, to: Record<string, Record<string, number>>): void => {
    for (const [d, sites] of Object.entries(from ?? {})) {
      if (!isDay(d) || !sites || typeof sites !== 'object') continue
      const clean: Record<string, number> = {}
      for (const [s, n] of Object.entries(sites))
        if (num(n) && s.length < 260) clean[s] = Math.round(n)
      to[d] = clean
    }
  }
  byDay(o.days, st.days)
  byDay(o.opens, st.opens)
  for (const [s, p] of Object.entries(o.plans ?? {}))
    if (p && num(p.from) && num(p.goal) && p.goal >= 1 && isDay(p.start))
      st.plans[s] = { from: Math.round(p.from), goal: Math.round(p.goal), start: p.start }
  for (const [s, on] of Object.entries(o.pauses ?? {})) if (on === true) st.pauses[s] = true
  if (num(o.focusUntil)) st.focusUntil = o.focusUntil
  for (const [s, n] of Object.entries(o.limits ?? {}))
    if (num(n) && n >= 1) st.limits[s] = Math.round(n)
  for (const [k, n] of Object.entries(o.extra ?? {})) if (num(n)) st.extra[k] = n
  return st
}
