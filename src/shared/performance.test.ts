import { describe, expect, test } from 'bun:test'
import { flagsFor, isPerformanceMode, lowEndMode, resolveMode } from './performance'

const GB = 1024 ** 3

describe('resolveMode', () => {
  test('Auto follows memory: Efficient on small machines, Balanced on big ones', () => {
    expect(resolveMode('auto', 4 * GB)).toBe('efficient')
    expect(resolveMode('auto', 8 * GB)).toBe('efficient')
    expect(resolveMode('auto', 16 * GB)).toBe('balanced')
  })

  test('an explicit choice wins whatever the memory', () => {
    expect(resolveMode('balanced', 2 * GB)).toBe('balanced')
    expect(resolveMode('efficient', 64 * GB)).toBe('efficient')
  })

  test('only the three modes are accepted', () => {
    expect(isPerformanceMode('auto')).toBe(true)
    expect(isPerformanceMode('turbo')).toBe(false)
    expect(isPerformanceMode(undefined)).toBe(false)
  })
})

describe('flagsFor', () => {
  test('both modes share a process per site; only Efficient runs in low-end mode', () => {
    const names = (m: 'balanced' | 'efficient'): string[] => flagsFor(m).switches.map(([k]) => k)
    expect(names('efficient')).toContain('process-per-site')
    expect(names('balanced')).toContain('process-per-site')
    expect(names('efficient')).toContain('enable-low-end-device-mode')
    expect(names('balanced')).not.toContain('enable-low-end-device-mode')
  })

  test('the disk cache is capped smaller when saving memory and disk', () => {
    const size = (m: 'balanced' | 'efficient'): number =>
      Number(flagsFor(m).switches.find(([k]) => k === 'disk-cache-size')?.[1])
    expect(size('efficient')).toBeLessThan(size('balanced'))
  })
})

describe('lowEndMode', () => {
  test('Auto runs low-end only on small machines: an 8 GB laptop keeps full video buffers and caches', () => {
    expect(lowEndMode('auto', 4 * GB)).toBe(true)
    expect(lowEndMode('auto', 6 * GB)).toBe(true)
    expect(lowEndMode('auto', 7.8 * GB)).toBe(false)
    expect(lowEndMode('auto', 16 * GB)).toBe(false)
  })

  test('Efficient chosen by hand always does, Balanced never', () => {
    expect(lowEndMode('efficient', 64 * GB)).toBe(true)
    expect(lowEndMode('balanced', 2 * GB)).toBe(false)
  })

  test('flagsFor follows it when given, and Efficient alone otherwise', () => {
    const lowEnd = (m: 'balanced' | 'efficient', l?: boolean): boolean =>
      flagsFor(m, l).switches.some(([k]) => k === 'enable-low-end-device-mode')
    expect(lowEnd('efficient', false)).toBe(false)
    expect(lowEnd('efficient')).toBe(true)
    expect(lowEnd('balanced')).toBe(false)
  })
})
