/** Files are in this drag (from another app), as opposed to a card, a tab or some text. */
export const hasFiles = (dt: Pick<DataTransfer, 'types'> | null): boolean =>
  !!dt?.types.includes('Files')

/**
 * The files in a drop or a paste, folders left out: a dropped folder comes through as a File of no use (it cannot be
 * read), and sending one failed only once the line was up. `items` say which is a folder; they are only readable
 * during the event itself, so call this from its handler.
 */
export function filesIn(dt: Pick<DataTransfer, 'items' | 'files'> | null): File[] {
  if (!dt) return []
  const items = Array.from(dt.items ?? []).filter((i) => i.kind === 'file')
  if (!items.length) return Array.from(dt.files ?? [])
  const out: File[] = []
  for (const item of items) {
    if (item.webkitGetAsEntry?.()?.isDirectory) continue
    const f = item.getAsFile()
    if (f) out.push(f)
  }
  return out
}
