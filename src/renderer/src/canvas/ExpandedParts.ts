import type { Rect } from '@shared/types'
import { mapRect } from '@shared/geometry'
import { restRect } from '@shared/ai/previewBar'
import { getSlide, getSlideY } from '@renderer/slide'

/**
 * The flight between a card and its preview, in the panel's own (untransformed) units: at 0 the panel is scaled by
 * `s` (uniformly: nothing in it stretches) and moved by (tx, ty), clipped by the insets t/r/b/l to just the card's
 * picture; at 1 it is at rest. `r0`: the card's corner radius on screen; `fade`: how far in it is fully opaque.
 */
export interface Flight {
  s: number
  tx: number
  ty: number
  t: number
  r: number
  b: number
  l: number
  pw: number
  ph: number
  r0: number
  fade: number
}

/**
 * The card on the board now, relative to the preview's root (screen px, so the board's zoom is in it): its face (the
 * flight's start and end, with its corner radius) and its picture inside, if it shows one (what the flight's page
 * picture is lined up with).
 */
export function cardTarget(
  id: number,
  root: HTMLElement
): {
  box: { x: number; y: number; w: number; h: number }
  radius: number
  img: HTMLImageElement | null
  imgBox: { w: number; h: number } | null
} | null {
  const card = document.querySelector<HTMLElement>(`.cv-card[data-cid="${id}"]`)
  if (!card) return null
  const face =
    card.querySelector<HTMLElement>(
      ':scope > :is(.cv-snap, .cv-video, .cv-image, .cv-doc, .cv-answer, .cv-pdf)'
    ) ?? card
  const b = face.getBoundingClientRect()
  if (b.width < 4 || b.height < 4) return null
  const img = face.querySelector<HTMLImageElement>(':scope > img, .cv-image-in > img')
  const ib = img?.getBoundingClientRect()
  const rr = root.getBoundingClientRect()
  const zoom = face.offsetWidth ? b.width / face.offsetWidth : 1
  const radius = (parseFloat(getComputedStyle(face).borderTopLeftRadius) || 14) * zoom
  return {
    box: { x: b.x - rr.x, y: b.y - rr.y, w: b.width, h: b.height },
    radius,
    img: ib && ib.width > 4 ? img! : null,
    imgBox: ib && ib.width > 4 ? { w: ib.width, h: ib.height } : null
  }
}

/** Hide or show a card under the preview straight away, ahead of the board's own state (see Expanded's close). */
export function coverCard(id: number, hidden: boolean): void {
  document.querySelector(`.cv-card[data-cid="${id}"]`)?.classList.toggle('away', hidden)
}

/** A promise with its resolve, and whether it has. */
export function deferred(): { promise: Promise<void>; resolve: () => void; done: boolean } {
  let resolve = (): void => undefined
  const promise = new Promise<void>((r) => (resolve = r))
  return { promise, resolve, done: false }
}

/**
 * Where the live page goes: the slot's box in the window, from layout, so the panel's opening animation (a scale
 * from its card) does not shrink it. A native view sized from the animated box stays small once it ends. It is the
 * box at rest (no sidebar or top bar slide): main adds the slide to the view as it moves, frame by frame.
 */
export function slotBox(el: HTMLElement | null): Rect | null {
  const root = el?.closest<HTMLElement>('.cv-expand')
  if (!el || !root) return null
  let x = 0
  let y = 0
  for (let n: HTMLElement | null = el; n && n !== root; n = n.offsetParent as HTMLElement | null) {
    x += n.offsetLeft
    y += n.offsetTop
  }
  const r = root.getBoundingClientRect()
  return restRect(
    { x: r.x + x, y: r.y + y, width: el.offsetWidth, height: el.offsetHeight },
    { x: getSlide(), y: getSlideY() }
  )
}

/**
 * A split's panes as Panes reported them, where they are with the panel at rest. Panes measures its panes on screen,
 * where the panel's opening animation still has them at the card's size, and does not measure again when only the
 * panel's scale changes: a page asked for or placed with those boxes was refused as too small (the split opened in
 * the reader) or left small in a corner. Mapped at the moment of the report, from the split as it is on screen to
 * the split at rest (slotBox): the same at rest, scaled up mid-flight.
 */
export function panesAtRest(
  root: HTMLElement | null,
  rects: Record<number, Rect>
): Record<number, Rect> {
  const split = root?.querySelector<HTMLElement>('.cv-live-split') ?? null
  const rest = slotBox(split)
  const now = split?.getBoundingClientRect()
  if (!rest || !now || now.width < 1 || now.height < 1) return rects
  const out: Record<number, Rect> = {}
  for (const [id, r] of Object.entries(rects)) out[Number(id)] = mapRect(r, now, rest)
  return out
}
