import { describe, expect, test } from 'bun:test'
import {
  boxOf,
  boxPolygon,
  cleanPts,
  inPolygon,
  INK_MAX,
  isTap,
  LoopGesture,
  multipartFile,
  scalePts
} from './circle'

describe('lasso geometry', () => {
  test('box around points', () => {
    expect(
      boxOf([
        { x: 5, y: 9 },
        { x: 1, y: 20 },
        { x: 8, y: 2 }
      ])
    ).toEqual({ x: 1, y: 2, width: 7, height: 18 })
    expect(boxOf([])).toEqual({ x: 0, y: 0, width: 0, height: 0 })
  })
  test('a tiny stroke is a tap', () => {
    expect(
      isTap([
        { x: 10, y: 10 },
        { x: 14, y: 12 }
      ])
    ).toBe(true)
    expect(
      isTap([
        { x: 10, y: 10 },
        { x: 60, y: 12 }
      ])
    ).toBe(false)
  })
  test('inside a polygon, including a concave one', () => {
    const square = boxPolygon({ x: 0, y: 0, width: 10, height: 10 })
    expect(inPolygon({ x: 5, y: 5 }, square)).toBe(true)
    expect(inPolygon({ x: 15, y: 5 }, square)).toBe(false)
    // a U shape: the gap in the middle is outside
    const u = [
      { x: 0, y: 0 },
      { x: 3, y: 0 },
      { x: 3, y: 7 },
      { x: 7, y: 7 },
      { x: 7, y: 0 },
      { x: 10, y: 0 },
      { x: 10, y: 10 },
      { x: 0, y: 10 }
    ]
    expect(inPolygon({ x: 5, y: 3 }, u)).toBe(false)
    expect(inPolygon({ x: 1, y: 3 }, u)).toBe(true)
    expect(inPolygon({ x: 5, y: 9 }, u)).toBe(true)
  })
  test('screen points become page points at the page zoom', () => {
    expect(scalePts([{ x: 150, y: 300 }], 1 / 1.5)).toEqual([{ x: 100, y: 200 }])
  })
})

describe('upload body', () => {
  test('one file field, framed by the boundary', () => {
    const body = new TextDecoder().decode(
      multipartFile('encoded_image', 'a.jpg', 'image/jpeg', new Uint8Array([65, 66]), 'XYZ')
    )
    expect(body).toBe(
      '--XYZ\r\nContent-Disposition: form-data; name="encoded_image"; filename="a.jpg"\r\n' +
        'Content-Type: image/jpeg\r\n\r\nAB\r\n--XYZ--\r\n'
    )
  })
})

describe('LoopGesture', () => {
  const ring = (cx: number, cy: number, r: number, n = 24): Array<{ x: number; y: number }> =>
    Array.from({ length: n + 1 }, (_, i) => ({
      x: cx + r * Math.cos((i / n) * 2 * Math.PI),
      y: cy + r * Math.sin((i / n) * 2 * Math.PI)
    }))

  test('a right-click that barely moves stays a right-click', () => {
    const g = new LoopGesture()
    g.start({ x: 100, y: 100 })
    expect(g.move({ x: 103, y: 102 })).toBe('none')
    expect(g.drawing).toBe(false)
    expect(g.end().loop).toBe(false)
  })

  test('moving off far enough begins drawing once, then draws', () => {
    const g = new LoopGesture()
    g.start({ x: 0, y: 0 })
    expect(g.move({ x: 5, y: 0 })).toBe('none')
    expect(g.move({ x: 20, y: 0 })).toBe('begin')
    expect(g.move({ x: 30, y: 5 })).toBe('draw')
  })

  test('a loop round something is circle to interact', () => {
    const g = new LoopGesture()
    const [first, ...rest] = ring(200, 200, 40)
    g.start(first)
    for (const p of rest) g.move(p)
    const r = g.end()
    expect(r.loop).toBe(true)
    expect(r.pts.length).toBe(25)
  })

  test('a short flick, or a long straight line, is not a loop', () => {
    const flick = new LoopGesture()
    flick.start({ x: 0, y: 0 })
    flick.move({ x: 40, y: 10 })
    expect(flick.end().loop).toBe(false)
    const line = new LoopGesture()
    line.start({ x: 0, y: 0 })
    for (let x = 10; x <= 300; x += 10) line.move({ x, y: 2 })
    expect(line.end().loop).toBe(false)
  })

  test('moves before a start, or after the end, do nothing', () => {
    const g = new LoopGesture()
    expect(g.move({ x: 50, y: 50 })).toBe('none')
    g.start({ x: 0, y: 0 })
    g.move({ x: 50, y: 0 })
    g.end()
    expect(g.move({ x: 90, y: 0 })).toBe('none')
    expect(g.drawing).toBe(false)
  })
})

describe('cleanPts', () => {
  test('points with finite numbers pass, copied bare', () => {
    expect(cleanPts([{ x: 1, y: 2, extra: 'x' }])).toEqual([{ x: 1, y: 2 }])
  })

  test('anything else from a page is refused whole', () => {
    expect(cleanPts(null)).toBeNull()
    expect(cleanPts([])).toBeNull()
    expect(cleanPts('pts')).toBeNull()
    expect(
      cleanPts([
        { x: 1, y: 2 },
        { x: NaN, y: 0 }
      ])
    ).toBeNull()
    expect(cleanPts([{ x: 1, y: Infinity }])).toBeNull()
    expect(cleanPts([{ x: '1', y: 2 }])).toBeNull()
    expect(cleanPts([null])).toBeNull()
    expect(cleanPts(Array.from({ length: INK_MAX + 1 }, () => ({ x: 0, y: 0 })))).toBeNull()
  })
})
