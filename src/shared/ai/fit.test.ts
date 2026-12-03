import { describe, expect, test } from 'bun:test'
import { aiFit, aiFitNote } from './fit'

const GB = 2 ** 30
const good = { memBytes: 16 * GB, cpus: 16, freeBytes: 8 * GB, cpuOnly: false }

describe('aiFit', () => {
  test('a capable machine with the graphics card working: ok, no note', () => {
    const f = aiFit(good)
    expect(f).toEqual({ level: 'ok', reasons: [] })
    expect(aiFitNote(f)).toBeNull()
  })
  test('little memory or few threads: weak, and says why', () => {
    expect(aiFit({ ...good, memBytes: 4 * GB }).level).toBe('weak')
    expect(aiFit({ ...good, cpus: 2 }).level).toBe('weak')
    const f = aiFit({ ...good, memBytes: 4 * GB, cpus: 2 })
    expect(f.reasons[0]).toContain('4 GB of memory')
    expect(f.reasons[1]).toContain('2 processor threads')
    expect(aiFitNote(f)).toContain('too weak')
  })
  test('running on the processor, a middling machine, or little free memory: slow', () => {
    expect(aiFit({ ...good, cpuOnly: true })).toEqual({
      level: 'slow',
      reasons: ['the graphics card could not run it, so it runs on the processor']
    })
    expect(aiFit({ ...good, memBytes: 7 * GB }).level).toBe('slow')
    expect(aiFit({ ...good, cpus: 6 }).level).toBe('slow')
    expect(aiFit({ ...good, freeBytes: 1 * GB }).reasons[0]).toContain('1 GB of memory free')
    expect(aiFitNote(aiFit({ ...good, cpuOnly: true }))).toContain('will be slow')
  })
  test('weak wins, and the slow reasons come after the weak ones', () => {
    const f = aiFit({ ...good, memBytes: 5 * GB, cpuOnly: true })
    expect(f.level).toBe('weak')
    expect(f.reasons).toHaveLength(2)
    expect(f.reasons[1]).toContain('processor')
  })
  test('the thresholds hold at their edges', () => {
    expect(aiFit({ ...good, memBytes: 6 * GB }).level).toBe('slow') // not under 6
    expect(aiFit({ ...good, memBytes: 7.5 * GB }).level).toBe('ok')
    expect(aiFit({ ...good, cpus: 4 }).level).toBe('slow')
    expect(aiFit({ ...good, cpus: 8 }).level).toBe('ok')
    expect(aiFit({ ...good, freeBytes: 3 * GB }).level).toBe('ok')
  })
})
