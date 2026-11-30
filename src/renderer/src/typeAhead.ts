import {
  TYPE_AHEAD_MS,
  readTypeAhead,
  typeAheadKey,
  typeAheadSince,
  type KeyLike
} from '@shared/typeAhead'

/** Keys typed since Ctrl+T while no field had the keyboard; null when not waiting for one. */
let buf: string | null = null
let until = 0
/** Keys seen lately while not waiting, with when they were pressed (epoch ms): Ctrl+T's message may come after them. */
let recent: (KeyLike & { at: number })[] = []

/** When a key was pressed, as epoch ms (the event's own stamp, not when it was handled). */
const pressedAt = (e: Event): number => performance.timeOrigin + e.timeStamp

/**
 * Ctrl+T was pressed (at `since`, epoch ms, when main saw it): keep what is typed until a field takes it
 * (takeTypeAhead), or a moment has passed. Keys already seen that were pressed after Ctrl+T are the start of it.
 */
export function startTypeAhead(since = Date.now()): void {
  buf = typeAheadSince(recent, since)
  recent = []
  until = performance.now() + TYPE_AHEAD_MS
}

/** The field that was waited for is here: what was typed meanwhile, and whether Enter followed it, once. */
export function takeTypeAhead(): { text: string; submit: boolean } {
  const s = buf ?? ''
  buf = null
  return readTypeAhead(s)
}

const isField = (a: Element | null): a is HTMLElement =>
  a instanceof HTMLElement && a.matches('input, textarea, [contenteditable="true"]')

/**
 * A key typed into a page just after Ctrl+T, before the window had the keyboard (main kept it from the page): into the
 * field if it is here already, else kept for it like any other key typed ahead.
 */
export function pageKey(key: string): void {
  const field = document.activeElement
  if (isField(field)) {
    // Enter as the field's own key handler sees it (it opens what was typed)
    if (key === 'Enter')
      field.dispatchEvent(new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true }))
    // as typing would (the field's own input event follows, so React sees it)
    else if (key === 'Backspace') document.execCommand('delete')
    else document.execCommand('insertText', false, key)
    return
  }
  const next = typeAheadKey(buf ?? '', { key, ctrlKey: false, metaKey: false, altKey: false })
  if (next === null) return
  buf = next
  until = performance.now() + TYPE_AHEAD_MS
}

/** Listens for those keys, before anything else on the page sees them. Once, at start. */
export function installTypeAhead(): void {
  window.addEventListener(
    'keydown',
    (e) => {
      if (buf === null || performance.now() > until) {
        buf = null
        // not waiting (yet): remember it briefly, in case Ctrl+T's message is still on its way
        if (isField(document.activeElement)) return
        const at = pressedAt(e)
        recent = recent.filter((r) => at - r.at < 1000)
        recent.push({ key: e.key, ctrlKey: e.ctrlKey, metaKey: e.metaKey, altKey: e.altKey, at })
        return
      }
      // a field has the keyboard now: the keys are its
      if (isField(document.activeElement)) return
      const next = typeAheadKey(buf, e)
      if (next === null) return
      buf = next
      e.preventDefault()
      e.stopPropagation()
    },
    true
  )
}
