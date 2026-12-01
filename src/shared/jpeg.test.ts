import { describe, expect, test } from 'bun:test'
import { decode } from 'jpeg-js'
import { bitmapSize, encodeJpeg, encodeOutputs, heightFor, quantTable, resizePixels } from './jpeg'

/** A page-like picture in BGRA: a light background with a colour ramp, dark 4px text-like strokes, a coloured box. */
function page(w: number, h: number): Uint8Array {
  const px = new Uint8Array(w * h * 4)
  for (let y = 0; y < h; y++)
    for (let x = 0; x < w; x++) {
      const i = (y * w + x) * 4
      const text = y % 20 < 12 && ((x >> 2) * 7 + (y >> 2) * 3) % 11 < 5 && x % 400 < 300
      const box = x > w * 0.6 && y > h * 0.5
      const [r, g, b] = text
        ? [20, 20, 20]
        : box
          ? [30, 120, 220]
          : [250, 248 - (y & 15), (x * 255) / w]
      px[i] = b
      px[i + 1] = g
      px[i + 2] = r
      px[i + 3] = 255
    }
  return px
}

/** Peak signal to noise of a decoded RGBA picture against the BGRA original, in dB. */
function psnr(bgra: Uint8Array, rgba: Uint8Array): number {
  let se = 0
  let n = 0
  for (let i = 0; i < bgra.length; i += 4)
    for (let c = 0; c < 3; c++) {
      const d = bgra[i + 2 - c] - rgba[i + c]
      se += d * d
      n++
    }
  return se === 0 ? Infinity : 10 * Math.log10((255 * 255) / (se / n))
}

describe('encodeJpeg', () => {
  test('decodes to the picture it was given, at its size', () => {
    const px = page(320, 200)
    const out = decode(encodeJpeg(px, 320, 200, 90), { useTArray: true })
    expect(out.width).toBe(320)
    expect(out.height).toBe(200)
    expect(psnr(px, out.data)).toBeGreaterThan(30)
  })

  test('sizes that are not whole blocks (edges repeat), down to one pixel', () => {
    for (const [w, h] of [
      [1, 1],
      [17, 9],
      [33, 65],
      [250, 7]
    ]) {
      const px = page(w, h)
      const out = decode(encodeJpeg(px, w, h, 85), { useTArray: true })
      expect([out.width, out.height]).toEqual([w, h])
      // lower than above: in so few pixels, the colour box's edge (colour at half resolution, 4:2:0) weighs more
      expect(psnr(px, out.data)).toBeGreaterThan(20)
    }
  })

  test('higher quality is closer and bigger', () => {
    const px = page(256, 160)
    const lo = encodeJpeg(px, 256, 160, 40)
    const hi = encodeJpeg(px, 256, 160, 95)
    expect(hi.length).toBeGreaterThan(lo.length)
    expect(psnr(px, decode(hi, { useTArray: true }).data)).toBeGreaterThan(
      psnr(px, decode(lo, { useTArray: true }).data)
    )
  })

  test('a flat grey picture comes back nearly exact, even at quality 100 (no coefficient overflows)', () => {
    for (const q of [1, 50, 100]) {
      const px = new Uint8Array(64 * 48 * 4).fill(128)
      const out = decode(encodeJpeg(px, 64, 48, q), { useTArray: true })
      expect(psnr(px, out.data)).toBeGreaterThan(40)
    }
  })

  test('the hardest picture (a pixel checkerboard of extremes) still decodes at quality 100', () => {
    const w = 48
    const h = 32
    const px = new Uint8Array(w * h * 4)
    for (let i = 0; i < w * h; i++) {
      const on = ((i % w) + Math.floor(i / w)) % 2 === 0
      px.fill(on ? 255 : 0, i * 4, i * 4 + 3)
      px[i * 4 + 3] = 255
    }
    const out = decode(encodeJpeg(px, w, h, 100), { useTArray: true })
    expect(out.width).toBe(w)
  })

  test('RGBA input reads the channels the other way round', () => {
    const bgra = page(64, 64)
    const rgba = new Uint8Array(bgra)
    for (let i = 0; i < rgba.length; i += 4) [rgba[i], rgba[i + 2]] = [bgra[i + 2], bgra[i]]
    expect(encodeJpeg(rgba, 64, 64, 80, 'rgba')).toEqual(encodeJpeg(bgra, 64, 64, 80, 'bgra'))
  })

  test('refuses what it cannot encode', () => {
    expect(() => encodeJpeg(new Uint8Array(0), 0, 10, 80)).toThrow()
    expect(() => encodeJpeg(new Uint8Array(16), 4, 4, 80)).toThrow()
  })

  test('starts and ends as a JPEG, with the stream byte-stuffed', () => {
    const out = encodeJpeg(page(100, 60), 100, 60, 80)
    expect([out[0], out[1]]).toEqual([0xff, 0xd8])
    expect([out[out.length - 2], out[out.length - 1]]).toEqual([0xff, 0xd9])
    // after the scan header, every 0xFF is followed by a stuffed 0 (until the end marker)
    let sos = 2
    while (!(out[sos] === 0xff && out[sos + 1] === 0xda)) sos++
    const scan = sos + 2 + ((out[sos + 2] << 8) | out[sos + 3])
    for (let i = scan; i < out.length - 2; i++) if (out[i] === 0xff) expect(out[i + 1]).toBe(0)
  })
})

describe('quantTable', () => {
  test("libjpeg's scaling: 50 is the standard table, 100 all ones", () => {
    const std = Array.from({ length: 64 }, (_, i) => i + 1)
    expect([...quantTable(std, 50)].sort((a, b) => a - b)).toEqual(std)
    expect([...quantTable(std, 100)]).toEqual(Array(64).fill(1))
    expect(Math.max(...quantTable([255, ...Array(63).fill(255)], 1))).toBe(255)
  })
})

describe('resizePixels', () => {
  test('a flat colour stays that colour, shrunk or grown', () => {
    const px = new Uint8Array(37 * 23 * 4)
    for (let i = 0; i < px.length; i += 4) px.set([10, 200, 90, 255], i)
    for (const [w, h] of [
      [10, 6],
      [80, 50],
      [37, 1]
    ]) {
      const out = resizePixels(px, 37, 23, w, h)
      expect(out.length).toBe(w * h * 4)
      for (let i = 0; i < out.length; i += 4)
        expect([out[i], out[i + 1], out[i + 2], out[i + 3]]).toEqual([10, 200, 90, 255])
    }
  })

  test('halving averages each 2x2 square', () => {
    const px = Uint8Array.from([
      0, 0, 0, 0, 100, 100, 100, 100, 200, 200, 200, 200, 100, 100, 100, 100
    ])
    expect([...resizePixels(px, 2, 2, 1, 1)]).toEqual([100, 100, 100, 100])
  })

  test('the same size is the same pixels', () => {
    const px = page(8, 8)
    expect(resizePixels(px, 8, 8, 8, 8)).toBe(px)
  })
})

describe('heightFor and bitmapSize', () => {
  test('the shape is kept, rounded, never zero', () => {
    expect(heightFor(1920, 1080, 400)).toBe(225)
    expect(heightFor(1000, 333, 500)).toBe(167)
    expect(heightFor(4000, 1, 10)).toBe(1)
  })

  test('a 1x bitmap is its own size; a scaled one is found from its byte count', () => {
    expect(bitmapSize(800 * 500 * 4, 800, 500)).toEqual({ width: 800, height: 500 })
    expect(bitmapSize(1200 * 750 * 4, 800, 500)).toEqual({ width: 1200, height: 750 })
    expect(bitmapSize(1000, 800, 500)).toBeNull()
    expect(bitmapSize(0, 800, 500)).toBeNull()
    expect(bitmapSize(16, 0, 0)).toBeNull()
  })
})

describe('encodeOutputs', () => {
  test('each output at its width and quality, from one bitmap', () => {
    const px = page(400, 250)
    const [full, small, same] = encodeOutputs(px, 400, 250, [
      { quality: 82 },
      { quality: 70, width: 160 },
      { quality: 70, width: 400 }
    ])
    const a = decode(full, { useTArray: true })
    const b = decode(small, { useTArray: true })
    const c = decode(same, { useTArray: true })
    expect([a.width, a.height]).toEqual([400, 250])
    expect([b.width, b.height]).toEqual([160, 100])
    expect([c.width, c.height]).toEqual([400, 250])
  })
})
