// Finding a card on the canvas board as you type (Ctrl+F), and noticing an address that is already on it.
// Local and instant: no model.

export interface FindItem {
  id: number
  title: string
  site: string
  url: string
  /** The page's words, when the board has read them. */
  text?: string
  /** The name of the section the card is in: "gmail" finds the cards of a section called Gmail. */
  section?: string
}

/** Whether two words are at most one slip apart: a letter missing, extra, wrong, or two swapped ("gmial", "youtub"). */
export function oneSlip(a: string, b: string): boolean {
  if (Math.abs(a.length - b.length) > 1) return false
  let i = 0
  while (i < a.length && i < b.length && a[i] === b[i]) i++
  if (i === a.length && i === b.length) return true
  const rest = (x: number, y: number): boolean => a.slice(x) === b.slice(y)
  return (
    rest(i + 1, i + 1) || // one wrong
    rest(i + 1, i) || // one extra in a
    rest(i, i + 1) || // one missing from a
    (a[i] === b[i + 1] && a[i + 1] === b[i] && rest(i + 2, i + 2)) // two swapped
  )
}

/** A typed word close to a word of the text, or to its start (a word still being typed): long enough to be sure. */
const nearly = (w: string, text: string): boolean =>
  w.length >= 4 &&
  text
    .split(/[^\p{L}\p{N}]+/u)
    .some((t) => t.length >= 3 && (oneSlip(w, t) || oneSlip(w, t.slice(0, w.length))))

/**
 * The cards matching what is typed, best first. Every word typed must be somewhere in the title, site, address, section
 * name or page text, or one slip away from a word of the title, site or section; a word found in the title (most of
 * all at the start of a word there) ranks the card higher.
 */
export function quickFind(items: FindItem[], q: string): number[] {
  const words = q.toLowerCase().split(/\s+/).filter(Boolean)
  if (!words.length) return []
  const scored: Array<{ id: number; score: number; i: number }> = []
  items.forEach((it, i) => {
    const title = it.title.toLowerCase()
    const where = `${it.site} ${it.url} ${it.section ?? ''}`.toLowerCase()
    const body = (it.text ?? '').toLowerCase()
    let score = 0
    for (const w of words) {
      const at = title.indexOf(w)
      if (at >= 0) score += at === 0 || /\W/.test(title[at - 1]) ? 4 : 3
      else if (where.includes(w)) score += 2
      else if (body.includes(w)) score += 1
      // a slip of the keyboard still finds it, below what was typed right
      else if (nearly(w, title) || nearly(w, `${it.site} ${it.section ?? ''}`.toLowerCase()))
        score += 0.5
      else return
    }
    scored.push({ id: it.id, score, i })
  })
  return scored.sort((a, b) => b.score - a.score || a.i - b.i).map((s) => s.id)
}

/** An address in a form to compare by: no scheme, no www., no #part, no trailing slash. Null if it is not one. */
export function addressKey(input: string): string | null {
  const t = input.trim()
  if (!t || /\s/.test(t)) return null
  let u: URL
  try {
    u = new URL(/^[a-z][a-z0-9+.-]*:/i.test(t) ? t : `https://${t}`)
  } catch {
    return null
  }
  if (!/^https?:$/.test(u.protocol) || !u.hostname.includes('.')) return null
  const path = u.pathname.replace(/\/+$/, '')
  return `${u.hostname.replace(/^www\./, '').toLowerCase()}${path}${u.search}`
}

/** The card whose address is the one being opened, if any. */
export function alreadyOpen(items: FindItem[], input: string): number | null {
  const key = addressKey(input)
  if (!key) return null
  return items.find((it) => addressKey(it.url) === key)?.id ?? null
}
