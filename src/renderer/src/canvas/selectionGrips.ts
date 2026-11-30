/** A side or corner of a selection box: the way it resizes. */
export type GripDir = 'n' | 'e' | 's' | 'w' | 'nw' | 'ne' | 'se' | 'sw'

export const ALL_GRIPS: readonly GripDir[] = ['n', 'e', 's', 'w', 'nw', 'ne', 'se', 'sw']
/** What only grows wider (text, tables, checklists, code): its left and right sides. */
export const SIDE_GRIPS: readonly GripDir[] = ['e', 'w']
export const CORNER_GRIPS: readonly GripDir[] = ['nw', 'ne', 'se', 'sw']

/** "W × H" of a box, as the size label reads it. */
export const sizeText = (w: number, h: number): string => `${Math.round(w)} × ${Math.round(h)}`

/** Writes the size label inside `el` (a thing being resized by restyling it directly). */
export function sizeLabel(el: Element | null, w: number, h: number): void {
  const label = el?.querySelector(':scope > .cv-grips > .cv-size')
  if (label) label.textContent = sizeText(w, h)
}
