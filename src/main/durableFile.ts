import {
  closeSync,
  existsSync,
  fdatasyncSync,
  openSync,
  readFileSync,
  renameSync,
  writeSync
} from 'fs'
import { open, rename } from 'fs/promises'

/**
 * Files that survive a crash or a power loss mid-write, without Electron (worker threads use this too).
 *
 * A write goes to a temporary file that is forced to disk before it replaces the old one, and the copy it replaces is
 * kept as `<file>.bak`. Without the forced write, Windows can keep a rename and lose the data behind it, leaving an
 * empty file after a hard reset. Reading tries the file, then a finished temporary copy a crash left before its
 * rename, then the backup.
 */

/**
 * Where a value came from when it loaded.
 * - `file`: the file itself.
 * - `backup`: the file was unreadable (a crash or power loss mid-write) and a good older copy was used.
 * - `new`: there was nothing on disk yet.
 * - `broken`: files were there but none could be read.
 */
export type StoreSource = 'file' | 'backup' | 'new' | 'broken'

/** Parsed contents, or null for a missing, empty, zero-filled, cut-off or wrongly shaped file. */
export function readJson(file: string, wantArray: boolean): unknown {
  let text: string
  try {
    text = readFileSync(file, 'utf8')
  } catch {
    return null
  }
  try {
    const raw: unknown = JSON.parse(text)
    if (wantArray) return Array.isArray(raw) ? raw : null
    return raw !== null && typeof raw === 'object' && !Array.isArray(raw) ? raw : null
  } catch {
    return null
  }
}

/** Keep an unreadable file under another name, so no save can write over what may still be recovered from it. */
export function setAside(file: string): void {
  try {
    renameSync(file, `${file.slice(0, -'.json'.length)}.corrupt-${Date.now()}.json`)
  } catch (err) {
    console.error('[store] could not set aside', file, err)
  }
}

/**
 * The newest readable copy of a JSON file (see above). `accept` can turn a parsed copy down (wrong contents) so the
 * next one is tried. With `aside`, an unreadable file is renamed out of the way (see setAside); readers that must
 * not move files (a worker while main runs) leave it off.
 */
export function loadJson<T>(
  file: string,
  opts: { wantArray?: boolean; accept?: (raw: unknown) => T | null; aside?: boolean } = {}
): { value: T | null; source: StoreSource } {
  const { wantArray = false, aside = true } = opts
  const accept = opts.accept ?? ((raw: unknown) => raw as T)
  // newest first: the file, then a finished temporary copy a crash left before its rename, then the backup
  const candidates = [file, file + '.tmp', file + '.sync.tmp', file + '.bak']
  let value: T | null = null
  let from = -1
  for (let i = 0; i < candidates.length && value === null; i++) {
    const raw = readJson(candidates[i], wantArray)
    value = raw === null ? null : accept(raw)
    if (value !== null) from = i
  }
  const mainThere = existsSync(file)
  const anyThere = mainThere || candidates.some((f) => existsSync(f))
  if (aside && mainThere && from !== 0) setAside(file)
  const source: StoreSource =
    value === null ? (anyThere ? 'broken' : 'new') : from === 0 ? 'file' : 'backup'
  return { value, source }
}

/** The current file becomes the backup, the written copy the file. A missing current file is no error. */
function swapInSync(file: string, tmp: string): void {
  try {
    renameSync(file, file + '.bak')
  } catch {
    // first write: nothing to keep
  }
  renameSync(tmp, file)
}

/** Write `text` durably, synchronously (quitting, or a worker thread). Throws when it could not. */
export function writeDurableSync(file: string, text: string, tmpSuffix = '.sync.tmp'): void {
  const tmp = file + tmpSuffix
  const fd = openSync(tmp, 'w')
  try {
    writeSync(fd, text)
    fdatasyncSync(fd)
  } finally {
    closeSync(fd)
  }
  swapInSync(file, tmp)
}

/**
 * Write `text` durably without blocking the thread on the disk. `stillWanted` is asked before each rename: when it
 * says no (a newer copy landed meanwhile), the written copy is left as a temporary file. Throws when it could not.
 */
export async function writeDurable(
  file: string,
  text: string,
  stillWanted: () => boolean = () => true
): Promise<void> {
  const tmp = file + '.tmp'
  const fh = await open(tmp, 'w')
  try {
    await fh.writeFile(text)
    await fh.datasync() // on disk before the rename, or a power loss can leave the renamed file empty
  } finally {
    await fh.close()
  }
  if (!stillWanted()) return
  try {
    await rename(file, file + '.bak')
  } catch {
    // first write: nothing to keep
  }
  if (!stillWanted()) return // a newer copy landed between the two renames
  await rename(tmp, file)
}
