import type { AiSettings, AiTask } from './types'

/**
 * Apple Intelligence: on a Mac that has it (Apple silicon, macOS 26 or later, Apple Intelligence turned on), the
 * chat-role local tasks (tab titles, file names, group names, short prompts) go to Apple's on-device model through
 * a small helper (native/apple-ai), and fall back to Panes' own llama.cpp runtime per request. Embeddings always
 * stay on the shipped embedder: the Foundation Models framework has no general embedding API.
 *
 * UNVERIFIED: written without a Mac. See native/apple-ai/README.md for the checklist.
 */

/**
 * The helper Panes downloads on demand into the data folder, pinned like the llama.cpp runtime. An empty sha256
 * means no build has been published and reviewed yet: Apple Intelligence then stays off everywhere.
 */
export const APPLE_HELPER = {
  version: 1,
  url: 'https://github.com/kabeer11000/panes-browser/releases/download/apple-ai-helper/panes-apple-ai-v1',
  sha256: '',
  size: 0
} as const

/** Darwin 25 is macOS 26 (Tahoe), the first with the Foundation Models framework. */
const FIRST_DARWIN = 25

/**
 * Whether this system could have Apple Intelligence at all, before anything is downloaded or run: a Mac on Apple
 * silicon with macOS 26 or later. `release` is os.release() (the Darwin version). Never on Windows or Linux.
 */
export function appleHostEligible(platform: string, arch: string, release: string): boolean {
  if (platform !== 'darwin' || arch !== 'arm64') return false
  const major = Number.parseInt(release.split('.')[0] ?? '', 10)
  return Number.isFinite(major) && major >= FIRST_DARWIN
}

export interface AppleCheck {
  available: boolean
  /** Why not, as the framework said (deviceNotEligible, appleIntelligenceNotEnabled, modelNotReady...). */
  reason: string
}

/** The helper's `--check` output: one JSON line. Anything unexpected counts as unavailable. */
export function parseAppleCheck(stdout: string): AppleCheck {
  try {
    const v = JSON.parse(stdout.trim().split(/\r?\n/).pop() ?? '') as unknown
    if (v && typeof v === 'object') {
      const o = v as Record<string, unknown>
      if (o.available === true) return { available: true, reason: '' }
      return {
        available: false,
        reason: typeof o.reason === 'string' ? o.reason.slice(0, 100) : 'unknown'
      }
    }
  } catch {
    // not JSON: the helper did not run properly
  }
  return { available: false, reason: 'no answer from the helper' }
}

/** Which of this computer's own models a request can try, in order. */
export type LocalBackend = 'apple' | 'runtime'

/** The model role a task needs: everything but embeddings is chat. */
export const roleOf = (task: AiTask): 'chat' | 'embed' => (task === 'embed' ? 'embed' : 'chat')

/**
 * The local backends to try for a request, in order: Apple's model first for a chat-role task when it is ready and
 * the person has not turned it off, then the shipped runtime when it can answer. Empty: nothing on this computer
 * can. Only for the "This computer" provider; the person's own server is not touched.
 */
export function localBackends(
  role: 'chat' | 'embed',
  s: Pick<AiSettings, 'localProvider' | 'appleIntelligence'>,
  appleReady: boolean,
  runtimeAvailable: boolean
): LocalBackend[] {
  if (s.localProvider !== 'local') return []
  const out: LocalBackend[] = []
  if (role === 'chat' && s.appleIntelligence && appleReady) out.push('apple')
  if (runtimeAvailable) out.push('runtime')
  return out
}

/** After a failure Apple's model is skipped for this long, so a broken helper does not slow every request. */
export const APPLE_COOLDOWN_MS = 5 * 60_000

/**
 * Try each backend in turn until one gives an answer: an error, a timeout or no answer from one moves on to the
 * next. `onFail` hears each failure: the error, or null for an empty answer (the caller logs an error and may cool
 * Apple down). Null when none answered.
 */
export async function firstAnswer<T>(
  backends: readonly LocalBackend[],
  attempt: (b: LocalBackend) => Promise<T | null>,
  onFail: (b: LocalBackend, err: unknown) => void // err null: answered, but nothing usable
): Promise<T | null> {
  for (const b of backends) {
    try {
      const v = await attempt(b)
      if (v !== null) return v
      onFail(b, null)
    } catch (err) {
      onFail(b, err)
    }
  }
  return null
}
