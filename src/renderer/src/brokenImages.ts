/**
 * An image that will not load is hidden instead of showing the browser's broken-picture icon. Pictures fail when the
 * machine runs short of memory (Chromium gives up decoding them), when a tab's picture is gone (it closed) or a site's
 * icon cannot be reached; the icon then sat in the window's corners and on cards. Elements that show their own
 * stand-in on error (onError) still do: this only keeps the icon itself away. Shown again once it loads.
 */
export function hideBrokenImages(): void {
  document.addEventListener(
    'error',
    (e) => {
      const t = e.target
      if (t instanceof HTMLImageElement) t.style.visibility = 'hidden'
    },
    true
  )
  document.addEventListener(
    'load',
    (e) => {
      const t = e.target
      if (t instanceof HTMLImageElement && t.style.visibility === 'hidden') t.style.visibility = ''
    },
    true
  )
}
