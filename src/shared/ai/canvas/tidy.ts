import {
  type Box,
  type CanvasCard,
  type CanvasFrame,
  type CanvasNote,
  type CanvasState,
  CARD_H,
  CARD_W,
  FRAME_GAP,
  GAP,
  type Group,
  HEAD,
  OTHER_ID,
  PAD,
  PRIVATE_ID,
  ROW_GAP,
  type TabLite
} from './model'
import { boundsOf, cardBox, clusterable, freeSpot, gridCols, hostOf, packShelves } from './geometry'
import { dropIfEmpty, ensureFrame, looseNotes, markBoxes, seat } from './arrange'
import { linkedOrder, linkedSections } from './edit'

// ---- syncing with the open tabs ----

/**
 * Bring a board in line with the tabs: cards of closed tabs go, a tab whose address changed keeps its card, and a
 * new tab gets a card in Other (a private one in Private) for now. `added` lists the new tab ids so the caller can
 * ask where AI would put them.
 */
export function syncTabs(
  prev: CanvasState,
  tabs: TabLite[]
): { state: CanvasState; added: number[] } {
  const ids = new Set(tabs.map((t) => t.id))
  const byId = new Map(prev.cards.map((c) => [c.id, c]))
  let s: CanvasState = {
    ...prev,
    cards: prev.cards
      .filter((c) => c.id < 0 || ids.has(c.id))
      .map((c) => {
        const t = tabs.find((x) => x.id === c.id)
        return t && !t.private && t.url !== c.url ? { ...c, url: t.url } : c
      })
  }
  const gone = new Set(prev.cards.filter((c) => c.id >= 0 && !ids.has(c.id)).map((c) => c.frame))
  for (const fid of gone) s = dropIfEmpty(s, fid)
  const added: number[] = []
  for (const t of tabs) {
    if (byId.has(t.id)) continue
    added.push(t.id)
    const kind = t.private ? 'private' : 'other'
    s = ensureFrame(s, kind)
    const card: CanvasCard = {
      id: t.id,
      url: t.private ? '' : t.url,
      x: 0,
      y: 0,
      frame: null,
      manual: false,
      private: t.private
    }
    s = { ...s, cards: [...s.cards, card] }
    s = seat(s, t.id, kind === 'other' ? OTHER_ID : PRIVATE_ID)
  }
  return { state: s, added }
}

/** Move a tab's card into a frame (its first free slot). */
export function moveToFrame(
  s: CanvasState,
  cardId: number,
  frameId: string,
  manual = false
): CanvasState {
  const card = s.cards.find((c) => c.id === cardId)
  const target = s.frames.find((f) => f.id === frameId)
  if (!card || !target || card.private || target.kind === 'private' || card.frame === frameId)
    return s
  const from = card.frame
  return dropIfEmpty(seat(s, cardId, frameId, undefined, manual), from)
}

// ---- tidy up ----

const overlapCount = (a: number[], b: Set<number>): number => a.filter((i) => b.has(i)).length

/**
 * Lay the board out again from `groups` (what AI found, over `clusterable` tabs only).
 * Frames keep their id, name and place when their cards are the same; a frame the person named or moved stays where
 * it is when its cards change; cards the person placed by hand or grouped into a user section stay in their frames.
 * `rearrange` resets AI topic frames and loose placements while keeping user-created sections, results and notes.
 * Nothing overlaps afterwards.
 */
export function tidy(
  prev: CanvasState,
  tabs: TabLite[],
  groups: Group[],
  rearrange = false
): CanvasState {
  const order = new Map(tabs.map((t, i) => [t.id, i]))
  const byOrder = (a: number, b: number): number => (order.get(a) ?? 0) - (order.get(b) ?? 0)
  const userFrameIds = new Set(prev.frames.filter((f) => f.kind === 'user').map((f) => f.id))
  const sizeById = new Map(
    prev.cards
      .filter((c) => c.w !== undefined || c.h !== undefined)
      .map((c) => [c.id, { w: c.w, h: c.h }])
  )
  const base: CanvasState = rearrange
    ? {
        ...prev,
        frames: prev.frames.filter((f) => f.kind === 'result' || f.kind === 'user'),
        cards: prev.cards.filter(
          (c) => c.id < 0 || (c.frame !== null && userFrameIds.has(c.frame) && order.has(c.id))
        )
      }
    : { ...prev, cards: prev.cards.filter((c) => c.id < 0 || order.has(c.id)) }
  const old = new Map(base.cards.map((c) => [c.id, c]))
  const inUserFrame = (id: number): boolean => {
    const f = old.get(id)?.frame
    return !!f && userFrameIds.has(f)
  }
  const fixed = (id: number): boolean =>
    !old.get(id)?.private && (!!old.get(id)?.manual || inUserFrame(id))
  const lite = new Map(tabs.map((t) => [t.id, t]))
  const freeIds = new Set(
    clusterable(tabs)
      .filter((t) => !fixed(t.id))
      .map((t) => t.id)
  )
  const gs = groups
    .map((g) => ({ name: g.name, ids: g.ids.filter((i) => freeIds.has(i)).sort(byOrder) }))
    .filter((g) => g.ids.length > 0)
  const grouped = new Set(gs.flatMap((g) => g.ids))
  const rest = tabs.filter((t) => !t.private && !fixed(t.id) && !grouped.has(t.id)).map((t) => t.id)
  const priv = tabs
    .filter((t) => t.private)
    .sort((a, b) => hostOf(a.url).localeCompare(hostOf(b.url)) || byOrder(a.id, b.id))
    .map((t) => t.id)

  // which existing frame each group continues
  const prevMembers = (fid: string): number[] =>
    base.cards.filter((c) => c.frame === fid && !fixed(c.id) && !c.private).map((c) => c.id)
  const allPrevIn = (fid: string): number[] =>
    prev.cards.filter((c) => c.frame === fid).map((c) => c.id)
  const candidates = base.frames.filter((f) => f.kind === 'topic' || f.kind === 'user')
  const pairs: Array<{ g: number; f: number; n: number }> = []
  gs.forEach((g, gi) =>
    candidates.forEach((f, fi) => {
      const mem = prevMembers(f.id)
      const n = overlapCount(mem, new Set(g.ids))
      if (n > 0 && n * 2 >= Math.min(g.ids.length, mem.length)) pairs.push({ g: gi, f: fi, n })
    })
  )
  pairs.sort((a, b) => b.n - a.n || a.g - b.g || a.f - b.f)
  const frameOfGroup = new Map<number, CanvasFrame>()
  const usedFrames = new Set<string>()
  for (const p of pairs) {
    if (frameOfGroup.has(p.g) || usedFrames.has(candidates[p.f].id)) continue
    frameOfGroup.set(p.g, candidates[p.f])
    usedFrames.add(candidates[p.f].id)
  }

  interface Plan {
    frame: CanvasFrame
    ids: number[]
    keep: boolean
  }
  const plans: Plan[] = []
  let seq = base.seq
  const sameSet = (a: number[], b: number[]): boolean =>
    a.length === b.length && a.every((x) => b.includes(x))
  const fixedIn = (fid: string): number[] =>
    base.cards
      .filter((c) => c.frame === fid && fixed(c.id))
      .map((c) => c.id)
      .sort(byOrder)
  gs.forEach((g, gi) => {
    const f = frameOfGroup.get(gi)
    if (f) {
      const ids = [...g.ids, ...fixedIn(f.id)].sort(byOrder)
      const keep = sameSet(prevMembers(f.id), g.ids) && sameSet(allPrevIn(f.id), ids)
      plans.push({ frame: f, ids, keep })
    } else {
      const frame: CanvasFrame = {
        id: `f${++seq}`,
        name: g.name,
        kind: 'topic',
        x: 0,
        y: 0,
        w: 0,
        h: 0,
        pinned: false
      }
      plans.push({ frame, ids: g.ids, keep: false })
    }
  })
  // frames no group continues: they stay while they hold hand-placed cards or were made by hand
  for (const f of candidates) {
    if (usedFrames.has(f.id)) continue
    const fx = fixedIn(f.id)
    if (fx.length > 0 || f.pinned || f.kind === 'user')
      plans.push({
        frame: f,
        ids: fx,
        keep: prevMembers(f.id).length === 0 && sameSet(allPrevIn(f.id), fx)
      })
  }
  const other = base.frames.find((f) => f.id === OTHER_ID)
  if (rest.length > 0 || (other && fixedIn(OTHER_ID).length > 0)) {
    const frame: CanvasFrame = other ?? {
      id: OTHER_ID,
      name: 'Other',
      kind: 'other',
      x: 0,
      y: 0,
      w: 0,
      h: 0,
      pinned: false
    }
    const ids = [...rest, ...fixedIn(OTHER_ID)].sort(byOrder)
    plans.push({
      frame,
      ids,
      keep: !!other && sameSet(prevMembers(OTHER_ID), rest) && sameSet(allPrevIn(OTHER_ID), ids)
    })
  }
  const pf = base.frames.find((f) => f.id === PRIVATE_ID)
  if (priv.length > 0) {
    const frame: CanvasFrame = pf ?? {
      id: PRIVATE_ID,
      name: 'Private',
      kind: 'private',
      x: 0,
      y: 0,
      w: 0,
      h: 0,
      pinned: false
    }
    const was = base.cards.filter((c) => c.frame === PRIVATE_ID).map((c) => c.id)
    plans.push({ frame, ids: priv, keep: !!pf && sameSet(was, priv) })
  }
  // cards joined by an arrow sit next to each other in their section, so its line stays short and crosses nothing
  const links = (prev.connectors ?? []).flatMap((k) =>
    k.from.kind === 'card' && k.to.kind === 'card' ? [[k.from.id, k.to.id] as const] : []
  )
  if (links.length)
    for (const plan of plans) if (!plan.keep) plan.ids = linkedOrder(plan.ids, links)

  // sizes; frames that keep their cards keep their box; a pinned one keeps its corner
  const notesOf = new Map<string, CanvasNote[]>()
  for (const n of base.notes)
    if (n.frame) notesOf.set(n.frame, [...(notesOf.get(n.frame) ?? []), n])
  const movedNotes = new Map<string, CanvasNote>()
  const settled: Box[] = [
    ...looseNotes(base),
    ...markBoxes(base),
    ...base.cards.filter((c) => c.frame === null && fixed(c.id)).map(cardBox)
  ]
  const frames: CanvasFrame[] = []
  const cards = new Map<number, CanvasCard>()
  // what the prompt made (result frames and their cards) is the person's: tidy up never moves it
  for (const f of base.frames) {
    if (f.kind !== 'result') continue
    frames.push(f)
    settled.push(f)
  }
  for (const c of base.cards) if (c.id < 0) cards.set(c.id, c)
  const gridFor = (
    plan: Plan
  ): { w: number; h: number; cols: number; colX: number[]; rowY: number[] } => {
    const notes = notesOf.get(plan.frame.id) ?? []
    const total = plan.ids.length + notes.length
    const cols = gridCols(total)
    const rows = Math.max(1, Math.ceil(total / cols))
    const colW = Array.from({ length: cols }, () => CARD_W)
    const rowH = Array.from({ length: rows }, () => 0) // as tall as its tallest item, as in regridFrame
    plan.ids.forEach((id, i) => {
      const sz = sizeById.get(id)
      const w = sz?.w ?? CARD_W
      const h = sz?.h ?? CARD_H
      const col = i % cols
      const row = Math.floor(i / cols)
      if (w > colW[col]) colW[col] = w
      if (h > rowH[row]) rowH[row] = h
    })
    notes.forEach((n, j) => {
      const i = plan.ids.length + j
      const col = i % cols
      const row = Math.floor(i / cols)
      if (n.w > colW[col]) colW[col] = n.w
      if (n.h > rowH[row]) rowH[row] = n.h
    })
    const colX: number[] = []
    let cx = PAD
    for (let c = 0; c < cols; c++) {
      colX.push(cx)
      cx += colW[c] + GAP
    }
    for (let r = 0; r < rows; r++) if (rowH[r] === 0) rowH[r] = CARD_H
    const rowY: number[] = []
    let ry = HEAD
    for (let r = 0; r < rows; r++) {
      rowY.push(ry)
      ry += rowH[r] + ROW_GAP
    }
    return {
      w: PAD * 2 + colW.reduce((a, b) => a + b, 0) + (cols - 1) * GAP,
      h: HEAD + rowH.reduce((a, b) => a + b, 0) + (rows - 1) * ROW_GAP + PAD,
      cols,
      colX,
      rowY
    }
  }
  const sizeOf = (plan: Plan): { w: number; h: number } => {
    const g = gridFor(plan)
    return { w: g.w, h: g.h }
  }
  const put = (plan: Plan, x: number, y: number): void => {
    const g = gridFor(plan)
    const frame = { ...plan.frame, x, y, w: g.w, h: g.h }
    frames.push(frame)
    settled.push(frame)
    const at = (i: number): { x: number; y: number } => ({
      x: frame.x + g.colX[i % g.cols],
      y: frame.y + g.rowY[Math.floor(i / g.cols)]
    })
    ;(notesOf.get(frame.id) ?? []).forEach((n, i) =>
      movedNotes.set(n.id, { ...n, ...at(plan.ids.length + i) })
    )
    plan.ids.forEach((id, i) => {
      const p = at(i)
      const t = lite.get(id)
      const c = old.get(id)
      const sz = sizeById.get(id)
      const card: CanvasCard = {
        id,
        url: t ? (t.private ? '' : t.url) : (c?.url ?? ''),
        x: p.x,
        y: p.y,
        frame: frame.id,
        manual: c?.manual ?? false,
        private: !!t?.private
      }
      if (sz?.w !== undefined) card.w = sz.w
      if (sz?.h !== undefined) card.h = sz.h
      if (c?.fit !== undefined) card.fit = c.fit
      if (c?.shared && !card.private) {
        card.shared = true // a tidy never unshares a tab
        if (c.sharedSite !== undefined) card.sharedSite = c.sharedSite
      }
      cards.set(id, card)
    })
  }
  const kept = plans.filter((p) => p.keep && p.frame.w > 0)
  for (const plan of kept) {
    frames.push(plan.frame)
    settled.push(plan.frame)
    for (const c of base.cards) if (c.frame === plan.frame.id) cards.set(c.id, c)
  }
  const placed = new Set(kept.map((p) => p.frame.id))
  // changed frames the person pinned keep their corner (moved clear of anything in the way)
  for (const plan of plans) {
    if (placed.has(plan.frame.id) || !plan.frame.pinned || plan.frame.w === 0) continue
    const size = sizeOf(plan)
    const spot = freeSpot(size, settled, plan.frame)
    put(plan, spot.x, spot.y)
    placed.add(plan.frame.id)
  }
  const flow = plans.filter((p) => !placed.has(p.frame.id))
  const rank = (p: Plan): number =>
    p.frame.kind === 'private' ? 2 : p.frame.kind === 'other' ? 1 : 0
  flow.sort((a, b) => rank(a) - rank(b) || b.ids.length - a.ids.length)
  // sections joined by arrows are laid out one after another (side by side in the shelf rows), so their lines stay
  // short instead of crossing the board
  if (links.length) {
    const home = new Map<number, string>()
    for (const p of flow) for (const id of p.ids) home.set(id, p.frame.id)
    const order = linkedSections(
      flow.map((p) => p.frame.id),
      links.flatMap(([a, b]) => {
        const fa = home.get(a)
        const fb = home.get(b)
        return fa && fb && fa !== fb ? [[fa, fb] as const] : []
      })
    )
    const at = new Map(order.map((id, i) => [id, i]))
    flow.sort((a, b) => at.get(a.frame.id)! - at.get(b.frame.id)!)
  }
  const sizes = flow.map((p) => ({ id: p.frame.id, ...sizeOf(p) }))
  const area = sizes.reduce((a, z) => a + (z.w + FRAME_GAP) * (z.h + FRAME_GAP), 0)
  const rowWidth = Math.max(1500, ...sizes.map((z) => z.w), Math.round(Math.sqrt(area * 1.9)))
  const origin =
    rearrange || frames.length === 0
      ? { x: 0, y: 0 }
      : { x: boundsOf(settled)?.x ?? 0, y: boundsOf(settled)?.y ?? 0 }
  const spots = packShelves(sizes, settled, origin, rowWidth)
  for (const plan of flow) {
    const p = spots.get(plan.frame.id) ?? { x: 0, y: 0 }
    put(plan, p.x, p.y)
  }
  // loose hand-placed cards stay where they are
  for (const c of base.cards) if (!cards.has(c.id)) cards.set(c.id, c)
  const orderedCards = [
    ...tabs.flatMap((t) => (cards.has(t.id) ? [cards.get(t.id)!] : [])),
    ...[...cards.values()].filter((c) => c.id < 0)
  ]
  // notes of a section that is gone stay where they are, loose
  const alive = new Set(frames.map((f) => f.id))
  const notes = base.notes.map(
    (n) => movedNotes.get(n.id) ?? (n.frame && !alive.has(n.frame) ? { ...n, frame: null } : n)
  )
  return { ...base, seq, frames, cards: orderedCards, notes }
}
