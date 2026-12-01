import { describe, expect, test } from 'bun:test'
import { cardPicWidth, SHARP_PIC_W, tabPicWidth } from './tabPictures'

describe('picture widths', () => {
  test('sharper card pictures: one size for board and tab pictures', () => {
    expect(cardPicWidth(true)).toBe(SHARP_PIC_W)
    expect(tabPicWidth(true)).toBe(SHARP_PIC_W)
  })
  test('off: the smaller sizes as before', () => {
    expect(cardPicWidth(false)).toBe(480)
    expect(tabPicWidth(false)).toBe(800)
  })
})
