import { keepItem } from '../canvasItems'
import { sanitizeMarks } from '../canvasMarks'
import { pruneConnectors, remapCards, sanitizeConnectors } from '../connectors'
import { cleanWidget } from '../../widgets'
import {
  type CanvasCard,
  type CanvasFrame,
  type CanvasNote,
  type CanvasState,
  type CardView,
  type TabLite,
  VIEWS_MAX
} from './model'

// ---- saving and loading ----

/** The board as saved: nothing of a private tab is written (not its card, address or the Private frame's cards). */
export function forDisk(s: CanvasState): CanvasState {
  // an open private or Tor tab's address is never written, not even as a key of the per-address preferences (how its
  // preview was last opened, reader or live): those name the pages they are about
  const secret = new Set(s.cards.filter((c) => c.private && c.url).map((c) => c.url))
  const open = <V>(m: Record<string, V> | undefined): Record<string, V> | undefined =>
    m && Object.fromEntries(Object.entries(m).filter(([url]) => !secret.has(url)))
  // connectors to what is not written (a private card, the Private frame) are not written either
  return pruneConnectors({
    ...s,
    cards: s.cards.filter((c) => !c.private && (c.url || c.id < 0)).map((c) => ({ ...c })),
    frames: s.frames.filter((f) => f.kind !== 'private'),
    items: Object.fromEntries(Object.entries(s.items ?? {}).map(([k, v]) => [k, keepItem(v)])),
    connectors: sanitizeConnectors(s.connectors),
    marks: sanitizeMarks(s.marks),
    views: cleanViews(open(s.views)),
    previews: cleanPreviews(open(s.previews)),
    ...(s.hiddenMirrors?.length ? { hiddenMirrors: cleanHidden(s.hiddenMirrors) } : {}),
    notes: notesIn(
      s.notes,
      s.frames.filter((f) => f.kind !== 'private')
    )
  })
}

/** Other people's tabs hidden from this board: card ids (negative), each once, a few hundred at most. */
export const cleanHidden = (v: unknown): number[] =>
  Array.isArray(v)
    ? [...new Set(v.filter((n): n is number => Number.isSafeInteger(n) && n < 0))].slice(-500)
    : []

/** Notes whose section is not among `frames` become loose (old boards have no `frame` on notes at all). */
const notesIn = (notes: CanvasNote[], frames: CanvasFrame[]): CanvasNote[] => {
  const ids = new Set(frames.map((f) => f.id))
  return notes.map((n) => {
    const { widget, ...rest } = n
    const w = widget === undefined ? undefined : cleanWidget(widget)
    return {
      ...rest,
      frame: n.frame && ids.has(n.frame) ? n.frame : null,
      ...(w ? { widget: w } : {})
    }
  })
}

function cleanPreviews(v: unknown): Record<string, 'live'> {
  if (!v || typeof v !== 'object') return {}
  const out: Record<string, 'live'> = {}
  for (const [k, x] of Object.entries(v as Record<string, unknown>).slice(-VIEWS_MAX))
    if (/^(https?|file):/i.test(k) && k.length < 2000 && x === 'live') out[k] = x
  return out
}

function cleanViews(v: unknown): Record<string, CardView> {
  if (!v || typeof v !== 'object') return {}
  const out: Record<string, CardView> = {}
  for (const [k, x] of Object.entries(v as Record<string, unknown>).slice(-VIEWS_MAX)) {
    if (/^(https?|file):/i.test(k) && k.length < 2000 && (x === 'reader' || x === 'snapshot'))
      out[k] = x
  }
  return out
}

/**
 * A saved board matched to the tabs now open. In the same run of the app the tab ids still mean the same tabs; in a
 * later one only the address says which card is which (the first unclaimed card with that address).
 */
export function reconcileSaved(saved: CanvasState, tabs: TabLite[], boot: string): CanvasState {
  const sameRun = saved.boot === boot
  const claimed = new Set<number>()
  const out: CanvasCard[] = []
  // old card id -> the id it has now (connectors follow their cards)
  const moved = new Map<number, number>()
  const byId = new Map(saved.cards.map((c) => [c.id, c]))
  for (const t of tabs) {
    if (t.private) continue
    const c = sameRun ? byId.get(t.id) : undefined
    if (c) {
      claimed.add(c.id)
      moved.set(c.id, c.id)
      out.push({ ...c, url: t.url })
    }
  }
  const have = new Set(out.map((c) => c.id))
  for (const t of tabs) {
    if (t.private || have.has(t.id) || !t.url) continue
    const c = saved.cards.find((x) => !claimed.has(x.id) && x.url === t.url)
    if (c) {
      claimed.add(c.id)
      moved.set(c.id, t.id)
      out.push({ ...c, id: t.id })
    }
  }
  out.push(...saved.cards.filter((c) => c.id < 0))
  for (const c of saved.cards) if (c.id < 0) moved.set(c.id, c.id)
  const used = new Set([...out.map((c) => c.frame), ...saved.notes.map((n) => n.frame ?? null)])
  const frames = saved.frames.filter((f) => f.pinned || f.kind === 'user' || used.has(f.id))
  return pruneConnectors({
    ...saved,
    boot,
    items: saved.items ?? {},
    cards: out,
    frames,
    notes: notesIn(saved.notes, frames),
    connectors: remapCards(sanitizeConnectors(saved.connectors), moved),
    views: cleanViews(saved.views),
    previews: cleanPreviews(saved.previews)
  })
}
