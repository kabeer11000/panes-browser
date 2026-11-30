/**
 * The colours down a page's left edge, so the sidebar's active tab can be painted in the colour of the page it flows
 * into (the tab and the page read as one surface, with no rim between them). Main captures a column a couple of
 * pixels wide at the left of each page that touches the sidebar and turns it into runs of one colour, in window
 * coordinates; the sidebar paints its active tab with the run at the tab's height.
 */

/** One stretch of the edge in one colour: window CSS pixels, from y0 up to (not including) y1. */
export interface EdgeRun {
  y0: number
  y1: number
  color: string
}

/** Colours this close (each channel, 0-255) are one: gradients and anti-aliasing do not split a run. */
const SAME = 6

const hex = (r: number, g: number, b: number): string =>
  '#' + [r, g, b].map((v) => v.toString(16).padStart(2, '0')).join('')

/**
 * Runs from a captured column. `bgra` is the bitmap Electron gives (BGRA, `w` x `h` device pixels), `scale` the
 * device pixels per CSS pixel, `top` the column's top in window CSS pixels. Each row's colour is its first pixel
 * (the very edge); a row joins the run above while every channel stays within SAME of the run's first row.
 */
export function edgeRuns(
  bgra: Uint8Array,
  w: number,
  h: number,
  scale: number,
  top: number
): EdgeRun[] {
  const runs: EdgeRun[] = []
  if (w <= 0 || h <= 0 || bgra.length < w * h * 4) return runs
  let start = 0
  let base = [0, 0, 0]
  for (let row = 0; row <= h; row++) {
    const i = row * w * 4
    const px = row < h ? [bgra[i + 2], bgra[i + 1], bgra[i]] : null
    const same = px && row > start && px.every((v, k) => Math.abs(v - base[k]) <= SAME)
    if (row === 0 && px) {
      base = px
      continue
    }
    if (same) continue
    runs.push({
      y0: Math.round((top + start / scale) * 10) / 10,
      y1: Math.round((top + row / scale) * 10) / 10,
      color: hex(base[0], base[1], base[2])
    })
    if (px) {
      start = row
      base = px
    }
  }
  return runs
}

/** The colour at window height `y`, or null when no run covers it. */
export function colorAt(runs: readonly EdgeRun[], y: number): string | null {
  for (const r of runs) if (y >= r.y0 && y < r.y1) return r.color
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
    a.every((r, i) => r.y0 === b[i].y0 && r.y1 === b[i].y1 && r.color === b[i].color)
  )
}
