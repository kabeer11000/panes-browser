/**
 * The colours along the pages' edges, so the active tab can be painted in the colour of the page it flows into (the
 * tab and the page read as one surface, with no rim between them). Main captures a strip a couple of pixels wide at
 * the left of the pages that touch the sidebar and along the top of the pages under the top tabs, and turns each into
 * runs of one colour in window coordinates; the tabs paint the active tab with the run beside it.
 */

/** One stretch of an edge in one colour: window CSS pixels along the edge (y down the left, x along the top), from
 * `from` up to (not including) `to`. */
export interface EdgeRun {
  from: number
  to: number
  color: string
}

/** The runs down the left edge of the pages beside the sidebar, and along the top of the pages under the top tabs. */
export interface PageEdges {
  left: EdgeRun[]
  top: EdgeRun[]
}

export const NO_EDGES: PageEdges = { left: [], top: [] }

/** Colours this close (each channel, 0-255) are one: gradients and anti-aliasing do not split a run. */
const SAME = 6

const hex = (r: number, g: number, b: number): string =>
  '#' + [r, g, b].map((v) => v.toString(16).padStart(2, '0')).join('')

/**
 * Runs from a captured strip. `bgra` is the bitmap Electron gives (BGRA, `w` x `h` device pixels), `scale` the device
 * pixels per CSS pixel, `start` where the strip begins in window CSS pixels. `along` is the way the edge runs: 'y'
 * for a column (each row's colour is its first pixel, the very edge), 'x' for a row along a top edge (each column's
 * colour is its pixel in the first row). A pixel joins the run before it while every channel stays within SAME of the
 * run's first pixel.
 */
export function edgeRuns(
  bgra: Uint8Array,
  w: number,
  h: number,
  scale: number,
  start: number,
  along: 'x' | 'y' = 'y'
): EdgeRun[] {
  const runs: EdgeRun[] = []
  if (w <= 0 || h <= 0 || bgra.length < w * h * 4) return runs
  const n = along === 'y' ? h : w
  const step = along === 'y' ? w * 4 : 4
  let first = 0
  let base = [0, 0, 0]
  for (let k = 0; k <= n; k++) {
    const i = k * step
    const px = k < n ? [bgra[i + 2], bgra[i + 1], bgra[i]] : null
    const same = px && k > first && px.every((v, c) => Math.abs(v - base[c]) <= SAME)
    if (k === 0 && px) {
      base = px
      continue
    }
    if (same) continue
    runs.push({
      from: Math.round((start + first / scale) * 10) / 10,
      to: Math.round((start + k / scale) * 10) / 10,
      color: hex(base[0], base[1], base[2])
    })
    if (px) {
      first = k
      base = px
    }
  }
  return runs
}

/** The colour at window position `at` along the edge, or null when no run covers it. */
export function colorAt(runs: readonly EdgeRun[], at: number): string | null {
  for (const r of runs) if (at >= r.from && at < r.to) return r.color
  return null
}

/**
 * Text on a surface of this colour: dark on a light page, light on a dark one (WCAG relative luminance, split where
 * black and white text have equal contrast). The tab takes the page's colour, so its title must follow it, not the
 * window's theme.
 */
export function inkOn(color: string): 'dark' | 'light' {
  const m = /^#([0-9a-f]{2})([0-9a-f]{2})([0-9a-f]{2})$/i.exec(color)
  if (!m) return 'dark'
  const lin = (h: string): number => {
    const c = parseInt(h, 16) / 255
    return c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4
  }
  const lum = 0.2126 * lin(m[1]) + 0.7152 * lin(m[2]) + 0.0722 * lin(m[3])
  return lum > 0.179 ? 'dark' : 'light'
}

/** Two sets of runs that would paint the same: no need to send the second. */
export function sameRuns(a: readonly EdgeRun[], b: readonly EdgeRun[]): boolean {
  return (
    a.length === b.length &&
    a.every((r, i) => r.from === b[i].from && r.to === b[i].to && r.color === b[i].color)
  )
}

/** Both edges would paint the same. */
export function sameEdges(a: PageEdges, b: PageEdges): boolean {
  return sameRuns(a.left, b.left) && sameRuns(a.top, b.top)
}
