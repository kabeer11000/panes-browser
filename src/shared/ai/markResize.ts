import type { Box } from './canvas'

/** A drawing's box and its turn (degrees about its middle), as a resize starts. */
export interface TurnedBox extends Box {
  rot?: number
}

/**
 * A drawing's new box after its `dir` side or corner ('n', 'se', ...) was dragged by `dx`, `dy` (board units, on the
 * board's axes). A turned drawing resizes along its own axes, and the side or corner across from the one dragged
 * stays where it was on the board. `aspect` (Shift on a corner) keeps its proportions. Sizes stop at `min`.
 */
export function resizeTurned(
  b: TurnedBox,
  dir: string,
  dx: number,
  dy: number,
  o: { min: number; aspect?: boolean }
): Box {
  const a = ((b.rot ?? 0) * Math.PI) / 180
  const cos = Math.cos(a)
  const sin = Math.sin(a)
  // the pointer's move along the drawing's own axes
  const lx = dx * cos + dy * sin
  const ly = -dx * sin + dy * cos
  const sx = dir.includes('e') ? 1 : dir.includes('w') ? -1 : 0
  const sy = dir.includes('s') ? 1 : dir.includes('n') ? -1 : 0
  let w = sx ? Math.max(o.min, b.w + sx * lx) : b.w
  let h = sy ? Math.max(o.min, b.h + sy * ly) : b.h
  if (o.aspect && sx && sy && b.w > 0 && b.h > 0) {
    const f = Math.max(w / b.w, h / b.h)
    w = Math.max(o.min, b.w * f)
    h = Math.max(o.min, b.h * f)
  }
  // the middle moves by half the growth, toward the side dragged, along the drawing's axes
  const mx = (sx * (w - b.w)) / 2
  const my = (sy * (h - b.h)) / 2
  const cx = b.x + b.w / 2 + mx * cos - my * sin
  const cy = b.y + b.h / 2 + mx * sin + my * cos
  return { x: cx - w / 2, y: cy - h / 2, w, h }
}

/** The angle of a point about a middle, in degrees (0 along +x, clockwise on screen). */
export const angleAbout = (cx: number, cy: number, x: number, y: number): number =>
  (Math.atan2(y - cy, x - cx) * 180) / Math.PI
