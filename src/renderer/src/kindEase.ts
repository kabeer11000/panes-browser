import { useLayoutEffect, useRef, useSyncExternalStore } from 'react'
import type { TabKind } from '@shared/tabkind'
import './kindEase.css'

/**
 * The kind of the page in front in the board's preview: in a split, the pane with the keyboard. Expanded says it as
 * the focus moves, so the window's look follows at once, never waiting for main's next state push (which came late and
 * flipped the colours after the page was already in front). Null while no preview is open.
 */
let previewKind: TabKind | null = null
const subs = new Set<() => void>()

export function setPreviewKind(k: TabKind | null): void {
  if (k === previewKind) return
  previewKind = k
  for (const f of subs) f()
}

/** The kind the window shows for the preview now (null: no preview). */
export const previewKindNow = (): TabKind | null => previewKind

const subscribe = (f: () => void): (() => void) => {
  subs.add(f)
  return () => void subs.delete(f)
}

export function usePreviewKind(): TabKind | null {
  return useSyncExternalStore(subscribe, () => previewKind)
}

/** How long the colours are eased for (kindEase.css), plus a margin so the attribute outlives the transition. */
const EASE_MS = 180 + 120

/**
 * The window's colours ease into a private or Tor look and back (kindEase.css), only when the kind changes: a space
 * switched to, or the theme being edited, still changes at once as before. Set in a layout effect, so the attribute is
 * there before the colours themselves change (App sets them in a passive effect after it).
 */
export function useKindEase(kind: TabKind): void {
  const last = useRef(kind)
  useLayoutEffect(() => {
    if (last.current === kind) return
    last.current = kind
    const el = document.documentElement
    el.setAttribute('data-kind-ease', '')
    const t = window.setTimeout(() => el.removeAttribute('data-kind-ease'), EASE_MS)
    return () => {
      window.clearTimeout(t)
      el.removeAttribute('data-kind-ease')
    }
  }, [kind])
}
