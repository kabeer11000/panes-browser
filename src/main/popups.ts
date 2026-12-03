import { ipcMain, type WebContents } from 'electron'
import { originOf } from '@shared/permissions'
import { offerableUrl, popupVerdict } from '@shared/popups'
import type { PermissionManager } from './permissions'

/**
 * The pop-up blocker's main side (shared/popups.ts): a page's window.open() made without a click asks here, by a
 * synchronous message, whether its site may. The answer is the site's "Pop-ups" setting, read from the session's
 * permission store; with no setting the pop-up is blocked and offered on Panes' card (open it, or always allow the
 * site), one card per page at a time, so a page opening in a loop does not stack cards.
 */
export function registerPopupBlocker(
  permissions: PermissionManager,
  open: (wc: WebContents, url: string) => void
): void {
  const offering = new WeakSet<WebContents>()
  ipcMain.on('popup:blocked', (e, url: unknown) => {
    const wc = e.sender
    // the site is the page in the tab (as Chrome's setting is), not a frame inside it
    const origin = originOf(wc.getURL())
    const store = permissions.storeFor(wc.session)
    const verdict = origin && store ? popupVerdict(store.get(origin, 'popups')) : 'quiet'
    e.returnValue = verdict === 'open'
    if (verdict !== 'offer' || !origin || !store || offering.has(wc)) return
    const target = offerableUrl(url)
    offering.add(wc)
    let host = origin
    try {
      host = new URL(origin).host
    } catch {
      // the origin as it is
    }
    void permissions
      .confirm(
        {
          title: 'Pop-up blocked',
          detail: target
            ? `${host} tried to open ${target.length > 120 ? target.slice(0, 117) + '...' : target}`
            : `${host} tried to open a pop-up.`,
          choices: [
            { label: 'Always allow on this site' },
            ...(target ? [{ label: 'Open it', tone: 'primary' as const }] : [])
          ]
        },
        wc
      )
      .then((i) => {
        offering.delete(wc)
        if (i === null || wc.isDestroyed()) return
        if (i === 0) store.set(origin, ['popups'], 'allow')
        if (target) open(wc, target)
      })
  })
}
