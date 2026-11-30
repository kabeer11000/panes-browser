/**
 * Pages loaded because the pointer rested on their tab or card (TabManager.prewarm): likely to be opened next, so
 * they load out of sight. A sweep of the pointer over a board of 100 cards asked for dozens at once, and each start
 * (a view made, its page loaded, its picture taken once it had loaded) is work on the main process: panning the
 * board while they loaded stuttered. So at most a few load at a time, none starts while the board moves, the newest
 * wish goes first (the pointer is there now), and wishes the pointer has long left are dropped.
 */

/** At most this many hover loads run at once. */
export const PRELOAD_MAX_LOADING = 3
/** Wishes kept waiting; older ones go (the pointer moved on long ago). */
export const PRELOAD_QUEUE_MAX = 6
/** A wish older than this is dropped unstarted. */
export const PRELOAD_STALE_MS = 5000
/** A load that has not finished after this long gives its place up (some pages never stop loading). */
export const PRELOAD_LOAD_MAX_MS = 8000

export class PreloadQueue {
  private wanted: Array<{ id: number; at: number }> = []
  private loading = new Set<number>()

  constructor(
    private readonly max = PRELOAD_MAX_LOADING,
    private readonly queueMax = PRELOAD_QUEUE_MAX,
    private readonly staleMs = PRELOAD_STALE_MS
  ) {}

  /** The pointer rests on this tab now: it goes to the front (or is already loading). */
  want(id: number, now: number): void {
    if (this.loading.has(id)) return
    this.wanted = this.wanted.filter((w) => w.id !== id)
    this.wanted.push({ id, at: now })
    if (this.wanted.length > this.queueMax)
      this.wanted.splice(0, this.wanted.length - this.queueMax)
  }

  /**
   * The tab to start loading now, marked as loading, or null: none while the board moves or while `max` load, the
   * newest wish first, stale ones dropped.
   */
  next(now: number, moving: boolean): number | null {
    this.wanted = this.wanted.filter((w) => now - w.at <= this.staleMs)
    if (moving || this.loading.size >= this.max) return null
    const w = this.wanted.pop()
    if (!w) return null
    this.loading.add(w.id)
    return w.id
  }

  /** It finished loading, failed, was closed, or gave up its place: the next may start. */
  done(id: number): void {
    this.loading.delete(id)
  }

  /** Forget a tab entirely (closed). */
  drop(id: number): void {
    this.loading.delete(id)
    this.wanted = this.wanted.filter((w) => w.id !== id)
  }

  /** How many load now and how many wait. */
  get counts(): { loading: number; waiting: number } {
    return { loading: this.loading.size, waiting: this.wanted.length }
  }
}

/**
 * Whether the canvas board is moving (a pan, a fling, a zoom), as the board says (canvas:moving). The word lapses by
 * itself after `expireMs` unless said again, so a board that went away mid-gesture (closed, reloaded, crashed) cannot
 * hold the work that waits for stillness forever.
 */
export const MOTION_EXPIRE_MS = 2500

export class BoardMotion {
  private until = 0

  constructor(private readonly expireMs = MOTION_EXPIRE_MS) {}

  set(on: boolean, now: number): void {
    this.until = on ? now + this.expireMs : 0
  }

  moving(now: number): boolean {
    return now < this.until
  }

  /** Milliseconds until the word lapses (0 when still). */
  left(now: number): number {
    return Math.max(0, this.until - now)
  }
}
