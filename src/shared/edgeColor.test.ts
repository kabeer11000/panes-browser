import { describe, expect, test } from 'bun:test'
import { colorAt, edgeRuns, inkOn, sameRuns } from './edgeColor'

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
    expect(edgeRuns(column(rows), 2, 10, 1, 40)).toEqual([{ y0: 40, y1: 50, color: '#ffffff' }])
  })

  test('a dark header over a white page gives two runs, in CSS pixels at scale 2', () => {
    const rows = [...Array(4).fill([20, 20, 30]), ...Array(6).fill([255, 255, 255])]
    expect(edgeRuns(column(rows), 2, 10, 2, 0)).toEqual([
      { y0: 0, y1: 2, color: '#14141e' },
      { y0: 2, y1: 5, color: '#ffffff' }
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

  test('nothing for an empty or short capture', () => {
    expect(edgeRuns(new Uint8Array(0), 2, 0, 1, 0)).toEqual([])
    expect(edgeRuns(new Uint8Array(4), 2, 10, 1, 0)).toEqual([])
  })
})

describe('colorAt', () => {
  const runs = [
    { y0: 0, y1: 50, color: '#111111' },
    { y0: 50, y1: 400, color: '#ffffff' }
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

describe('sameRuns', () => {
  test('equal runs, and a changed colour', () => {
    const a = [{ y0: 0, y1: 10, color: '#fff' }]
    expect(sameRuns(a, [{ y0: 0, y1: 10, color: '#fff' }])).toBe(true)
    expect(sameRuns(a, [{ y0: 0, y1: 10, color: '#000' }])).toBe(false)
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
