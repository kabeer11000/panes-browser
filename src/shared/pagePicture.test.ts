import { describe, expect, test } from 'bun:test'
import { pictureShot } from './pagePicture'

const vp = (
  o: Partial<Parameters<typeof pictureShot>[0]> = {}
): Parameters<typeof pictureShot>[0] => ({
  pageX: 0,
  pageY: 0,
  clientWidth: 1920,
  clientHeight: 1080,
  zoom: 1,
  ...o
})

describe('pictureShot', () => {
  test('a page at 150 %: scaled down to the width asked for', () => {
    const s = pictureShot(vp(), 480, 2880, 1.5)!
    expect(s.full).toBe(2880)
    expect(s.width).toBe(480)
    expect(s.clip).toEqual({ x: 0, y: 0, width: 1920, height: 1080, scale: 480 / 2880 })
    // what Chromium draws: clip width x scale x device pixels per DIP
    expect(s.clip.width * s.clip.scale * 1.5).toBeCloseTo(480)
  })

  test('never wider than the page is drawn', () => {
    const s = pictureShot(vp({ clientWidth: 800, clientHeight: 600 }), 3000, 800, 1)!
    expect(s.width).toBe(800)
    expect(s.full).toBe(800)
    expect(s.clip.scale).toBe(1)
  })

  test('a zoomed page: the clip is in device-independent pixels, its scroll position too', () => {
    // 1920 px window at 150 % display scale, the page at 150 % zoom, scrolled 900 CSS px down
    const s = pictureShot(
      vp({ clientWidth: 1280, clientHeight: 720, pageY: 900, zoom: 1.5 }),
      480,
      2880,
      1.5
    )!
    expect(s.clip.x).toBe(0)
    expect(s.clip.y).toBe(1350)
    expect(s.clip.width).toBe(1920)
    expect(s.clip.height).toBe(1080)
    expect(s.clip.width * s.clip.scale * 1.5).toBeCloseTo(480)
  })

  test('without the device width, the display scale gives it', () => {
    const s = pictureShot(vp(), 480, undefined, 2)!
    expect(s.full).toBe(3840)
    expect(s.clip.scale).toBeCloseTo(480 / 3840)
  })

  test('a missing or bad zoom counts as none', () => {
    expect(pictureShot(vp({ zoom: undefined }), 480, 1920, 1)!.clip.width).toBe(1920)
    expect(pictureShot(vp({ zoom: 0 }), 480, 1920, 1)!.clip.width).toBe(1920)
  })

  test('a page with no size yet: nothing to take', () => {
    expect(pictureShot(vp({ clientWidth: 0 }), 480, 0, 1)).toBeNull()
    expect(pictureShot(vp({ clientHeight: 0.5 }), 480, 1920, 1)).toBeNull()
  })

  test('the width asked for is a whole number, at least 1', () => {
    expect(pictureShot(vp(), 480.6, 1920, 1)!.width).toBe(481)
    expect(pictureShot(vp(), 0, 1920, 1)!.width).toBe(1)
  })
})
