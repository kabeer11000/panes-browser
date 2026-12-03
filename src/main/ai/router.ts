import { ai, loadAi } from './sdk'
import { route, type Route } from '@shared/ai/policy'
import { firstAnswer, localBackends, roleOf, type LocalBackend } from '@shared/ai/apple'
import { parseJsonObject } from '@shared/ai/titles'
import type { AiContext, AiSettings, AiTask } from '@shared/ai/types'
import {
  appleModels,
  cloudModels,
  compatibleModels,
  localModels,
  type KeyStore,
  type ModelChoice
} from './providers'
import type { LocalRuntime } from './runtime'
import type { AppleAi } from './apple'

export const LOCAL_TIMEOUT_MS = 20_000
export const CLOUD_TIMEOUT_MS = 30_000
/** Apple's model answers a short task in about a second; a slower one is stuck, and Panes' own model takes over. */
export const APPLE_TIMEOUT_MS = 10_000
const QUEUE_MAX = 20
const WARM_EVERY_MS = 30_000

export type Priority = 'high' | 'low'

/** While the board moves, background jobs wait and check again this often. */
const HOLD_MS = 250

/**
 * Runs one job at a time; at most QUEUE_MAX wait, and when more come the oldest waiting one is dropped. A background
 * (low) job waits while `held` says so: a local model working through 500 new tabs' titles took the CPU and the GPU
 * a pan or a zoom of the board needed (19% of its frames dropped on 4 cores). One already running is not stopped.
 */
export class Lane {
  private queue: Array<{ run: () => Promise<void>; drop: () => void; low: boolean }> = []
  private busy = false

  constructor(private held: () => boolean = () => false) {}

  submit<T>(job: () => Promise<T>, priority: Priority): Promise<T | null> {
    return new Promise((resolve) => {
      const entry = {
        run: async () => {
          try {
            resolve(await job())
          } catch {
            resolve(null) // the caller logged it; a failed job is no answer
          }
        },
        drop: () => resolve(null),
        low: priority === 'low'
      }
      if (priority === 'high') this.queue.unshift(entry)
      else this.queue.push(entry)
      while (this.queue.length > QUEUE_MAX) this.queue.pop()?.drop()
      void this.pump()
    })
  }

  private async pump(): Promise<void> {
    if (this.busy) return
    this.busy = true
    for (;;) {
      // a high job (a person waiting) goes at once; the front is a low one only when none is queued
      while (this.queue[0]?.low && this.held()) await new Promise((r) => setTimeout(r, HOLD_MS))
      const next = this.queue.shift()
      if (!next) break
      await next.run()
    }
    this.busy = false
  }
}

export interface GenerateRequest {
  task: AiTask
  ctx: AiContext
  system?: string
  prompt: string
  /** The one string field of the JSON the model answers with, e.g. "title". */
  field: string
  priority?: Priority
}

export interface Embedded {
  vectors: number[][]
  /** What made them: vectors with different signatures are not comparable. */
  signature: string
}

/**
 * The only way anything in Panes reaches a model. Every call first asks the policy (a private or Tor tab is
 * refused there, once, for every feature), then goes to the local servers, the person's own server, or the cloud
 * provider they chose. A call never throws: it gives an answer or null, and a failure is logged once.
 */
export class AiRouter {
  private chatLane: Lane
  private embedLane: Lane
  private warned = new Set<string>()
  private lastWarm = 0

  constructor(
    private deps: {
      settings: () => AiSettings
      runtime: LocalRuntime
      keys: KeyStore
      /** The board is moving (a pan, a zoom): background jobs wait (see Lane). */
      held?: () => boolean
      /** Apple's on-device model, tried first for chat-role tasks on a Mac that has it. */
      apple?: AppleAi
    }
  ) {
    this.chatLane = new Lane(deps.held)
    this.embedLane = new Lane(deps.held)
  }

  settings(): AiSettings {
    return this.deps.settings()
  }

  private warn(key: string, err: unknown): void {
    if (this.warned.has(key)) return
    this.warned.add(key)
    console.warn(`[ai] ${key}:`, err instanceof Error ? err.message : err)
  }

  /** This computer's models that could take a request for `role` now, in the order to try them. */
  private backends(s: AiSettings, role: 'chat' | 'embed'): LocalBackend[] {
    return localBackends(role, s, this.deps.apple?.ready() ?? false, this.deps.runtime.available)
  }

  private localAvailable(s: AiSettings, role: 'chat' | 'embed'): boolean {
    return s.localProvider === 'openai-compatible'
      ? s.compatibleUrl !== ''
      : this.backends(s, role).length > 0
  }

  /** The local provider (the runtime, Apple's model, or the person's own server) could answer a chat task now. */
  localReady(): boolean {
    return this.localAvailable(this.deps.settings(), 'chat')
  }

  decide(task: AiTask, ctx: AiContext): Route {
    const s = this.deps.settings()
    return route(task, ctx, s, this.localAvailable(s, roleOf(task)))
  }

  /**
   * Whether the task is allowed at all for this context (private and Tor refused, switches on), whether or not a
   * model could answer now. For the parts of a feature that need no model, like trimming a title.
   */
  permits(task: AiTask, ctx: AiContext): boolean {
    return route(task, ctx, this.deps.settings(), true) !== 'deny'
  }

  /** Whether a call for this task would be answered by something running on this machine. */
  isLocal(task: AiTask, ctx: AiContext): boolean {
    return this.decide(task, ctx) === 'local'
  }

  private async model(
    r: Exclude<Route, 'deny'>,
    role: 'chat' | 'embed'
  ): Promise<ModelChoice | null> {
    await loadAi() // every use of the SDK here comes after this
    const s = this.deps.settings()
    if (r === 'cloud')
      return s.cloudProvider ? cloudModels(s.cloudProvider, s, this.deps.keys) : null
    if (s.localProvider === 'openai-compatible') return compatibleModels(s, this.deps.keys)
    return localModels(await this.deps.runtime.ensure(role), role)
  }

  /** The model of one of this computer's own backends (the "This computer" provider). */
  private async localModel(b: LocalBackend, role: 'chat' | 'embed'): Promise<ModelChoice> {
    await loadAi()
    if (b === 'apple' && this.deps.apple) return appleModels(await this.deps.apple.ensure())
    return localModels(await this.deps.runtime.ensure(role), role)
  }

  /**
   * A chat-role task on "This computer": Apple's model first where there is one, then Panes' own; any error,
   * timeout or empty answer moves on to the next (see firstAnswer). An Apple failure also rests it a while.
   */
  private askLocal(req: GenerateRequest): Promise<string | null> {
    const backends = this.backends(this.deps.settings(), 'chat')
    return firstAnswer(
      backends,
      async (b) =>
        this.ask(
          await this.localModel(b, 'chat'),
          req,
          b === 'apple' ? APPLE_TIMEOUT_MS : LOCAL_TIMEOUT_MS
        ),
      (b, err) => {
        if (err === null) return // an answer with nothing usable in it, as from any model
        if (b === 'apple') this.deps.apple?.failed()
        this.warn(`${req.task} (${b})`, err)
      }
    )
  }

  /** One short answer as the string field of a small JSON object, or null. */
  async generate(req: GenerateRequest): Promise<string | null> {
    const r = this.decide(req.task, req.ctx)
    if (r === 'deny') return null
    const timeout = r === 'cloud' ? CLOUD_TIMEOUT_MS : LOCAL_TIMEOUT_MS
    const job = async (): Promise<string | null> => {
      if (r === 'local' && this.deps.settings().localProvider === 'local') return this.askLocal(req)
      try {
        const m = await this.model(r, 'chat')
        if (!m) return null
        return await this.ask(m, req, timeout)
      } catch (err) {
        this.warn(`${req.task} (${r})`, err)
        return null
      }
    }
    return r === 'cloud' ? job() : this.chatLane.submit(job, req.priority ?? 'low')
  }

  private async ask(
    m: ModelChoice,
    req: GenerateRequest,
    timeoutMs: number
  ): Promise<string | null> {
    const abortSignal = AbortSignal.timeout(timeoutMs)
    const common = {
      model: m.chat,
      system: req.system,
      temperature: 0,
      maxOutputTokens: 120,
      maxRetries: 0,
      abortSignal
    }
    if (m.structured) {
      const schema = ai().jsonSchema<Record<string, string>>({
        type: 'object',
        properties: { [req.field]: { type: 'string' } },
        required: [req.field],
        additionalProperties: false
      })
      const res = await ai().generateText({
        ...common,
        prompt: req.prompt,
        output: ai().Output.object({ schema })
      })
      const v = (res.output as Record<string, unknown> | undefined)?.[req.field]
      return typeof v === 'string' ? v : null
    }
    const res = await ai().generateText({
      ...common,
      prompt: `${req.prompt}\n\nAnswer with JSON only, like {"${req.field}": "..."}`
    })
    const v = parseJsonObject(res.text)?.[req.field]
    return typeof v === 'string' ? v : null
  }

  /** Embeddings for the texts, in order, or null (refused, unavailable, too slow, or the provider has none). */
  async embed(
    texts: string[],
    ctx: AiContext,
    opts: { priority?: Priority; timeoutMs?: number } = {}
  ): Promise<Embedded | null> {
    if (texts.length === 0) return { vectors: [], signature: '' }
    const r = this.decide('embed', ctx)
    if (r === 'deny') return null
    const timeout = opts.timeoutMs ?? (r === 'cloud' ? CLOUD_TIMEOUT_MS : LOCAL_TIMEOUT_MS)
    const job = async (): Promise<Embedded | null> => {
      try {
        const m = await this.model(r, 'embed')
        if (!m?.embed) return null
        const res = await ai().embedMany({
          model: m.embed,
          values: texts,
          maxRetries: 0,
          abortSignal: AbortSignal.timeout(timeout)
        })
        return { vectors: res.embeddings, signature: m.embedSignature }
      } catch (err) {
        this.warn(`embed (${r})`, err)
        return null
      }
    }
    return r === 'cloud' ? job() : this.embedLane.submit(job, opts.priority ?? 'low')
  }

  /**
   * Start the embedding server before it is needed (the command bar opened) and run one tiny embedding through it:
   * the first request after a pause is several times slower than the rest. Never throws, never waits.
   */
  warmEmbed(): void {
    const ctx = { private: false, tor: false }
    if (this.decide('embed', ctx) !== 'local' || this.deps.settings().localProvider !== 'local')
      return
    if (Date.now() - this.lastWarm < WARM_EVERY_MS) return
    this.lastWarm = Date.now()
    void this.embed(['warm up'], ctx, { priority: 'low' })
  }
}
