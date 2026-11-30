import { useEffect, type RefObject } from 'react'
import {
  moveToFrame,
  OTHER_ID,
  placeCard,
  syncTabs,
  type CanvasState,
  type TabLite
} from '@shared/ai/canvas'
import type { TabInfo } from '@shared/types'
import type { Phase, Pos } from './boardShared'

/** Keeping up with the tabs. */
export function useBoardTabSync({
  allTabs,
  st,
  phaseRef,
  edit,
  lite,
  goneAt,
  linkOpened,
  withLink,
  placeNext,
  markFresh,
  setSel,
  phase,
  stRef,
  tries,
  spaceId
}: {
  allTabs: TabInfo[]
  st: CanvasState | null
  phaseRef: RefObject<Phase>
  edit: (
    fn: (s: CanvasState) => CanvasState,
    o?: { flip?: boolean; stagger?: boolean; off?: Pos; undo?: string; merge?: boolean }
  ) => boolean
  lite: () => TabLite[]
  goneAt: RefObject<Map<number, { x: number; y: number }>>
  linkOpened: RefObject<{ from: number; id: number; at: number } | null>
  withLink: (s0: CanvasState, link: { from: number; id: number }) => CanvasState
  placeNext: RefObject<{ x: number; y: number; t: number } | null>
  markFresh: (ids: number[]) => void
  setSel: (s: Set<string>) => void
  phase: Phase
  stRef: RefObject<CanvasState | null>
  tries: RefObject<Map<string, number>>
  spaceId: number
}): void {
  const sig =
    allTabs
      .map((t) => `${t.id}|${t.private || t.tor ? 1 : 0}|${t.private || t.tor ? '' : t.url}`)
      .join(',') +
    // a tab taken over as a card's live page stops being a card of its own
    `#${Object.values(st?.items ?? {})
      .flatMap((it) => (it.tab !== undefined ? [it.tab] : []))
      .join(',')}`
  useEffect(() => {
    if (phaseRef.current === 'loading') return
    let added: number[] = []
    let placed: number | null = null
    edit(
      (s) => {
        const r = syncTabs(s, lite())
        added = r.added
        if (r.state.cards !== s.cards) {
          const still = new Set(r.state.cards.map((c) => c.id))
          for (const c of s.cards)
            if (c.id > 0 && !still.has(c.id)) {
              goneAt.current.delete(c.id) // newest last, so the oldest go first past the cap
              goneAt.current.set(c.id, { x: c.x, y: c.y })
            }
          while (goneAt.current.size > 25)
            goneAt.current.delete(goneAt.current.keys().next().value!)
        }
        const link = linkOpened.current
        if (link && Date.now() - link.at < 8000 && added.includes(link.id)) {
          linkOpened.current = null
          placed = link.id
          return withLink(r.state, link)
        }
        const want = placeNext.current
        if (want && Date.now() - want.t < 8000) {
          const id = added.find((i) => !r.state.cards.find((c) => c.id === i)?.private)
          if (id !== undefined) {
            placeNext.current = null
            placed = id
            return placeCard(r.state, id, want)
          }
        }
        return r.state.cards === s.cards && r.state.frames === s.frames && added.length === 0
          ? s
          : r.state
        // a tab closed or opened elsewhere: what fills its place glides there (the one that went leaves, leaveGone)
      },
      { flip: true }
    )
    markFresh(added)
    if (placed !== null) setSel(new Set([`c:${placed}`]))
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [sig, phase === 'loading'])

  // A tab that landed in Other is placed where its meaning says, once the index has read its page.
  useEffect(() => {
    if (phase === 'loading') return
    let busyNow = false
    const tick = async (): Promise<void> => {
      const s = stRef.current
      if (busyNow || !s || phaseRef.current === 'leaving') return
      const loose = s.cards.filter(
        (c) =>
          c.frame === OTHER_ID &&
          !c.manual &&
          !c.private &&
          /^https?:/i.test(c.url) &&
          (tries.current.get(`${c.id}|${c.url}`) ?? 0) < 4
      )
      if (loose.length === 0) return
      busyNow = true
      try {
        const frames: Record<string, number[]> = {}
        for (const f of s.frames) {
          if (f.kind === 'topic' || f.kind === 'user') {
            frames[f.id] = s.cards.filter((c) => c.frame === f.id).map((c) => c.id)
          }
        }
        for (const c of loose.slice(0, 3)) {
          const key = `${c.id}|${c.url}`
          const to = await window.api.canvas.assign(spaceId, c.id, frames)
          if (to && stRef.current?.frames.some((f) => f.id === to)) {
            markFresh([c.id])
            edit((cur) => moveToFrame(cur, c.id, to), { flip: true })
          } else tries.current.set(key, (tries.current.get(key) ?? 0) + 1)
        }
      } finally {
        busyNow = false
      }
    }
    void tick()
    const timer = window.setInterval(() => void tick(), 4000)
    return () => window.clearInterval(timer)
  }, [phase === 'loading', spaceId, edit, phaseRef, stRef, tries])
}
