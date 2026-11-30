import { describe, expect, test } from 'bun:test'
import { colorAt, edgeRuns, inkOn, NO_EDGES, sameEdges, sameRuns } from './edgeColor'

/** A BGRA column `w` wide from one [r, g, b] per row. */
function column(rows: number[][], w = 2): Uint8Array {
  const out = new Uint8Array(rows.length * w * 4)
  rows.forEach(([r, g, b], y) => {
    for (let x = 0; x < w; x++) out.set([b, g, r, 255], (y * w + x) * 4)
  })
  return out
}

describe('edgeRuns', () => {
  test('one colour down the whole edge is one run, placed in the window', () => {
    const rows = Array.from({ length: 10 }, () => [255, 255, 255])
    expect(edgeRuns(column(rows), 2, 10, 1, 40)).toEqual([{ from: 40, to: 50, color: '#ffffff' }])
  })

  test('a dark header over a white page gives two runs, in CSS pixels at scale 2', () => {
    const rows = [...Array(4).fill([20, 20, 30]), ...Array(6).fill([255, 255, 255])]
    expect(edgeRuns(column(rows), 2, 10, 2, 0)).toEqual([
      { from: 0, to: 2, color: '#14141e' },
      { from: 2, to: 5, color: '#ffffff' }
    ])
  })

  test('a soft gradient stays one run; a real change splits it', () => {
    const rows = [
      [250, 250, 250],
      [252, 252, 252],
      [255, 255, 255],
      [0, 120, 255]
    ]
    const runs = edgeRuns(column(rows), 2, 4, 1, 0)
    expect(runs.map((r) => r.color)).toEqual(['#fafafa', '#0078ff'])
  })

  test('along a top edge: a row of pixels, placed from the left of the page in the window', () => {
    // a 6-pixel row, 2 rows tall at scale 2: two panes' colours side by side, the strip starting at x 100
    const w = 6
    const px = [...Array(4).fill([31, 138, 76]), ...Array(2).fill([24, 26, 31])]
    const out = new Uint8Array(w * 2 * 4)
    for (let y = 0; y < 2; y++)
      px.forEach(([r, g, b], x) => out.set([b, g, r, 255], (y * w + x) * 4))
    expect(edgeRuns(out, w, 2, 2, 100, 'x')).toEqual([
      { from: 100, to: 102, color: '#1f8a4c' },
      { from: 102, to: 103, color: '#181a1f' }
    ])
  })

  test('nothing for an empty or short capture', () => {
    expect(edgeRuns(new Uint8Array(0), 2, 0, 1, 0)).toEqual([])
    expect(edgeRuns(new Uint8Array(4), 2, 10, 1, 0)).toEqual([])
  })
})

describe('colorAt', () => {
  const runs = [
    { from: 0, to: 50, color: '#111111' },
    { from: 50, to: 400, color: '#ffffff' }
  ]
  test('the run covering the height', () => {
    expect(colorAt(runs, 10)).toBe('#111111')
    expect(colorAt(runs, 50)).toBe('#ffffff')
  })
  test('null outside every run', () => {
    expect(colorAt(runs, 400)).toBeNull()
    expect(colorAt([], 10)).toBeNull()
  })
})

describe('sameEdges', () => {
  test('both edges must agree', () => {
    const run = [{ from: 0, to: 10, color: '#fff' }]
    expect(sameEdges(NO_EDGES, { left: [], top: [] })).toBe(true)
    expect(sameEdges({ left: run, top: [] }, { left: run, top: [] })).toBe(true)
    expect(sameEdges({ left: run, top: [] }, { left: run, top: run })).toBe(false)
  })
})

describe('sameRuns', () => {
  test('equal runs, and a changed colour', () => {
    const a = [{ from: 0, to: 10, color: '#fff' }]
    expect(sameRuns(a, [{ from: 0, to: 10, color: '#fff' }])).toBe(true)
    expect(sameRuns(a, [{ from: 0, to: 10, color: '#000' }])).toBe(false)
    expect(sameRuns(a, [])).toBe(false)
  })
})

describe('inkOn', () => {
  test('dark text on light pages, light text on dark ones', () => {
    expect(inkOn('#ffffff')).toBe('dark')
    expect(inkOn('#f3efe6')).toBe('dark')
    expect(inkOn('#0f0f12')).toBe('light')
    expect(inkOn('#0b57d0')).toBe('light')
    expect(inkOn('#ffd166')).toBe('dark')
  })
  test('anything unreadable counts as dark ink (the usual light page)', () => {
    expect(inkOn('nonsense')).toBe('dark')
  })
})
