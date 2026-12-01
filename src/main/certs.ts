import { app, ipcMain, type Session } from 'electron'

/**
 * Chrome's way past a certificate it cannot trust: on the error page, Advanced, then "Proceed to <site> (unsafe)".
 * The site is then let through for the rest of this run (never saved), as Chrome does. Electron refuses every such
 * certificate on its own; without this a site on a self-signed or expired certificate (a router's page, a local dev
 * server) could not be opened at all.
 *
 * Each session keeps its own list: a site let through in a normal tab is not let through in a private or Tor one (nor
 * the other way round), and a private or Tor session's list goes with its last tab (forgetCertExceptions).
 */
let installed = false
const allowed = new WeakMap<Session, Set<string>>()

const listOf = (s: Session): Set<string> => {
  let l = allowed.get(s)
  if (!l) {
    l = new Set()
    allowed.set(s, l)
  }
  return l
}

/** The sites let through past a bad certificate in this session are asked about again. */
export function forgetCertExceptions(session: Session): void {
  allowed.delete(session)
}

export function installCertBypass(): void {
  // createWindow runs again on macOS once every window is closed; one handler, one allow-list, for the whole run
  if (installed) return
  installed = true
  // only from Panes' own error page, for an https address
  ipcMain.handle('int:cert-proceed', (e, url: unknown) => {
    if (!e.senderFrame?.url.startsWith('panes://error') || typeof url !== 'string') return false
    try {
      const u = new URL(url)
      if (u.protocol !== 'https:') return false
      listOf(e.sender.session).add(u.host)
      return true
    } catch {
      return false
    }
  })
  app.on('certificate-error', (event, wc, url, _error, _certificate, callback) => {
    try {
      if (!wc || !allowed.get(wc.session)?.has(new URL(url).host)) return
    } catch {
      return
    }
    event.preventDefault()
    callback(true)
  })
}
