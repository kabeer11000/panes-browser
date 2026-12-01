import { useEffect, useRef, type RefObject } from 'react'
import type { CanvasState } from '@shared/ai/canvas'
import type { TabKind } from '@shared/tabkind'
import { useStableCallback } from '@renderer/hooks/useStableCallback'

/** How long a new tab's card is waited for before the preview gives up switching to it. */
const WAIT_MS = 15_000

/**
 * A new tab opened from the preview (Ctrl+T over it, Shift or Alt+Enter in its address popover): made behind the board
 * as the kind asked for, opened from the page in front so its card lands beside that page's (useBoardTabSync), and
 * put in the preview in place once its card is on the board: no close and open flight, and the board behind is not
 * moved (it stays where the person left it). Only while the preview it was asked from is still the one open.
 */
export function useNewBeside({
  cards,
  expandedNow,
  switchPreview
}: {
  cards: CanvasState['cards'] | undefined
  expandedNow: RefObject<number | null>
  switchPreview: (next: number, live?: boolean, still?: boolean) => void
}): (text: string, kind: TabKind, from?: number) => void {
  const want = useRef<{ id: number; preview: number; at: number } | null>(null)
  const tryNow = useStableCallback((): void => {
    const w = want.current
    if (!w) return
    // the preview was closed or moved on meanwhile, or the card never came: nothing to switch
    if (expandedNow.current !== w.preview || Date.now() - w.at > WAIT_MS) {
      want.current = null
      return
    }
    if (!cards?.some((c) => c.id === w.id)) return
    want.current = null
    switchPreview(w.id, true, true)
  })
  useEffect(() => tryNow(), [cards, tryNow])
  return useStableCallback((text: string, kind: TabKind, from?: number): void => {
    const preview = expandedNow.current
    if (preview === null) return
    void window.api.canvas.openKind(text, kind, from).then((id) => {
      if (id === null) return
      want.current = { id, preview, at: Date.now() }
      tryNow() // its card may be on the board already (the tabs' update came before this answer)
    })
  })
}
