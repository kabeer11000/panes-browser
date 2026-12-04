import type { Pt } from './circle'

/** How long the Undo pill stays after a hide. */
export const UNDO_MS = 6000

/**
 * Runs in the page's isolated world (its source is sent): hides what was circled and offers to undo it. A loop hides
 * the outermost elements lying wholly within it; a tap, or a loop smaller than anything in it, the block under its
 * middle. Returns how many were hidden. Kept in this world only: a reload brings everything back.
 */
export function hideInPage(poly: Pt[], tap: Pt | null, ms: number): number {
  const inside = (x: number, y: number): boolean => {
    let hit = false
    for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) {
      const a = poly[i]
      const b = poly[j]
      if (a.y > y !== b.y > y && x < ((b.x - a.x) * (y - a.y)) / (b.y - a.y) + a.x) hit = !hit
    }
    return hit
  }
  const blockAt = (x: number, y: number): Element | null => {
    let el = document.elementFromPoint(x, y)
    el = el?.closest('img, video, canvas, svg, picture, figure') ?? el
    // a bare text run is too small to be "the thing": the block it is in
    while (el && el.parentElement && el.getBoundingClientRect().width < 60) el = el.parentElement
    return el === document.body || el === document.documentElement ? null : el
  }
  const picked: Element[] = []
  if (tap) {
    const el = blockAt(tap.x, tap.y)
    if (el) picked.push(el)
  } else if (poly.length > 2) {
    let x0 = Infinity
    let y0 = Infinity
    let x1 = -Infinity
    let y1 = -Infinity
    for (const p of poly) {
      x0 = Math.min(x0, p.x)
      y0 = Math.min(y0, p.y)
      x1 = Math.max(x1, p.x)
      y1 = Math.max(y1, p.y)
    }
    // a loop drawn snug round something grazes its edge
    const slack = 8
    // down the tree, only into what touches the loop (a big page has tens of thousands of elements); the outermost
    // lying wholly in it are taken, with all they hold.
    // ponytail: something drawn far outside its parent's box (positioned out of it) is not found; a full walk if missed
    const walk = (parent: Element): void => {
      for (const el of parent.children) {
        if (/^(SCRIPT|STYLE|NOSCRIPT|TEMPLATE|BR)$/.test(el.tagName)) continue
        const r = el.getBoundingClientRect()
        const empty = r.width === 0 && r.height === 0
        if (!empty && (r.right < x0 || r.left > x1 || r.bottom < y0 || r.top > y1)) continue
        if (
          r.width >= 2 &&
          r.height >= 2 &&
          r.left >= x0 - slack &&
          r.top >= y0 - slack &&
          r.right <= x1 + slack &&
          r.bottom <= y1 + slack &&
          inside(r.left + r.width / 2, r.top + r.height / 2)
        )
          picked.push(el)
        else walk(el)
      }
    }
    if (document.body) walk(document.body)
    if (picked.length === 0) {
      const el = blockAt((x0 + x1) / 2, (y0 + y1) / 2)
      if (el) picked.push(el)
    }
  }
  if (picked.length === 0) return 0

  type Undo = { els: [HTMLElement, string, string][]; pill: HTMLElement | null; timer: number }
  const g = globalThis as { __panesHide?: Undo[]; __panesHideKeys?: boolean }
  const stack = (g.__panesHide ??= [])
  const calm = matchMedia('(prefers-reduced-motion: reduce)').matches
  const undo: Undo = { els: [], pill: null, timer: 0 }
  stack.push(undo)
  for (const el of picked as HTMLElement[]) {
    if (!el.style) continue
    undo.els.push([
      el,
      el.style.getPropertyValue('display'),
      el.style.getPropertyPriority('display')
    ])
    // (undone before it faded out: stays)
    const gone = (): void => {
      if (stack.includes(undo)) el.style.setProperty('display', 'none', 'important')
    }
    if (calm) gone()
    else
      el.animate([{}, { opacity: 0, transform: 'scale(.96)', filter: 'blur(2px)' }], {
        duration: 200,
        easing: 'cubic-bezier(.4,0,1,1)'
      }).onfinish = gone
  }
  if (undo.els.length === 0) {
    stack.pop()
    return 0
  }

  const dismiss = (u: Undo): void => {
    clearTimeout(u.timer)
    const p = u.pill
    u.pill = null
    if (!p) return
    if (calm) p.remove()
    else
      p.animate([{}, { opacity: 0, translate: '-50% 8px' }], {
        duration: 160,
        easing: 'ease-in'
      }).onfinish = () => p.remove()
  }
  const restore = (u: Undo): void => {
    const i = stack.indexOf(u)
    if (i >= 0) stack.splice(i, 1)
    dismiss(u)
    for (const [el, v, prio] of u.els) {
      if (v) el.style.setProperty('display', v, prio)
      else el.style.removeProperty('display')
      if (!calm)
        el.animate([{ opacity: 0, transform: 'scale(.96)' }, {}], {
          duration: 260,
          easing: 'cubic-bezier(.2,1.15,.3,1)'
        })
    }
  }

  // one pill at a time: the newest hide's
  for (const u of stack) if (u !== undo) dismiss(u)

  // a closed shadow root: the page's styles do not reach it
  const host = document.createElement('panes-undo')
  host.style.cssText =
    'all:initial;position:fixed;left:50%;bottom:24px;translate:-50% 0;z-index:2147483647;pointer-events:auto'
  const root = host.attachShadow({ mode: 'closed' })
  const style = document.createElement('style')
  style.textContent =
    '.p{display:flex;align-items:center;gap:12px;padding:6px 6px 6px 14px;border-radius:999px;' +
    "font:13px/1.2 system-ui,'Segoe UI',sans-serif;color:#fff;background:rgb(22 22 30/.94);" +
    'box-shadow:0 10px 30px rgb(0 0 0/.35),inset 0 0 0 1px rgb(255 255 255/.12);white-space:nowrap}' +
    'button{font:inherit;color:#fff;border:0;border-radius:999px;padding:6px 12px;cursor:pointer;' +
    'background:linear-gradient(120deg,#7aa2ff,#c77dff)}button:hover{filter:brightness(1.12)}'
  const p = document.createElement('div')
  p.className = 'p'
  p.setAttribute('role', 'status')
  p.append(undo.els.length === 1 ? 'Hidden' : `${undo.els.length} hidden`)
  const b = document.createElement('button')
  b.textContent = 'Undo'
  b.addEventListener('click', () => restore(undo))
  p.append(b)
  root.append(style, p)
  document.documentElement.append(host)
  undo.pill = host
  if (!calm)
    host.animate([{ opacity: 0, translate: '-50% 12px', scale: '.9' }, {}], {
      duration: 320,
      easing: 'cubic-bezier(.2,1.15,.3,1)'
    })
  undo.timer = window.setTimeout(() => dismiss(undo), ms)

  // Ctrl+Z while the pill is up, outside anything typed in
  if (!g.__panesHideKeys) {
    g.__panesHideKeys = true
    addEventListener(
      'keydown',
      (e) => {
        if (!(e.ctrlKey || e.metaKey) || e.key.toLowerCase() !== 'z' || e.shiftKey) return
        const t = e.target as HTMLElement | null
        if (t && (t.isContentEditable || /^(INPUT|TEXTAREA|SELECT)$/.test(t.tagName))) return
        const u = g.__panesHide?.find((x) => x.pill)
        if (!u) return
        e.preventDefault()
        e.stopImmediatePropagation()
        restore(u)
      },
      true
    )
  }
  return undo.els.length
}
