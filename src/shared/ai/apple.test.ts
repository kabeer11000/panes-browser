import { describe, expect, test } from 'bun:test'
import {
  APPLE_HELPER,
  appleHostEligible,
  firstAnswer,
  localBackends,
  parseAppleCheck,
  roleOf,
  type LocalBackend
} from './apple'
import { route } from './policy'
import { sanitizeAi } from './settings'
import { DEFAULT_AI_SETTINGS, NORMAL_CONTEXT, type AiSettings } from './types'

const on: AiSettings = { ...DEFAULT_AI_SETTINGS, enabled: true, titles: true }

describe('appleHostEligible', () => {
  test('Apple silicon on macOS 26 (Darwin 25) or later', () => {
    expect(appleHostEligible('darwin', 'arm64', '25.0.0')).toBe(true)
    expect(appleHostEligible('darwin', 'arm64', '26.1.0')).toBe(true)
  })
  test('older macOS, Intel Macs, and every other system are not', () => {
    expect(appleHostEligible('darwin', 'arm64', '24.6.0')).toBe(false)
    expect(appleHostEligible('darwin', 'x64', '25.0.0')).toBe(false)
    expect(appleHostEligible('win32', 'arm64', '25.0.0')).toBe(false)
    expect(appleHostEligible('win32', 'x64', '10.0.26300')).toBe(false)
    expect(appleHostEligible('linux', 'arm64', '25.0.0')).toBe(false)
    expect(appleHostEligible('darwin', 'arm64', '')).toBe(false)
    expect(appleHostEligible('darwin', 'arm64', 'garbage')).toBe(false)
  })
})

describe('parseAppleCheck', () => {
  test('available', () => {
    expect(parseAppleCheck('{"available":true}\n')).toEqual({ available: true, reason: '' })
  })
  test('unavailable keeps the reason', () => {
    expect(parseAppleCheck('{"available":false,"reason":"appleIntelligenceNotEnabled"}')).toEqual({
      available: false,
      reason: 'appleIntelligenceNotEnabled'
    })
  })
  test('the last line counts (anything logged before it is ignored)', () => {
    expect(parseAppleCheck('noise\n{"available":true}').available).toBe(true)
  })
  test('anything unexpected is unavailable', () => {
    for (const out of ['', 'dyld: Symbol not found', '[]', 'null', '{"available":"yes"}', '42'])
      expect(parseAppleCheck(out).available).toBe(false)
    expect(parseAppleCheck('{}').reason).toBe('unknown')
  })
})

describe('localBackends', () => {
  test('available: Apple first for chat tasks, then the shipped runtime', () => {
    expect(localBackends('chat', on, true, true)).toEqual(['apple', 'runtime'])
  })
  test('available with no runtime downloaded: Apple alone', () => {
    expect(localBackends('chat', on, true, false)).toEqual(['apple'])
  })
  test('unavailable (or cooling down after an error): the shipped runtime only', () => {
    expect(localBackends('chat', on, false, true)).toEqual(['runtime'])
    expect(localBackends('chat', on, false, false)).toEqual([])
  })
  test('the person turned it off: always the shipped runtime', () => {
    const off = { ...on, appleIntelligence: false }
    expect(localBackends('chat', off, true, true)).toEqual(['runtime'])
    expect(localBackends('chat', off, true, false)).toEqual([])
  })
  test('embeddings never go to Apple', () => {
    expect(localBackends('embed', on, true, true)).toEqual(['runtime'])
    expect(localBackends('embed', on, true, false)).toEqual([])
  })
  test("the person's own server: not this computer's business", () => {
    const own = { ...on, localProvider: 'openai-compatible' as const }
    expect(localBackends('chat', own, true, true)).toEqual([])
  })
  test('roleOf', () => {
    expect(roleOf('embed')).toBe('embed')
    for (const t of ['title', 'filename', 'group-name', 'chat', 'agent'] as const)
      expect(roleOf(t)).toBe('chat')
  })
})

describe('policy with Apple', () => {
  test('Apple ready alone makes a title local; embeddings stay denied without the runtime', () => {
    const local = (role: 'chat' | 'embed'): boolean =>
      localBackends(role, on, true, false).length > 0
    const s = { ...on, grouping: true }
    expect(route('title', NORMAL_CONTEXT, s, local(roleOf('title')))).toBe('local')
    expect(route('embed', NORMAL_CONTEXT, s, local(roleOf('embed')))).toBe('deny')
  })
  test('private and Tor are refused whatever is available', () => {
    expect(route('title', { private: true, tor: false }, on, true)).toBe('deny')
    expect(route('title', { private: false, tor: true }, on, true)).toBe('deny')
  })
})

describe('firstAnswer (per-request fallback)', () => {
  const run = async (
    backends: LocalBackend[],
    answers: Partial<Record<LocalBackend, () => Promise<string | null>>>
  ): Promise<{
    answer: string | null
    tried: LocalBackend[]
    failed: Array<[LocalBackend, unknown]>
  }> => {
    const tried: LocalBackend[] = []
    const failed: Array<[LocalBackend, unknown]> = []
    const answer = await firstAnswer(
      backends,
      (b) => {
        tried.push(b)
        return answers[b]?.() ?? Promise.resolve(null)
      },
      (b, err) => failed.push([b, err])
    )
    return { answer, tried, failed }
  }

  test('Apple answers: the runtime is never asked', async () => {
    const r = await run(['apple', 'runtime'], {
      apple: async () => 'Apple title',
      runtime: async () => 'Runtime title'
    })
    expect(r).toEqual({ answer: 'Apple title', tried: ['apple'], failed: [] })
  })
  test('an error mid-request falls back to the runtime', async () => {
    const boom = new Error('connection reset')
    const r = await run(['apple', 'runtime'], {
      apple: async () => {
        throw boom
      },
      runtime: async () => 'Runtime title'
    })
    expect(r.answer).toBe('Runtime title')
    expect(r.tried).toEqual(['apple', 'runtime'])
    expect(r.failed).toEqual([['apple', boom]])
  })
  test('a timeout (an aborted request) falls back too', async () => {
    const r = await run(['apple', 'runtime'], {
      apple: () => Promise.reject(new DOMException('timed out', 'TimeoutError')),
      runtime: async () => 'Runtime title'
    })
    expect(r.answer).toBe('Runtime title')
  })
  test('an empty answer falls back, and is reported as null (not an error)', async () => {
    const r = await run(['apple', 'runtime'], { apple: async () => null, runtime: async () => 'x' })
    expect(r.answer).toBe('x')
    expect(r.failed).toEqual([['apple', null]])
  })
  test('everything fails: null, each failure reported once', async () => {
    const r = await run(['apple', 'runtime'], {
      apple: async () => {
        throw new Error('a')
      },
      runtime: async () => {
        throw new Error('b')
      }
    })
    expect(r.answer).toBeNull()
    expect(r.failed.map(([b]) => b)).toEqual(['apple', 'runtime'])
  })
  test('nothing to try: null at once', async () => {
    expect((await run([], {})).answer).toBeNull()
  })
})

describe('settings', () => {
  test('on by default (it only acts on a Mac that has it)', () => {
    expect(DEFAULT_AI_SETTINGS.appleIntelligence).toBe(true)
  })
  test('older saved settings without the field get the default', () => {
    const old: Partial<AiSettings> = { ...DEFAULT_AI_SETTINGS }
    delete old.appleIntelligence
    expect(sanitizeAi(old, DEFAULT_AI_SETTINGS).appleIntelligence).toBe(true)
  })
  test('a page can turn it off, but not set it to a non-boolean', () => {
    expect(sanitizeAi({ appleIntelligence: false }, on).appleIntelligence).toBe(false)
    expect(sanitizeAi({ appleIntelligence: 'no' }, on).appleIntelligence).toBe(true)
  })
})

describe('helper pin', () => {
  test('downloads only over https from the project release, and a set hash is a sha256', () => {
    expect(APPLE_HELPER.url.startsWith('https://github.com/')).toBe(true)
    expect(APPLE_HELPER.sha256 === '' || /^[0-9a-f]{64}$/.test(APPLE_HELPER.sha256)).toBe(true)
  })
})
