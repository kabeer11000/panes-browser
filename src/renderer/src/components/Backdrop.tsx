import { useEffect, useLayoutEffect, useRef, useState } from 'react'
import type { BackdropApi, BackdropLayer } from '@shared/types'

declare global {
  interface Window {
    /** Only in the floating views (preload/backdrop.ts). */
    backdrop?: BackdropApi
  }
}

/**
 * The card waits this long at most for its picture before it is shown: shown at once, it was the solid card colour
 * (white in light mode) until the frost faded in over it, a flash on every menu.
 */
const WAIT_MS = 120
/** Longer than any card's opening: looked at again then, at its place at rest. */
const SETTLE_MS = 450
/**
 * What is under the card is taken this far round it too: the blur reaches in from past its edges, and a card that
 * grows a little as it opens (or moves a little) is still over the picture already taken, so none is taken again.
 */
const MARGIN = 32

const keyOf = (l: BackdropLayer): string => `${l.x},${l.y},${l.width},${l.height}`

const glassOn = (): boolean => {
  const d = document.documentElement.dataset
  return d.glass === 'on' && d.fx !== 'low' && !!window.backdrop
}

/**
 * Frosted glass for a card in a floating view (a view of its own above the pages, which cannot blur them): what is
 * under the card, a still picture blurred, with the glass tint over it (styles.css .bd). Put it first in the card.
 * Until the picture is in, the card is the solid card it always was.
 */
export function Backdrop(): React.JSX.Element {
  const box = useRef<HTMLDivElement>(null)
  const [under, setUnder] = useState<{ layers: BackdropLayer[]; x: number; y: number } | null>(null)
  const [ready, setReady] = useState(false)
  const [shown, setShown] = useState(!document.hidden)

  // Held back until the frost is in (bd-wait hides the card; at most WAIT_MS), then shown with it. Set in a layout
  // effect, before the card's own (a parent's layout effect runs after its child's), so a card that plays an opening
  // animation can wait for 'bd-ready' and play it then (ContextMenu does).
  useLayoutEffect(() => {
    const host = box.current?.parentElement
    if (!host || !shown || !glassOn()) return
    host.classList.add('bd-wait')
    const show = (): void => {
      if (!host.classList.contains('bd-wait')) return
      host.classList.remove('bd-wait')
      host.dispatchEvent(new Event('bd-ready'))
    }
    const timer = setTimeout(show, WAIT_MS)
    host.addEventListener('bd-frame', show)
    return () => {
      clearTimeout(timer)
      host.removeEventListener('bd-frame', show)
      show()
    }
  }, [shown])

  useEffect(() => {
    const vis = (): void => setShown(!document.hidden)
    document.addEventListener('visibilitychange', vis)
    return () => document.removeEventListener('visibilitychange', vis)
  }, [])

  // what is under the card: a still picture (main/backdrop.ts), taken as it is shown, and again only when the card
  // has settled, moved or been resized beyond what was taken (MARGIN round it); within that, the picture just moves
  useEffect(() => {
    const host = box.current?.parentElement
    if (!host || !shown || !glassOn()) {
      setUnder(null)
      setReady(false)
      return
    }
    if (getComputedStyle(host).position === 'static') host.style.setProperty('position', 'relative')
    host.classList.add('bd-host')
    let dead = false
    /** The area the pictures were taken of, in the view's coordinates. */
    let taken: { x: number; y: number; r: number; b: number } | null = null
    const ask = (): void => {
      const r = host.getBoundingClientRect()
      if (
        taken &&
        r.left >= taken.x &&
        r.top >= taken.y &&
        r.right <= taken.r &&
        r.bottom <= taken.b
      ) {
        setUnder((u) =>
          u && (u.x !== r.left || u.y !== r.top) ? { ...u, x: r.left, y: r.top } : u
        )
        return
      }
      const area = {
        x: r.left - MARGIN,
        y: r.top - MARGIN,
        width: r.width + MARGIN * 2,
        height: r.height + MARGIN * 2
      }
      taken = { x: area.x, y: area.y, r: area.x + area.width, b: area.y + area.height }
      void window.backdrop!.layers(area).then((ls) => {
        if (dead || !ls) return
        setUnder({ layers: ls, x: r.left, y: r.top })
      })
    }
    ask()
    // once settled from an animation driven from script or by a parent (the downloads fan, the permission card)
    const settled = setTimeout(ask, SETTLE_MS)
    const ro = new ResizeObserver(ask)
    ro.observe(host)
    host.addEventListener('animationend', ask)
    window.addEventListener('resize', ask)
    return () => {
      dead = true
      clearTimeout(settled)
      ro.disconnect()
      host.removeEventListener('animationend', ask)
      window.removeEventListener('resize', ask)
    }
  }, [shown])

  return (
    <div ref={box} className={'bd' + (ready && under ? ' on' : '')} aria-hidden="true">
      {under && (
        <div className="bd-blur">
          {under.layers.map((l) => (
            <Layer
              key={keyOf(l)}
              layer={l}
              x={l.x - under.x}
              y={l.y - under.y}
              onReady={() => {
                setReady(true)
                box.current?.parentElement?.dispatchEvent(new Event('bd-frame'))
              }}
            />
          ))}
        </div>
      )}
    </div>
  )
}

function Layer({
  layer,
  x,
  y,
  onReady
}: {
  layer: BackdropLayer
  x: number
  y: number
  onReady: () => void
}): React.JSX.Element {
  return (
    <img
      src={layer.image}
      alt=""
      draggable={false}
      decoding="sync"
      style={{ left: x, top: y, width: layer.width, height: layer.height }}
      onLoad={onReady}
    />
  )
}
