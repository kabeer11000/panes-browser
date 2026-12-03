import { cosine } from '../cluster'
import { fallbackName } from '../grouping'
import {
  type Box,
  CANVAS_THRESHOLD,
  CARD_H,
  CARD_W,
  FRAME_GAP,
  GAP,
  type Group,
  HEAD,
  MAX_COLS,
  PAD,
  ROW_GAP,
  type TabLite,
  type Viewport
} from './model'

// ---- geometry ----

export const intersects = (a: Box, b: Box, gap = 0): boolean =>
  a.x < b.x + b.w + gap && b.x < a.x + a.w + gap && a.y < b.y + b.h + gap && b.y < a.y + a.h + gap

export const cardBox = (c: { x: number; y: number; w?: number; h?: number }): Box => ({
  x: c.x,
  y: c.y,
  w: c.w ?? CARD_W,
  h: c.h ?? CARD_H
})

export const contains = (b: Box, px: number, py: number): boolean =>
  px >= b.x && px <= b.x + b.w && py >= b.y && py <= b.y + b.h

export const boundsOf = (boxes: Box[]): Box | null => {
  if (boxes.length === 0) return null
  let x0 = Infinity
  let y0 = Infinity
  let x1 = -Infinity
  let y1 = -Infinity
  for (const b of boxes) {
    x0 = Math.min(x0, b.x)
    y0 = Math.min(y0, b.y)
    x1 = Math.max(x1, b.x + b.w)
    y1 = Math.max(y1, b.y + b.h)
  }
  return { x: x0, y: y0, w: x1 - x0, h: y1 - y0 }
}

/** The view that shows `box` inside a window of vw by vh with `pad` around it, never zoomed in past `maxK`. */
export function fitView(box: Box | null, vw: number, vh: number, pad = 64, maxK = 1): Viewport {
  if (!box || vw <= 0 || vh <= 0) return { x: vw / 2, y: vh / 2, k: 1 }
  const k = Math.min(maxK, Math.max(0.05, Math.min((vw - pad * 2) / box.w, (vh - pad * 2) / box.h)))
  return { k, x: vw / 2 - (box.x + box.w / 2) * k, y: vh / 2 - (box.y + box.h / 2) * k }
}

export const gridCols = (n: number): number =>
  Math.min(MAX_COLS, Math.max(1, Math.ceil(Math.sqrt(0.9 * n))))

export function frameBox(n: number, cols = gridCols(n)): { w: number; h: number } {
  const rows = Math.max(1, Math.ceil(n / cols))
  return {
    w: PAD * 2 + cols * CARD_W + (cols - 1) * GAP,
    h: HEAD + rows * CARD_H + (rows - 1) * ROW_GAP + PAD
  }
}

export const colsOf = (f: Box): number =>
  Math.max(1, Math.floor((f.w - PAD * 2 + GAP) / (CARD_W + GAP)))

/** Top-left of the i-th card slot of a frame. */
export function slotAt(f: Box, i: number): { x: number; y: number } {
  const cols = colsOf(f)
  return {
    x: f.x + PAD + (i % cols) * (CARD_W + GAP),
    y: f.y + HEAD + Math.floor(i / cols) * (CARD_H + ROW_GAP)
  }
}

export const rowsHeight = (rows: number): number =>
  HEAD + rows * CARD_H + (rows - 1) * ROW_GAP + PAD

/**
 * A spot for a box of `size` near `near` where it touches none of `obstacles` (with `gap` between). Looks outward
 * in steps; the order of candidates is fixed, so the answer is too.
 */
export function freeSpot(
  size: { w: number; h: number },
  obstacles: Box[],
  near: { x: number; y: number },
  gap = FRAME_GAP / 2
): { x: number; y: number } {
  const free = (x: number, y: number): boolean =>
    !obstacles.some((o) => intersects({ x, y, w: size.w, h: size.h }, o, gap))
  if (free(near.x, near.y)) return { x: near.x, y: near.y }
  const step = 48
  for (let r = 1; r <= 60; r++) {
    const ring: Array<{ x: number; y: number; d: number }> = []
    for (let i = -r; i <= r; i++) {
      for (const [dx, dy] of [
        [i, -r],
        [i, r],
        [-r, i],
        [r, i]
      ]) {
        ring.push({ x: near.x + dx * step, y: near.y + dy * step, d: dx * dx + dy * dy })
      }
    }
    ring.sort((a, b) => a.d - b.d || a.y - b.y || a.x - b.x)
    const hit = ring.find((p) => free(p.x, p.y))
    if (hit) return { x: hit.x, y: hit.y }
  }
  const b = boundsOf(obstacles)
  return { x: near.x, y: b ? b.y + b.h + gap : near.y }
}

/**
 * Boxes in rows, left to right, wrapping at `rowWidth`, stepping round `obstacles`. Nothing overlaps anything.
 * Returns the top-left of each item by id.
 */
export function packShelves(
  items: Array<{ id: string; w: number; h: number }>,
  obstacles: Box[],
  origin: { x: number; y: number },
  rowWidth: number
): Map<string, { x: number; y: number }> {
  const out = new Map<string, { x: number; y: number }>()
  const placed: Box[] = [...obstacles]
  let x = origin.x
  let y = origin.y
  let rowH = 0
  for (const it of items) {
    for (let guard = 0; guard < 5000; guard++) {
      if (x > origin.x && x + it.w > origin.x + rowWidth) {
        x = origin.x
        y += Math.max(rowH, 8) + FRAME_GAP
        rowH = 0
      }
      const hit = placed.find((p) => intersects({ x, y, w: it.w, h: it.h }, p, FRAME_GAP / 2))
      if (!hit) break
      x = hit.x + hit.w + FRAME_GAP
    }
    out.set(it.id, { x, y })
    placed.push({ x, y, w: it.w, h: it.h })
    x += it.w + FRAME_GAP
    rowH = Math.max(rowH, it.h)
  }
  return out
}

// ---- what may be clustered ----

/** The tabs that may be sent to the embedding index and clustering: never private or Tor, only web pages. */
export const clusterable = <T extends TabLite>(tabs: T[]): T[] =>
  tabs.filter((t) => !t.private && /^https?:/i.test(t.url))

export const hostOf = (url: string): string => {
  try {
    return new URL(url).hostname.replace(/^www\./, '')
  } catch {
    return ''
  }
}

/** Without a model: tabs on the same site together (two or more), named after it. */
export function hostClusters(tabs: TabLite[], minSize = 2): Group[] {
  const byHost = new Map<string, number[]>()
  for (const t of clusterable(tabs)) {
    const h = hostOf(t.url)
    if (h) byHost.set(h, [...(byHost.get(h) ?? []), t.id])
  }
  return [...byHost]
    .filter(([, ids]) => ids.length >= minSize)
    .map(([h, ids]) => ({ name: fallbackName([`https://${h}`]), ids }))
    .sort((a, b) => b.ids.length - a.ids.length || a.ids[0] - b.ids[0])
}

/** The unit-length average of some unit vectors (null for none). */
export function centroid(vecs: ArrayLike<number>[]): Float32Array | null {
  if (vecs.length === 0) return null
  const out = new Float32Array(vecs[0].length)
  for (const v of vecs) for (let i = 0; i < out.length; i++) out[i] += v[i]
  let n = 0
  for (const x of out) n += x * x
  n = Math.sqrt(n)
  if (n > 0) for (let i = 0; i < out.length; i++) out[i] /= n
  return out
}

/** The frame whose centre of meaning is closest to `vec`, if close enough; otherwise null (it goes to Other). */
export function assignByCentroid(
  vec: ArrayLike<number>,
  frames: Array<{ id: string; vectors: ArrayLike<number>[] }>,
  threshold = CANVAS_THRESHOLD
): string | null {
  let best: string | null = null
  let bestScore = -Infinity
  for (const f of frames) {
    const c = centroid(f.vectors)
    if (!c) continue
    const s = cosine(vec, c)
    if (s >= threshold && s > bestScore) {
      best = f.id
      bestScore = s
    }
  }
  return best
}
