import { app, powerMonitor } from 'electron'
import {
  integratedGpu,
  powerPlan,
  type GpuDevice,
  type PowerFacts,
  type PowerPlan
} from '@shared/power'

/**
 * The computer's power and graphics, watched (shared/power.ts says what Panes does about them): on battery or not, the
 * processor's speed limit, the screen locked, and integrated graphics (read once, from the GPU process). Must be made
 * once the app is ready. Tells its listeners whenever the plan changes.
 */
export class PowerWatch {
  private facts: PowerFacts
  private current: PowerPlan
  private listeners = new Set<(plan: PowerPlan) => void>()

  constructor(saveOnBattery: () => boolean) {
    this.facts = {
      onBattery: powerMonitor.isOnBatteryPower(),
      speedLimit: 100,
      locked: false,
      integratedGpu: false,
      saveOnBattery: saveOnBattery()
    }
    this.current = powerPlan(this.facts)
    const set = (patch: Partial<PowerFacts>): void => this.update(patch)
    powerMonitor.on('on-battery', () => set({ onBattery: true }))
    powerMonitor.on('on-ac', () => set({ onBattery: false }))
    powerMonitor.on('lock-screen', () => set({ locked: true }))
    powerMonitor.on('unlock-screen', () => set({ locked: false }))
    powerMonitor.on('speed-limit-change', (details: { limit: number }) =>
      set({ speedLimit: Number.isFinite(details?.limit) ? details.limit : 100 })
    )
    // the GPU process answers once it is up; basic info is the vendor and device ids, no slow system query
    void app
      .getGPUInfo('basic')
      .then((info) => {
        const devices = (info as { gpuDevice?: GpuDevice[] }).gpuDevice ?? []
        set({ integratedGpu: integratedGpu(devices) })
      })
      .catch(() => undefined)
    this.recheck = () => set({ saveOnBattery: saveOnBattery() })
  }

  /** The setting may have changed: read it again. */
  readonly recheck: () => void

  plan(): PowerPlan {
    return this.current
  }

  onChange(f: (plan: PowerPlan) => void): () => void {
    this.listeners.add(f)
    return () => this.listeners.delete(f)
  }

  private update(patch: Partial<PowerFacts>): void {
    this.facts = { ...this.facts, ...patch }
    const next = powerPlan(this.facts)
    const was = this.current
    this.current = next
    if (
      next.lightFx !== was.lightFx ||
      next.holdBackgroundAi !== was.holdBackgroundAi ||
      next.restSoon !== was.restSoon ||
      next.gpu !== was.gpu
    )
      for (const f of this.listeners) f(next)
  }
}
