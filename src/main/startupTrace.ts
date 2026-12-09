import { app } from 'electron'
import { appendFileSync } from 'fs'
import { join } from 'path'

/**
 * Where startup time goes, for finding it: each mark is the time in milliseconds since the process started, and one
 * line of them is appended to startup-trace.log in the data folder once the window's page has loaded. Always on (a
 * line of a hundred bytes a start): a slow start on someone's computer (a cold disk after boot) is then on record
 * there.
 */
const marks: Array<[string, number]> = []

export function mark(name: string): void {
  marks.push([name, Math.round(performance.now())])
}

export function flushTrace(): void {
  if (marks.length === 0) return
  try {
    appendFileSync(
      join(app.getPath('userData'), 'startup-trace.log'),
      `${new Date().toISOString()} ${marks.map(([name, ms]) => `${name}=${ms}`).join(' ')}\n`
    )
  } catch {
    // tracing is only an aid: never a reason to fail
  }
  marks.length = 0
}
