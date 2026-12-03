/**
 * The board's GPU layer (renderer/src/canvas/farGl.ts) draws what the DOM does not: sections' fills and every tab card
 * that is not mounted as an element. Pure parts here: reading CSS colours and shadows as the browser computed them,
 * the spatial index that finds the card under the pointer, the pool of texture slots, and where a placeholder's icon
 * sits on its card.
 */

/** Straight (not premultiplied) RGBA, each 0..1. */
export type Rgba = [number, number, number, number]

const clamp01 = (v: number): number => Math.min(1, Math.max(0, v))

/**
 * A computed colour: `rgb()`/`rgba()` (comma or space syntax), `color(srgb r g b / a)` (what color-mix computes to),
 * `#rgb`/`#rrggbb`/`#rrggbbaa`, or `transparent`. Null for anything else.
 */
export function parseColor(css: string): Rgba | null {
  const s = css.trim().toLowerCase()
  if (s === 'transparent') return [0, 0, 0, 0]
  let m = /^rgba?\(([^)]*)\)$/.exec(s)
  if (m) {
    const parts = m[1].split(/[\s,/]+/).filter(Boolean)
    if (parts.length < 3) return null
    const ch = (p: string): number => (p.endsWith('%') ? parseFloat(p) / 100 : parseFloat(p) / 255)
    const a =
      parts[3] === undefined
        ? 1
        : parts[3].endsWith('%')
          ? parseFloat(parts[3]) / 100
          : parseFloat(parts[3])
    const out: Rgba = [ch(parts[0]), ch(parts[1]), ch(parts[2]), a]
    return out.every((v) => Number.isFinite(v)) ? (out.map(clamp01) as Rgba) : null
  }
  m = /^color\(srgb\s+([^)]*)\)$/.exec(s)
  if (m) {
    const [rgb, alpha] = m[1].split('/')
    const parts = rgb.trim().split(/\s+/)
    if (parts.length < 3) return null
    const ch = (p: string): number => (p.endsWith('%') ? parseFloat(p) / 100 : parseFloat(p))
    const a = alpha === undefined ? 1 : ch(alpha.trim())
    const out: Rgba = [ch(parts[0]), ch(parts[1]), ch(parts[2]), a]
    return out.every((v) => Number.isFinite(v)) ? (out.map(clamp01) as Rgba) : null
  }
  m = /^#([0-9a-f]{3,8})$/.exec(s)
  if (m) {
    let h = m[1]
    if (h.length === 3 || h.length === 4) h = [...h].map((c) => c + c).join('')
    if (h.length !== 6 && h.length !== 8) return null
    const n = (i: number): number => parseInt(h.slice(i, i + 2), 16) / 255
    return [n(0), n(2), n(4), h.length === 8 ? n(6) : 1]
  }
  return null
}

export interface Shadow {
  inset: boolean
  x: number
  y: number
  blur: number
  spread: number
  color: Rgba
}

/** Split on commas that are not inside parentheses. */
function topLevel(s: string, sep: string): string[] {
  const out: string[] = []
  let depth = 0
  let from = 0
  for (let i = 0; i < s.length; i++) {
    const c = s[i]
    if (c === '(') depth++
    else if (c === ')') depth--
    else if (c === sep && depth === 0) {
      out.push(s.slice(from, i))
      from = i + 1
    }
  }
  out.push(s.slice(from))
  return out.map((x) => x.trim()).filter(Boolean)
}

/** A computed `box-shadow` (colour first or last, lengths in px) as a list; `none` is empty. */
export function parseShadows(css: string): Shadow[] {
  const s = css.trim()
  if (!s || s === 'none') return []
  const out: Shadow[] = []
  for (const one of topLevel(s, ',')) {
    // the colour is the one function or keyword among the parts; the rest are lengths and maybe `inset`
    const color = /(rgba?\([^)]*\)|color\([^)]*\)|#[0-9a-fA-F]{3,8}|transparent)/.exec(one)
    const rest = (color ? one.replace(color[0], ' ') : one).trim().split(/\s+/).filter(Boolean)
    const inset = rest.includes('inset')
    const lens = rest.filter((p) => p !== 'inset').map((p) => parseFloat(p))
    if (lens.length < 2 || lens.some((n) => !Number.isFinite(n))) continue
    const c = color ? parseColor(color[0]) : null
    if (!c) continue
    out.push({ inset, x: lens[0], y: lens[1], blur: lens[2] ?? 0, spread: lens[3] ?? 0, color: c })
  }
  return out
}

export interface Rect {
  x: number
  y: number
  w: number
  h: number
}

/**
 * Cards by where they are, in square buckets of board units, for the card under a point and the cards in a box. Built
 * once per board change (a few ms for 5000 cards), queried per pointer move.
 */
export class SpatialIndex<T extends Rect & { id: number }> {
  private buckets = new Map<number, T[]>()
  constructor(
    readonly items: readonly T[],
    private readonly cell = 512
  ) {
    for (const it of items)
      this.each(it, (k) => {
        const b = this.buckets.get(k)
        if (b) b.push(it)
        else this.buckets.set(k, [it])
      })
  }
  private key(cx: number, cy: number): number {
    // 2^20 buckets a side either way of the origin: far beyond any board
    return (cx + 0x80000) * 0x100000 + (cy + 0x80000)
  }
  private each(r: Rect, f: (k: number) => void): void {
    const x0 = Math.floor(r.x / this.cell)
    const x1 = Math.floor((r.x + r.w) / this.cell)
    const y0 = Math.floor(r.y / this.cell)
    const y1 = Math.floor((r.y + r.h) / this.cell)
    for (let cx = x0; cx <= x1; cx++) for (let cy = y0; cy <= y1; cy++) f(this.key(cx, cy))
  }
  /** The topmost item (last in order) whose box holds the point. */
  at(x: number, y: number): T | null {
    const b = this.buckets.get(this.key(Math.floor(x / this.cell), Math.floor(y / this.cell)))
    if (!b) return null
    let best: T | null = null
    let bestAt = -1
    for (const it of b) {
      if (x < it.x || y < it.y || x > it.x + it.w || y > it.y + it.h) continue
      const at = this.order(it)
      if (at > bestAt) {
        best = it
        bestAt = at
      }
    }
    return best
  }
  private orderOf: Map<T, number> | null = null
  private order(it: T): number {
    if (!this.orderOf) this.orderOf = new Map(this.items.map((x, i) => [x, i]))
    return this.orderOf.get(it) ?? -1
  }
  /** Items overlapping the box, each once. */
  within(r: Rect): T[] {
    const seen = new Set<T>()
    this.each(r, (k) => {
      for (const it of this.buckets.get(k) ?? []) {
        if (it.x < r.x + r.w && it.x + it.w > r.x && it.y < r.y + r.h && it.y + it.h > r.y)
          seen.add(it)
      }
    })
    return [...seen]
  }
}

/**
 * Texture slots (layers of a texture array) handed out to keys and taken back from the least recently used when full.
 * `touch` marks a key used; `take` gives a key a slot, the evicted key (if any) said so the caller can drop it.
 */
/** Slots a texture array is made with to hold `layer`: a power of two from 32, at most `cap`. */
export const slotsFor = (layer: number, cap: number, min = 32): number =>
  Math.min(cap, Math.max(min, 2 ** Math.ceil(Math.log2(layer + 1))))

/**
 * The slots a `count`-slot array should grow to now that `layer` is written (null: it need not grow yet). It grows
 * once half full, not once full: the copy into the bigger array goes a few layers a frame (LayerCopy), and is done by
 * the time the old one would run out. Never past `cap`.
 */
export function growTo(layer: number, count: number, cap: number, min = 32): number | null {
  const need = slotsFor(layer, cap, min)
  const early = layer + 1 > count / 2 ? Math.min(cap, count * 2) : 0
  const to = Math.max(need, early)
  return to > count ? to : null
}

/** Texture copies (one layer at one mip level each) made per frame while an array grows: a few, never a stall. */
export const COPIES_PER_FRAME = 32

/**
 * An array growing into a bigger one without a stall. Copied all at once, a board of a thousand cards held one frame for
 * a third of a second (each layer and level a copy of its own on the GPU). Instead its layers are copied in order, a few
 * a frame, while the old array is still the one drawn; a picture written meanwhile goes where it must so that, once the
 * copy reaches the old array's last used layer, the new one holds everything and takes over at once.
 */
export class LayerCopy {
  /** Layers copied so far (all below this are in the new array). */
  copied = 0
  /** `from`: the old array's slots. */
  constructor(readonly from: number) {}
  /**
   * Where a picture for `layer` is written: the old array while it is drawn (a layer it holds), the new one too once
   * that layer is copied (a later write would be missed), and a layer past the old array's end in the new one only.
   */
  targets(layer: number): { old: boolean; next: boolean } {
    return { old: layer < this.from, next: layer < this.copied || layer >= this.from }
  }
  /** How many layers to copy this frame, each `levels` copies, within `budget` copies (at least one layer). */
  step(used: number, levels: number, budget = COPIES_PER_FRAME): number {
    return Math.max(0, Math.min(used - this.copied, Math.max(1, Math.floor(budget / levels))))
  }
  /** Whether every layer the old array uses is in the new one. */
  done(used: number): boolean {
    return this.copied >= used
  }
  /** The new array's layers below this have been looked at for clearing (see clearRuns). */
  ready = 0
  /**
   * Runs of the new array's layers that hold nothing yet (`[start, end)`, at most `max` layers in all), from `ready` up.
   * The driver clears every such layer the first time the array is drawn, all at once (150 ms for 2048 small slots):
   * cleared here a few runs a frame instead, it has none left to clear when the array takes over. `ready` moves past
   * them and past layers that hold a picture already.
   */
  clearRuns(
    count: number,
    holds: (layer: number) => boolean,
    max: number
  ): Array<[number, number]> {
    const runs: Array<[number, number]> = []
    let left = max
    while (this.ready < count && left > 0) {
      if (holds(this.ready)) {
        this.ready++
        continue
      }
      const start = this.ready
      while (this.ready < count && left > 0 && !holds(this.ready)) {
        this.ready++
        left--
      }
      runs.push([start, this.ready])
    }
    return runs
  }
  /** Whether the new array has no layer left for the driver to clear. */
  cleared(count: number): boolean {
    return this.ready >= count
  }
}

/**
 * Where a small slot lives: spread over the units in turn, so each unit's array holds a quarter of the slots. Filled one
 * unit at a time, a board of 2048 cards needed one array of 2048 layers, and the driver's set-up of an array that big
 * held a frame for 170 ms; four of 512 cost nothing.
 */
export const smallSlot = (slot: number, units: number): { unit: number; layer: number } => ({
  unit: slot % units,
  layer: Math.floor(slot / units)
})

/**
 * Slots a unit's small array may grow to: enough for the board's cards spread over the units (and a little room for new
 * ones), never more. Doubling early on its own, a board of 2000 cards grew each array to 1024 layers for the 500 it
 * uses, and the driver's set-up of an array that big holds a frame for about 100 ms. At least room for `layer`.
 */
export function smallCap(cards: number, units: number, chunk: number, layer: number): number {
  const per = Math.ceil(cards / units)
  const want = Math.ceil((per + 32) / 32) * 32
  return Math.min(chunk, Math.max(32, want, layer + 1))
}

/** Bytes of zeros written per frame to clear a growing array's empty layers (every level of each). */
export const CLEAR_BYTES_PER_FRAME = 512 * 1024

export class SlotPool<K> {
  private slots = new Map<K, number>()
  private free: number[] = []
  constructor(private n: number) {
    for (let i = n - 1; i >= 0; i--) this.free.push(i)
  }
  get size(): number {
    return this.n
  }
  /** Room for `n` slots: the new ones free, the ones in use keep their numbers. */
  grow(n: number): void {
    for (let i = n - 1; i >= this.n; i--) this.free.push(i)
    this.n = Math.max(this.n, n)
  }
  get(key: K): number | undefined {
    return this.slots.get(key)
  }
  touch(key: K): void {
    const s = this.slots.get(key)
    if (s === undefined) return
    this.slots.delete(key)
    this.slots.set(key, s)
  }
  /** A slot for `key` (its own if it has one); `pinned` keys are never evicted (the ones on screen this frame). */
  take(key: K, pinned?: (k: K) => boolean): { slot: number; evicted: K | null } | null {
    const have = this.slots.get(key)
    if (have !== undefined) {
      this.touch(key)
      return { slot: have, evicted: null }
    }
    const f = this.free.pop()
    if (f !== undefined) {
      this.slots.set(key, f)
      return { slot: f, evicted: null }
    }
    for (const [k, s] of this.slots) {
      if (pinned?.(k)) continue
      this.slots.delete(k)
      this.slots.set(key, s)
      return { slot: s, evicted: k }
    }
    return null
  }
  drop(key: K): void {
    const s = this.slots.get(key)
    if (s === undefined) return
    this.slots.delete(key)
    this.free.push(s)
  }
  get used(): number {
    return this.slots.size
  }
}

/**
 * Where a loading page's icon tile sits on its picture box (board units), as the stylesheet lays it out: a column
 * centred in the box under padding 20 / 18 / 40, the tile (40 px, 4 px below it) then the hidden title and site lines,
 * which keep their room. `lines` is how many lines the title wraps to (1 when unknown).
 */
export function placeholderTile(boxW: number, boxH: number, lines = 1): Rect {
  const TILE = 40
  const GAP = 6
  const TITLE_LINE = 13.5 * 1.3
  const SITE = 15
  const content = TILE + 4 + GAP + TITLE_LINE * Math.max(1, Math.min(4, lines)) + GAP + SITE
  const top = 20 + Math.max(0, (boxH - 20 - 40 - content) / 2)
  return { x: (boxW - TILE) / 2, y: top, w: TILE, h: TILE }
}

/** Below this zoom no card shows words (WORDS_K): what the GPU layer draws looks the same as the card would. */
export const GL_K = 0.4

/** The GPU layer's drawing buffer grows and shrinks in steps of this many device pixels (see bufferSide). */
export const BUFFER_STEP = 256

/**
 * One side of the GPU layer's drawing buffer, in device pixels, for `need` of them on screen: `have` is kept while it
 * covers them with less than two steps to spare, else the nearest step up. Resizing the buffer waits for the graphics
 * process (20-90 ms a time as Panes starts), and the board's box changes size by a pixel or two on every frame of an
 * animation (it opening, the sidebar sliding): the buffer was resized on each of those frames.
 */
export function bufferSide(need: number, have: number, step = BUFFER_STEP): number {
  if (have >= need && have - need < 2 * step) return have
  return Math.max(1, Math.ceil(need / step)) * step
}

/**
 * A pan offset (css px) snapped to a whole device pixel. The layer draws a card's picture from a whole device pixel
 * (exact slots) while its rounded edge follows the view: unsnapped, the slow end of a fling stepped the picture a
 * pixel at a time inside a gliding outline. The board's elements take the same snap, so both layers stay together.
 */
export const snapPx = (v: number, dpr: number): number => Math.round(v * dpr) / dpr
