/**
 * The GPU layer's instances (renderer/src/canvas/farGl.ts) as the floats it sends to the graphics card, and which of
 * them changed: hovering a card, selecting one or a picture landing changes a few instances of thousands, and only
 * those few are sent again.
 */
import type { Rgba } from './farView'

/**
 * Floats per instance: rect 4, radius 1, fill 4, ring 4, ring width 1, texture unit 1, layer 1, shadow 1, flags 1,
 * the share of the slot the picture fills 2, the title row 1.
 */
export const STRIDE = 21

/** Flag bits (the instance's flags float). */
export const ASLEEP = 1
export const SELECTED = 2
export const DIM = 4
/** Not drawn: its element shows it now (the instance keeps its place, so nothing after it moves). */
export const HIDDEN = 8

export interface FarInstance {
  x: number
  y: number
  w: number
  h: number
  radius: number
  fill: Rgba
  ring?: Rgba
  ringW?: number
  /** Which texture array (0..units-1), or -1 for a plain fill. */
  unit: number
  layer: number
  /** The share of its slot the picture fills (a large slot holds it at its size on screen, from the top left). */
  uvW?: number
  uvH?: number
  shadow: boolean
  asleep: boolean
  /** In a selection of several: the selection's outline round it, a screen pixel wide at any zoom. */
  selected?: boolean
  /** Not found by quick find: faded to the layer's `dim`. */
  dim?: boolean
  /** Not drawn (its element shows it). */
  hidden?: boolean
  /** The title row under the box (board px), its words in the slot below the picture; 0: none. */
  under?: number
}

export const flagsOf = (it: FarInstance): number =>
  (it.asleep ? ASLEEP : 0) +
  (it.selected ? SELECTED : 0) +
  (it.dim ? DIM : 0) +
  (it.hidden ? HIDDEN : 0)

const NO_RING: Rgba = [0, 0, 0, 0]

/** One float into place; whether it differs from what was there (compared as stored, after float32 rounding). */
const put = (d: Float32Array, k: number, v: number): boolean => {
  const f = Math.fround(v)
  if (d[k] === f) return false
  d[k] = f
  return true
}

/** Instance `i` into `d` (as floats, see STRIDE); whether anything in it changed. */
export function packInstance(d: Float32Array, i: number, it: FarInstance): boolean {
  const o = i * STRIDE
  const r = it.ring ?? NO_RING
  let changed = put(d, o, it.x)
  changed = put(d, o + 1, it.y) || changed
  changed = put(d, o + 2, it.w) || changed
  changed = put(d, o + 3, it.h) || changed
  changed = put(d, o + 4, it.radius) || changed
  changed = put(d, o + 5, it.fill[0]) || changed
  changed = put(d, o + 6, it.fill[1]) || changed
  changed = put(d, o + 7, it.fill[2]) || changed
  changed = put(d, o + 8, it.fill[3]) || changed
  changed = put(d, o + 9, r[0]) || changed
  changed = put(d, o + 10, r[1]) || changed
  changed = put(d, o + 11, r[2]) || changed
  changed = put(d, o + 12, r[3]) || changed
  changed = put(d, o + 13, it.ringW ?? 0) || changed
  changed = put(d, o + 14, it.unit) || changed
  changed = put(d, o + 15, it.layer) || changed
  changed = put(d, o + 16, it.shadow ? 1 : 0) || changed
  changed = put(d, o + 17, flagsOf(it)) || changed
  changed = put(d, o + 18, it.uvW ?? 1) || changed
  changed = put(d, o + 19, it.uvH ?? 1) || changed
  changed = put(d, o + 20, it.under ?? 0) || changed
  return changed
}

/**
 * The spans of the buffer to send for these changed instances (sorted, each [first, last] inclusive): neighbours
 * closer than `gap` instances share a span, as one larger upload costs less than many small ones.
 */
export function spansOf(changed: readonly number[], gap: number): Array<[number, number]> {
  if (!changed.length) return []
  const s = [...changed].sort((a, b) => a - b)
  const out: Array<[number, number]> = []
  let lo = s[0]
  let hi = s[0]
  for (let k = 1; k < s.length; k++) {
    const i = s[k]
    if (i - hi <= gap) hi = Math.max(hi, i)
    else {
      out.push([lo, hi])
      lo = i
      hi = i
    }
  }
  out.push([lo, hi])
  return out
}
