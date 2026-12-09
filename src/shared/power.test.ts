import { describe, expect, test } from 'bun:test'
import { integratedGpu, powerPlan, uiEffects, type PowerFacts } from './power'

describe('uiEffects (the frosted glass setting is kept)', () => {
  test('frosted glass on shows on battery and on integrated graphics (the power watch does not override it)', () => {
    expect(uiEffects({ efficient: false, lightFx: true, glass: true })).toEqual({
      fx: 'full',
      glass: true
    })
  })
  test('only efficient mode turns it off', () => {
    expect(uiEffects({ efficient: true, lightFx: false, glass: true })).toEqual({
      fx: 'low',
      glass: false
    })
  })
  test('glass off: the power watch lightens the effects as before', () => {
    expect(uiEffects({ efficient: false, lightFx: true, glass: false })).toEqual({
      fx: 'low',
      glass: false
    })
    expect(uiEffects({ efficient: false, lightFx: false, glass: false })).toEqual({
      fx: 'full',
      glass: false
    })
  })
})

const plugged: PowerFacts = {
  onBattery: false,
  speedLimit: 100,
  locked: false,
  integratedGpu: false,
  saveOnBattery: true
}

describe('powerPlan', () => {
  test('plugged in, a graphics card, unlocked: everything as usual', () => {
    expect(powerPlan(plugged)).toEqual({
      lightFx: false,
      holdBackgroundAi: false,
      restSoon: false,
      gpu: 'high-performance'
    })
  })
  test('on battery: light, background AI waits, tabs rest sooner, the low-power GPU', () => {
    expect(powerPlan({ ...plugged, onBattery: true })).toEqual({
      lightFx: true,
      holdBackgroundAi: true,
      restSoon: true,
      gpu: 'low-power'
    })
  })
  test('on battery with saving off: as plugged in', () => {
    expect(powerPlan({ ...plugged, onBattery: true, saveOnBattery: false })).toEqual(
      powerPlan(plugged)
    )
  })
  test('the processor held back (hot, or the power plan): saves, the GPU choice stays', () => {
    const p = powerPlan({ ...plugged, speedLimit: 60 })
    expect(p.lightFx && p.holdBackgroundAi && p.restSoon).toBe(true)
    expect(p.gpu).toBe('high-performance')
  })
  test('locked: nothing runs for no one, the look is not touched', () => {
    const p = powerPlan({ ...plugged, locked: true })
    expect(p.holdBackgroundAi && p.restSoon).toBe(true)
    expect(p.lightFx).toBe(false)
  })
  test('integrated graphics: light effects and the low-power GPU, whatever the power', () => {
    const p = powerPlan({ ...plugged, integratedGpu: true })
    expect(p.lightFx).toBe(true)
    expect(p.gpu).toBe('low-power')
    expect(p.holdBackgroundAi).toBe(false)
  })
})

describe('integratedGpu', () => {
  test('Intel integrated, not Arc', () => {
    expect(integratedGpu([{ vendorId: 0x8086, deviceId: 0x9a49, active: true }])).toBe(true)
    expect(integratedGpu([{ vendorId: 0x8086, deviceId: 0x56a0, active: true }])).toBe(false)
  })
  test('a discrete card active beside Intel: not integrated', () => {
    expect(
      integratedGpu([
        { vendorId: 0x8086, deviceId: 0x9a49, active: false },
        { vendorId: 0x10de, deviceId: 0x1b81, active: true }
      ])
    ).toBe(false)
  })
  test('AMD: integrated only beside another GPU', () => {
    expect(integratedGpu([{ vendorId: 0x1002, deviceId: 0x1638, active: true }])).toBe(false)
    expect(
      integratedGpu([
        { vendorId: 0x1002, deviceId: 0x1638, active: true },
        { vendorId: 0x10de, deviceId: 0x2520, active: false }
      ])
    ).toBe(true)
  })
  test("as Electron 45 gives them: no device marked active, Microsoft's software renderer listed after", () => {
    // seen on a GTX 1070 desktop: 0x10de:0x1b81, 0x1414:0x008c, neither active
    const basic = { vendorId: 0x1414, deviceId: 0x008c }
    expect(integratedGpu([{ vendorId: 0x10de, deviceId: 0x1b81 }, basic])).toBe(false)
    expect(integratedGpu([{ vendorId: 0x8086, deviceId: 0x9a49 }, basic])).toBe(true)
    // the software renderer is not a second GPU: an AMD card beside it stays a card
    expect(integratedGpu([{ vendorId: 0x1002, deviceId: 0x73bf }, basic])).toBe(false)
  })
  test('NVIDIA, or no devices: not integrated', () => {
    expect(integratedGpu([{ vendorId: 0x10de, deviceId: 0x1b81, active: true }])).toBe(false)
    expect(integratedGpu([])).toBe(false)
  })
})
