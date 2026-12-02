import { ipcRenderer } from 'electron'
import { ESC_WATCH_MS, shortcutOf, unclaimed, watched } from '@shared/pageKeys'

/**
 * Reports to main a Panes shortcut this frame's page left alone (shared/pageKeys.ts), once the page's own listeners
 * have all had it (they run before or after this one depending on when they were added, so it looks a task later).
 */
export function installPageKeys(): void {
  addEventListener(
    'keydown',
    (e) => {
      if (!e.isTrusted || e.isComposing) return // a script's own key press is not the user's
      const combo = shortcutOf(e)
      if (!watched(combo)) return
      const esc = combo === 'escape'
      if (esc && e.repeat) return
      const browserUse = esc && (!!document.fullscreenElement || dialogOpen())
      const editable = isEditable(e.composedPath()[0])
      const reaction = esc ? watchReaction() : null
      setTimeout(
        () => {
          const reacted = reaction?.() ?? false
          if (unclaimed(combo, { prevented: e.defaultPrevented, editable, browserUse, reacted }))
            ipcRenderer.send('keys:unclaimed', {
              key: e.key,
              ctrlKey: e.ctrlKey,
              metaKey: e.metaKey,
              shiftKey: e.shiftKey,
              altKey: e.altKey
            })
        },
        esc ? ESC_WATCH_MS : 0
      )
    },
    true
  )
}

function dialogOpen(): boolean {
  try {
    return !!document.querySelector('dialog[open], :popover-open')
  } catch {
    return !!document.querySelector('dialog[open]')
  }
}

function isEditable(t: EventTarget | undefined): boolean {
  if (!(t instanceof HTMLElement)) return false
  return t.isContentEditable || t instanceof HTMLTextAreaElement || t instanceof HTMLInputElement
}

/** The attributes a menu, dialog or panel opening or closing changes (class and style churn too much to count). */
const STATE_ATTRS = [
  'open',
  'hidden',
  'inert',
  'aria-expanded',
  'aria-hidden',
  'aria-modal',
  'data-state'
]

/**
 * Watches whether the page visibly reacts to Esc (on key-down or key-up): an element added or removed, something
 * opening or closing, the focus moving. Returns the check, which also stops watching.
 * ponytail: a page that adds elements all the time (a live feed) reads as reacting, so Esc there leaves the preview
 * open; clicking outside still closes it.
 */
function watchReaction(): () => boolean {
  const focus = document.activeElement
  let reacted = false
  const mo = new MutationObserver((list) => {
    if (list.some(meaningful)) reacted = true
  })
  mo.observe(document, {
    subtree: true,
    childList: true,
    attributes: true,
    attributeFilter: STATE_ATTRS
  })
  return () => {
    if (mo.takeRecords().some(meaningful)) reacted = true
    mo.disconnect()
    return reacted || document.activeElement !== focus
  }
}

function meaningful(r: MutationRecord): boolean {
  if (r.type === 'attributes') return true
  const el = (n: Node): boolean => n.nodeType === Node.ELEMENT_NODE
  return [...r.addedNodes].some(el) || [...r.removedNodes].some(el)
}
