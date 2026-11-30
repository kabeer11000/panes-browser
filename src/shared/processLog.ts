/**
 * The process log (main/processLog.ts): one JSON line per process that died or stopped answering, kept in the data
 * folder so a blank window, a crash or a freeze can be traced afterwards. Nothing leaves the computer.
 */

export interface ProcessEvent {
  /** ms since epoch */
  at: number
  /** what happened */
  kind: 'child-gone' | 'render-gone' | 'unresponsive' | 'responsive' | 'ui-reload'
  /** Chromium's process type: GPU, Utility, Zygote... (child-gone) */
  type?: string
  /** clean-exit, crashed, oom, killed, launch-failed, integrity-failure, abnormal-exit, memory-eviction */
  reason?: string
  exitCode?: number
  /** a utility process's service name, or its name */
  name?: string
  /** whose renderer: Panes' own page (in full) or a website (its host only) */
  where?: string
  /** working set of all Panes processes, MB, when it happened */
  memMb?: number
}

/** Where a renderer was, without the page's path or query: Panes' own pages in full, websites by host. */
export function whereOf(url: string): string {
  try {
    const u = new URL(url)
    if (u.protocol === 'panes:' || u.hostname === 'localhost' || u.protocol === 'file:')
      return u.protocol === 'file:' ? 'file' : `${u.protocol}//${u.host}${u.pathname}`
    return u.host || u.protocol
  } catch {
    return ''
  }
}

/** The line written for an event: JSON, with empty fields left out. */
export function processLine(e: ProcessEvent): string {
  const clean = Object.fromEntries(
    Object.entries(e).filter(([, v]) => v !== undefined && v !== '' && v !== null)
  )
  return JSON.stringify(clean)
}

/** The log is kept small: past this size it moves to `.old` (replacing the previous one) and starts again. */
export const PROCESS_LOG_MAX = 512 * 1024

export const needsRotate = (size: number, adding: number): boolean =>
  size + adding > PROCESS_LOG_MAX

/**
 * The window's own page died and should be loaded again: any end but a clean exit (a clean exit is the window
 * closing). Not more than `max` times in `windowMs`, so a page that crashes on load does not loop for ever.
 */
export function shouldReloadUi(
  reason: string,
  recent: number[],
  now: number,
  max = 3,
  windowMs = 60_000
): boolean {
  if (reason === 'clean-exit') return false
  return recent.filter((t) => now - t < windowMs).length < max
}
