import { Lru } from './lru'

/**
 * Answers of the ad blocking engine kept for the next time the same question comes (main/adblock.ts). The engine is
 * asked on the main process for every request a page makes (tens of microseconds each, hundreds of requests a page
 * load) and for every frame as it starts (about a millisecond: the frame waits for it, see preload/adblock.ts). Pages
 * of one site ask the same things again and again: its scripts, styles and fonts on every page, its frames on every
 * load. Answers depend only on what the key holds and on the engines, so the cache is dropped with the engines.
 */

/** Keys longer than this are not kept (a URL carrying a whole payload would only push useful ones out). */
const KEY_MAX = 2048

/**
 * Where a request comes from, as far as the engine reads it: its scheme, host and port (the engine reads only the
 * source's host, for `$domain=` options and to tell third parties). Anything after the host is dropped.
 */
export function originKey(url: string): string {
  const scheme = url.indexOf('://')
  if (scheme < 0) return url
  const start = scheme + 3
  let end = url.length
  for (let i = start; i < url.length; i++) {
    const c = url.charCodeAt(i)
    if (c === 47 /* / */ || c === 63 /* ? */ || c === 35 /* # */) {
      end = i
      break
    }
  }
  return url.slice(0, end)
}

/** The cache key of a request's verdict: everything the decision reads (see decide in shared/adblock.ts). */
export function verdictKey(
  url: string,
  source: string,
  type: string,
  method: string,
  firstParty: boolean,
  aggressive: boolean
): string | null {
  if (url.length > KEY_MAX) return null
  return `${method} ${type} ${firstParty ? 1 : 0}${aggressive ? 1 : 0} ${originKey(source)} ${url}`
}

/** Answers by key, with their weight in characters held to `budget`. Undefined: not asked yet. */
export class AnswerCache<V> {
  private lru: Lru<string, V>

  constructor(private readonly budget: number) {
    this.lru = new Lru(budget)
  }

  get(key: string | null): V | undefined {
    return key === null ? undefined : this.lru.get(key)
  }

  /** `weight`: what the value holds besides its key, in characters (a long string in it, say). */
  set(key: string | null, value: V, weight = 0): void {
    if (key !== null && key.length <= KEY_MAX) this.lru.set(key, value, key.length + 64 + weight)
  }

  /** Forget every answer (new engines). */
  clear(): void {
    this.lru = new Lru(this.budget)
  }

  get size(): number {
    return this.lru.size
  }
}
