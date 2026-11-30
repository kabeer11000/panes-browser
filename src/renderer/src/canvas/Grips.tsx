import { CORNER_GRIPS, type GripDir } from './selectionGrips'

type DataAttrs = Record<`data-${string}`, string>

/**
 * The selection chrome of one thing on the board, the same for every kind (selection.css): a 1px outline, square
 * corners, sides that are only hit areas, rotate zones just outside the corners and the size label shown while it is
 * resized. Everything keeps its size on screen at any zoom (--gs). It sits inside the thing it belongs to, so a resize
 * that restyles the thing directly (cards, notes, sections) carries it along.
 *
 * `attrs` are the data attributes the board's gestures read to tell which grip was pressed (useBoardGestures).
 * Unselected, it only lends its sides and corners to the pointer while the thing is under it (selection.css).
 */
export function Grips({
  on,
  dirs,
  attrs,
  rotate,
  size
}: {
  /** Selected: the outline and corners are drawn. */
  on: boolean
  dirs: readonly GripDir[]
  attrs: (d: GripDir) => DataAttrs
  /** The data attributes of the rotate zones, for what turns (shapes and text). */
  rotate?: DataAttrs | null
  /** The size label's text; when missing the resize gesture writes it (sizeLabel in selectionGrips.ts). */
  size?: string
}): React.JSX.Element {
  return (
    <div className={'cv-grips' + (on ? ' on' : '')} aria-hidden="true">
      <i className="cv-selbox" />
      {on &&
        rotate &&
        CORNER_GRIPS.map((d) => <i key={'r' + d} className={'cv-grip rot ' + d} {...rotate} />)}
      {dirs.map((d) => (
        <i
          key={d}
          className={'cv-grip ' + d + (d.length === 2 ? ' corner' : ' side')}
          {...attrs(d)}
        />
      ))}
      <span className="cv-size">{size}</span>
    </div>
  )
}
