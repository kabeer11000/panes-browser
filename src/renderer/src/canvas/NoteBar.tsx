import { NOTE_COLOR_NAMES, type Box, type Viewport } from '@shared/ai/canvas'
import { TrashIcon } from './icons'
import { BarButton, BarSep, BarSwatch, SelectionBar } from './SelectionBar'

/**
 * The bar over selected sticky notes: their paper colour, and delete. The colours are the notes' own
 * (selection.css --note-0 to --note-5, the same as the notes themselves).
 */
export function NoteBar({
  box,
  view,
  boardW,
  color,
  onColor,
  onDelete
}: {
  box: Box
  view: Viewport
  boardW: number
  /** Their colour when they all have the same, else null. */
  color: number | null
  onColor: (c: number) => void
  onDelete: () => void
}): React.JSX.Element {
  return (
    <SelectionBar box={box} view={view} boardW={boardW} label="Note">
      {NOTE_COLOR_NAMES.map((name, c) => (
        <BarSwatch
          key={name}
          label={name}
          color={`var(--note-${c})`}
          on={color === c}
          onClick={() => onColor(c)}
        />
      ))}
      <BarSep />
      <BarButton label="Delete" keys="Del" onClick={onDelete}>
        <TrashIcon />
      </BarButton>
    </SelectionBar>
  )
}
