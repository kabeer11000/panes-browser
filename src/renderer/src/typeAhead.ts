import { TYPE_AHEAD_MAX_MS, TYPE_AHEAD_MS, readTypeAhead, typeAheadKey } from '@shared/typeAhead'

/** Keys typed since Ctrl+T for a field still to come; null when nothing is kept. */
let buf: string | null = null
/** Still keeping keys for the field (and main still sending them): until it comes, or a moment with no typing. */
let keeping = false
let expire: number | undefined
let drop: number | undefined
/** The number of the last key main sent here (pageKey): what this window has handled, for main (keepDone). */
let seen = 0

/** Tells main the keys it sent are handled and it can let the keyboard be (shared/typeAhead keepDone). */
const done = (): void => window.api.typeAheadDone(seen)

/**
 * No more keeping: the field took what was typed, or nothing was typed for a moment. Main lets go once it hears. What
 * was typed stays for a field that comes late (a busy window can take a while after it runs again), not for ever.
 */
function stopKeeping(): void {
  window.clearTimeout(expire)
  keeping = false
  done()
}

/** Keeps a moment more, by this window's own clock (from when it runs again, if it was busy). */
function wait(): void {
  window.clearTimeout(expire)
  expire = window.setTimeout(stopKeeping, TYPE_AHEAD_MS)
}

/**
 * Ctrl+T was pressed: keep what is typed until a field takes it (takeTypeAhead). Main keeps every typing key from
 * Ctrl+T on and sends it here in order (pageKey) until this window says it is done with them, so none reaches the
 * page before this message, nor a board shortcut.
 */
export function startTypeAhead(): void {
  buf = ''
  seen = 0
  keeping = true
  wait()
  window.clearTimeout(drop)
  drop = window.setTimeout(() => (buf = null), TYPE_AHEAD_MAX_MS)
}

/** The field that was waited for is here: what was typed meanwhile, and whether Enter followed it, once. */
export function takeTypeAhead(): { text: string; submit: boolean } {
  const s = buf ?? ''
  if (buf !== null) {
    buf = null
    window.clearTimeout(drop)
    stopKeeping()
  }
  return readTypeAhead(s)
}

const isField = (a: Element | null): a is HTMLElement =>
  a instanceof HTMLElement && a.matches('input, textarea, [contenteditable="true"]')

/**
 * A key typed just after Ctrl+T, kept by main from where it landed (this window or a page) and sent here with its
 * number: into the field if it has the keyboard, else kept for the field like any other key typed ahead.
 */
export function pageKey(key: string, seq: number): void {
  seen = Math.max(seen, seq)
  const field = document.activeElement
  if (isField(field)) {
    // Enter as the field's own key handler sees it (it opens what was typed)
    if (key === 'Enter')
      field.dispatchEvent(new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true }))
    // as typing would (the field's own input event follows, so React sees it)
    else if (key === 'Backspace') document.execCommand('delete')
    else document.execCommand('insertText', false, key)
  } else if (buf !== null)
    buf = typeAheadKey(buf, { key, ctrlKey: false, metaKey: false, altKey: false }) ?? buf
  // main can stop once it knows this one is handled; while still keeping, it goes on a moment more
  if (keeping) wait()
  else done()
}

/**
 * While keeping, a typing key that reaches this window straight from the keyboard (main stopped keeping, see
 * TYPE_AHEAD_MAX_MS) is kept too, before anything else on the page sees it. Once, at start.
 */
export function installTypeAhead(): void {
  window.addEventListener(
    'keydown',
    (e) => {
      // a field has the keyboard now: the keys are its
      if (!keeping || buf === null || isField(document.activeElement)) return
      const next = typeAheadKey(buf, e)
      if (next === null) return
      buf = next
      wait()
      e.preventDefault()
      e.stopPropagation()
    },
    true
  )
}
