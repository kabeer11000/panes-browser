/**
 * An object's JSON text as JSON.stringify writes it, made a top-level entry at a time, and an array's or object's
 * entries one at a time, calling `pause` between them: a board of thousands of cards stringified in one go held up
 * the main process for milliseconds (main/ai/boardFiles.ts). `pause` returns a promise when it is time to let other
 * work in (see shared/slice.ts timeSlicer), undefined otherwise. The parts, joined, are the text; they are meant to be
 * written one after the other (main/durableFile.ts writeDurable), never joined into one string.
 *
 * Plain data only (what JSON.parse gives back): a toJSON method on the top-level value or its entries' containers
 * is not called.
 */
export async function jsonInParts(
  value: Record<string, unknown>,
  pause: () => Promise<void> | undefined
): Promise<string[]> {
  const parts: string[] = ['{']
  let first = true
  for (const key of Object.keys(value)) {
    const v = value[key]
    const head = `${first ? '' : ','}${JSON.stringify(key)}:`
    if (Array.isArray(v)) {
      parts.push(head + '[')
      for (let i = 0; i < v.length; i++) {
        // as JSON.stringify writes an array: what has no JSON (undefined, a function) is null
        const t = JSON.stringify(v[i]) as string | undefined
        parts.push((i === 0 ? '' : ',') + (t ?? 'null'))
        const p = pause()
        if (p) await p
      }
      parts.push(']')
    } else if (isPlain(v)) {
      parts.push(head + '{')
      let firstEntry = true
      for (const k of Object.keys(v)) {
        // as JSON.stringify writes an object: what has no JSON is left out
        const t = JSON.stringify(v[k]) as string | undefined
        if (t === undefined) continue
        parts.push(`${firstEntry ? '' : ','}${JSON.stringify(k)}:${t}`)
        firstEntry = false
        const p = pause()
        if (p) await p
      }
      parts.push('}')
    } else {
      const t = JSON.stringify(v) as string | undefined
      if (t === undefined) continue
      parts.push(head + t)
    }
    first = false
  }
  parts.push('}')
  return parts
}

function isPlain(v: unknown): v is Record<string, unknown> {
  if (v === null || typeof v !== 'object') return false
  const proto = Object.getPrototypeOf(v) as unknown
  return (
    (proto === Object.prototype || proto === null) &&
    typeof (v as { toJSON?: unknown }).toJSON !== 'function'
  )
}
