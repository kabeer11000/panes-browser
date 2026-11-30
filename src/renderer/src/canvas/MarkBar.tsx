import { useCallback, useRef, useState } from 'react'
import { Presence } from '@renderer/components/Presence'
import { useDismiss } from './useDismiss'
import {
  HEADING_MIN,
  isBlock,
  isShape,
  MARK_COLORS,
  TEXT_SIZES,
  type Align,
  type CanvasMark,
  type MarkPatch
} from '@shared/ai/canvasMarks'
import type { Box, Viewport } from '@shared/ai/canvas'
import {
  ArrangeIcon,
  GroupIcon,
  LockIcon,
  OutlineIcon,
  TrashIcon,
  UngroupIcon,
  UnlockIcon
} from './icons'
import { BarButton, BarSep, BarSwatch, SelectionBar } from './SelectionBar'

const SIZES = [12, 14, TEXT_SIZES.body, 20, TEXT_SIZES.heading, 40, 56]
const ALIGN: Array<{ how: Align; label: string }> = [
  { how: 'left', label: 'Align left' },
  { how: 'center', label: 'Align centres' },
  { how: 'right', label: 'Align right' },
  { how: 'top', label: 'Align top' },
  { how: 'middle', label: 'Align middles' },
  { how: 'bottom', label: 'Align bottom' }
]
/** The drawing colours the bar offers: m1 (the space's accent) is left out, it is ink on a light board. */
const BAR_COLORS = Array.from({ length: MARK_COLORS }, (_, c) => c).filter((c) => c !== 1)
const COLOR_NAMES = ['Ink', 'Accent', 'Red', 'Orange', 'Yellow', 'Green', 'Blue', 'Violet']

interface Props {
  marks: CanvasMark[]
  /** The box around them, in board units: the bar sits above it (below, when there is no room above). */
  box: Box
  view: Viewport
  boardW: number
  /** How many things move on their own (a group counts once): align needs 2, distribute 3. */
  units: number
  onPatch: (p: MarkPatch) => void
  onAlign: (how: Align) => void
  onDistribute: (axis: 'x' | 'y') => void
  onGroup: (group: boolean) => void
  onOrder: (to: 'front' | 'back') => void
  onDuplicate: () => void
  onDelete: () => void
}

const sizeOf = (m: CanvasMark): number =>
  m.size ?? (m.kind === 'text' ? 20 : isBlock(m.kind) ? 14 : 16)

/**
 * The bar over selected drawings (shapes, text, blocks, lines): colour, outline, text size, arrange, group, lock,
 * delete. What it shows follows what is selected: outline only for shapes, size only where there is text.
 */
export function MarkBar({
  marks,
  box,
  view,
  boardW,
  units,
  onPatch,
  onAlign,
  onDistribute,
  onGroup,
  onOrder,
  onDuplicate,
  onDelete
}: Props): React.JSX.Element {
  const [menu, setMenu] = useState(false)
  const menuBox = useRef<HTMLDivElement>(null)
  useDismiss(
    menu,
    menuBox,
    useCallback(() => setMenu(false), [])
  )
  const shapes = marks.filter((m) => isShape(m.kind))
  const texty = marks.filter((m) => !m.pts)
  const locked = marks.every((m) => m.locked)
  const grouped = marks.some((m) => m.group)
  const outlined = shapes.every((m) => m.stroke !== false)
  const one = marks[0]
  const colour = marks.every(
    (m) => (isShape(m.kind) ? m.fill : m.color) === (isShape(one.kind) ? one.fill : one.color)
  )
    ? isShape(one.kind)
      ? one.fill
      : one.color
    : null
  const size = texty.length ? sizeOf(texty[0]) : null
  const step = (dir: 1 | -1): void => {
    if (size === null) return
    const next = dir > 0 ? SIZES.find((v) => v > size) : SIZES.findLast((v) => v < size)
    if (next !== undefined) onPatch({ size: next })
  }
  return (
    <SelectionBar box={box} view={view} boardW={boardW} label="Drawing">
      {!locked && (
        <>
          {BAR_COLORS.map((c) => (
            <BarSwatch
              key={c}
              label={COLOR_NAMES[c] ?? `Colour ${c + 1}`}
              color={`var(--m${c})`}
              on={colour === c}
              // a shape takes the colour as its fill and outline; a line, text or block as its ink
              onClick={() => onPatch(shapes.length ? { fill: c, color: c } : { color: c })}
            />
          ))}
          {shapes.length > 0 && (
            <>
              <BarSwatch
                label="No fill"
                cls="none"
                on={colour === -1}
                onClick={() => onPatch({ fill: -1 })}
              />
              <BarSep />
              <BarButton
                label="Outline"
                on={outlined}
                aria-pressed={outlined}
                onClick={() => onPatch({ stroke: !outlined })}
              >
                <OutlineIcon />
              </BarButton>
            </>
          )}
          {size !== null && (
            <>
              <BarSep />
              <BarButton label="Smaller text" wide onClick={() => step(-1)}>
                <span aria-hidden="true">A−</span>
              </BarButton>
              <span className="cv-msize" aria-label="Text size">
                {size >= HEADING_MIN ? 'Heading' : size}
              </span>
              <BarButton label="Larger text" wide onClick={() => step(1)}>
                <span aria-hidden="true">A+</span>
              </BarButton>
            </>
          )}
          <BarSep />
          <div className="cv-mmenu-host" ref={menuBox}>
            <BarButton
              label="Arrange"
              on={menu}
              aria-haspopup="menu"
              aria-expanded={menu}
              onClick={() => setMenu((m) => !m)}
            >
              <ArrangeIcon />
            </BarButton>
            <Presence>
              {menu && (
                <div className="cv-menu cv-mmenu" role="menu" onClick={() => setMenu(false)}>
                  {ALIGN.map((a) => (
                    <button
                      key={a.how}
                      type="button"
                      role="menuitem"
                      disabled={units < 2}
                      onClick={() => onAlign(a.how)}
                    >
                      {a.label}
                    </button>
                  ))}
                  <button
                    type="button"
                    role="menuitem"
                    disabled={units < 3}
                    onClick={() => onDistribute('x')}
                  >
                    Space evenly across
                  </button>
                  <button
                    type="button"
                    role="menuitem"
                    disabled={units < 3}
                    onClick={() => onDistribute('y')}
                  >
                    Space evenly down
                  </button>
                  <button type="button" role="menuitem" onClick={() => onOrder('front')}>
                    Bring to front
                  </button>
                  <button type="button" role="menuitem" onClick={() => onOrder('back')}>
                    Send to back
                  </button>
                  <button type="button" role="menuitem" onClick={onDuplicate}>
                    Duplicate <small>Ctrl+D</small>
                  </button>
                </div>
              )}
            </Presence>
          </div>
          {(marks.length > 1 || grouped) && (
            <BarButton
              label={grouped ? 'Ungroup' : 'Group'}
              keys={grouped ? 'Ctrl+Shift+G' : 'Ctrl+G'}
              onClick={() => onGroup(!grouped)}
            >
              {grouped ? <UngroupIcon /> : <GroupIcon />}
            </BarButton>
          )}
        </>
      )}
      <BarButton
        label={locked ? 'Unlock' : 'Lock in place'}
        on={locked}
        aria-pressed={locked}
        onClick={() => onPatch({ locked: !locked })}
      >
        {locked ? <UnlockIcon /> : <LockIcon />}
      </BarButton>
      {!locked && (
        <BarButton label="Delete" keys="Del" onClick={onDelete}>
          <TrashIcon />
        </BarButton>
      )}
    </SelectionBar>
  )
}
