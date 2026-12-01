import { app, BrowserWindow, desktopCapturer } from 'electron'
import startHelper from './sourcesWorker?nodeWorker'
import type { SourcesJob, SourcesReply } from './sourcesWorker'
import {
  HELPER_TIMEOUT_MS,
  helperArgs,
  SOURCES_PROTOCOL,
  toScreenSource,
  withOwnIds,
  type SourceRequest
} from '@shared/sourceHelper'
import type { ScreenSource } from '@shared/types'

/** More than any answer needs (a few hundred windows, screens' pictures at ~10 KB each). */
const MAX_OUTPUT = 8 * 1024 * 1024
/** Helper failures in a row after which this session lists in-process (an antivirus that blocks it, say). */
const MAX_FAILURES = 2
let failures = 0

/**
 * The screens and windows a share picker offers. On Windows the listing runs in a helper copy of Panes (see
 * shared/sourceHelper.ts), started from a worker thread, so Panes' main process, and every page, the board and
 * touchpad scrolling with it, never stops for it. Anywhere else, when the loader cannot run the helper, or when the
 * helper fails or takes longer than HELPER_TIMEOUT_MS, it is listed here as before. Null when the system could not
 * list them this time.
 */
export async function listDesktopSources(req: SourceRequest): Promise<ScreenSource[] | null> {
  if (helperUsable()) {
    const found = await fromHelper(req)
    if (found) {
      failures = 0
      return withOwnIds(found, ownWindowIds())
    }
    failures++
    console.warn('[sources] the helper failed: listing in-process')
  }
  return inProcess(req)
}

function helperUsable(): boolean {
  return (
    process.platform === 'win32' &&
    globalThis.panesLoader?.sources === SOURCES_PROTOCOL &&
    failures < MAX_FAILURES
  )
}

/** The ids Panes' own windows are captured by from inside Panes. */
function ownWindowIds(): string[] {
  const ids: string[] = []
  for (const w of BrowserWindow.getAllWindows()) {
    try {
      if (!w.isDestroyed()) ids.push(w.getMediaSourceId())
    } catch {
      // a window going away
    }
  }
  return ids
}

async function inProcess(req: SourceRequest): Promise<ScreenSource[] | null> {
  const found = await desktopCapturer
    .getSources({ types: req.types, thumbnailSize: req.thumb, fetchWindowIcons: false })
    .catch(() => null)
  const withThumb = req.thumb.width > 0 && req.thumb.height > 0
  return found?.map((s) => toScreenSource(s, withThumb)) ?? null
}

/** Run the helper from a worker thread; null when it fails, says nothing usable or runs out of time. */
function fromHelper(req: SourceRequest): Promise<ScreenSource[] | null> {
  const env = { ...process.env }
  // Either would start it as plain Node (no desktopCapturer) or point it at the user's data folder.
  delete env['ELECTRON_RUN_AS_NODE']
  delete env['PANES_USERDATA']
  const job: SourcesJob = {
    exe: process.execPath,
    args: helperArgs(req, app.isPackaged, app.getAppPath()),
    env,
    timeoutMs: HELPER_TIMEOUT_MS,
    maxOutput: MAX_OUTPUT
  }
  return new Promise((resolve) => {
    let worker: ReturnType<typeof startHelper>
    try {
      worker = startHelper({ workerData: job })
    } catch {
      resolve(null)
      return
    }
    const done = (value: SourcesReply): void => {
      clearTimeout(backstop)
      void worker.terminate()
      resolve(value)
    }
    // The worker gives up at HELPER_TIMEOUT_MS itself; this is for a worker that never answers at all.
    const backstop = setTimeout(() => done(null), HELPER_TIMEOUT_MS + 1000)
    worker.once('message', (reply: SourcesReply) => done(Array.isArray(reply) ? reply : null))
    worker.once('error', () => done(null))
    worker.once('exit', () => done(null)) // after an answer, resolving again changes nothing
  })
}
