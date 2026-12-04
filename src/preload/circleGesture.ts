import { ipcRenderer } from 'electron'
import { LoopGesture, type Pt } from '@shared/circle'

/**
 * Circle to interact by drawing a loop with the right button held (main/circle.ts). Off the start point it is a stroke:
 * main puts the overlay over the page and draws it as it comes (once a frame), the page staying live under it. Let go
 * round something, the right-click menu that follows is not shown; anything less is a right-click as ever.
 * Windows only: elsewhere the menu opens as the button goes down, before any drawing. Top frame only (its points are
 * the page view's); it runs in the preload's world and adds nothing to the page.
 */
export function installCircleGesture(): void {
  if (process.platform !== 'win32' || window !== window.top) return
  const g = new LoopGesture()
  let batch: Pt[] = []
  let frame = 0
  /** The stroke just let go of was a loop: the menu it brings is swallowed. */
  let swallow = false
  const flush = (): void => {
    frame = 0
    if (batch.length === 0) return
    ipcRenderer.send('circle:ink', batch)
    batch = []
  }
  const stop = (loop: boolean): void => {
    if (!g.drawing) return g.reset()
    cancelAnimationFrame(frame)
    flush()
    ipcRenderer.send('circle:ink-end', loop)
    g.reset()
  }
  addEventListener(
    'pointerdown',
    (e) => {
      if (e.button === 2) g.start({ x: e.clientX, y: e.clientY })
      else stop(false) // another button pressed mid-stroke: it was not a loop
    },
    { capture: true, passive: true }
  )
  addEventListener(
    'pointermove',
    (e) => {
      if (!(e.buttons & 2)) return
      // every point the pointer passed through since the last event, for a smooth ink
      for (const c of e.getCoalescedEvents?.() ?? [e]) {
        const p = { x: c.clientX, y: c.clientY }
        const s = g.move(p)
        if (s === 'begin') ipcRenderer.send('circle:ink-begin', g.points)
        else if (s === 'draw') {
          batch.push(p)
          frame ||= requestAnimationFrame(flush)
        }
      }
    },
    { capture: true, passive: true }
  )
  addEventListener(
    'pointerup',
    (e) => {
      if (e.button !== 2) return
      const drawing = g.drawing
      const { loop } = g.end()
      swallow = loop
      if (!drawing) return
      cancelAnimationFrame(frame)
      flush()
      ipcRenderer.send('circle:ink-end', loop)
    },
    { capture: true, passive: true }
  )
  // (on Windows the menu's event comes after the button is let go)
  addEventListener(
    'contextmenu',
    (e) => {
      if (!swallow) return
      swallow = false
      e.preventDefault()
      e.stopImmediatePropagation()
    },
    { capture: true }
  )
  addEventListener('blur', () => stop(false))
}
