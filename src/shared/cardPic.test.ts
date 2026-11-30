import { describe, expect, test } from 'bun:test'
import { cardPicFit, edgeFill } from './cardPic'
import { CARD_H, CARD_UNDER, CARD_W } from './ai/canvas'
import { shapedCardSize } from './ai/canvas/edit'

/** The picture box of a titled page card of size w x h (its title row is under the picture). */
const box = (w: number, h: number): number => w / (h - CARD_UNDER)

/** What a card of picture box shape `card` shows of a `pw` x `ph` picture, in the picture's own pixels. */
function seen(pw: number, ph: number, card: number): { w: number; h: number; band: number } {
  const f = cardPicFit(pw / ph, card)
  return {
    w: f.fit === 'contain' ? pw : Math.round(Math.min(pw, ph * card)),
    h: Math.round(ph * f.shows),
    band: Math.round((1 - f.covers) * 1000) / 1000
  }
}

describe('cardPicFit', () => {
  test('a wide window in a card the screen shape: full width, the page colour under it (was cut at 80%)', () => {
    // measured: 1700 x 717 window, a 960 x 405 picture in a 1.9 card showed 80.2% of the page's width
    const card = 1.901
    const f = cardPicFit(960 / 405, card)
    expect(f.fit).toBe('contain')
    expect(f.shows).toBe(1)
    expect(f.covers).toBeCloseTo(card / (960 / 405), 6)
    expect(seen(960, 405, card).w).toBe(960)
  })

  test('a tall picture (half a split) in a wide card: full width, cut at the bottom', () => {
    // measured: a split pane's 1076 x 1116 picture in a 1.9 card
    const f = cardPicFit(1076 / 1116, 1.901)
    expect(f.fit).toBe('cover')
    expect(f.covers).toBe(1)
    expect(f.shows).toBeCloseTo(1076 / 1116 / 1.901, 6)
    expect(seen(1076, 1116, 1.901)).toEqual({ w: 1076, h: 566, band: 0 })
  })

  test('the same shape: the whole picture, nothing cut, no band', () => {
    expect(cardPicFit(1.6, 1.6)).toEqual({ fit: 'cover', covers: 1, shows: 1 })
    expect(seen(1600, 1000, 1.6)).toEqual({ w: 1600, h: 1000, band: 0 })
  })

  test('a hair flatter than the card is cut a sliver, not banded', () => {
    const f = cardPicFit(1.6 * 1.004, 1.6)
    expect(f.fit).toBe('cover')
    expect(f.shows).toBe(1)
    expect(cardPicFit(1.6 * 1.01, 1.6).fit).toBe('contain')
  })

  test('a very wide window in the default tall card: full width over a band of page colour', () => {
    const card = box(CARD_W, CARD_H) // 240 x 274
    const f = cardPicFit(3440 / 1300, card)
    expect(f.fit).toBe('contain')
    expect(f.covers).toBeCloseTo(card / (3440 / 1300), 6)
    expect(f.covers).toBeLessThan(0.34)
    expect(seen(3440, 1300, card)).toMatchObject({ w: 3440, h: 1300 })
  })

  test('a very tall picture (a narrow pane) in a wide card: its top strip at full width', () => {
    const f = cardPicFit(400 / 2000, 2)
    expect(f).toEqual({ fit: 'cover', covers: 1, shows: 0.1 })
    expect(seen(400, 2000, 2)).toEqual({ w: 400, h: 200, band: 0 })
  })

  test('a card resized to a new shape changes how the same picture sits in it', () => {
    const pic = 1600 / 900
    const shaped = shapedCardSize(pic) // fitted to the page: the whole picture
    expect(cardPicFit(pic, box(shaped.w, shaped.h)).covers).toBeCloseTo(1, 2)
    expect(cardPicFit(pic, box(shaped.w, shaped.h)).shows).toBeCloseTo(1, 2)
    // dragged taller: still the page's full width, its colour fills the new room under it
    const taller = cardPicFit(pic, box(shaped.w, shaped.h * 2))
    expect(taller.fit).toBe('contain')
    expect(taller.shows).toBe(1)
    expect(taller.covers).toBeLessThan(0.6)
    // dragged wider: the full width again, the bottom of the page is what gives
    const wider = cardPicFit(pic, box(shaped.w * 2, shaped.h))
    expect(wider.fit).toBe('cover')
    expect(wider.shows).toBeLessThan(0.6)
  })

  test('no shape known yet: drawn as before', () => {
    expect(cardPicFit(0, 1.5)).toEqual({ fit: 'cover', covers: 1, shows: 1 })
    expect(cardPicFit(1.5, NaN)).toEqual({ fit: 'cover', covers: 1, shows: 1 })
    expect(cardPicFit(Infinity, 1.5)).toEqual({ fit: 'cover', covers: 1, shows: 1 })
  })
})

/** A strip of `n` pixels of one colour. */
const strip = (n: number, [r, g, b, a = 255]: number[]): number[] =>
  Array.from({ length: n }, () => [r, g, b, a]).flat()

describe('edgeFill', () => {
  test('a plain page edge is its colour', () => {
    expect(edgeFill(strip(32, [0x1d, 0x23, 0x30]))).toBe('#1d2330')
  })

  test('the colour most of the edge has wins over side bars, a scrollbar and text crossing it', () => {
    const px = [
      ...strip(2, [0, 204, 0]), // a fixed bar at the left
      ...strip(20, [232, 224, 255]),
      ...strip(5, [34, 34, 34]), // a line of text
      ...strip(3, [232, 224, 255]),
      ...strip(1, [190, 190, 190]), // the scrollbar
      ...strip(1, [255, 136, 0]) // a fixed bar at the right
    ]
    expect(edgeFill(px)).toBe('#e8e0ff')
  })

  test('anti-aliased shades of the same colour are averaged into it', () => {
    const px = [
      ...strip(10, [250, 250, 250]),
      ...strip(10, [252, 252, 252]),
      ...strip(4, [0, 0, 0])
    ]
    expect(edgeFill(px)).toBe('#fbfbfb')
  })

  test('transparent pixels are left out; nothing opaque is no colour', () => {
    expect(edgeFill([...strip(10, [0, 0, 0, 0]), ...strip(2, [10, 20, 30])])).toBe('#0a141e')
    expect(edgeFill(strip(8, [255, 255, 255, 0]))).toBeNull()
    expect(edgeFill([])).toBeNull()
  })
})
