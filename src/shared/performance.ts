export type PerformanceMode = 'auto' | 'balanced' | 'efficient'
export type RunningMode = Exclude<PerformanceMode, 'auto'>

/** At or below this much memory, Auto picks Efficient: that is where saving a few hundred MB matters. */
export const AUTO_EFFICIENT_BELOW_GB = 9

const GB = 1024 ** 3

/** Auto means "decide from this computer's memory"; the other two are taken as given. */
export function resolveMode(mode: PerformanceMode, totalMemBytes: number): RunningMode {
  if (mode === 'auto')
    return totalMemBytes < AUTO_EFFICIENT_BELOW_GB * GB ? 'efficient' : 'balanced'
  return mode
}

/**
 * Below this much memory Auto also runs Chromium in low-end-device mode; Efficient chosen by hand always does.
 * Lower than AUTO_EFFICIENT_BELOW_GB on purpose: on desktop that mode cuts what video and moving pages lean on, not
 * just memory. Each page's media buffer limit is much smaller (less read ahead, so high-bitrate video stalls sooner on
 * an uneven network), idle players lose their decoders at once once a video has played (a stall when they resume),
 * the renderer's decoded-image cache drops from 256 MB to 32 MB and its raster upload buffer from 32 MB to 8 MB
 * (images decoded again and tiles late while scrolling or animating), and GPU raster is held to 4 samples. An 8 GB
 * laptop (7.5 to 8 GB seen) has room for those; 6 GB and less is where the saving is worth them.
 */
export const AUTO_LOW_END_BELOW_GB = 7

/** Whether Chromium runs in low-end-device mode (see AUTO_LOW_END_BELOW_GB); pass it to flagsFor. */
export function lowEndMode(mode: PerformanceMode, totalMemBytes: number): boolean {
  if (mode === 'auto') return totalMemBytes < AUTO_LOW_END_BELOW_GB * GB
  return mode === 'efficient'
}

export const isPerformanceMode = (v: unknown): v is PerformanceMode =>
  v === 'auto' || v === 'balanced' || v === 'efficient'

export interface ChromiumFlags {
  /** Plain switches, optionally with a value. */
  switches: Array<[string, string?]>
  /** Chromium features to turn off (they share one switch, so they are merged here). */
  disableFeatures: string[]
}

const CACHE_BYTES = { balanced: 512 * 1024 ** 2, efficient: 256 * 1024 ** 2 } as const

/**
 * The Chromium switches for a mode. Measured on a window with eight tabs of one site open:
 * `process-per-site` alone halves the processes (12 to 5) and takes about 20% off private memory,
 * low-end-device mode about 9% more, and dropping the spare renderer a little more. Tabs on the same
 * site share a process in both modes (different sites never do): a little less separation between
 * same-site tabs, for a lot less memory. Efficient also runs in low-end mode, unless `lowEnd` (see lowEndMode) says
 * otherwise.
 */
export function flagsFor(mode: RunningMode, lowEnd = mode === 'efficient'): ChromiumFlags {
  // FedCm: Google's sign-in tries the browser's own account chooser first, which embedded Chromium does not have
  // ("FedCM get() rejects with NetworkError"), and only falls back to the pop-up when the API is simply absent.
  const disableFeatures = ['SpareRendererForSitePerProcess', 'FedCm', 'FedCmAutoReauthn']
  const switches: Array<[string, string?]> = [
    ['disk-cache-size', String(CACHE_BYTES[mode])],
    ['process-per-site']
  ]
  if (lowEnd) switches.push(['enable-low-end-device-mode'])
  return { switches, disableFeatures }
}
