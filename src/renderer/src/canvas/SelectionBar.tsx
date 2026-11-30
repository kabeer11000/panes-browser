import { useLayoutEffect, useRef, useState, type ReactNode } from 'react'
import type { Box, Viewport } from '@shared/ai/canvas'
import { barPlace } from '@shared/ai/barPlace'

/** The bar's own buttons, in order (not the items of a menu it opened). */
const ITEMS = 'button:not(:disabled):not([role^="menuitem"])'

/**
 * The bar over a selection, the same for every kind (notes, sections, drawings, arrows): one rounded strip of colour
 * swatches and icon buttons. It is placed on the board, so it pans with what it belongs to, and keeps its size on
 * screen at any zoom (selection.css .cv-sbar, --vk): 12px above the selection (above a section's name), or below it
 * when there is no room above, and moved in from the board's sides. Each button's name is its tooltip (Panes' own,
 * tooltip.ts, under the bar). A toolbar to the keyboard: one tab stop, the arrow keys move along it, Esc leaves it.
 */
export function SelectionBar({
  box,
  view,
  boardW,
  head = 0,
  label,
  children
}: {
  /** What it belongs to, in board units. */
  box: Box
  /** The viewport and the board's width when it was drawn: where there is room for it. */
  view: Viewport
  boardW: number
  /** Room to leave above the box at 100% (a section's name chip), px. */
  head?: number
  label: string
  children: ReactNode
}): React.JSX.Element {
  const bar = useRef<HTMLDivElement>(null)
  const [w, setW] = useState(0)
  const place = barPlace(box, view, boardW, w, head)
  // its width, once drawn, for keeping it inside the board
  useLayoutEffect(() => {
    const el = bar.current
    if (el && el.offsetWidth !== w) setW(el.offsetWidth)
  })
  // one tab stop: the button last focused (the first at the start)
  const active = useRef(0)
  const items = (): HTMLButtonElement[] =>
    bar.current ? [...bar.current.querySelectorAll<HTMLButtonElement>(ITEMS)] : []
  const roving = (to: number): void => items().forEach((b, i) => (b.tabIndex = i === to ? 0 : -1))
  useLayoutEffect(() => {
    if (active.current >= items().length) active.current = 0
    roving(active.current)
  })
  return (
    <div className="cv-sbar-at" style={{ transform: `translate(${place.x}px, ${place.y}px)` }}>
      <div
        ref={bar}
        className={'cv-sbar' + (place.below ? ' below' : '')}
        role="toolbar"
        aria-label={label}
        data-tip-below=""
        style={{ '--bx': `${place.shift}px`, '--head': head } as React.CSSProperties}
        onPointerDown={(e) => e.stopPropagation()}
        onDoubleClick={(e) => e.stopPropagation()}
        onFocus={(e) => {
          const i = items().indexOf(e.target as unknown as HTMLButtonElement)
          if (i >= 0) active.current = i
        }}
        onKeyDown={(e) => {
          if (e.key === 'Escape') {
            e.stopPropagation()
            ;(document.activeElement as HTMLElement | null)?.blur()
            return
          }
          const all = items()
          const i = all.indexOf(document.activeElement as HTMLButtonElement)
          if (i < 0) return
          const to =
            e.key === 'ArrowRight'
              ? (i + 1) % all.length
              : e.key === 'ArrowLeft'
                ? (i - 1 + all.length) % all.length
                : e.key === 'Home'
                  ? 0
                  : e.key === 'End'
                    ? all.length - 1
                    : -1
          if (to < 0) return
          e.preventDefault()
          e.stopPropagation()
          active.current = to
          roving(to)
          all[to].focus()
        }}
      >
        {children}
      </div>
    </div>
  )
}

/** An icon button in the bar. Its label is its tooltip and its name to a screen reader. */
export function BarButton({
  label,
  keys,
  on,
  disabled,
  wide,
  onClick,
  children,
  ...aria
}: {
  label: string
  /** Its shortcut, shown as keys in the tooltip. */
  keys?: string
  /** A toggle that is on, or a menu that is open. */
  on?: boolean
  disabled?: boolean
  /** Holds text, not an icon. */
  wide?: boolean
  onClick: () => void
  children: ReactNode
  'aria-pressed'?: boolean
  'aria-haspopup'?: 'menu'
  'aria-expanded'?: boolean
}): React.JSX.Element {
  return (
    <button
      type="button"
      className={'cv-sbtn' + (on ? ' on' : '') + (wide ? ' wide' : '')}
      aria-label={label}
      title={keys ? `${label} (${keys})` : label}
      disabled={disabled}
      onClick={onClick}
      {...aria}
    >
      {children}
    </button>
  )
}

/** A colour in the bar: `color` is any CSS colour, `cls` a class that sets --fc instead (a section's colours). */
export function BarSwatch({
  label,
  color,
  cls,
  on,
  onClick
}: {
  label: string
  color?: string
  cls?: string
  on: boolean
  onClick: () => void
}): React.JSX.Element {
  return (
    <button
      type="button"
      className={'cv-swatch' + (cls ? ' ' + cls : '') + (on ? ' on' : '')}
      style={color ? ({ '--fc': color } as React.CSSProperties) : undefined}
      aria-label={label}
      aria-pressed={on}
      title={label}
      onClick={onClick}
    />
  )
}

export function BarSep(): React.JSX.Element {
  return <span className="cv-ssep" aria-hidden="true" />
}
