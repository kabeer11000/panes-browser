import { useLayoutEffect, useState, type RefObject } from 'react'

/**
 * While `open`, whatever had the keyboard before it opened gets it back when it closes, if the focus would otherwise be
 * lost: left on nothing (the focused row or field went with the menu) or still inside `ref`. A press elsewhere that
 * took the focus somewhere else keeps it there. Without this, picking from a menu or pressing Escape in it left the
 * keyboard nowhere, and Tab started again from the top of the window.
 */
export function useFocusReturn(ref: RefObject<HTMLElement | null>, open = true): void {
  // read as it opens, in the render: by its effects a field inside may already have taken the focus (autoFocus)
  const [seen, setSeen] = useState(() => ({ open, before: open ? document.activeElement : null }))
  if (seen.open !== open) setSeen({ open, before: open ? document.activeElement : null })
  const before = seen.before
  useLayoutEffect(() => {
    if (!open || !(before instanceof HTMLElement) || before === document.body) return
    // as it is now: by the cleanup the ref may already be empty
    const box = ref.current
    // after the commit: React puts the focus back on the element that had it before a commit, and a menu leaving with
    // an animation is still in the page then, so a focus moved during the commit was taken straight back
    return () =>
      queueMicrotask(() => {
        if (!before.isConnected) return
        const now = document.activeElement
        if (!now || now === document.body || (box?.contains(now) ?? false))
          before.focus({ preventScroll: true })
      })
  }, [open, before, ref])
}
