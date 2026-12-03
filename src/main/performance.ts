import { app } from 'electron'
import { readFileSync } from 'fs'
import { totalmem } from 'os'
import { join } from 'path'
import {
  flagsFor,
  isPerformanceMode,
  lowEndMode,
  resolveMode,
  type PerformanceMode,
  type RunningMode
} from '@shared/performance'

let running: RunningMode = 'balanced'

/**
 * `PANES_OFFSCREEN=1`: a test copy driven over the debugging port. Its window sits beyond every screen, never takes
 * focus, and keeps painting, so tests do not touch the desktop the user is working on.
 */
export const offscreenTest = !!process.env['PANES_OFFSCREEN']

/** The mode this run started in. Switches only count before the app is ready, so changing the setting needs a restart. */
export const runningMode = (): RunningMode => running

/**
 * Read the chosen mode straight from the settings file (the store is not up yet this early) and set
 * Chromium's switches for it. Must run before `app` is ready.
 */
export function applyPerformance(): void {
  let chosen: PerformanceMode = 'auto'
  try {
    const raw = JSON.parse(readFileSync(join(app.getPath('userData'), 'settings.json'), 'utf8'))
    if (isPerformanceMode(raw?.performanceMode)) chosen = raw.performanceMode
    // QUIC off (Settings, Network): all of it over TCP, for networks that block or break it
    if (raw?.quic === false) app.commandLine.appendSwitch('disable-quic')
  } catch {
    // first run, or an unreadable file: Auto
  }
  running = resolveMode(chosen, totalmem())
  const { switches, disableFeatures } = flagsFor(running, lowEndMode(chosen, totalmem()))
  for (const [name, value] of switches) {
    if (value === undefined) app.commandLine.appendSwitch(name)
    else app.commandLine.appendSwitch(name, value)
  }
  if (offscreenTest) {
    // keeps painting while off-screen and behind other windows (see offscreenTest)
    disableFeatures.push('CalculateNativeWinOcclusion')
    app.commandLine.appendSwitch('disable-backgrounding-occluded-windows')
    // These two reach every page, not just the window's: hidden tabs then ran their timers at full speed (100 a
    // second where a person's Panes allows one), which a measure of hidden tabs' cost must not have.
    // `PANES_OFFSCREEN=pages` leaves them off; the window's own page is on screen either way, so it is not slowed.
    if (process.env['PANES_OFFSCREEN'] !== 'pages') {
      app.commandLine.appendSwitch('disable-renderer-backgrounding')
      app.commandLine.appendSwitch('disable-background-timer-throttling')
    }
  }
  if (disableFeatures.length > 0) {
    app.commandLine.appendSwitch('disable-features', disableFeatures.join(','))
  }
}
