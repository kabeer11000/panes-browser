/**
 * How well this computer runs Panes' own AI model (Qwen3 1.7B, about 2 GB while it runs, and the embedder), so the AI
 * settings can say so before it is turned on and while it runs. It is never refused: the person decides, told why.
 *
 * - weak: it would get in the way of everything else. Under 6 GB of memory the model alone pushes other programs to
 *   disk; under 4 processor threads a background job (titles for new tabs) holds the computer.
 * - slow: it works, answers take a while. Under 7.5 GB, under 8 threads, running on the processor because the
 *   graphics card could not run it, or little memory free right now.
 */
export type AiFitLevel = 'ok' | 'slow' | 'weak'

export interface AiFit {
  level: AiFitLevel
  /** Why, in plain words, most important first; empty when ok. */
  reasons: string[]
}

export interface MachineFacts {
  memBytes: number
  /** Logical processors (threads). */
  cpus: number
  /** Memory free right now. */
  freeBytes: number
  /** The model runs on the processor: the graphics card build could not start (or there is none). */
  cpuOnly: boolean
}

const GB = 2 ** 30
export const WEAK_MEM_GB = 6
export const SLOW_MEM_GB = 7.5
export const WEAK_CPUS = 4
export const SLOW_CPUS = 8
/** Less free than this and the model's ~2 GB would push other programs to disk. */
export const LOW_FREE_GB = 3

const gb = (b: number): string => `${Math.round((b / GB) * 10) / 10} GB`

export function aiFit(m: MachineFacts): AiFit {
  const weak: string[] = []
  const slow: string[] = []
  if (m.memBytes < WEAK_MEM_GB * GB)
    weak.push(`${gb(m.memBytes)} of memory: the model needs about 2 GB while it runs`)
  else if (m.memBytes < SLOW_MEM_GB * GB) slow.push(`${gb(m.memBytes)} of memory`)
  if (m.cpus < WEAK_CPUS) weak.push(`${m.cpus} processor threads`)
  else if (m.cpus < SLOW_CPUS) slow.push(`${m.cpus} processor threads`)
  if (m.cpuOnly) slow.push('the graphics card could not run it, so it runs on the processor')
  if (m.freeBytes < LOW_FREE_GB * GB) slow.push(`only ${gb(m.freeBytes)} of memory free right now`)
  if (weak.length) return { level: 'weak', reasons: [...weak, ...slow] }
  if (slow.length) return { level: 'slow', reasons: slow }
  return { level: 'ok', reasons: [] }
}

/** The settings' words for a fit that is not ok (null when it is). */
export function aiFitNote(fit: AiFit): string | null {
  if (fit.level === 'ok') return null
  const why = fit.reasons.join('; ')
  return fit.level === 'weak'
    ? `This computer is too weak for AI on this computer (${why}). It will slow everything down: an online model, or Smart tidy without AI, is the better choice.`
    : `AI on this computer will be slow here (${why}). Titles and tidy names take a while; an online model is quicker.`
}
