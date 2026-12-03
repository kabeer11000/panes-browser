import { execFile, spawn, type ChildProcess } from 'child_process'
import { randomBytes } from 'crypto'
import { existsSync, mkdirSync } from 'fs'
import { chmod } from 'fs/promises'
import { arch, release } from 'os'
import { join } from 'path'
import {
  APPLE_COOLDOWN_MS,
  APPLE_HELPER,
  appleHostEligible,
  parseAppleCheck
} from '@shared/ai/apple'
import type { AppleStatus } from '@shared/ai/types'
import { fetchVerified, freePort } from '../fetchVerified'
import { aiRoot, type Endpoint } from './runtime'

const CHECK_TIMEOUT_MS = 15_000
const HEALTH_MS = 10_000
const IDLE_MS = 5 * 60_000
// "model not ready" (Apple's model still downloading) or Apple Intelligence turned on later: look again this often
const RECHECK_MS = 10 * 60_000

const sleep = (ms: number): Promise<void> => new Promise((r) => setTimeout(r, ms))

/**
 * Apple's on-device model through the helper in native/apple-ai: downloaded on demand into the data folder (pinned
 * by sha256), asked once whether the model is available (`--check`), then run on the loopback address with a fresh
 * random key, like the llama.cpp runtime, and stopped when idle. It speaks the OpenAI chat API, so the providers
 * code talks to it as to llama-server. Only on an eligible Mac; elsewhere every method is a no-op.
 *
 * UNVERIFIED: written without a Mac (see native/apple-ai/README.md).
 */
export class AppleAi {
  readonly eligible =
    appleHostEligible(process.platform, arch(), release()) && APPLE_HELPER.sha256 !== ''
  private state: AppleStatus['state'] = 'unknown'
  private reason = ''
  private checkedAt = 0
  private preparing: Promise<void> | null = null
  private wanted = false
  private proc: ChildProcess | null = null
  private ep: Endpoint | null = null
  private starting: Promise<Endpoint> | null = null
  private idle: NodeJS.Timeout | null = null
  private downUntil = 0
  private listeners = new Set<() => void>()

  private get bin(): string {
    return join(aiRoot(), 'apple', `panes-apple-ai-v${APPLE_HELPER.version}`)
  }

  onChange(cb: () => void): () => void {
    this.listeners.add(cb)
    return () => this.listeners.delete(cb)
  }

  private set(state: AppleStatus['state'], reason = ''): void {
    if (state === this.state && reason === this.reason) return
    this.state = state
    this.reason = reason
    for (const cb of this.listeners) cb()
  }

  /** For the settings page: absent where Apple Intelligence cannot exist. */
  status(): AppleStatus | undefined {
    return this.eligible ? { state: this.state, reason: this.reason } : undefined
  }

  /**
   * AI is on with "This computer" and Apple Intelligence wanted (the person's opt-in): fetch the helper if need be
   * and ask whether the model is available. Off: stop the helper. Safe to call often.
   */
  configure(wanted: boolean): void {
    this.wanted = wanted && this.eligible
    if (!this.wanted) {
      this.stop()
      return
    }
    if (this.state === 'unknown') void this.prepare()
  }

  private prepare(): Promise<void> {
    if (this.preparing) return this.preparing
    this.preparing = (async () => {
      try {
        if (!existsSync(this.bin)) {
          this.set('downloading')
          mkdirSync(join(aiRoot(), 'apple'), { recursive: true })
          await fetchVerified({
            url: APPLE_HELPER.url,
            sha256: APPLE_HELPER.sha256,
            dest: this.bin,
            label: 'Apple Intelligence helper'
          })
          await chmod(this.bin, 0o755)
        }
        const out = await new Promise<string>((resolve, reject) =>
          execFile(this.bin, ['--check'], { timeout: CHECK_TIMEOUT_MS }, (err, stdout) =>
            err ? reject(err) : resolve(stdout)
          )
        )
        const c = parseAppleCheck(out)
        this.set(c.available ? 'available' : 'unavailable', c.reason)
      } catch (err) {
        // macOS too old for the framework, an Intel build, a failed download: Panes' own model it is
        this.set('unavailable', err instanceof Error ? err.message : String(err))
      } finally {
        this.checkedAt = Date.now()
        this.preparing = null
      }
    })()
    return this.preparing
  }

  /**
   * Whether a request may try Apple's model now: available, wanted, and not cooling down after a failure. When it
   * was unavailable a while ago, a fresh check starts in the background (the next request sees the answer).
   */
  ready(): boolean {
    if (!this.wanted) return false
    if (this.state === 'unavailable' && Date.now() - this.checkedAt > RECHECK_MS)
      void this.prepare()
    return this.state === 'available' && Date.now() >= this.downUntil
  }

  /** A request on Apple's model failed: skip it for a while (requests go to Panes' own model meanwhile). */
  failed(): void {
    this.downUntil = Date.now() + APPLE_COOLDOWN_MS
    this.stop() // a stuck helper is started fresh next time
  }

  /** Where to talk to the helper, starting it if need be. */
  ensure(): Promise<Endpoint> {
    this.touch()
    if (this.proc && this.ep) return Promise.resolve(this.ep)
    if (this.starting) return this.starting
    if (!this.ready()) return Promise.reject(new Error('Apple Intelligence is not available'))
    this.starting = this.start().finally(() => {
      this.starting = null
    })
    return this.starting
  }

  private touch(): void {
    if (this.idle) clearTimeout(this.idle)
    this.idle = setTimeout(() => this.stop(), IDLE_MS)
    this.idle.unref()
  }

  private async start(): Promise<Endpoint> {
    const port = await freePort()
    const key = randomBytes(32).toString('hex')
    // the key goes in the environment, not on the command line other users' tools can list
    const proc = spawn(this.bin, ['--port', String(port)], {
      env: { ...process.env, PANES_AI_KEY: key },
      // stdin stays open while Panes runs: the helper exits when it closes, so it never outlives Panes
      stdio: ['pipe', 'ignore', 'ignore']
    })
    this.proc = proc
    let exited = false
    proc.once('exit', () => {
      exited = true
      if (this.proc === proc) {
        this.proc = null
        this.ep = null
      }
    })
    proc.once('error', () => {
      exited = true
    })
    const base = `http://127.0.0.1:${port}`
    const until = Date.now() + HEALTH_MS
    while (Date.now() < until && !exited) {
      try {
        const res = await fetch(`${base}/health`, { signal: AbortSignal.timeout(1000) })
        if (res.ok) {
          this.ep = { baseURL: `${base}/v1`, apiKey: key }
          return this.ep
        }
      } catch {
        // not listening yet
      }
      await sleep(100)
    }
    if (this.proc === proc) this.stop()
    throw new Error('The Apple Intelligence helper did not start')
  }

  /** The AI folder is being deleted: stop, and check again (downloading again) the next time AI is configured. */
  forget(): void {
    this.stop()
    this.wanted = false
    this.set('unknown')
  }

  stop(): void {
    if (this.idle) clearTimeout(this.idle)
    this.idle = null
    const p = this.proc
    this.proc = null
    this.ep = null
    p?.kill()
  }
}
