import { Spring } from './motion'

/**
 * How far the page area is shifted right while the hover sidebar is out, in pixels (and down while the top bar the
 * pointer brought out is). The sidebar or bar slides in by the same amount, and the main process moves the page
 * views by it too (without changing their size), so nothing is laid out again: the whole content simply moves over.
 */
let current = 0
let currentY = 0
// how far out each is, 0 to 1: the surface and the bar's controls fade in step, so nothing pops at the ends
let progress = '0'
let progressY = '0'

export const getSlide = (): number => current
export const getSlideY = (): number => currentY

/**
 * The elements that read the offsets (--slide, --slide-p, --slide-y, --slide-yp): the sidebar, the main column, the
 * bar, the page area and the search popover (see slideTarget). The values are set on them alone. On <html> they
 * restyled the whole page on every frame of the spring, every tab row included: a custom property there is
 * inherited by everything. They are registered as not inherited (top-tabs.css), so each write restyles one element.
 */
const targets = new Set<HTMLElement>()

function paintX(el: HTMLElement): void {
  if (!el.isConnected) return void targets.delete(el)
  el.style.setProperty('--slide', `${current}px`)
  el.style.setProperty('--slide-p', progress)
}

function paintY(el: HTMLElement): void {
  if (!el.isConnected) return void targets.delete(el)
  el.style.setProperty('--slide-y', `${currentY}px`)
  el.style.setProperty('--slide-yp', progressY)
}

/**
 * A ref for an element whose styles read the offsets: it gets the current values at once and every change after,
 * until it unmounts (React 19 ref cleanup; one taken off the page without it, as a motion element's ref may be, is
 * dropped at the next change).
 */
export function slideTarget(el: HTMLElement | null): (() => void) | undefined {
  if (!el) return undefined
  targets.add(el)
  paintX(el)
  paintY(el)
  return () => {
    targets.delete(el)
  }
}

export function setSlide(px: number, full = 1): void {
  const v = Math.max(0, Math.round(px))
  if (v === current) return
  current = v
  progress = String(Math.min(1, v / Math.max(1, full)))
  targets.forEach(paintX)
  window.api.setSlide(v, currentY)
}

export function setSlideY(px: number, full = 1): void {
  const v = Math.max(0, Math.round(px))
  if (v === currentY) return
  currentY = v
  progressY = String(Math.min(1, v / Math.max(1, full)))
  targets.forEach(paintY)
  window.api.setSlide(current, v)
}

// ---- on a spring: interruptible (a reversal keeps its speed), one value per frame, only transforms move ----
const springX = new Spring(0, 'smooth', (v) => setSlide(v, fullX), 0.5)
const springY = new Spring(0, 'smooth', (v) => setSlideY(v, fullY), 0.5)
let fullX = 1
let fullY = 1

/** Slide the hover sidebar (x) out to `px` or back to 0. Resolves once it rests there. */
export function slideTo(px: number, full: number): Promise<void> {
  fullX = full
  return springX.to(px, { spring: px > 0 ? 'smooth' : 'exit' })
}

/** Slide the pointer's top bar (y) out to `px` or back to 0. */
export function slideYTo(px: number, full: number): Promise<void> {
  fullY = full
  return springY.to(px, { spring: px > 0 ? 'smooth' : 'exit' })
}

export const sliding = (): boolean => springX.moving || springY.moving
