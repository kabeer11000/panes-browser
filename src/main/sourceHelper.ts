import { app, desktopCapturer } from 'electron'
import { tmpdir } from 'os'
import { join } from 'path'
import {
  formatAnswer,
  HELPER_SELF_EXIT_MS,
  SOURCES_PROTOCOL,
  toScreenSource,
  type SourceRequest
} from '@shared/sourceHelper'

/**
 * The helper side of listing screens and windows out of Panes' main process (see shared/sourceHelper.ts). Run by the
 * loader in place of Panes when it is started with SOURCES_FLAG: it takes no single-instance lock, opens no window,
 * never reads or writes the user's data folder, lists what was asked, prints it and exits.
 */
export function runSourceHelper(req: SourceRequest | null): void {
  // A throwaway data folder (Chromium writes its own state there), the same one for every helper so none pile up.
  app.setPath('userData', join(tmpdir(), 'panes-source-helper'))
  // Listing needs no GPU process: one less process to start.
  app.disableHardwareAcceleration()
  if (process.platform === 'darwin') app.dock?.hide()
  if (!req) {
    app.exit(2)
    return
  }
  setTimeout(() => app.exit(3), HELPER_SELF_EXIT_MS).unref()
  void app
    .whenReady()
    .then(() =>
      desktopCapturer.getSources({
        types: req.types,
        thumbnailSize: req.thumb,
        fetchWindowIcons: false
      })
    )
    .then((found) => {
      const withThumb = req.thumb.width > 0 && req.thumb.height > 0
      const answer = formatAnswer(found.map((s) => toScreenSource(s, withThumb)))
      process.stdout.write(answer, () => app.exit(0))
    })
    .catch(() => app.exit(1))
}

declare global {
  // What the loader that started this process can do: set by the loader before the app loads (an older loader sets
  // nothing). Read by an app layer, which may be newer than the loader it runs under.
  var panesLoader: { sources?: number } | undefined
}

/** The loader says it can run the helper (before it loads the app). */
export function announceSourceHelper(): void {
  globalThis.panesLoader = { ...globalThis.panesLoader, sources: SOURCES_PROTOCOL }
}
