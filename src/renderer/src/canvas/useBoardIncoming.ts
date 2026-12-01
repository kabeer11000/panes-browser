// The board's refs reach this hook as parameters, where the React Compiler's checks cannot tell they are refs: they
// flag writes to `.current` (and what hangs off it) as render-time mutation. These checks never ran on this code
// while it was inside the Canvas component, so turning them off here keeps the lint as it was.
/* eslint-disable react-hooks/preserve-manual-memoization */
import { isTabKind, type TabKind } from '@shared/tabkind'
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
  addNote,
  cardBox,
  freeSpot,
  NOTE_H,
  NOTE_W,
  patchNote,
  type Box,
  addLoose,
  type CanvasState,
  type Viewport
} from '@shared/ai/canvas'
import { classifyFile, classifyPaste, csvRows } from '@shared/ai/canvasPaste'
import { itemFor, fileUrl, type CanvasItem } from '@shared/ai/canvasItems'
import type { TabInfo } from '@shared/types'
import {
  addBlock,
  contentBoxes,
  MARK_TEXT_MAX,
  marksOf,
  patchMark,
  tableText,
  type BlockKind
} from '@shared/ai/canvasMarks'
import type { BoardClip } from './useBoardClip'
import { type Phase, type Incoming, type NewAt, type Pos, isEditable } from './boardShared'

/** Something new: Ctrl+T (main asks), and a link or text pasted onto the board. */
export function useBoardIncoming({
  root,
  phaseRef,
  vp,
  setNewAt,
  goneAt,
  placeNext,
  tabsRef,
  activeId,
  lastPointer,
  toastNow,
  edit,
  setSel,
  stRef,
  reveal,
  expandedRef,
  expandedNow,
  boardClip
}: {
  root: RefObject<HTMLDivElement | null>
  phaseRef: RefObject<Phase>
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
  goneAt: RefObject<Map<number, { x: number; y: number }>>
  placeNext: RefObject<{ x: number; y: number; t: number } | null>
  tabsRef: RefObject<TabInfo[]>
  activeId: number | null
  lastPointer: RefObject<{ x: number; y: number } | null>
  toastNow: (text: string, undo?: () => void, label?: string) => void
  edit: (
    fn: (s: CanvasState) => CanvasState,
    o?: { flip?: boolean; stagger?: boolean; off?: Pos; undo?: string; merge?: boolean }
  ) => boolean
  setSel: (s: Set<string>) => void
  stRef: RefObject<CanvasState | null>
  reveal: (b: Box) => Viewport
  expandedRef: RefObject<boolean>
  /** The card open in the preview (null: none). */
  expandedNow: RefObject<number | null>
  boardClip: BoardClip
}): {
  privateNow: () => boolean
  putDownloadRef: RefObject<(args: unknown) => Promise<string>>
  askNew: (sx?: number, sy?: number, from?: number, kind?: TabKind) => void
  putAt: (at: { x: number; y: number }, files: Incoming[], text: string) => Promise<number>
  incoming: (f: File) => Incoming
} {
  const askNew = useCallback(
    (sx?: number, sy?: number, from?: number, kind?: TabKind): void => {
      const r = root.current?.getBoundingClientRect()
      if (!r || phaseRef.current !== 'open') return
      const x = sx ?? r.width / 2
      const y = sy ?? r.height * 0.42
      const v = vp.get()
      setNewAt({ sx: x, sy: y, wx: (x - v.x) / v.k, wy: (y - v.y) / v.k, from, kind })
    },
    [root, vp, phaseRef, setNewAt]
  )
  // Ctrl+T: with a page in the preview (closing as this comes), the new tab is opened from that page's tab
  useEffect(
    () =>
      window.api.canvas.onNew((kind) => {
        const open = expandedNow.current
        askNew(undefined, undefined, open !== null && open > 0 ? open : undefined, kind)
      }),
    [askNew, expandedNow]
  )
  // a closed tab reopened: its new card lands where the old one was
  useEffect(
    () =>
      window.api.canvas.onReopenAt((id) => {
        const at = goneAt.current.get(id)
        if (at) placeNext.current = { ...at, t: Date.now() }
      }),
    [goneAt, placeNext]
  )
  // the pointer resting on a tab's card: it is likely to be opened next, so main gets its page ready (wakes or loads it)
  useEffect(() => {
    const el = root.current
    if (!el) return
    let timer = 0
    let over = 0
    const move = (e: PointerEvent): void => {
      const card = e.target instanceof Element ? e.target.closest<HTMLElement>('[data-cid]') : null
      const id = card ? Number(card.dataset.cid) : 0
      if (id === over) return
      over = id
      window.clearTimeout(timer)
      if (id > 0 && e.buttons === 0) timer = window.setTimeout(() => window.api.tabIntent(id), 120)
    }
    el.addEventListener('pointerover', move)
    return () => {
      el.removeEventListener('pointerover', move)
      window.clearTimeout(timer)
    }
  }, [root])
  // a blank tab made some other way (the sidebar's New tab): the board asks what goes in it
  useEffect(() => {
    // (the preview's Ctrl+T over a card with no page of its own says which kind was asked for)
    const ask = (e: Event): void => {
      const kind = (e as CustomEvent<{ kind?: unknown } | null>).detail?.kind
      askNew(undefined, undefined, undefined, isTabKind(kind) ? kind : undefined)
    }
    window.addEventListener('panes:canvas-new', ask)
    return () => window.removeEventListener('panes:canvas-new', ask)
  }, [askNew])
  /** A private or Tor window is on screen: nothing is kept or fetched for the board. */
  const privateNow = (): boolean => {
    const a = tabsRef.current.find((t) => t.id === activeId)
    return !!a && (a.private || a.tor)
  }
  /** Where the pointer last was on the board, else the middle of the view. */
  const pointOrMiddle = (): { x: number; y: number } => {
    const v = vp.get()
    const r = root.current?.getBoundingClientRect()
    return (
      lastPointer.current ?? {
        x: ((r?.width ?? 0) / 2 - v.x) / v.k,
        y: ((r?.height ?? 0) / 2 - v.y) / v.k
      }
    )
  }
  /**
   * Put what was pasted or dropped at `at` (board units), each thing as the card it should be: a picture or PDF as a
   * document (a copy is kept), a CSV as a table, source code as a code block, text as a note, a task list as a
   * checklist, an address as a link card that unfurls (no tab is made). One undo step for the lot.
   */
  const putAt = async (
    at: { x: number; y: number },
    files: Incoming[],
    text: string
  ): Promise<number> => {
    let p = { ...at }
    const step = (): { x: number; y: number } => {
      const q = p
      p = { x: p.x + 32, y: p.y + 32 }
      return q
    }
    type Put = (s0: CanvasState) => { state: CanvasState; key: string }
    const made: Put[] = []
    const card =
      (item: CanvasItem, q: { x: number; y: number }): Put =>
      (s0) => {
        const r = addLoose(s0, item, { point: q })
        return { state: r.state, key: `c:${r.id}` }
      }
    const block =
      (kind: BlockKind, t: string, q: { x: number; y: number }): Put =>
      (s0) => {
        const r = addBlock(s0, kind, q, t.slice(0, MARK_TEXT_MAX))
        if (!r) return { state: s0, key: '' }
        const m = marksOf(r.state).find((x) => x.id === r.id)!
        const spot = freeSpot({ w: m.w, h: m.h }, contentBoxes(s0), q, 24)
        return { state: patchMark(r.state, r.id, spot), key: `m:${r.id}` }
      }
    const note =
      (t: string, q: { x: number; y: number }): Put =>
      (s0) => {
        const n = addNote(s0, { x: q.x - NOTE_W / 2, y: q.y - NOTE_H / 2 }, s0.notes.length)
        return { state: patchNote(n.state, n.id, { text: t.slice(0, 600) }), key: `n:${n.id}` }
      }
    for (const f of files.slice(0, 12)) {
      const as = classifyFile(f.name, f.mime)
      if (!as || as === 'image' || as === 'pdf') {
        // a picture or PDF is shown from a kept copy (or the download itself); another file only as a link to it
        const kept = as || f.other ? await f.keep() : null
        if (!kept) {
          toastNow(
            !as
              ? `${f.name || 'That file'} cannot go on the board`
              : privateNow()
                ? 'Files are not kept in a private window'
                : `Could not keep ${f.name}`
          )
          continue
        }
        const url = fileUrl(kept.file)
        made.push(
          card(
            as
              ? { ...itemFor(url, kept.name, { kind: as }), file: kept.file, placement: 'document' }
              : { ...itemFor(url, kept.name, { kind: 'page' }), placement: 'document' },
            step()
          )
        )
        continue
      }
      const body = await f.read()
      if (as === 'table') made.push(block('table', tableText(csvRows(body).slice(0, 80)), step()))
      else if (as === 'code') made.push(block('code', body, step()))
      else
        made.push(
          card(
            {
              kind: 'answer',
              url: '',
              title: f.name,
              site: '',
              text: body,
              source: 'answer',
              placement: 'note'
            },
            step()
          )
        )
    }
    if (files.length === 0 && text.trim()) {
      const as = classifyPaste(text)
      if (as.kind === 'link') made.push(card(itemFor(as.url, '', { source: 'web' }), step()))
      else if (as.kind === 'note') made.push(note(as.text, step()))
      else made.push(block(as.kind, as.text, step()))
    }
    if (made.length === 0) return 0
    const keys: string[] = []
    edit(
      (s0) =>
        made.reduce((s1, fn) => {
          const r = fn(s1)
          if (r.key) keys.push(r.key)
          return r.state
        }, s0),
      { flip: true, undo: files.length ? 'Dropped onto the board' : 'Pasted' }
    )
    setSel(new Set(keys))
    const first = stRef.current?.cards.find((c) => `c:${c.id}` === keys[0])
    if (first) reveal(cardBox(first))
    return keys.length
  }
  /** A file dropped or pasted, as putAt takes it. */
  const incoming = (f: File): Incoming => ({
    name: f.name,
    mime: f.type,
    keep: () => (privateNow() ? Promise.resolve(null) : window.api.canvas.store(f)),
    read: () => f.text()
  })
  /** A download, from the download shelf's "Show in canvas" (main has checked the path is a finished download). */
  const putDownload = async (args: unknown): Promise<string> => {
    const a = (args ?? {}) as { file?: unknown; name?: unknown }
    if (typeof a.file !== 'string' || phaseRef.current === 'loading')
      return 'Error: the board is not ready.'
    const file = a.file
    const name = typeof a.name === 'string' && a.name ? a.name : (file.split(/[\\/]/).pop() ?? file)
    const n = await putAt(
      pointOrMiddle(),
      [
        {
          name,
          mime: '',
          other: true,
          keep: async () => ({ file, name }),
          read: async () => {
            const r = await window.api.canvas.bytes({ file })
            return r ? new TextDecoder().decode(r.data) : ''
          }
        }
      ],
      ''
    )
    return n ? 'Added.' : 'Error: that file could not go on the board.'
  }
  const putRef = useRef(putAt)
  const incomingRef = useRef(incoming)
  const putDownloadRef = useRef(putDownload)
  useLayoutEffect(() => {
    putRef.current = putAt
    incomingRef.current = incoming
    putDownloadRef.current = putDownload
  })
  useEffect(() => {
    const paste = (e: ClipboardEvent): void => {
      if (isEditable(e.target) || phaseRef.current !== 'open' || expandedRef.current) return
      const files = [...(e.clipboardData?.files ?? [])]
      const text = e.clipboardData?.getData('text/plain') ?? ''
      // cards held with Ctrl+C / Ctrl+X, or several addresses: see useBoardClip
      const html = e.clipboardData?.getData('text/html') ?? ''
      if (files.length === 0 && boardClip.onPaste(text, html, pointOrMiddle()))
        return e.preventDefault()
      if (files.length === 0 && !text.trim()) return
      e.preventDefault()
      void putRef.current(pointOrMiddle(), files.map(incomingRef.current), text)
    }
    window.addEventListener('paste', paste)
    return () => window.removeEventListener('paste', paste)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])
  return { privateNow, putDownloadRef, askNew, putAt, incoming }
}
