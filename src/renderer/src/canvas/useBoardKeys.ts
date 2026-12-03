import { useEffect, type RefObject, type Dispatch, type SetStateAction } from 'react'
import { cardBox, nearestCard, type Box, type CanvasState, type Viewport } from '@shared/ai/canvas'
import { dispatchClip, getClip } from '@renderer/tabClip'
import { marksOf, moveMarks, SHAPE_KINDS, withGroups, type ShapeKind } from '@shared/ai/canvasMarks'
import { type Tool } from './Toolbar'
import type { BoardClip } from './useBoardClip'
import { type Phase, type Pos, isControl, isEditable } from './boardShared'

/** The keyboard. */
export function useBoardKeys({
  spaceHeld,
  root,
  phaseRef,
  expandedRef,
  stRef,
  selRef,
  activeId,
  setSel,
  toolRef,
  setToolBoth,
  edit,
  reveal,
  closeCards,
  setQuick,
  setCmdOpen,
  typeInto,
  expandRef,
  startRename,
  deleteSelected,
  stepZoom,
  fitAll,
  fitSelection,
  groupSel,
  setShapeKind,
  runTidy,
  spaceId,
  boardClip,
  undo,
  toastNow,
  duplicateSel
}: {
  spaceHeld: RefObject<boolean>
  root: RefObject<HTMLDivElement | null>
  phaseRef: RefObject<Phase>
  expandedRef: RefObject<boolean>
  stRef: RefObject<CanvasState | null>
  selRef: RefObject<Set<string>>
  activeId: number | null
  setSel: (s: Set<string>) => void
  toolRef: RefObject<Tool>
  setToolBoth: (t: Tool) => void
  edit: (
    fn: (s: CanvasState) => CanvasState,
    o?: { flip?: boolean; stagger?: boolean; off?: Pos; undo?: string; merge?: boolean }
  ) => boolean
  reveal: (b: Box) => Viewport
  closeCards: (all: number[]) => void
  setQuick: Dispatch<SetStateAction<string | null>>
  setCmdOpen: Dispatch<SetStateAction<boolean>>
  typeInto: (key: string | null) => boolean
  expandRef: RefObject<(id: number, live?: boolean) => void>
  startRename: (id: string) => void
  deleteSelected: () => void
  stepZoom: (f: number) => void
  fitAll: () => void
  fitSelection: () => void
  groupSel: (on: boolean) => void
  setShapeKind: Dispatch<SetStateAction<ShapeKind>>
  runTidy: (rearrange?: boolean) => Promise<void>
  spaceId: number
  boardClip: BoardClip
  undo: (steps?: number) => string | null
  toastNow: (text: string, undo?: () => void, label?: string) => void
  duplicateSel: () => void
}): void {
  useEffect(() => {
    const down = (e: KeyboardEvent): void => {
      // a focused button or link is pressed by them: the board's own Enter (open the card) and Space (the hand) made
      // every button of its bars unusable from the keyboard
      if ((e.key === 'Enter' || e.key === ' ') && isControl(e.target)) return
      if (e.key === ' ' && !isEditable(e.target)) {
        spaceHeld.current = true
        root.current?.classList.add('hand')
        e.preventDefault()
        return
      }
      if (isEditable(e.target) || phaseRef.current !== 'open' || expandedRef.current) return
      const s = stRef.current
      if (!s) return
      const mod = e.ctrlKey || e.metaKey
      const sel1 = [...selRef.current]
      const selMarks = sel1.filter((k) => k[0] === 'm').map((k) => k.slice(2))
      const lastCard = (): number | null => {
        const c = sel1.filter((k) => k[0] === 'c').pop()
        return c ? Number(c.slice(2)) : activeId
      }
      const arrows: Record<string, 'left' | 'right' | 'up' | 'down'> = {
        ArrowLeft: 'left',
        ArrowRight: 'right',
        ArrowUp: 'up',
        ArrowDown: 'down'
      }
      if (e.key === 'Escape') {
        // Esc forgets a pending cut, then clears the selection or the tool; leaving the board is Ctrl+Shift+K (or Back
        // to tabs in the command menu)
        if (getClip()?.mode === 'cut') dispatchClip({ type: 'escape' })
        else if (selRef.current.size > 0) setSel(new Set())
        else if (toolRef.current !== 'select') setToolBoth('select')
      } else if (arrows[e.key] && !mod && selMarks.length > 0) {
        // drawings selected: the arrows nudge them (Shift: 10), one undo step for a run of presses
        const d = e.shiftKey ? 10 : 1
        const dir = arrows[e.key]
        const dx = dir === 'left' ? -d : dir === 'right' ? d : 0
        const dy = dir === 'up' ? -d : dir === 'down' ? d : 0
        edit((s0) => moveMarks(s0, withGroups(s0, selMarks), dx, dy), {
          undo: 'Nudged',
          merge: true
        })
      } else if (arrows[e.key] && !mod && !e.shiftKey) {
        const boxes = s.cards.map((c) => ({ id: c.id, ...cardBox(c) }))
        const from = lastCard()
        const to = from === null ? (boxes[0]?.id ?? null) : nearestCard(boxes, from, arrows[e.key])
        const card = s.cards.find((c) => c.id === to)
        if (card) {
          setSel(new Set([`c:${card.id}`]))
          reveal(cardBox(card))
        }
      } else if (mod && !e.shiftKey && e.key.toLowerCase() === 'w') {
        // Ctrl+W on the board closes the selected card's tab (with undo); nothing selected, nothing closes
        e.preventDefault()
        const cards = sel1.filter((k) => k[0] === 'c').map((k) => Number(k.slice(2)))
        if (cards.length) closeCards(cards)
      } else if (mod && !e.shiftKey && e.key.toLowerCase() === 'f') {
        e.preventDefault()
        setQuick((q) => q ?? '')
      } else if ((e.key === '/' && !mod) || (mod && !e.shiftKey && e.key.toLowerCase() === 'k')) {
        setCmdOpen(true)
      } else if (!mod && !e.altKey && e.key.length === 1 && typeInto(e.key)) {
        // one shape, label or note selected: typing writes in it, the key is the first character
      } else if (e.key === 'Enter') {
        const cards = sel1.filter((k) => k[0] === 'c')
        if (typeInto(null)) return e.preventDefault()
        if (cards.length === 1) expandRef.current(Number(cards[0].slice(2)))
        else if (sel1.length === 1 && sel1[0][0] === 'f') startRename(sel1[0].slice(2))
      } else if (e.key === 'F2') {
        const f = sel1.find((k) => k[0] === 'f')?.slice(2)
        const c = sel1.find((k) => k[0] === 'c')
        const inFrame = c ? s.cards.find((x) => String(x.id) === c.slice(2))?.frame : null
        const id = f ?? inFrame
        if (id) startRename(id)
      } else if (e.key === 'Delete' || e.key === 'Backspace') {
        if (sel1.length) deleteSelected()
      } else if (e.key === '+' || e.key === '=') stepZoom(1.25)
      else if (e.key === '-' || e.key === '_') stepZoom(0.8)
      else if (e.shiftKey && e.code === 'Digit1') fitAll()
      else if (e.shiftKey && e.code === 'Digit2') fitSelection()
      else if (mod && e.key.toLowerCase() === 'a') {
        setSel(
          new Set([
            ...s.cards.map((c) => `c:${c.id}`),
            ...s.notes.map((n) => `n:${n.id}`),
            ...marksOf(s).map((m) => `m:${m.id}`)
          ])
        )
      } else if (mod && e.key.toLowerCase() === 'g') {
        if (selMarks.length) groupSel(!e.shiftKey)
      } else if (!mod && !e.altKey && !e.shiftKey) {
        const k = e.key.toLowerCase()
        if (k === 'v') setToolBoth('select')
        else if (k === 'h') setToolBoth('hand')
        else if (k === 'f') setToolBoth('frame')
        else if (k === 'n' || k === 's') setToolBoth('note')
        else if (k === 'c') setToolBoth('connector')
        else if (k === 'l') setToolBoth('line')
        else if (k === 'p') setToolBoth('pen')
        else if (k === 'm') setToolBoth('marker')
        else if (k === 't') setToolBoth('text')
        else if (k === 'r') {
          setShapeKind('rounded')
          setToolBoth('shape')
        } else if (k === 'o') {
          setShapeKind('ellipse')
          setToolBoth('shape')
        } else if (k === 'x') {
          setShapeKind((cur) => SHAPE_KINDS[(SHAPE_KINDS.indexOf(cur) + 1) % SHAPE_KINDS.length])
          setToolBoth('shape')
        } else return
      } else if (!mod && !e.altKey && e.shiftKey && e.key.toLowerCase() === 't') {
        void runTidy(true)
      } else if (!mod && !e.altKey && e.shiftKey && e.key.toLowerCase() === 'm') {
        // everything playing on the board goes quiet (or, when nothing plays, what was muted comes back)
        window.api.muteSpace(spaceId)
      } else if (
        mod &&
        !e.shiftKey &&
        !e.altKey &&
        (e.key.toLowerCase() === 'c' || e.key.toLowerCase() === 'x')
      ) {
        // selected text keeps its own copy; Ctrl+V arrives as the paste event below
        if (window.getSelection()?.toString() || !boardClip.copy(e.key.toLowerCase() === 'x'))
          return
      } else if (mod && e.key.toLowerCase() === 'z') {
        const said = undo()
        toastNow(said ? `Undid: ${said}` : 'Nothing to undo')
      } else if (mod && e.key.toLowerCase() === 'd') {
        // the browser's Ctrl+D (bookmark) never applies on the board (main leaves it to the board)
        if (!boardClip.duplicate() && selMarks.length) duplicateSel()
      } else return
      e.preventDefault()
    }
    const up = (e: KeyboardEvent): void => {
      if (e.key === ' ') {
        spaceHeld.current = false
        root.current?.classList.remove('hand')
      }
    }
    window.addEventListener('keydown', down)
    window.addEventListener('keyup', up)
    return () => {
      window.removeEventListener('keydown', down)
      window.removeEventListener('keyup', up)
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [activeId, deleteSelected, runTidy, startRename, groupSel, duplicateSel])
}
