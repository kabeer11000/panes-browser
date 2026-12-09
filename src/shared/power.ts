/**
 * What Panes does about the computer's power and graphics (main/power.ts watches them): on battery, with the processor
 * held back (hot, or the system's power plan), or with the screen locked it does less in the background; on integrated
 * graphics, whose memory is the computer's own, it keeps the effects light.
 */
export interface PowerFacts {
  onBattery: boolean
  /** The processor's speed limit, percent (100: none; Windows says when the system lowers it). */
  speedLimit: number
  locked: boolean
  /** The graphics in use are integrated (Intel, an AMD APU): no memory of their own, little to spare for effects. */
  integratedGpu: boolean
  /** Settings, "Save power on battery". */
  saveOnBattery: boolean
}

export interface PowerPlan {
  /** Panes' own pages without blur and glass (data-fx="low"), as efficient mode has them. */
  lightFx: boolean
  /** Background AI jobs (titles, indexing) wait; one a person asked for still goes. */
  holdBackgroundAi: boolean
  /** Hidden tabs stop running after REST_PURGE_MS instead of REST_FREEZE_MS (shared/memory.ts pickRests). */
  restSoon: boolean
  /** The board's GPU layer asks for the graphics that use least power, or the fastest (a laptop with two). */
  gpu: 'low-power' | 'high-performance'
}

/** Below this speed limit the processor counts as held back. */
export const THROTTLED_BELOW = 100

export function powerPlan(f: PowerFacts): PowerPlan {
  const saving = f.saveOnBattery && (f.onBattery || f.speedLimit < THROTTLED_BELOW)
  return {
    lightFx: saving || f.integratedGpu,
    holdBackgroundAi: saving || f.locked,
    restSoon: saving || f.locked,
    gpu: (f.saveOnBattery && f.onBattery) || f.integratedGpu ? 'low-power' : 'high-performance'
  }
}

/**
 * How Panes' own pages look (main/uiFx.ts): `fx` low drops blur and other effects, `glass` is frosted glass. A setting
 * the person chose wins over what the power watch decided by itself: frosted glass turned on shows, on battery and on
 * integrated graphics alike, and only efficient mode (a mode chosen, which Settings names) turns it off. Before, the
 * power watch quietly overrode it, so the toggle worked on some days and not on others.
 */
export function uiEffects(o: { efficient: boolean; lightFx: boolean; glass: boolean }): {
  fx: 'low' | 'full'
  glass: boolean
} {
  const glass = o.glass && !o.efficient
  return { fx: o.efficient || (o.lightFx && !glass) ? 'low' : 'full', glass }
}

/** PCI vendor ids. */
const INTEL = 0x8086
const AMD = 0x1002
const NVIDIA = 0x10de

export interface GpuDevice {
  vendorId: number
  deviceId: number
  active?: boolean
}

/**
 * Whether the graphics in use are integrated, from app.getGPUInfo('basic')'s devices (vendor and device ids only).
 * Intel is integrated except its Arc cards (device ids 0x5690-0x56BF, 0xE20B-0xE20C); AMD is taken as integrated only
 * beside another GPU (a laptop's APU next to its discrete card): an AMD id alone cannot tell an APU from a card.
 * ponytail: id ranges; a GPU's name ('complete' info) would be exact, but on Windows that runs a slow system query.
 */
export function integratedGpu(devices: readonly GpuDevice[]): boolean {
  const active = devices.find((d) => d.active) ?? devices[0]
  if (!active) return false
  if (active.vendorId === INTEL) {
    const arc =
      (active.deviceId >= 0x5690 && active.deviceId <= 0x56bf) ||
      active.deviceId === 0xe20b ||
      active.deviceId === 0xe20c
    return !arc
  }
  if (active.vendorId === AMD)
    return devices.some((d) => d !== active && (d.vendorId === NVIDIA || d.vendorId === AMD))
  return false
}
