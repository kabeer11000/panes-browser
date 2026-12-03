/**
 * Wellbeing on top of screen time (tasks/wellness.md): how often a site is opened, a checking loop (the same site
 * opened again and again within an hour), the pause shown on a loop, weaning (a daily limit that steps down each week
 * to a goal) and focus sessions. Pure: screen time's store keeps the data, main/screenTime.ts applies it on its tick.
 */

/** A site back in front after this long away is opened again (a tab switch away and straight back is not). */
export const REOPEN_GAP_MS = 30_000
/** Opens are counted for a loop within this window. */
export const LOOP_WINDOW_MS = 3600_000
/** Opens within the window that make a loop: from this one on, a paused site shows the pause. */
export const LOOP_OPENS = 3
/** Opens a day (on average, over the days a site was used this week) for the page to suggest a pause. */
export const SUGGEST_OPENS = 8
/** Weaning reaches its goal in about this many weeks (never by less than WEAN_MIN_STEP minutes a week). */
export const WEAN_WEEKS = 6
export const WEAN_MIN_STEP = 5
/** Focus session lengths offered, in minutes, and the longest one taken. */
export const FOCUS_CHOICES = [25, 50, 90]
export const FOCUS_MAX = 240

/**
 * Opens of sites, from the samples of the page in front (one a tick). Kept in memory only: a loop is about the last
 * hour, so starting Panes again starts it over.
 */
export class OpenTracker {
  /** When each site was last in front. */
  private last = new Map<string, number>()
  /** Each site's opens within the last LOOP_WINDOW_MS. */
  private recent = new Map<string, number[]>()

  /** The site was in front at `now`. A new open answers how many opens of it the last hour had, this one included; else 0. */
  seen(site: string, now: number): number {
    const prev = this.last.get(site)
    this.last.set(site, now)
    if (prev !== undefined && now - prev >= 0 && now - prev <= REOPEN_GAP_MS) return 0
    const opens = (this.recent.get(site) ?? []).filter((t) => now - t < LOOP_WINDOW_MS && t <= now)
    opens.push(now)
    this.recent.set(site, opens)
    if (this.last.size > 500) this.forget(now)
    return opens.length
  }

  /** The site counts as in front now, so coming back to it (after a pause page) is the same visit, not another open. */
  allow(site: string, now: number): void {
    this.last.set(site, now)
  }

  /** Sites not seen within the window let go, so a long session does not keep every site it visited. */
  private forget(now: number): void {
    for (const [site, t] of this.last)
      if (now - t > LOOP_WINDOW_MS) {
        this.last.delete(site)
        this.recent.delete(site)
      }
  }
}

/** How long the pause waits before Continue, in seconds: none before a loop, then 5 s more each open, at most 20 s. */
export function pauseSeconds(opensInHour: number): number {
  if (opensInHour < LOOP_OPENS) return 0
  return Math.min(20, 5 * (opensInHour - LOOP_OPENS + 1))
}

/** A limit easing down: `from` minutes a day the week it started, `goal` at the end (both minutes). */
export interface WeanPlan {
  from: number
  goal: number
  /** The day it started ("2026-11-23"). */
  start: string
}

const noon = (day: string): number => new Date(`${day}T12:00:00`).getTime()

/** Whole days from one day to another (negative when `to` is earlier). */
export function daysBetween(from: string, to: string): number {
  return Math.round((noon(to) - noon(from)) / 86400_000)
}

const up5 = (n: number): number => Math.ceil(n / 5) * 5

/** A plan starting today at the person's own daily average (rounded up to 5 min), so the first week is no cliff. */
export function newPlan(averageMinutes: number, goal: number, today: string): WeanPlan {
  const g = Math.max(1, Math.round(goal))
  return { from: Math.max(g, up5(averageMinutes)), goal: g, start: today }
}

/** Minutes the limit drops each week. */
export function weanStep(p: WeanPlan): number {
  return Math.max(WEAN_MIN_STEP, up5((p.from - p.goal) / WEAN_WEEKS))
}

/** The plan's daily limit on a day, in minutes: `from` the first week, one step less each week after, never below the goal. */
export function weanedLimit(p: WeanPlan, today: string): number {
  const weeks = Math.max(0, Math.floor(daysBetween(p.start, today) / 7))
  return Math.max(p.goal, p.from - weeks * weanStep(p))
}

/** Whole weeks until the plan's limit is its goal (0 once it is). */
export function weeksToGoal(p: WeanPlan, today: string): number {
  const left = weanedLimit(p, today) - p.goal
  return left <= 0 ? 0 : Math.ceil(left / weanStep(p))
}

/** Minutes left of a focus session ending at `until` (0 when none is on). */
export function focusLeft(until: number, now: number): number {
  return until > now ? Math.ceil((until - now) / 60_000) : 0
}

/** The end of a focus session of `minutes` started now; 0 (no session) for anything not a sensible length. */
export function focusUntil(minutes: unknown, now: number): number {
  if (typeof minutes !== 'number' || !Number.isFinite(minutes) || minutes < 1) return 0
  return now + Math.min(FOCUS_MAX, Math.round(minutes)) * 60_000
}

/** How a week compared with the one before: the change in percent, null with no week before to compare. */
export function weekChange(thisWeek: number, lastWeek: number): number | null {
  if (lastWeek < 15 * 60) return null // under a quarter hour is no base to compare with
  return Math.round(((thisWeek - lastWeek) / lastWeek) * 100)
}
