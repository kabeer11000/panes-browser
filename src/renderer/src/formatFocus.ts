/**
 * Tells main when a chat box that takes formatting keys (`data-format-keys`) has the keyboard. Main runs Ctrl+B
 * (sidebar) and Ctrl+U (page source) before the window's page sees them; while such a box is focused it lets the
 * formatting keys through instead (main/index.ts). Anywhere else (the address bar, a page) the shortcuts are as before.
 */
export function installFormatFocus(): void {
  let on = false
  const set = (next: boolean): void => {
    if (next === on) return
    on = next
    window.api.setFormatFocus(next)
  }
  const takes = (t: EventTarget | null): boolean =>
    t instanceof Element && !!t.closest('[data-format-keys]')
  document.addEventListener('focusin', (e) => set(takes(e.target)))
  document.addEventListener('focusout', (e) => {
    if (!takes(e.relatedTarget)) set(false)
  })
  // the keyboard went to a page view or another window
  window.addEventListener('blur', () => set(false))
  // and came back: the box may have kept the focus all along (no focusin then)
  window.addEventListener('focus', () => set(takes(document.activeElement)))
}
