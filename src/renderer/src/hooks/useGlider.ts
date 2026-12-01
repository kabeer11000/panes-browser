import { useLayoutEffect, useRef, type RefObject } from 'react'
import { SpringVec, reducedMotion } from '@renderer/motion'

/**
 * The chosen-state card that glides between items instead of jumping: one element under the list, moved with
 * transforms on the shared spring to wherever the item matching `selector` is laid out. It follows the item while
 * neighbours animate in or out, and hides when there is no such item (or `hidden` says so). `key` is anything that
 * should send it on its way (the active id, the order of the items).
 *
 * It measures when the key changes and then only when something it depends on is laid out anew: the list, or one of
 * its items, changing size (a row folding in or out moves those after it), or items coming or going. It used to
 * read the item's box on every frame for 450 ms after each change, a layout read per frame while rows animated.
 */
export function useGlider(
  list: RefObject<HTMLElement | null>,
  glider: RefObject<HTMLElement | null>,
  selector: string,
  key: string,
  hidden = false
): void {
  const spring = useRef<SpringVec<'x' | 'y' | 'w' | 'h'> | null>(null)
  const placed = useRef(false)
  const aim = useRef('')
  const owner = useRef<HTMLElement | null>(null)
  // the size last written, so a glide along the row (its size the same throughout) writes only the transform: a
  // width or height written is a layout of the glider, a transform is not (a scale would bend its corners and shadow)
  const size = useRef({ w: '', h: '' })

  useLayoutEffect(() => {
    const el = glider.current
    const box = list.current
    if (!el || !box) return
    if (owner.current !== el) {
      placed.current = false // a new list (another space): it starts in place
      size.current = { w: '', h: '' }
    }
    owner.current = el
    // shown or hidden through the ref it is kept in (the one the spring paints), not the element handed in
    const show = (on: boolean): void => {
      if (owner.current) owner.current.style.opacity = on ? '1' : '0'
    }
    // the spring outlives a remounted list (another space), so it paints whichever glider is current
    const paint = (v: { x: number; y: number; w: number; h: number }): void => {
      const g = owner.current
      if (!g) return
      g.style.transform = `translate3d(${v.x}px, ${v.y}px, 0)`
      const w = `${v.w}px`
      const h = `${v.h}px`
      if (size.current.w !== w) g.style.width = w
      if (size.current.h !== h) g.style.height = h
      size.current = { w, h }
    }
    spring.current ??= new SpringVec({ x: 0, y: 0, w: 0, h: 0 }, 'snappy', paint, 0.2)
    const s = spring.current
    const measure = (): void => {
      const item = box.querySelector<HTMLElement>(selector)
      // not laid out (its list hidden, as a Settings category not shown yet): nothing to measure until it is
      if (!item || hidden || item.classList.contains('floating') || item.offsetWidth === 0) {
        show(false)
        placed.current = false
        return
      }
      const target = {
        x: item.offsetLeft,
        y: item.offsetTop,
        w: item.offsetWidth,
        h: item.offsetHeight
      }
      const k = `${target.x},${target.y},${target.w},${target.h}`
      if (!placed.current || reducedMotion()) {
        s.jump(target)
        paint(target)
        placed.current = true
      } else if (k !== aim.current) void s.to(target)
      aim.current = k
      show(true)
    }
    measure()
    // Shown later, or resized (a hidden Settings category opened, the window narrowed): measured again then. The
    // border box, so a change of padding counts too: side tabs joining the page pad the list (redesign.css,
    // .tabs-join), which moves every row with no change of content size. And each item: one folding in or out (its
    // height animating) moves the items after it, the chosen one among them, so the glider follows it as it goes.
    const ro = new ResizeObserver(() => measure())
    ro.observe(box, { box: 'border-box' })
    const watch = (): void => {
      for (const child of box.children) if (child !== owner.current) ro.observe(child)
    }
    watch()
    // items mounted or unmounted (a row added, a windowed list scrolled): new ones are watched, and it measures again
    const mo = new MutationObserver(() => {
      watch()
      measure()
    })
    mo.observe(box, { childList: true })
    return () => {
      ro.disconnect()
      mo.disconnect()
    }
  }, [list, glider, selector, key, hidden])
}
