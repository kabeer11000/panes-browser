import { app, crashReporter, type BrowserWindow, type WebContents } from 'electron'
import { appendFile, rename, stat } from 'fs/promises'
import { join } from 'path'
import {
  needsRotate,
  processLine,
  shouldReloadUi,
  whereOf,
  type ProcessEvent
} from '@shared/processLog'

/**
 * Records every Panes process that dies or stops answering in `process-log.jsonl` in the data folder (see
 * shared/processLog.ts), and keeps Chromium's crash dumps in the `Crashpad` folder there. Nothing is uploaded.
 * A window that goes blank for a moment, then comes back, is usually the GPU process restarting: this log says.
 */

/** Crash dumps kept locally. Must run before the app is ready to cover every process. */
export function startCrashDumps(): void {
  try {
    crashReporter.start({ uploadToServer: false, compress: true })
  } catch (err) {
    console.error('[process-log] crash dumps off:', err)
  }
}

const file = (): string => join(app.getPath('userData'), 'process-log.jsonl')

let queue: Promise<void> = Promise.resolve()

function memMb(): number | undefined {
  try {
    const kb = app.getAppMetrics().reduce((n, m) => n + m.memory.workingSetSize, 0)
    return Math.round(kb / 1024)
  } catch {
    return undefined
  }
}

/** Append one event (in order, off the main thread's way). */
export function logProcess(e: Omit<ProcessEvent, 'at' | 'memMb'>): void {
  const line = processLine({ at: Date.now(), memMb: memMb(), ...e }) + '\n'
  console.log('[process-log]', line.trim())
  queue = queue
    .then(async () => {
      const size = await stat(file()).then(
        (s) => s.size,
        () => 0
      )
      if (needsRotate(size, line.length)) await rename(file(), file() + '.old')
      await appendFile(file(), line)
    })
    .catch((err) => console.error('[process-log] write failed:', err))
}

/** Every child process and renderer of the app. Call once, when the app is ready. */
export function watchProcesses(): void {
  app.on('child-process-gone', (_e, d) =>
    logProcess({
      kind: 'child-gone',
      type: d.type,
      reason: d.reason,
      exitCode: d.exitCode,
      name: d.serviceName || d.name
    })
  )
  app.on('render-process-gone', (_e, wc, d) =>
    logProcess({
      kind: 'render-gone',
      reason: d.reason,
      exitCode: d.exitCode,
      where: wc.isDestroyed() ? '' : whereOf(wc.getURL())
    })
  )
}

/**
 * Load one of Panes' own pages again when its process dies (a few times a minute at most, see shouldReloadUi).
 * Panes' pages share processes: the window's page, the downloads bin, the permission prompt and others went down
 * together, and only a restart brought the ones without this back.
 */
export function reviveOnCrash(wc: WebContents): void {
  const reloads: number[] = []
  wc.on('render-process-gone', (_e, d) => {
    const now = Date.now()
    if (wc.isDestroyed() || !shouldReloadUi(d.reason, reloads, now)) return
    reloads.push(now)
    logProcess({ kind: 'ui-reload', reason: d.reason, where: whereOf(wc.getURL()) })
    wc.reload()
  })
}

/** The window: when it stops answering and answers again; its own page comes back if it dies. */
export function watchWindow(win: BrowserWindow): void {
  win.on('unresponsive', () => logProcess({ kind: 'unresponsive' }))
  win.on('responsive', () => logProcess({ kind: 'responsive' }))
  reviveOnCrash(win.webContents)
}
