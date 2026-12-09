/**
 * Which of Panes' shortcuts a web page gets first. As in Chrome, a few are always Panes' (new, close and switch tabs,
 * the address, reload, DevTools, leaving full screen): a page must never be able to trap them. The rest go to the page,
 * and Panes acts only on a press the page left alone (the frame preload reports it: preload/pageKeys.ts). An editor's
 * Ctrl+B is bold, a site's Ctrl+F its own search, a site's Esc closes its own menu instead of the board's preview.
 */

export interface KeyLike {
  key: string
  ctrlKey: boolean
  metaKey: boolean
  shiftKey: boolean
  altKey: boolean
}

/** One name per press, as 'mod+shift+b' ('mod' is Ctrl, or Cmd on a Mac; the key lower-cased). */
export function shortcutOf(e: KeyLike): string {
  let s = ''
  if (e.ctrlKey || e.metaKey) s += 'mod+'
  if (e.altKey) s += 'alt+'
  if (e.shiftKey) s += 'shift+'
  return s + String(e.key).toLowerCase()
}

const each = (prefix: string, keys: string): string[] => [...keys].map((k) => prefix + k)

/** Panes' shortcuts that the page has first (main/tabs.ts handleKey holds what each does). */
export const PAGE_FIRST: ReadonlySet<string> = new Set([
  ...each('mod+', 'ubfgdhjpsm\\,=+-0'),
  ...each('mod+shift+', ' bgapeysklod+'),
  'mod+shift+delete',
  ...each('mod+alt+', '123456789'),
  ...['arrowleft', 'arrowright', 'arrowup', 'arrowdown'].map((k) => 'alt+shift+' + k),
  'alt+p',
  'f3',
  'shift+f3'
])

/** Keys an editable field uses itself without saying so (native bold and underline in rich text). */
const EDIT_KEYS: ReadonlySet<string> = new Set(['mod+b', 'mod+u'])

/** Whether the frame should report this press at all (Esc closes the board's preview when the page leaves it). */
export function watched(combo: string): boolean {
  return combo === 'escape' || PAGE_FIRST.has(combo)
}

/** How long a page has to react to Esc (a menu closing on key-up) before the press counts as left alone. */
export const ESC_WATCH_MS = 150

export interface PressState {
  /** a page listener called preventDefault */
  prevented: boolean
  /** the focus was in a text field or rich-text area */
  editable: boolean
  /** Esc with an open <dialog>/popover or something in full screen: the browser's own use of it */
  browserUse: boolean
  /** Esc: the page visibly reacted (something opened or closed, the focus moved) */
  reacted: boolean
}

/** Whether a press the page has seen is still Panes' to act on. */
export function unclaimed(combo: string, s: PressState): boolean {
  if (s.prevented) return false
  if (combo === 'escape') return !s.browserUse && !s.reacted
  return !(s.editable && EDIT_KEYS.has(combo))
}
