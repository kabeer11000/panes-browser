/**
 * Tabs opened in the background (a restored tab dump, links opened behind the one in front, the board's AI opening
 * pages) load a few at a time. Opened all at once, 500 of them loaded together: about 180 page processes stayed up
 * (a tab still loading is never unloaded), main grew to 3.4 GB and stopped answering on a 2-core machine. The rest wait
 * unloaded, in the order they were opened, and load as earlier ones finish; with a loaded-tab limit set, one past it
 * waits until it is shown, as the memory saver would have unloaded it anyway.
 */

/** At most this many background tabs load at once. */
export const BACKGROUND_LOADS_MAX = 4
/** A load that has not finished after this long gives up its place (some pages never stop loading). */
export const BACKGROUND_LOAD_MAX_MS = 15_000

export class BackgroundLoads {
  private loading = new Set<number>()
  private waiting: number[] = []

  constructor(private readonly max = BACKGROUND_LOADS_MAX) {}

  /** A background tab is opened: true to load it now, false when it waits its turn (it is queued). */
  open(id: number): boolean {
    if (this.loading.size < this.max) {
      this.loading.add(id)
      return true
    }
    this.waiting.push(id)
    return false
  }

  /**
   * A load finished (or failed, or gave up its place): the next to start, or null. `may` says whether it may load now
   * (still waiting unloaded, and under the loaded-tab limit); one that may not is skipped and forgotten.
   */
  done(id: number, may: (id: number) => boolean): number | null {
    this.loading.delete(id)
    return this.next(may)
  }

  /** Start the next one that may load, if a place is free. */
  next(may: (id: number) => boolean): number | null {
    while (this.loading.size < this.max && this.waiting.length > 0) {
      const id = this.waiting.shift()!
      if (!may(id)) continue
      this.loading.add(id)
      return id
    }
    return null
  }

  /** A tab is closed, or shown (it loads at once then): it no longer waits or holds a place. */
  drop(id: number): void {
    this.loading.delete(id)
    this.waiting = this.waiting.filter((w) => w !== id)
  }

  get counts(): { loading: number; waiting: number } {
    return { loading: this.loading.size, waiting: this.waiting.length }
  }
}
