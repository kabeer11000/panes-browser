import { boundsOf, cardBox, type Box, type CanvasState } from './canvas'
import { markBox, marksOf } from './canvasMarks'

/**
 * The box drawn round a selection of several things (selection keys `c:`, `n:`, `f:`, `m:`; arrows are left out), and
 * whether that selection is exactly one group of drawings (Ctrl+G), which is outlined as one thing: its members are
 * not outlined one by one. Null when one thing or nothing is selected.
 */
export function selectionBox(
  s: CanvasState,
  sel: ReadonlySet<string>
): { box: Box; oneGroup: boolean } | null {
  const boxes: Box[] = []
  const units = new Set<string>()
  let marks = 0
  for (const key of sel) {
    const id = key.slice(2)
    let b: Box | null = null
    if (key.startsWith('c:')) {
      const c = s.cards.find((x) => x.id === Number(id))
      b = c ? cardBox(c) : null
      units.add(key)
    } else if (key.startsWith('n:')) {
      b = s.notes.find((x) => x.id === id) ?? null
      units.add(key)
    } else if (key.startsWith('f:')) {
      b = s.frames.find((x) => x.id === id) ?? null
      units.add(key)
    } else if (key.startsWith('m:')) {
      const m = marksOf(s).find((x) => x.id === id)
      b = m ? markBox(m) : null
      if (m) {
        marks++
        units.add(m.group ? `g:${m.group}` : key)
      }
    }
    if (b) boxes.push(b)
  }
  if (boxes.length < 2) return null
  const box = boundsOf(boxes)
  if (!box) return null
  return { box, oneGroup: units.size === 1 && marks === boxes.length }
}
