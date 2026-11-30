/**
 * Typing ahead of a field that is not there yet: Ctrl+T, then typing at once. The field (the address popover, the
 * board's new-card search) mounts a frame or ten later, and the keys pressed meanwhile used to go nowhere. They are
 * kept here and handed to the field when it appears (see renderer/typeAhead.ts).
 */

/** How long the window waits for the field after Ctrl+T (by its own clock, once it runs), keeping what is typed. */
export const TYPE_AHEAD_MS = 1500

export interface KeyLike {
  key: string
  ctrlKey: boolean
  metaKey: boolean
  altKey: boolean
}

/** Enter, kept at the end of the buffer: the field goes with what was typed as soon as it is there. */
const ENTER = '\n'

/**
 * The buffer after one key, or null when the key is not typing (a shortcut, an arrow): leave it to the page. Enter
 * is kept too (typed fast, an address and Enter were all in before the field came, and the Enter was lost): after it
 * nothing more is typing for the field, the page it opens is on its way. Enter with nothing typed is held from the
 * page and does nothing.
 */
export function typeAheadKey(buf: string, e: KeyLike): string | null {
  if (e.ctrlKey || e.metaKey || e.altKey) return null
  const typing = e.key === 'Enter' || e.key === 'Backspace' || e.key.length === 1
  if (buf.endsWith(ENTER)) return typing ? buf : null
  if (e.key === 'Enter') return buf ? buf + ENTER : ''
  if (e.key === 'Backspace') return buf.slice(0, -1)
  return e.key.length === 1 ? buf + e.key : null
}

/** What was typed ahead, and whether Enter followed it. */
export function readTypeAhead(buf: string): { text: string; submit: boolean } {
  return buf.endsWith(ENTER)
    ? { text: buf.slice(0, -ENTER.length), submit: true }
    : { text: buf, submit: false }
}

/**
 * The longest main keeps the keys for a window that has not said it is done with them (a window frozen, a field
 * that never came): past it they go where they land, as any key does.
 */
export const TYPE_AHEAD_MAX_MS = 5000

/**
 * Main's side of the hand-off. From Ctrl+T every typing key, wherever it lands (the window or a page), is kept from
 * where it landed and sent to the window, numbered, in the order typed: the window's own page would otherwise handle
 * a key arriving straight from the keyboard ahead of the "start keeping keys" message and the keys sent before it,
 * when it is busy (the board took it as a shortcut, the search got the keys out of order). Main keeps doing so until
 * the window says it has handled the last key sent (`keepDone`), which it says once the field has the keyboard or
 * it has stopped waiting for one; keys sent meanwhile keep it going until the window has seen them too.
 */
export interface Keeping {
  open: boolean
  /** The number of the last key sent to the window. */
  sent: number
  /** Not past this (ms since epoch), whatever the window says (TYPE_AHEAD_MAX_MS). */
  until: number
}

export const NOT_KEEPING: Keeping = { open: false, sent: 0, until: 0 }

/** Ctrl+T at `now`: keep from here. */
export function keepStart(now: number): Keeping {
  return { open: true, sent: 0, until: now + TYPE_AHEAD_MAX_MS }
}

/** A key at `now`: kept (its number, to send with it) or left where it landed (null). */
export function keepKey(
  k: Keeping,
  now: number,
  e: KeyLike
): { keep: Keeping; seq: number | null } {
  if (!k.open) return { keep: k, seq: null }
  if (now > k.until) return { keep: NOT_KEEPING, seq: null }
  if (typeAheadKey('', e) === null) return { keep: k, seq: null }
  const seq = k.sent + 1
  return { keep: { ...k, sent: seq }, seq }
}

/** The window has handled keys up to `seq` and needs no more: done, unless keys after it are on their way. */
export function keepDone(k: Keeping, seq: number): Keeping {
  return k.open && seq >= k.sent ? NOT_KEEPING : k
}
