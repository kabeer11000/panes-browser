import type { Anchor } from '@renderer/components/SearchPalette'
import type { TabKind } from '@shared/tabkind'

/**
 * The canvas asks the app for its search popover (the same one the address bar opens: history, open tabs,
 * suggestions), anchored where the board wants it, and gets back what was picked instead of a navigation.
 * Resolves with the address or search text, or null when it was closed without a pick.
 */
export interface CanvasSearchRequest {
  req: number
  anchor: Anchor
  /** What the field starts with (a card's address when changing it). */
  initial: string
  /** The tab whose address this is (the preview's page): it is the one in front, never a tab to switch to. */
  tab?: number
  /** Opened in private or Tor mode (Ctrl+Shift+N): what is typed opens in a tab of that kind. */
  kind?: TabKind
  /** For a new tab (Ctrl+T), not this page's address: the field says so. */
  newTab?: boolean
}

/** What was picked, and the kind of tab it is for: 'normal', or private or Tor (the mode's chip, Shift or Alt+Enter). */
export interface CanvasSearchPick {
  text: string
  kind: TabKind
}

let seq = 0

/** As askSearch, with the kind of tab the pick is for. */
export function askSearchKind(
  anchor: Anchor,
  initial = '',
  tab?: number,
  kind?: TabKind,
  newTab = false
): Promise<CanvasSearchPick | null> {
  const req = ++seq
  return new Promise((resolve) => {
    const done = (e: Event): void => {
      const d = (e as CustomEvent<{ req: number; text: string | null; kind?: TabKind }>).detail
      if (d?.req !== req) return
      window.removeEventListener('panes:canvas-search-result', done)
      resolve(d.text ? { text: d.text, kind: d.kind ?? 'normal' } : null)
    }
    window.addEventListener('panes:canvas-search-result', done)
    window.dispatchEvent(
      new CustomEvent<CanvasSearchRequest>('panes:canvas-search', {
        detail: { req, anchor, initial, tab, kind, newTab }
      })
    )
  })
}

/** The text picked for an ordinary tab, or null (closed, or picked for a private or Tor tab, which callers of this
 * one do not open). */
export async function askSearch(
  anchor: Anchor,
  initial = '',
  tab?: number
): Promise<string | null> {
  const got = await askSearchKind(anchor, initial, tab)
  return got && got.kind === 'normal' ? got.text : null
}

/** A bar-shaped anchor centred on a point of the window, kept inside it. */
export function anchorAt(x: number, y: number, width = 600): Anchor {
  const w = Math.min(width, window.innerWidth - 16)
  return {
    left: Math.min(window.innerWidth - 8 - w, Math.max(8, x - w / 2)),
    top: Math.min(window.innerHeight - 60, Math.max(8, y - 22)),
    width: w,
    height: 44,
    radius: 12
  }
}

/** An anchor over an element (the preview's title, say), at least `minWidth` wide. */
export function anchorOver(el: Element, minWidth = 560): Anchor {
  const r = el.getBoundingClientRect()
  const w = Math.min(Math.max(r.width, minWidth), window.innerWidth - 16)
  return {
    left: Math.min(window.innerWidth - 8 - w, Math.max(8, r.left)),
    top: r.top + r.height / 2 - 20,
    width: w,
    height: 40,
    radius: 10
  }
}
