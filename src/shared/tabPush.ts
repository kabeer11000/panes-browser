import { reuse } from './reuse'

/**
 * What moves on a tab while its page loads and is looked at: the address as it commits and redirects, the title the
 * page sets (often twice), its icon, the spinner, the way back and forward, the time it was last on screen. Main
 * pushes the whole tab state for each of them: five to seven pushes for one page opened.
 */
export const LOAD_FIELDS = [
  'url',
  'title',
  'favicon',
  'loading',
  'canGoBack',
  'canGoForward',
  'usedAt',
  'aiTitle'
] as const

const loadField = new Set<string>(LOAD_FIELDS)

/** Deep equality, as reuse() sees it (it hands back `a` itself for an equal `b`). */
const same = (a: unknown, b: unknown): boolean => reuse(a, b) === a

/**
 * Whether `next` differs from `prev` only in tabs' load fields: the same tabs in the same order, nothing else in the
 * state changed. Such a push can be drawn when the window has a moment (a transition, renderer hooks/useTabs.ts)
 * instead of at once: each one re-rendered the whole canvas board, 50 to 90 ms in the dev build, and a page opened
 * from the board stalled the preview opening on it. Anything else (a tab opened, closed, moved, grouped, playing, a
 * call, the active tab, spaces, layout) stays urgent: drags and drops wait on those pushes to settle.
 */
export function loadOnly<S extends { tabs: ReadonlyArray<{ id: number }> }>(
  prev: S | null,
  next: S
): boolean {
  if (!prev || prev === next) return false
  const keys = new Set([...Object.keys(prev), ...Object.keys(next)])
  for (const k of keys) {
    if (k === 'tabs') continue
    if (!same((prev as Record<string, unknown>)[k], (next as Record<string, unknown>)[k]))
      return false
  }
  const a = prev.tabs
  const b = next.tabs
  if (a.length !== b.length) return false
  let moved = false
  for (let i = 0; i < a.length; i++) {
    const p = a[i] as unknown as Record<string, unknown>
    const n = b[i] as unknown as Record<string, unknown>
    if (p.id !== n.id) return false
    for (const k of new Set([...Object.keys(p), ...Object.keys(n)])) {
      if (same(p[k], n[k])) continue
      if (!loadField.has(k)) return false
      moved = true
    }
  }
  return moved
}
