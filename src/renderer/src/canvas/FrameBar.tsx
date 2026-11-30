import { FRAME_COLORS, type CanvasFrame, type Viewport } from '@shared/ai/canvas'
import { FRAME_HEAD_PX } from './boardShared'
import { PencilIcon, TrashIcon } from './icons'
import { BarButton, BarSep, BarSwatch, SelectionBar } from './SelectionBar'

/** The section colours by name (reading-connectors.css .fc0 to .fc6). */
const NAMES = ['Grey', 'Red', 'Orange', 'Yellow', 'Green', 'Blue', 'Violet']

/** The bar over a selected section: its colour, rename and delete, above its name (SelectionBar). */
export function FrameBar({
  frame,
  view,
  boardW,
  onColor,
  onRename,
  onDelete
}: {
  frame: CanvasFrame
  view: Viewport
  boardW: number
  onColor: (id: string, c: number | null) => void
  onRename: (id: string) => void
  onDelete: (id: string) => void
}): React.JSX.Element {
  const swatches: Array<number | null> = [
    null,
    ...Array.from({ length: FRAME_COLORS }, (_, i) => i)
  ]
  return (
    <SelectionBar box={frame} view={view} boardW={boardW} head={FRAME_HEAD_PX} label="Section">
      {swatches.map((c) => (
        <BarSwatch
          key={String(c)}
          label={c === null ? 'Space colour' : (NAMES[c] ?? `Colour ${c + 1}`)}
          cls={c === null ? undefined : `fc${c}`}
          on={(frame.color ?? null) === c}
          onClick={() => onColor(frame.id, c)}
        />
      ))}
      <BarSep />
      <BarButton label="Rename" onClick={() => onRename(frame.id)}>
        <PencilIcon />
      </BarButton>
      <BarButton
        label="Delete section and close its tabs (Undo brings them back)"
        onClick={() => onDelete(frame.id)}
      >
        <TrashIcon />
      </BarButton>
    </SelectionBar>
  )
}
