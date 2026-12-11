import { describe, expect, test } from 'bun:test'
import { joinDocked, type Bitmap } from './dockedShot'

const fill = (width: number, height: number, v: number): Bitmap => ({
  width,
  height,
  data: new Uint8Array(width * height * 4).fill(v)
})
const px = (b: Bitmap, x: number, y: number): number => b.data[(y * b.width + x) * 4]

describe('joinDocked', () => {
  test('DevTools docked right: the page fills the left, DevTools the rest', () => {
    const out = joinDocked(fill(6, 4, 1), fill(9, 4, 2))
    expect([out.width, out.height]).toEqual([9, 4])
    expect(px(out, 5, 3)).toBe(1)
    expect(px(out, 6, 0)).toBe(2)
    expect(px(out, 8, 3)).toBe(2)
  })

  test('DevTools docked bottom: the page on top', () => {
    const out = joinDocked(fill(6, 4, 1), fill(6, 7, 2))
    expect([out.width, out.height]).toEqual([6, 7])
    expect(px(out, 5, 3)).toBe(1)
    expect(px(out, 0, 4)).toBe(2)
  })

  test('rows of the page stay rows', () => {
    const page: Bitmap = {
      width: 2,
      height: 2,
      data: new Uint8Array([1, 0, 0, 0, 2, 0, 0, 0, 3, 0, 0, 0, 4, 0, 0, 0])
    }
    const out = joinDocked(page, fill(3, 2, 9))
    expect([0, 1, 2].map((x) => px(out, x, 0))).toEqual([1, 2, 9])
    expect([0, 1, 2].map((x) => px(out, x, 1))).toEqual([3, 4, 9])
  })

  test('a page larger than DevTools (just resized) is clipped, not overrun', () => {
    const out = joinDocked(fill(8, 5, 1), fill(4, 3, 2))
    expect([out.width, out.height]).toEqual([4, 3])
    expect(out.data.length).toBe(4 * 3 * 4)
  })
})
