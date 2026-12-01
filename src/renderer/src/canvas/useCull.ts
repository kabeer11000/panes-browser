import { useState } from 'react'
import { cullItems, type Culled, type Rect } from '@shared/boardCull'
import { sameDeps } from '@shared/depsCache'

/**
 * The items of one kind (sections, notes, drawings) worth mounting now: on a large board those around the screen
 * (`area`, see boardCull) and the ones `keep` holds on to; on a small one all of them, as always. Worked out again only
 * when the items, the area or what `deps` names changes (idOf, boxOf and keep are made each render: deps is what they
 * read), and what was mounted stays while the area does (cullItems), so a change to the board never unmounts something
 * gliding away on screen.
 */
export function useCulled<T>(
  items: readonly T[],
  idOf: (t: T) => string,
  boxOf: (t: T) => Rect | null,
  area: Rect | null,
  keep: (t: T) => boolean,
  min: number,
  deps: readonly unknown[]
): readonly T[] {
  const inputs = [items, area, min, ...deps]
  // the last result and what it was worked out from (kept as React keeps a value from an earlier render)
  const [last, setLast] = useState<{
    inputs: unknown[]
    list: readonly T[]
    culled: Culled | null
  } | null>(null)
  if (last && sameDeps(last.inputs, inputs)) return last.list
  const r = cullItems(items, idOf, boxOf, area, keep, last?.culled ?? null, min)
  setLast({ inputs, list: r.list, culled: r.culled })
  return r.list
}
