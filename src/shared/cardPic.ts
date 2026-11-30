/**
 * How a page's picture sits in its board card. Pictures come in every shape (the tab at its window's size, half a
 * split, the preview's slot, a hidden capture), and cards have theirs (the screen's shape by default, or whatever they
 * were resized to). A card always shows the page's full width from its top: a page taller than the card is cut at the
 * bottom, and one flatter than the card is drawn at the card's width with the page's own colour below it, never cut
 * at its right side.
 */

export interface CardPicFit {
  /**
   * How the picture fills the card (CSS object-fit, from the top left): `cover` cuts the page's bottom, `contain`
   * leaves a band under the page for its colour.
   */
  fit: 'cover' | 'contain'
  /** The share of the card's height the picture covers (1 unless the page is flatter than the card). */
  covers: number
  /** The share of the page's height that shows (1 unless the page is taller than the card). */
  shows: number
}

/**
 * A page flatter than its card by no more than this (as a ratio of their shapes) is still cut a sliver at its right
 * instead of getting a band of colour under it: at most half a percent of its width, a pixel or two on a card.
 */
const SLIVER = 1.005

/** Where a picture of shape `pic` (width / height) goes in a card's picture box of shape `card`. */
export function cardPicFit(pic: number, card: number): CardPicFit {
  if (!(pic > 0) || !(card > 0) || !isFinite(pic) || !isFinite(card)) {
    return { fit: 'cover', covers: 1, shows: 1 }
  }
  if (pic > card * SLIVER) return { fit: 'contain', covers: card / pic, shows: 1 }
  return { fit: 'cover', covers: 1, shows: Math.min(1, pic / card) }
}

/** Channels within one of these steps count as the same colour (anti-aliased text and gradients do not split it). */
const STEP = 16

const hex = (r: number, g: number, b: number): string =>
  '#' + [r, g, b].map((v) => Math.round(v).toString(16).padStart(2, '0')).join('')

/**
 * The page's own colour from a strip of pixels along its bottom edge (RGBA, as getImageData gives them): the colour
 * most of the strip has, averaged over the pixels of that colour, so a line of text, a scrollbar or a fixed side
 * bar crossing the edge does not tint it. Null when the strip has no opaque pixel.
 */
export function edgeFill(rgba: ArrayLike<number>): string | null {
  const buckets = new Map<number, { n: number; r: number; g: number; b: number }>()
  for (let i = 0; i + 3 < rgba.length; i += 4) {
    if (rgba[i + 3] < 128) continue
    const r = rgba[i]
    const g = rgba[i + 1]
    const b = rgba[i + 2]
    const key = (((r / STEP) | 0) << 16) | (((g / STEP) | 0) << 8) | ((b / STEP) | 0)
    const s = buckets.get(key)
    if (s) {
      s.n++
      s.r += r
      s.g += g
      s.b += b
    } else buckets.set(key, { n: 1, r, g, b })
  }
  let best: { n: number; r: number; g: number; b: number } | null = null
  for (const s of buckets.values()) if (!best || s.n > best.n) best = s
  return best ? hex(best.r / best.n, best.g / best.n, best.b / best.n) : null
}
