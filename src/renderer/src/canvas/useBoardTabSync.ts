import { useEffect, useLayoutEffect, useMemo, useRef, type RefObject } from 'react'
import {
  moveToFrame,
  OTHER_ID,
  placeBeside,
  placeCard,
  syncTabs,
  type CanvasState,
  type TabLite
} from '@shared/ai/canvas'
import type { TabInfo } from '@shared/types'
import { LINK_WAIT_MS, type LinkOpened, type Phase, type Pos } from './boardShared'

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
  linkOpened: RefObject<Map<number, LinkOpened>>
  withLink: (s0: CanvasState, link: { from: number; id: number }) => CanvasState
  placeNext: RefObject<{ x: number; y: number; t: number } | null>
  markFresh: (ids: number[]) => void
  setSel: (s: Set<string>) => void
  phase: Phase
  stRef: RefObject<CanvasState | null>
  tries: RefObject<Map<string, number>>
  spaceId: number
}): void {
  // joined again only when the tabs or the items change (every tab's address, each render, cost thousands of strings)
  const items = st?.items
  const sig = useMemo(
    () =>
      allTabs
        .map((t) => `${t.id}|${t.private || t.tor ? 1 : 0}|${t.private || t.tor ? '' : t.url}`)
        .join(',') +
      // a tab taken over as a card's live page stops being a card of its own
      `#${Object.values(items ?? {})
        .flatMap((it) => (it.tab !== undefined ? [it.tab] : []))
        .join(',')}`,
    [allTabs, items]
  )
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
        let next = r.state
        const want = placeNext.current
        // links pages opened: each beside its page with an arrow; one meant for the background is not selected
        const now = Date.now()
        const linked = new Set<number>()
        for (const id of added) {
          const link = linkOpened.current.get(id)
          if (!link) continue
          linkOpened.current.delete(id)
          if (now - link.at >= LINK_WAIT_MS) continue
          next = withLink(next, { from: link.from, id })
          linked.add(id)
          if (!link.behind) placed ??= id
        }
        if (linked.size === 0 && want && now - want.t < 8000) {
          const id = added.find((i) => !r.state.cards.find((c) => c.id === i)?.private)
          if (id !== undefined) {
            placeNext.current = null
            placed = id
            next = placeCard(next, id, want)
          }
        }
        // a tab opened from another (Ctrl+T from its preview, a link, a page's own window): beside that tab's card
        for (const id of added) {
          const from = allTabs.find((t) => t.id === id)?.opener
          if (id === placed || linked.has(id) || from === undefined) continue
          next = placeBeside(next, id, from)
          placed ??= id
        }
        return next.cards === s.cards && next.frames === s.frames && added.length === 0 ? s : next
        // a tab closed or opened elsewhere: what fills its place glides there (the one that went leaves, leaveGone)
      },
      { flip: true }
    )
    markFresh(added)
    if (placed !== null) setSel(new Set([`c:${placed}`]))
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [sig, phase === 'loading'])

  // the tabs now, for the sorter's timer (set up once per space)
  const tabsNow = useRef(allTabs)
  useLayoutEffect(() => {
    tabsNow.current = allTabs
  })
  // A tab that landed in Other is placed where its meaning says, once the index has read its page. Only one the
  // person has not looked at yet (a link opened in the background): a page seen in place stays where
  // it was seen, or cards moved a few seconds after they landed and were never where you left them.
  useEffect(() => {
    if (phase === 'loading') return
    let busyNow = false
    const tick = async (): Promise<void> => {
      const s = stRef.current
      if (busyNow || !s || phaseRef.current === 'leaving') return
      const seen = new Set(tabsNow.current.filter((t) => t.usedAt > 0).map((t) => t.id))
      const loose = s.cards.filter(
        (c) =>
          c.frame === OTHER_ID &&
          !seen.has(c.id) &&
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
