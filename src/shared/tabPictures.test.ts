import { describe, expect, test } from 'bun:test'
import { jpegSize, PicFolder, smallWidth, SMALL_MAX, SMALL_MIN, thumbAddress } from './tabPictures'

/** A JPEG's headers up to its frame header (no picture data: jpegSize never reads past it). */
const jpeg = (width: number, height: number, sof = 0xc0, extra: number[] = []): Uint8Array =>
  new Uint8Array([
    0xff,
    0xd8,
    // APP0 (JFIF), 16 bytes long
    0xff,
    0xe0,
    0x00,
    0x10,
    ...Array.from({ length: 14 }, () => 0),
    ...extra,
    // the frame header
    0xff,
    sof,
    0x00,
    0x11,
    0x08,
    height >> 8,
    height & 0xff,
    width >> 8,
    width & 0xff,
    0x03,
    ...Array.from({ length: 9 }, () => 0)
  ])

describe('jpegSize', () => {
  test('reads the frame header past other segments', () => {
    expect(jpegSize(jpeg(480, 300))).toEqual({ width: 480, height: 300 })
    expect(jpegSize(jpeg(3840, 2160))).toEqual({ width: 3840, height: 2160 })
  })

  test('progressive frames too', () => {
    expect(jpegSize(jpeg(960, 540, 0xc2))).toEqual({ width: 960, height: 540 })
  })

  test('skips a Huffman table (C4), fill bytes and restart markers', () => {
    const dht = [0xff, 0xc4, 0x00, 0x04, 0x00, 0x00]
    expect(jpegSize(jpeg(320, 200, 0xc0, [...dht, 0xff, 0xff, 0xd0]))).toEqual({
      width: 320,
      height: 200
    })
  })

  test('null for what is not a readable JPEG', () => {
    expect(jpegSize(new Uint8Array([]))).toBeNull()
    expect(jpegSize(new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0, 0, 0, 0]))).toBeNull() // PNG
    expect(jpegSize(jpeg(480, 300).slice(0, 24))).toBeNull() // cut before the frame header
    expect(jpegSize(new Uint8Array([0xff, 0xd8, 0xff, 0xda, 0x00, 0x08]))).toBeNull() // scan first
    expect(jpegSize(new Uint8Array([0xff, 0xd8, 0xff, 0xd9, 0x00, 0x00]))).toBeNull() // empty
    expect(jpegSize(jpeg(0, 300))).toBeNull()
    expect(jpegSize(new Uint8Array([0xff, 0xd8, 0x12, 0x34, 0x00, 0x00]))).toBeNull() // no marker
    expect(jpegSize(new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x01]))).toBeNull() // bad length
  })
})

describe('smallWidth', () => {
  test('none asked: the picture as it is', () => {
    expect(smallWidth('panes-thumb://t/5/3')).toBeNull()
    expect(smallWidth('panes-thumb://t/5/3?x=1')).toBeNull()
  })

  test('nonsense is ignored, not an error', () => {
    for (const w of ['', 'abc', '-5', '0', '1.5', '1e3', '999999'])
      expect(smallWidth(`panes-thumb://t/5/3?w=${w}`)).toBeNull()
  })

  test('rounded up to a step, inside the limits', () => {
    expect(smallWidth('panes-thumb://t/5/3?w=320')).toBe(320)
    expect(smallWidth('panes-thumb://t/5/3?w=321')).toBe(336)
    expect(smallWidth('panes-thumb://t/5/3?w=1')).toBe(SMALL_MIN)
    expect(smallWidth('panes-thumb://t/5/3?w=90000')).toBe(SMALL_MAX)
    expect(smallWidth('panes-thumb://t/5/3?a=1&w=320#x')).toBe(320)
  })
})

describe('thumbAddress', () => {
  test('the tab, and a width only when asked', () => {
    expect(thumbAddress('panes-thumb://t/42/7')).toEqual({ id: 42, width: null })
    expect(thumbAddress('panes-thumb://t/42/7?w=320')).toEqual({ id: 42, width: 320 })
  })

  test('null for an address that names no tab', () => {
    expect(thumbAddress('panes-thumb://t/abc/7')).toBeNull()
    expect(thumbAddress('panes-thumb://x/42/7')).toBeNull()
    expect(thumbAddress('https://t/42/7')).toBeNull()
  })
})

describe('PicFolder', () => {
  test('a picture is written when the folder has none or an older one', () => {
    const f = new PicFolder()
    expect(f.wants('a.jpg', 100)).toBe(true)
    f.put('a.jpg', 200, 10)
    expect(f.wants('a.jpg', 150)).toBe(false)
    expect(f.wants('a.jpg', 200)).toBe(false)
    expect(f.wants('a.jpg', 201)).toBe(true)
  })

  test('a picture not taken this run (from the cache itself) is never written', () => {
    expect(new PicFolder().wants('a.jpg', 0)).toBe(false)
  })

  test('counts files and bytes, a rewrite replacing the old size', () => {
    const f = new PicFolder()
    f.put('a.jpg', 1, 10)
    f.put('b.jpg', 2, 20)
    f.put('a.jpg', 3, 5)
    expect(f.count).toBe(2)
    expect(f.size).toBe(25)
    f.remove('b.jpg')
    f.remove('missing.jpg')
    expect(f.count).toBe(1)
    expect(f.size).toBe(5)
  })

  test('prunes oldest first until under both limits', () => {
    const f = new PicFolder()
    f.put('c.jpg', 30, 10)
    f.put('a.jpg', 10, 10)
    f.put('b.jpg', 20, 10)
    f.put('d.jpg', 40, 10)
    expect(f.prune(10, 1000)).toEqual([])
    expect(f.prune(2, 1000)).toEqual(['a.jpg', 'b.jpg'])
    expect(f.count).toBe(2)
    expect(f.prune(10, 10)).toEqual(['c.jpg'])
    expect(f.size).toBe(10)
    expect(f.wants('a.jpg', 1)).toBe(true) // gone from the index too
  })
})
