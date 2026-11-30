import {
  useCallback,
  useEffect,
  useRef,
  useState,
  type Dispatch,
  type SetStateAction,
  type RefObject
} from 'react'
import {
  boundsOf,
  cardBox,
  emptyState,
  tidy,
  type Box,
  addLoose,
  collapseOld,
  expandFrame,
  hostClusters,
  type CanvasState,
  type TabLite,
  type Viewport
} from '@shared/ai/canvas'
import { type CanvasItem } from '@shared/ai/canvasItems'
import { addConnector } from '@shared/ai/connectors'
import type { TabInfo } from '@shared/types'
import { deleteMarks, marksOf, patchMark, toggleCheck } from '@shared/ai/canvasMarks'
import { applyBoardTool, boardSummary, checkBoardCall, refToken } from '@shared/ai/canvasTools'
import type { AskTurn, AskApi } from './useAsk'
import type { PendingConfirm } from './useFinder'
import { AI_OFF_SEEN, type Phase, type Pos, parseKey } from './boardShared'

/** The assistant works the board: each tool call is one step that can be taken back. */
export function useBoardAssistant({
  setToolConfirm,
  stRef,
  phaseRef,
  tabsRef,
  selRef,
  vp,
  size,
  askerRef,
  pushUndo,
  runTidy,
  edit,
  lite,
  setSel,
  showBox,
  putDownloadRef,
  asker,
  flyRef,
  markFresh,
  markEdit,
  editing,
  setFirstKey,
  setMarkEdit,
  record,
  st,
  chatReady,
  privateWin,
  finder
}: {
  setToolConfirm: Dispatch<SetStateAction<{ text: string; answer: (ok: boolean) => void } | null>>
  stRef: RefObject<CanvasState | null>
  phaseRef: RefObject<Phase>
  tabsRef: RefObject<TabInfo[]>
  selRef: RefObject<Set<string>>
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
  size: () => { w: number; h: number }
  askerRef: RefObject<AskApi>
  pushUndo: (label: string) => void
  runTidy: (rearrange?: boolean) => Promise<void>
  edit: (
    fn: (s: CanvasState) => CanvasState,
    o?: { flip?: boolean; stagger?: boolean; off?: Pos; undo?: string; merge?: boolean }
  ) => boolean
  lite: () => TabLite[]
  setSel: (s: Set<string>) => void
  showBox: (b: Box) => void
  putDownloadRef: RefObject<(args: unknown) => Promise<string>>
  asker: AskApi
  flyRef: RefObject<number[] | null>
  markFresh: (ids: number[]) => void
  markEdit: string | null
  editing: string | null
  setFirstKey: Dispatch<SetStateAction<string | null>>
  setMarkEdit: Dispatch<SetStateAction<string | null>>
  record: (label: string, state: CanvasState, merge?: boolean, revert?: () => void) => void
  st: CanvasState | null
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
}): {
  runRef: RefObject<(query: string) => void>
  runToolRef: RefObject<(name: string, args: unknown) => Promise<string>>
  firstMsRef: RefObject<number | null>
  pulse: (el: Element | null) => void
  aiAvailable: boolean
  fanOut: (id: string) => void
  onMarkText: (id: string, text: string | null) => void
  onMarkToggle: (id: string, line: number) => void
  onMarkFit: (id: string, size: { w?: number; h?: number }) => void
  aiOff: boolean
  aiOffSeen: boolean
  seeAiOff: (seen: boolean) => void
  addToCanvas: (text: string, turn: AskTurn) => void
} {
  const toolConfirmRef = useRef<((ok: boolean) => void) | null>(null)
  const askConfirm = useCallback(
    (text: string): Promise<boolean> =>
      new Promise<boolean>((resolve) => {
        const answer = (ok: boolean): void => {
          toolConfirmRef.current = null
          setToolConfirm(null)
          resolve(ok)
        }
        toolConfirmRef.current = answer
        setToolConfirm({ text, answer })
      }),
    [setToolConfirm]
  )
  const runToolRef = useRef<(name: string, args: unknown) => Promise<string>>(
    async () => 'Error: the board is not ready.'
  )
  useEffect(() => {
    runToolRef.current = async (name, args) => {
      const chk = checkBoardCall(name, args)
      if (!chk.ok) return `Error: ${chk.error}`
      const s0 = stRef.current
      if (!s0 || phaseRef.current === 'loading') return 'Error: the board is not ready.'
      const tabsNow = tabsRef.current.map((t) => ({
        id: t.id,
        url: t.url,
        title: t.aiTitle ?? t.title,
        private: t.private || t.tor
      }))
      const selTokens = [...selRef.current].flatMap((k) => {
        const r = parseKey(k)
        return r ? [refToken(r)] : []
      })
      if (chk.value.name === 'get_board') return boardSummary(s0, tabsNow, selTokens)
      const v0 = vp.get()
      const mid = { x: (size().w / 2 - v0.x) / v0.k - 300, y: (size().h / 2 - v0.y) / v0.k - 200 }
      const r = applyBoardTool(s0, chk.value, tabsNow, mid)
      if (r.result.startsWith('Error')) return r.result
      if (r.confirm && !(await askConfirm(r.confirm.text)))
        return 'The person said no, so nothing was removed.'
      const done = (said: string, result = said): string => {
        if (said) askerRef.current.did(said)
        return result
      }
      if (r.effect?.kind === 'tidy') {
        pushUndo('AI: arranged the board')
        await runTidy(r.effect.all)
        return done(r.said, 'Arranged the board by topic.')
      }
      if (r.effect?.kind === 'arrange') {
        pushUndo(`AI: arranged by ${r.effect.by}`)
        if (r.effect.by === 'topic') await runTidy(true)
        else
          edit((st) => tidy(st, lite(), hostClusters(lite()), true), { flip: true, stagger: true })
        return done(r.said, `Arranged by ${r.effect.by}.`)
      }
      if (r.effect) {
        const ids = r.effect.ids
        const keys = ids.map((x) => (x.kind === 'card' ? `c:${x.id}` : `${x.kind[0]}:${x.id}`))
        if (r.effect.kind === 'select') setSel(new Set(keys))
        const boxes = ids.flatMap((x) => {
          const c = x.kind === 'card' ? s0.cards.find((y) => y.id === x.id) : undefined
          const f = x.kind === 'frame' ? s0.frames.find((y) => y.id === x.id) : undefined
          const n = x.kind === 'note' ? s0.notes.find((y) => y.id === x.id) : undefined
          return c ? [cardBox(c)] : f ? [f] : n ? [n] : []
        })
        const b = boundsOf(boxes)
        if (b) showBox(b)
        return r.result
      }
      pushUndo(`AI: ${r.said.charAt(0).toLowerCase()}${r.said.slice(1)}`)
      edit(() => r.state, { flip: true, stagger: true })
      return done(r.said, `${r.said}.`)
    }
  })
  useEffect(
    () =>
      window.api.canvas.onTool((id, name, args) => {
        // add_file comes from main only (a download): it is not a tool any model is given
        const run =
          name === 'add_file' ? putDownloadRef.current(args) : runToolRef.current(name, args)
        void run.then((text) => window.api.canvas.toolResult(id, text))
      }),
    [putDownloadRef]
  )
  // a stopped turn must not leave a question hanging
  useEffect(() => {
    if (!asker.streaming) toolConfirmRef.current?.(false)
  }, [asker.streaming])

  /** Put a part of an answer on the board as a note next to the cards it came from, with arrows back to them. */
  const addToCanvas = (text: string, turn: AskTurn): void => {
    const s0 = stRef.current
    if (!s0 || !text.trim()) return
    const near = turn.tabs.filter((id) => s0.cards.some((c) => c.id === id))
    const v0 = vp.get()
    const point = { x: (size().w / 2 - v0.x) / v0.k - 120, y: (size().h * 0.4 - v0.y) / v0.k - 150 }
    pushUndo('Added to the canvas')
    let id = 0
    edit(
      (st) => {
        const item: CanvasItem = {
          kind: 'answer',
          url: '',
          title: turn.q,
          site: '',
          text,
          source: 'answer',
          placement: 'note'
        }
        const r = addLoose(st, item, { cards: near, point })
        id = r.id
        let n = r.state
        for (const from of near.slice(0, 4)) {
          const c = addConnector(n, { kind: 'card', id: from }, { kind: 'card', id: r.id })
          if (c) n = c.state
        }
        return n
      },
      { flip: true }
    )
    flyRef.current = [id]
    markFresh([id])
    const c = stRef.current?.cards.find((x) => x.id === id)
    if (c) showBox(cardBox(c))
  }
  // one editing session is one step back: the board as it was when typing started (a shape that grew included)
  const editStart = useRef<CanvasState | null>(null)
  useEffect(() => {
    if (markEdit) editStart.current = stRef.current
  }, [markEdit, stRef])
  // nothing being edited any more: the key that started the last edit is forgotten
  const idle = !markEdit && !editing
  const [wasIdle, setWasIdle] = useState(idle)
  if (idle !== wasIdle) {
    setWasIdle(idle)
    if (idle) setFirstKey(null)
  }
  const onMarkText = useCallback(
    (id: string, text: string | null): void => {
      setMarkEdit((cur) => (cur === id ? null : cur))
      if (text === null) return
      const before = editStart.current
      // a text label left empty is not kept (a shape or block keeps its box)
      const m = marksOf(stRef.current ?? emptyState()).find((x) => x.id === id)
      const was = before && marksOf(before).find((x) => x.id === id)
      if (m?.kind === 'text' && !text.trim()) edit((s0) => deleteMarks(s0, [id]))
      else edit((s0) => patchMark(s0, id, { text }))
      if (before && (was?.text ?? '') !== text) record('Edited text', before)
    },
    [edit, record, setMarkEdit, stRef]
  )
  /** A label wants another size as it is typed or restyled (no step of its own: it goes with the edit). */
  const onMarkFit = useCallback(
    (id: string, size: { w?: number; h?: number }): void =>
      void edit((s0) => patchMark(s0, id, size)),
    [edit]
  )
  const onMarkToggle = useCallback(
    (id: string, line: number): void =>
      void edit(
        (s0) => {
          const m = marksOf(s0).find((x) => x.id === id)
          return m ? patchMark(s0, id, { text: toggleCheck(m.text ?? '', line) }) : s0
        },
        { undo: 'Ticked an item' }
      ),
    [edit]
  )
  /** Open a folded results frame back into its cards. */
  const fanOut = useCallback(
    (id: string): void => {
      pushUndo('Opened a pile')
      edit((s0) => expandFrame(s0, id), { flip: true })
    },
    [edit, pushUndo]
  )
  // older results fold into piles: the latest two requests stay open
  const resultFrames = st?.frames.filter((f) => f.kind === 'result').length ?? 0
  useEffect(() => {
    if (resultFrames > 2) edit((s0) => collapseOld(s0), { flip: true })
  }, [resultFrames, edit])
  const pulse = (el: Element | null): void => {
    if (!el) return
    el.classList.add('pulse')
    window.setTimeout(() => el.classList.remove('pulse'), 1600)
  }

  // the pill's title: its card comes into view, selected, with a pulse

  // AI off or unconfigured is not a dead end: finding by words and grouping by site still work, and one button turns AI on
  const [aiOff, setAiOff] = useState(false)
  // the AI-off note shows once: AI turned off on purpose need not be pointed out on every board. Turning it on
  // again forgets the note was seen, so turning it off later says it once more.
  const [aiOffSeen, setAiOffSeen] = useState(() => {
    try {
      return localStorage.getItem(AI_OFF_SEEN) === '1'
    } catch {
      return false
    }
  })
  const seeAiOff = (seen: boolean): void => {
    setAiOffSeen(seen)
    try {
      if (seen) localStorage.setItem(AI_OFF_SEEN, '1')
      else localStorage.removeItem(AI_OFF_SEEN)
    } catch {
      /* storage off: it shows again next time, no worse */
    }
  }
  useEffect(() => {
    const ask = (): void =>
      void window.api.chatInfo().then((i) => {
        setAiOff(!i.enabled)
        if (i.enabled) seeAiOff(false)
      })
    ask()
    return window.api.onChatChanged(ask)
  }, [])
  const aiAvailable = !aiOff && chatReady && !privateWin
  useEffect(() => {
    if (!aiAvailable && asker.open) asker.close()
  }, [aiAvailable, asker])

  const firstMsRef = useRef<number | null>(null)
  useEffect(() => {
    firstMsRef.current = finder.firstMs
  }, [finder.firstMs])
  const runRef = useRef(finder.run)
  useEffect(() => {
    runRef.current = finder.run
  }, [finder.run])
  return {
    runRef,
    runToolRef,
    firstMsRef,
    pulse,
    aiAvailable,
    fanOut,
    onMarkText,
    onMarkToggle,
    onMarkFit,
    aiOff,
    aiOffSeen,
    seeAiOff,
    addToCanvas
  }
}
