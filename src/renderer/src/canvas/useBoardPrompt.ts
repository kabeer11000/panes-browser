import { useCallback, useEffect, useMemo, useRef, useState, type RefObject } from 'react'
import {
  cardBox,
  fitView,
  isVirtual,
  type Box,
  type CanvasState,
  type Viewport
} from '@shared/ai/canvas'
import type { TabInfo } from '@shared/types'
import { quickAction } from '@shared/ai/sites'
import { type ExpandSource } from './Expanded'
import { useFinder, type PendingConfirm } from './useFinder'
import { useAsk, type AskApi } from './useAsk'
import { boardSummary } from '@shared/ai/canvasTools'
import { type Phase, type Pos, DOCK_W, DOCK_MIN, DOCK_MAX, BAR_ROOM } from './boardShared'

/** The prompt, and the conversation as a column the board makes room for. */
export function useBoardPrompt({
  size,
  vp,
  spaceId,
  stRef,
  edit,
  tabsRef,
  activeId,
  flyRef,
  setSel,
  toastNow,
  sel,
  st,
  expanded,
  allTabs,
  selRef,
  stage,
  phaseRef,
  reduced,
  byId,
  reveal,
  expandRef
}: {
  size: () => { w: number; h: number }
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
  spaceId: number
  stRef: RefObject<CanvasState | null>
  edit: (
    fn: (s: CanvasState) => CanvasState,
    o?: { flip?: boolean; stagger?: boolean; off?: Pos; undo?: string; merge?: boolean }
  ) => boolean
  tabsRef: RefObject<TabInfo[]>
  activeId: number | null
  flyRef: RefObject<number[] | null>
  setSel: (s: Set<string>) => void
  toastNow: (text: string, undo?: () => void, label?: string) => void
  sel: Set<string>
  st: CanvasState | null
  expanded: { id: number; from: ExpandSource['from']; live?: boolean; swap?: number } | null
  allTabs: TabInfo[]
  selRef: RefObject<Set<string>>
  stage: { w: number; h: number }
  phaseRef: RefObject<Phase>
  reduced: boolean
  byId: Map<number, TabInfo>
  reveal: (b: Box) => Viewport
  expandRef: RefObject<(id: number, live?: boolean) => void>
}): {
  askerRef: RefObject<AskApi>
  showBox: (b: Box) => void
  asker: AskApi
  chatReady: boolean
  privateWin: boolean
  finder: {
    run: (query: string) => void
    busy: boolean
    confirm: PendingConfirm | null
    answerConfirm: (ok: boolean) => void
    openLink: (href: string) => number | null
    firstMs: number | null
    pinAnswer: (
      query: string,
      text: string,
      sources: Array<{ url: string; title: string; tab?: number }>
    ) => void
  }
  chatReadyRef: RefObject<boolean>
  askInDock: () => void
  dockOpen: boolean
  dockW: number
  dockShown: number
  openChat: () => void
  chatOpen: boolean
  setChatOpen: (open: boolean) => void
  resizeDock: (w: number) => void
  onPrompt: (q: string) => void
  openSource: (url: string, tab?: number) => void
  dockInput: RefObject<HTMLTextAreaElement | null>
} {
  const showBox = (b: Box): void => {
    const { w, h } = size()
    const v = vp.get()
    const x = b.x * v.k + v.x
    const y = b.y * v.k + v.y
    const inside = x > 40 && y > 40 && x + b.w * v.k < w - 40 && y + b.h * v.k < h - 110
    if (!inside) vp.animateTo(fitView(b, w, h - BAR_ROOM, 110, 1), 460)
  }
  const finder = useFinder({
    spaceId,
    getState: () => stRef.current,
    edit,
    tabs: () => tabsRef.current,
    privateMode: () => {
      const a = tabsRef.current.find((t) => t.id === activeId)
      return !!a && (a.private || a.tor)
    },
    anchor: () => {
      const v = vp.get()
      const { w, h } = size()
      return { x: (w / 2 - v.x) / v.k - 400, y: (h * 0.4 - v.y) / v.k - 260 }
    },
    fly: (ids) => {
      flyRef.current = ids
    },
    show: showBox,
    select: (ids) => setSel(new Set(ids.map((i) => `c:${i}`))),
    say: (t) => toastNow(t)
  })
  // the conversation lives in a dock on the right; the board changes only when the person adds something to it,
  // or asks the assistant to work the board
  const selectedTabs = useMemo(
    () =>
      [...sel].flatMap((k) => {
        if (!k.startsWith('c:')) return []
        const id = Number(k.slice(2))
        const tab = isVirtual(id) ? st?.items[String(id)]?.tab : id
        return typeof tab === 'number' ? [tab] : []
      }),
    [sel, st]
  )
  // private while a private or Tor page is the one open in the preview (not because the tab view's tab behind the
  // board is one): AI and saved conversations step aside for it
  const privateWin = (() => {
    const open = expanded
      ? isVirtual(expanded.id)
        ? (st?.items[String(expanded.id)]?.tab ?? null)
        : expanded.id
      : null
    const a = open === null ? undefined : allTabs.find((t) => t.id === open)
    return !!a && (a.private || a.tor)
  })()
  const asker = useAsk({
    space: spaceId,
    tabs: allTabs,
    selected: selectedTabs,
    ephemeral: privateWin,
    extra: () => {
      const s0 = stRef.current
      if (!s0) return ''
      const open = tabsRef.current.filter((t) => !t.private && !t.tor)
      const board = boardSummary(
        s0,
        tabsRef.current.map((t) => ({
          id: t.id,
          url: t.url,
          title: t.aiTitle ?? t.title,
          private: t.private || t.tor
        })),
        [],
        2500
      )
      // background to look things up in, not news to report: a small model given counts and lists recites them
      // ("the user has 5 tabs about ..."), so it gets no counts, no "nothing is selected", and is told how to use it
      const context = [
        `On your canvas board right now:\n${board.replace(/\n?Nothing is selected\.$/, '') || 'Nothing yet.'}`,
        `Your open tabs:\n${
          open
            .slice(0, 40)
            .map(
              (t) =>
                `- ${(t.aiTitle ?? t.title) || 'New tab'}${t.url ? ` (${t.url.slice(0, 120)})` : ''}`
            )
            .join('\n') || 'None.'
        }`
      ]
      const lines: string[] = []
      for (const k of selRef.current) {
        if (!k.startsWith('c:')) continue
        const it = s0.items[k.slice(2)]
        if (it && it.kind !== 'pdf' && it.kind !== 'image' && (it.text || it.title))
          lines.push(
            `- ${it.title || it.site} (${it.url || 'a note on the board'}): ${(it.text ?? '').slice(0, 1500)}`
          )
      }
      if (lines.length) context.push(`Cards you have selected on the board:\n${lines.join('\n')}`)
      context.push(
        'The above is only for questions about the board or the tabs; any other question, answer from what you know. Answer the question itself, briefly, talking to the person as "you". Do not describe, list or count the board or the tabs unless that is what was asked.'
      )
      return context.join('\n\n')
    }
  })

  // ---- the conversation as a column the board makes room for ----
  const dockInput = useRef<HTMLTextAreaElement>(null)
  /** Open the conversation with the cursor in its box (it mounts with the dock: focused once it is there). */
  const askInDock = (): void => {
    asker.show()
    requestAnimationFrame(() => requestAnimationFrame(() => dockInput.current?.focus()))
  }
  // its width is the person's, per space (a convenience: kept in this browser only)
  const dockKey = `panes.canvas.dockW.${spaceId}`
  const [dockW, setDockW] = useState(() => {
    try {
      const v = Number(localStorage.getItem(dockKey))
      return v >= DOCK_MIN && v <= DOCK_MAX ? v : DOCK_W
    } catch {
      return DOCK_W
    }
  })
  const dockShown = Math.min(dockW, Math.max(0, stage.w - 120))
  // the space's chat is a side panel too (SpaceChat.tsx): one of the two at a time, so neither squeezes the board
  const [chat, setChat] = useState<{ space: number; open: boolean }>({
    space: spaceId,
    open: false
  })
  const chatOpen = chat.space === spaceId && chat.open
  const setChatOpen = (open: boolean): void => setChat({ space: spaceId, open })
  const openChat = (): void => {
    if (asker.open) asker.close()
    setChatOpen(true)
  }
  const dockOpen = asker.open || chatOpen
  // Ask coming out puts the chat away (set while rendering: React renders again at once, no effect round trip)
  if (asker.open && chat.open) setChat({ ...chat, open: false })
  const resizeDock = useCallback(
    (w: number): void => {
      const v = Math.min(DOCK_MAX, Math.max(DOCK_MIN, w))
      setDockW(v)
      try {
        localStorage.setItem(dockKey, String(v))
      } catch {
        // kept for this visit only
      }
    },
    [dockKey]
  )
  // opening it glides the board left by half its width (what was in the middle stays in the middle of the room
  // left), closing glides it back; the board itself keeps its size, so nothing is laid out again
  const dockWas = useRef(false)
  useEffect(() => {
    if (dockOpen === dockWas.current) return
    dockWas.current = dockOpen
    if (phaseRef.current !== 'open') return
    const v = vp.get()
    const dx = (dockOpen ? -1 : 1) * Math.round(dockShown / 2)
    if (reduced) vp.set({ ...v, x: v.x + dx })
    else vp.animateTo({ ...v, x: v.x + dx }, 320)
    // only the opening and closing move the board
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [dockOpen])
  const askerRef = useRef(asker)
  useEffect(() => {
    askerRef.current = asker
  })
  const chatReadyRef = useRef(false)
  const [chatReady, setChatReady] = useState(false)
  useEffect(() => {
    const look = (): void =>
      void window.api.chatInfo().then((i) => {
        chatReadyRef.current = !!i.enabled && !!i.target && !i.block
        setChatReady(chatReadyRef.current)
      })
    look()
    return window.api.onChatChanged(look)
  }, [])
  const onPrompt = (q: string): void => {
    const a = tabsRef.current.find((t) => t.id === activeId)
    const privateWin = !!a && (a.private || a.tor)
    const address = /^(https?:\/\/\S+|(?:[\w-]+\.)+[a-z]{2,}(?:\/\S*)?)$/i.test(q.trim())
    // "search X on youtube", "open github": the browser does these itself, with or without a model
    if (!privateWin && quickAction(q)) {
      asker.ask(q)
      return
    }
    if (privateWin || address || !chatReadyRef.current) {
      asker.close()
      finder.run(q)
    } else asker.ask(q)
  }
  // a source or link in the conversation opens in the board's own preview, live: the board stays the place you are
  const openSource = (url: string, tab?: number): void => {
    const s0 = stRef.current
    const card =
      tab !== undefined
        ? s0?.cards.find((c) => c.id === tab)
        : s0?.cards.find((c) => {
            const it = isVirtual(c.id) ? s0.items[String(c.id)] : undefined
            return (it?.url ?? byId.get(c.id)?.url) === url
          })
    if (card) {
      reveal(cardBox(card))
      expandRef.current(card.id, true)
      return
    }
    const id = finder.openLink(url)
    if (id !== null) window.setTimeout(() => expandRef.current(id, true), 420)
  }
  return {
    askerRef,
    showBox,
    asker,
    chatReady,
    privateWin,
    finder,
    chatReadyRef,
    askInDock,
    dockOpen,
    dockW,
    dockShown,
    openChat,
    chatOpen,
    setChatOpen,
    resizeDock,
    onPrompt,
    openSource,
    dockInput
  }
}
