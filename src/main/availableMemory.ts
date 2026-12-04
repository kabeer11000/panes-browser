import { execFile } from 'child_process'
import { freemem } from 'os'
import { vmStatAvailable } from '@shared/vmStat'

/** How often macOS's figure is read again (vm_stat, a few ms in a process of its own). */
const MAC_EVERY_MS = 10_000

let mac: number | null = null

/**
 * Memory the system can hand out now, in bytes. Windows' and Linux's os.freemem() already count what they would give
 * up (standby, MemAvailable); macOS's does not (see shared/vmStat.ts), so there it is read from vm_stat in the
 * background and kept.
 */
export function availableMemory(): number {
  return mac ?? freemem()
}

/** At start: on macOS, keep the figure fresh. */
export function watchAvailableMemory(): void {
  if (process.platform !== 'darwin') return
  const read = (): void => {
    execFile('/usr/bin/vm_stat', { timeout: 5000 }, (err, out) => {
      if (!err) mac = vmStatAvailable(out) ?? mac
    })
  }
  read()
  setInterval(read, MAC_EVERY_MS).unref()
}
