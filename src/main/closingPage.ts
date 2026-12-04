import type { WebContents } from 'electron'

type Commands = Pick<Electron.Debugger, 'attach' | 'sendCommand'>
type Closable = Pick<WebContents, 'close'> & { debugger: Commands }

const refuseAttach = (): never => {
  throw new Error('the page is closing')
}
const refuseCommand = (): Promise<never> => Promise.reject(new Error('the page is closing'))

/** The real methods of a closing page's debugger. Electron puts them on the object itself, not its prototype, so
 * they have to be kept to be put back: deleting the stand-ins would leave the debugger with no methods at all. */
const originals = new WeakMap<Commands, Commands>()

/**
 * Close a page, refusing every DevTools protocol command sent to it from now on. In Electron 45 a command sent to a
 * page that is closing but not yet destroyed crashes the whole browser process: a tab closed while its identity was
 * still being set up (main/identity.ts sends commands as a tab opens) took Panes down, every time, for a burst of
 * tabs opened and closed at once. Refused, attach throws and sendCommand rejects, as they do for a page already gone,
 * which every caller already handles.
 */
export function closePage(wc: Closable, opts?: Electron.CloseOpts): void {
  const dbg = wc.debugger
  if (!originals.has(dbg)) originals.set(dbg, { attach: dbg.attach, sendCommand: dbg.sendCommand })
  dbg.attach = refuseAttach
  dbg.sendCommand = refuseCommand
  wc.close(opts)
}

/** A page asked to close chose to stay after all (its beforeunload): commands reach it again. */
export function pageStays(wc: Closable): void {
  const dbg = wc.debugger
  const real = originals.get(dbg)
  if (!real) return
  originals.delete(dbg)
  dbg.attach = real.attach
  dbg.sendCommand = real.sendCommand
}
