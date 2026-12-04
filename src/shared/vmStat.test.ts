import { describe, expect, test } from 'bun:test'
import { vmStatAvailable } from './vmStat'

const SAMPLE = `Mach Virtual Memory Statistics: (page size of 16384 bytes)
Pages free:                               12000.
Pages active:                            300000.
Pages inactive:                          280000.
Pages speculative:                         8000.
Pages throttled:                              0.
Pages wired down:                        150000.
Pages purgeable:                          20000.
"Translation faults":                 123456789.
Pages stored in compressor:              100000.
`

describe('vmStatAvailable', () => {
  test('free, inactive, speculative and purgeable pages, at the page size', () => {
    expect(vmStatAvailable(SAMPLE)).toBe((12000 + 280000 + 8000 + 20000) * 16384)
  })
  test('anything else: unknown', () => {
    expect(vmStatAvailable('')).toBeNull()
    expect(vmStatAvailable('vm_stat: command not found')).toBeNull()
    expect(
      vmStatAvailable('Mach Virtual Memory Statistics: (page size of 4096 bytes)\n')
    ).toBeNull()
  })
})
