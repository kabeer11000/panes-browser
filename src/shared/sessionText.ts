/**
 * The saved session (main/tabs/lifecycle.ts writeSession) written from each tab's record kept as JSON text. With
 * thousands of tabs the file is tens of megabytes, mostly back/forward lists and their page states, and stringifying
 * all of it again every second and a half while pages loaded held up the main process. A tab whose record has not
 * changed (an unloaded tab's never does until it is used) keeps its text from last time.
 */

/**
 * Each key's value made by `make` from its inputs, made again only when one of the inputs is no longer the same
 * (by identity, so an object input such as a history counts as changed when it is another object).
 */
export class KeptByInputs<K, V> {
  private kept = new Map<K, { inputs: readonly unknown[]; value: V }>()
  private seen = new Set<K>()

  get(key: K, inputs: readonly unknown[], make: () => V): V {
    this.seen.add(key)
    const old = this.kept.get(key)
    if (old && sameInputs(old.inputs, inputs)) return old.value
    const value = make()
    this.kept.set(key, { inputs, value })
    return value
  }

  /** Forget the key (its value is made fresh each time, so keeping it would only hold memory). */
  forget(key: K): void {
    this.kept.delete(key)
  }

  /** Drop every key not asked for since the last sweep (closed tabs), and start counting again. */
  sweep(): void {
    for (const key of this.kept.keys()) if (!this.seen.has(key)) this.kept.delete(key)
    this.seen.clear()
  }

  get size(): number {
    return this.kept.size
  }
}

function sameInputs(a: readonly unknown[], b: readonly unknown[]): boolean {
  if (a.length !== b.length) return false
  for (let i = 0; i < a.length; i++) if (!Object.is(a[i], b[i])) return false
  return true
}

/**
 * The text of `{ tabs: [...], ...rest }` as JSON.stringify writes it, from each tab's JSON text, in parts to be
 * written one after the other (never joined into one string here: see durableFile.ts writeDurable).
 */
export function jsonWithArray(
  key: string,
  items: readonly string[],
  rest: Record<string, unknown>
): string[] {
  const parts: string[] = [`{${JSON.stringify(key)}:[`]
  for (let i = 0; i < items.length; i++) parts.push(i === 0 ? items[i] : ',' + items[i])
  const tail = JSON.stringify(rest)
  parts.push(tail === '{}' ? ']}' : '],' + tail.slice(1))
  return parts
}

/** About how much text goes to the disk in one write: big enough for few writes, small enough for a short turn. */
export const WRITE_CHUNK = 1 << 20

/** The parts joined into pieces of about WRITE_CHUNK characters (a part longer than that stays one piece). */
export function* chunked(parts: string | readonly string[], size = WRITE_CHUNK): Generator<string> {
  if (typeof parts === 'string') {
    yield parts
    return
  }
  let batch: string[] = []
  let length = 0
  for (const p of parts) {
    batch.push(p)
    length += p.length
    if (length >= size) {
      yield batch.join('')
      batch = []
      length = 0
    }
  }
  if (batch.length > 0) yield batch.join('')
}
