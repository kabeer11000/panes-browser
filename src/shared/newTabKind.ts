import type { TabKind } from './tabkind'
import type { TorState } from './tor'

/**
 * The kind of tab Enter opens from the search popover. The popover's chip (private or Tor mode) decides; without one,
 * Shift+Enter opens what was typed in a private tab and Alt+Enter in a Tor tab. Ctrl+Enter (beside, in a split) and
 * both modifiers at once stay ordinary tabs, so no key falls into a mode it did not ask for.
 */
export function enterKind(
  chip: TabKind,
  keys: { shiftKey?: boolean; altKey?: boolean; ctrlKey?: boolean; metaKey?: boolean }
): TabKind {
  if (chip !== 'normal') return chip
  if (keys.ctrlKey || keys.metaKey) return 'normal'
  if (keys.altKey && !keys.shiftKey) return 'tor'
  if (keys.shiftKey && !keys.altKey) return 'private'
  return 'normal'
}

/** What a private or Tor mode is called where it is offered (the popover's chip, its placeholder). */
export const KIND_NAME: Record<Exclude<TabKind, 'normal'>, string> = {
  private: 'Private',
  tor: 'Tor'
}

/** How far Tor has got, for a Tor tab waiting on it (the preview, its card, the popover's Tor mode). */
export interface TorWait {
  text: string
  /** 0 to 100 while it connects; 0 also while nothing is known yet (the line then runs on its own). */
  progress: number
  /** It stopped (an error, or turned off): a Retry starts it again. */
  failed: boolean
}

/**
 * Tor not up yet, in words: "Connecting to Tor 45%", or why it stopped. Null once it is ready, so nothing is shown.
 * `off` counts as stopped only where a Tor tab is waiting on it; the popover's Tor mode, where nothing waits yet,
 * passes `offIsIdle` and gets null for it (Tor starts when the page is opened).
 */
export function torWait(
  tor: { state: TorState; progress: number },
  offIsIdle = false
): TorWait | null {
  if (tor.state === 'ready') return null
  if (tor.state === 'downloading' || tor.state === 'starting') {
    const p = Math.max(0, Math.min(100, Math.round(tor.progress)))
    return { text: `Connecting to Tor${p > 0 ? ` ${p}%` : ''}`, progress: p, failed: false }
  }
  if (tor.state === 'off' && offIsIdle) return null
  return {
    text: tor.state === 'error' ? 'Tor could not connect' : 'Tor is off',
    progress: 0,
    failed: true
  }
}
