import { readdirSync } from 'fs'
import { loadJson } from '../durableFile'

/**
 * The folder of board files (`boards/<spaceId>.json`) and the single file before it (ai-canvas.json): read by the
 * boards database to import them (boardDb.ts), and by boardFiles.ts, which keeps the boards in them when SQLite
 * cannot be used. Without Electron.
 */

/** Space ids as file names: integers only, so no id can name a file elsewhere. */
export const KEY = /^-?\d{1,16}$/
/** A board file, or what a crash mid-write left of one. */
const FILE = /^(-?\d{1,16})\.json(?:\.tmp|\.sync\.tmp|\.bak)?$/
/** Written once the old single file's boards are all out in files of their own. */
export const MIGRATED = 'migrated'

/** The spaces with a board file in `dir` (or what a crash mid-write left of one); none when there is no `dir`. */
export function boardKeys(dir: string): string[] {
  const keys = new Set<string>()
  let names: string[]
  try {
    names = readdirSync(dir)
  } catch {
    return []
  }
  for (const name of names) {
    const m = FILE.exec(name)
    if (m) keys.add(m[1])
  }
  return [...keys]
}

/** The boards in the single file of earlier versions (`{ spaces: { [spaceId]: board } }`), unchecked; null for none. */
export function readLegacyBoards(file: string): Record<string, unknown> | null {
  return loadJson<Record<string, unknown>>(file, {
    accept: (raw) => {
      const spaces = (raw as { spaces?: unknown }).spaces
      return spaces && typeof spaces === 'object' ? (spaces as Record<string, unknown>) : null
    },
    aside: false
  }).value
}
