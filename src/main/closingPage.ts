import type { WebContents } from 'electron'

type Closable = Pick<WebContents, 'close'> & {
  debugger: Pick<Electron.Debugger, 'attach' | 'sendCommand'>
}

const refuseAttach = (): never => {
  throw new Error('the page is closing')
}
const refuseCommand = (): Promise<never> => Promise.reject(new Error('the page is closing'))

/**
 * Close a page, refusing every DevTools protocol command sent to it from now on. In Electron 45 a command sent to a
 * page that is closing but not yet destroyed crashes the whole browser process: a tab closed while its identity was
 * still being set up (main/identity.ts sends commands as a tab opens) took Panes down, every time, for a burst of
 * tabs opened and closed at once. Refused, attach throws and sendCommand rejects, as they do for a page already gone,
 * which every caller already handles.
 */
export function closePage(wc: Closable, opts?: Electron.CloseOpts): void {
  wc.debugger.attach = refuseAttach
  wc.debugger.sendCommand = refuseCommand
  wc.close(opts)
}

/** A page asked to close chose to stay after all (its beforeunload): commands reach it again. */
export function pageStays(wc: Closable): void {
  const dbg = wc.debugger as Partial<Closable['debugger']>
  if (dbg.attach === refuseAttach) delete dbg.attach
  if (dbg.sendCommand === refuseCommand) delete dbg.sendCommand
}
