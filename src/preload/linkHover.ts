import { ipcRenderer } from 'electron'
import { HOVER_DWELL_MS, linkOrigin } from '@shared/prefetch'

/**
 * The pointer resting on a link to another site: main connects to that site ahead of the click (main/prefetch.ts),
 * if the tab may (not private or Tor, the setting on: main decides). Only the origin leaves the page, once per site
 * and page until main has had time to forget it.
 */
export function installLinkHover(): void {
  let timer: ReturnType<typeof setTimeout> | undefined
  let pending: Element | null = null
  const sent = new Set<string>()
  document.addEventListener(
    'pointerover',
    (e) => {
      const a = e.target instanceof Element ? e.target.closest('a[href], area[href]') : null
      if (a === pending) return
      clearTimeout(timer)
      pending = a
      if (!a) return
      timer = setTimeout(() => {
        pending = null
        const href = (a as HTMLAnchorElement | HTMLAreaElement).href
        const origin = typeof href === 'string' ? linkOrigin(href, location.href) : null
        if (!origin || sent.has(origin)) return
        sent.add(origin)
        // main keeps its own count per site; the page asks again later, as the connection will have closed by then
        setTimeout(() => sent.delete(origin), 30_000)
        ipcRenderer.send('preconnect:link', origin)
      }, HOVER_DWELL_MS)
    },
    { capture: true, passive: true }
  )
}
