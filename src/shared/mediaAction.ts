/** What the right-click menu can do to an image, video or audio element in a page (Chrome's media items). */
export type MediaAction = 'load-image' | 'reload' | 'loop' | 'controls'

/**
 * Runs in the page (its source is sent, see mediaActionScript): the element right-clicked is the one under the
 * pointer, or, where the point is not this frame's (a frame inside the page), the one with the address the menu was
 * opened on. Electron reports the address and the point, never the element.
 */
export function pageMediaAction(action: MediaAction, src: string, x: number, y: number): boolean {
  const media = (e: Element | null): e is HTMLImageElement | HTMLMediaElement =>
    !!e && /^(IMG|VIDEO|AUDIO)$/.test(e.tagName)
  const same = (e: HTMLImageElement | HTMLMediaElement): boolean =>
    e.currentSrc === src || (e as HTMLImageElement).src === src
  const hit = document.elementFromPoint(x, y)
  // (a video playing a stream may report no address at all: the one under the pointer is it)
  const el =
    media(hit) && (!src || same(hit))
      ? hit
      : !src
        ? undefined
        : Array.from(document.querySelectorAll('img, video, audio')).find(
            (e): e is HTMLImageElement | HTMLMediaElement => media(e) && same(e)
          )
  if (!el) return false
  if (action === 'load-image') {
    // asked for again: a failed image is not kept, so setting its address anew fetches it
    for (const attr of ['srcset', 'src']) {
      const v = el.getAttribute(attr)
      if (v === null) continue
      el.setAttribute(attr, '')
      el.setAttribute(attr, v)
    }
    return true
  }
  if (!('load' in el)) return false
  if (action === 'reload') el.load()
  else if (action === 'loop') el.loop = !el.loop
  else el.controls = !el.controls
  return true
}

/** The script that does `action` in a page, for the point (in CSS pixels) and address the menu was opened on. */
export const mediaActionScript = (action: MediaAction, src: string, x: number, y: number): string =>
  `(${pageMediaAction.toString()})(${JSON.stringify(action)}, ${JSON.stringify(src)}, ${x}, ${y})`
