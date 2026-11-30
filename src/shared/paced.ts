/**
 * Turns handed out a few per frame, in the order they were asked for. For work that is cheap alone and a stall all at
 * once: every card on screen swapping its picture in the same frame was a new texture each for the graphics card to
 * take in at once (a third of a second). `nextFrame` is requestAnimationFrame in the page; tests pass their own.
 */
export class Paced {
  private waiting: Array<() => void> = []
  private scheduled = false

  constructor(
    private readonly perFrame: number,
    private readonly nextFrame: (run: () => void) => void
  ) {}

  /** Resolves on this caller's turn. */
  turn(): Promise<void> {
    return new Promise((resolve) => {
      this.waiting.push(resolve)
      this.schedule()
    })
  }

  /** How many are still waiting. */
  get pending(): number {
    return this.waiting.length
  }

  private schedule(): void {
    if (this.scheduled || this.waiting.length === 0) return
    this.scheduled = true
    this.nextFrame(() => {
      this.scheduled = false
      for (const go of this.waiting.splice(0, this.perFrame)) go()
      this.schedule()
    })
  }
}
