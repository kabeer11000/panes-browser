// The board's refs reach this hook as parameters, where the React Compiler's checks cannot tell they are refs: they
// flag writes to `.current` (and what hangs off it) as render-time mutation. These checks never ran on this code
// while it was inside the Canvas component, so turning them off here keeps the lint as it was.
/* eslint-disable react-hooks/immutability */
import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useRef,
  type RefObject,
  type Dispatch,
  type SetStateAction
} from 'react'
import {
  boundsOf,
  CARD_H,
  CARD_W,
  cardBox,
  isVirtual,
  setItem,
  type Box,
  type CanvasState,
  type Viewport,
  setPreview
} from '@shared/ai/canvas'
import { ITEM_TEXT_MAX, kindOf, type CanvasPageContent } from '@shared/ai/canvasItems'
import type { TabInfo, SharePerson } from '@shared/types'
import type { CardModel } from './model'
import { isMirror, samePage } from '@shared/share/doc'
import { watchLive } from '@renderer/liveWatch'
import { READER } from './model'
import { previewStartsLive } from '@shared/privacy'
import { type ExpandSource } from './Expanded'
import { SHOW_CARD_WAIT, type NewAt, type Phase, type Pos } from './boardShared'

/** Opening a card to read it. */
export function useBoardOpen({
  showTab,
  phaseRef,
  stRef,
  tabsRef,
  leaveRef,
  expandedNow,
  reveal,
  setSel,
  setExpanded,
  showNowRef,
  st,
  modelForRef,
  presenceRef,
  spaceId,
  vp,
  setNewAt,
  byId,
  contents,
  calls,
  expandRef,
  expandedRef,
  expanded,
  saveSoon,
  saveTimer,
  bootRef,
  lastView,
  phase,
  reopen,
  edit,
  root,
  setStage,
  allTabs,
  asked,
  setContents,
  privateNow,
  locals,
  setLocals
}: {
  showTab: RefObject<{ id: number; at: number } | null>
  phaseRef: RefObject<Phase>
  stRef: RefObject<CanvasState | null>
  tabsRef: RefObject<TabInfo[]>
  leaveRef: RefObject<(pick: number | null) => void>
  expandedNow: RefObject<number | null>
  reveal: (b: Box) => Viewport
  setSel: (s: Set<string>) => void
  setExpanded: Dispatch<
    SetStateAction<{ id: number; from: ExpandSource['from']; live?: boolean; swap?: number } | null>
  >
  showNowRef: RefObject<() => void>
  st: CanvasState | null
  modelForRef: RefObject<(card: { id: number }) => CardModel | null>
  presenceRef: RefObject<SharePerson[]>
  spaceId: number
  vp: {
    root: React.RefObject<HTMLDivElement | null>
    grid: React.RefObject<HTMLDivElement | null>
    layer: React.RefObject<HTMLDivElement | null>
    get: () => Viewport
    set: (v: Viewport) => void
    panBy: (dx: number, dy: number) => void
    zoomAt: (factor: number, cx: number, cy: number) => void
    wheelPan: (dx: number, dy: number, smooth: boolean) => void
    wheelZoom: (dl: number, cx: number, cy: number, pinch: boolean) => void
    animateTo: (v: Viewport, ms?: number) => void
    fling: (vx: number, vy: number, tau?: number) => void
    pinchLift: () => void
    stop: () => void
    warm: () => void
  }
  setNewAt: Dispatch<SetStateAction<NewAt | null>>
  byId: Map<number, TabInfo>
  contents: Record<number, CanvasPageContent>
  calls: Set<number>
  expandRef: RefObject<(id: number, live?: boolean) => void>
  expandedRef: RefObject<boolean>
  expanded: { id: number; from: ExpandSource['from']; live?: boolean; swap?: number } | null
  saveSoon: () => void
  saveTimer: RefObject<number | undefined>
  bootRef: RefObject<string>
  lastView: RefObject<Viewport | null>
  phase: Phase
  reopen: RefObject<number | null>
  edit: (
    fn: (s: CanvasState) => CanvasState,
    o?: { flip?: boolean; stagger?: boolean; off?: Pos; undo?: string; merge?: boolean }
  ) => boolean
  root: RefObject<HTMLDivElement | null>
  setStage: Dispatch<SetStateAction<{ w: number; h: number }>>
  allTabs: TabInfo[]
  asked: RefObject<Map<number, string>>
  setContents: Dispatch<SetStateAction<Record<number, CanvasPageContent>>>
  privateNow: () => boolean
  locals: Record<string, string>
  setLocals: Dispatch<SetStateAction<Record<string, string>>>
}): {
  expand: (id: number, forceLive?: boolean) => void
  onExpand: (id: number) => void
  onPreviewLive: (url: string, live: boolean) => void
} {
  const showNow = (): void => {
    const want = showTab.current
    if (!want || phaseRef.current !== 'open') return
    if (Date.now() - want.at > 15_000) {
      showTab.current = null
      return
    }
    const s0 = stRef.current
    // a tab that holds an item's live page (a web result, an assistant's page) has no card of its own: that item's
    const backed = Object.entries(s0?.items ?? {}).find(([, it]) => it.tab === want.id)?.[0]
    const card = s0?.cards.find((c) => c.id === want.id || String(c.id) === backed)
    if (!card) {
      // its card comes with the next sync of the tabs; one that has not come by now never will (a tab of another
      // space, a private one, one the board does not show): the tab itself, off the board, instead of nothing at all
      if (Date.now() - want.at >= SHOW_CARD_WAIT && tabsRef.current.some((t) => t.id === want.id)) {
        showTab.current = null
        leaveRef.current(want.id)
      }
      return
    }
    showTab.current = null
    if (expandedNow.current === card.id) return // already open in the preview
    // a new private or Tor tab with nothing in it yet: asked what to open, where its card is, as a blank card is when
    // clicked; a blank page in the preview showed nothing at all
    const shown = modelForRef.current({ id: card.id })
    if (shown?.kind === 'private' && shown.blank && !shown.loading)
      return expandRef.current(card.id)
    // the card's place once the board has glided to it; a tab opened from another brings that tab's card into view with
    // it, so the board behind the preview (and after it closes) shows where it went and where it came from
    const opener = tabsRef.current.find((t) => t.id === card.id)?.opener
    const beside = s0?.cards.find((c) => c.id === opener)
    const v = reveal(beside ? boundsOf([cardBox(card), cardBox(beside)])! : cardBox(card))
    setSel(new Set([`c:${card.id}`]))
    setExpanded({
      id: card.id,
      live: true,
      from: {
        x: card.x * v.k + v.x,
        y: card.y * v.k + v.y,
        w: (card.w ?? CARD_W) * v.k,
        h: (card.h ?? CARD_H) * v.k
      }
    })
  }
  useLayoutEffect(() => {
    showNowRef.current = showNow
  })
  useEffect(() => {
    showNowRef.current()
  }, [st, showNowRef])
  const expand = (id: number, forceLive?: boolean): void => {
    const s = stRef.current
    const card = s?.cards.find((c) => c.id === id)
    const m = modelForRef.current({ id })
    if (!s || !card || !m || m.kind === 'pending') return
    // someone's tab they are showing live: its live picture (opening its address here is a page of one's own, signed
    // in as oneself: their WhatsApp asked for a login)
    if (isMirror(id)) {
      const page = samePage(card.url)
      const host = presenceRef.current.find((p) => p.live && p.rtc && samePage(p.live.url) === page)
      if (host) return void watchLive({ spaceId, personId: host.id })
    }
    const v = vp.get()
    setSel(new Set([`c:${id}`]))
    // an empty tab has nothing to read: ask what to open in it, right where its card is
    if (m.blank && phaseRef.current === 'open') {
      const wx = card.x + (card.w ?? CARD_W) / 2
      const wy = card.y + (card.h ?? CARD_H) / 2
      setNewAt({ sx: wx * v.k + v.x, sy: wy * v.k + v.y, wx, wy, fill: id })
      return
    }
    // a page last looked at live opens live again, and a call always does (its reader text is no use); so does
    // what the reader has nothing to read in: anything not a web page (Panes' own pages, files), and a web app (a
    // page with hardly any text, see CanvasPageContent.app). Starting in the reader only flashed before the page.
    const url = isVirtual(id) ? s.items[String(id)]?.url : byId.get(id)?.url
    const tabCard = !isVirtual(id)
    const unreadable = tabCard && ((!!url && !/^https?:/i.test(url)) || !!contents[id]?.app)
    setExpanded({
      id,
      // a private or Tor card always live: the reader has nothing of it, so it opened as an empty card
      live: previewStartsLive({
        kind: m.kind,
        reader: READER,
        call: calls.has(id),
        unreadable,
        savedLive: !!url && s.previews?.[url] === 'live',
        forceLive
      }),
      from: {
        x: card.x * v.k + v.x,
        y: card.y * v.k + v.y,
        w: (card.w ?? CARD_W) * v.k,
        h: (card.h ?? CARD_H) * v.k
      }
    })
  }
  useLayoutEffect(() => {
    expandRef.current = expand
  })
  useEffect(() => {
    expandedRef.current = expanded !== null
    expandedNow.current = expanded?.id ?? null
    saveSoon() // the open preview comes back after a restart
  }, [expanded, saveSoon, expandedNow, expandedRef])
  // Panes closing: whatever has not been saved yet (a move in the last moment) is saved now, not lost
  useEffect(() => {
    const now = (): void => {
      const s0 = stRef.current
      if (!s0 || phaseRef.current === 'loading') return
      window.clearTimeout(saveTimer.current)
      window.api.canvas.save(spaceId, {
        ...s0,
        boot: bootRef.current,
        view: lastView.current ?? vp.get(),
        open: expandedNow.current
      })
    }
    window.addEventListener('pagehide', now)
    window.addEventListener('beforeunload', now)
    return () => {
      window.removeEventListener('pagehide', now)
      window.removeEventListener('beforeunload', now)
    }
  }, [spaceId, vp, bootRef, expandedNow, lastView, phaseRef, saveTimer, stRef])
  // the preview that was open when Panes closed opens again, once the board is up
  useEffect(() => {
    if (phase !== 'open' || reopen.current === null) return
    const id = reopen.current
    reopen.current = null
    if (stRef.current?.cards.some((c) => c.id === id)) expandRef.current(id)
  }, [phase, expandRef, reopen, stRef])
  const onExpand = useCallback((id: number): void => expandRef.current(id), [expandRef])
  // never for a private or Tor card's address: the board's file would keep it (persist.ts forDisk drops it too)
  const onPreviewLive = useCallback(
    (url: string, live: boolean): void =>
      void edit((s0) =>
        s0.cards.some((c) => c.private && c.url === url) ? s0 : setPreview(s0, url, live)
      ),
    [edit]
  )

  // the board's own size follows the window (the chrome folds away around it): what is in the middle stays there
  useEffect(() => {
    const el = root.current
    if (!el) return
    let last = { w: 0, h: 0 }
    const ro = new ResizeObserver(([e]) => {
      const w = e.contentRect.width
      const h = e.contentRect.height
      setStage({ w, h })
      if (last.w > 0 && phaseRef.current !== 'loading') {
        const v = vp.get()
        vp.set({ ...v, x: v.x + (w - last.w) / 2, y: v.y + (h - last.h) / 2 })
      }
      last = { w, h }
    })
    ro.observe(el)
    return () => ro.disconnect()
  }, [vp, root, phaseRef, setStage])

  // pages say what they are about: a headline, a picture, the first lines (read from the tab, one at a time)
  const contentKey = allTabs
    .filter((t) => !t.private && !t.tor && !t.unloaded && !t.loading && /^https?:/i.test(t.url))
    .map((t) => `${t.id}|${t.url}|${t.title}`)
    .join('\n')
  useEffect(() => {
    if (phase === 'loading') return
    const todo = tabsRef.current.filter(
      (t) =>
        !t.private &&
        !t.tor &&
        !t.unloaded &&
        !t.loading &&
        /^https?:/i.test(t.url) &&
        kindOf(t.url) === 'page' &&
        asked.current.get(t.id) !== `${t.url}\n${t.title}`
    )
    if (todo.length === 0) return
    let dead = false
    void (async () => {
      for (const t of todo) {
        if (dead) return
        const got = await window.api.canvas.content(t.id)
        asked.current.set(t.id, `${t.url}\n${t.title}`)
        if (got && !dead) setContents((prev) => ({ ...prev, [t.id]: got }))
      }
    })()
    return () => {
      dead = true
    }
  }, [contentKey, phase, asked, setContents, tabsRef])

  // A link put on the board unfurls once: its title, first lines and picture are read and kept with the card, so it
  // reads offline later too. Not for a private window, and never for a card that is a tab.
  const unfurled = useRef(new Set<string>())
  useEffect(() => {
    if (!st || privateNow()) return
    const todo = Object.entries(st.items).filter(
      ([k, i]) =>
        i.kind === 'page' &&
        !i.text &&
        i.tab === undefined &&
        /^https?:/i.test(i.url) &&
        !unfurled.current.has(k)
    )
    if (todo.length === 0) return
    for (const [k] of todo) unfurled.current.add(k)
    void (async () => {
      for (const [k, i] of todo) {
        const d = await window.api.canvas.reader({ url: i.url })
        if (!d) continue
        const text = d.blocks
          .flatMap((b) => (b.t === 'img' ? [] : [b.text]))
          .join('\n\n')
          .slice(0, ITEM_TEXT_MAX)
        const img = d.blocks.find((b) => b.t === 'img')
        edit((s0) => {
          const cur = s0.items[k]
          if (!cur || cur.text) return s0
          return setItem(s0, Number(k), {
            ...cur,
            title: d.title || cur.title,
            site: d.site || cur.site,
            text: text || undefined,
            image: cur.image ?? (img && img.t === 'img' ? img.src : undefined)
          })
        })
      }
    })()
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [st?.items])

  // downloaded pictures are read through main and shown from memory
  const items = st?.items
  const localsRef = useRef(locals)
  useEffect(() => {
    localsRef.current = locals
  }, [locals])
  useEffect(() => {
    if (!items) return
    const want = Object.values(items)
      .filter((i) => i.kind === 'image' && i.file && !localsRef.current[i.file])
      .map((i) => i.file as string)
    if (want.length === 0) return
    let dead = false
    void (async () => {
      for (const file of want) {
        const r = await window.api.canvas.bytes({ file })
        if (dead || !r) continue
        const url = URL.createObjectURL(new Blob([r.data as BlobPart], { type: r.mime }))
        setLocals((prev) => ({ ...prev, [file]: url }))
      }
    })()
    return () => {
      dead = true
    }
  }, [items, setLocals])
  useEffect(
    () => () => {
      for (const u of Object.values(localsRef.current)) URL.revokeObjectURL(u)
    },
    []
  )
  return { expand, onExpand, onPreviewLive }
}
