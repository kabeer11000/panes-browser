import { useEffect, useLayoutEffect, useRef, useState, type RefObject } from 'react'
import { boundsOf, cardBox, type Box, type CanvasState } from '@shared/ai/canvas'
import { itemFor } from '@shared/ai/canvasItems'
import { marksOf } from '@shared/ai/canvasMarks'
import {
  isPlaced,
  layoutBoxes,
  linkTabs,
  pasteOffset,
  pasteOnBoard,
  placeCards,
  removeFromBoard,
  resolvePaste,
  restoreOnBoard,
  selectionEntries,
  type Clip,
  type ClipEntry,
  type PendingConnector
} from '@shared/tabClip'
import type { TabInfo } from '@shared/types'
import {
  boardInHtml,
  copyEntries,
  dispatchClip,
  getClip,
  readClipboard,
  useClip
} from '@renderer/tabClip'

type Pt = { x: number; y: number }

export interface BoardClipDeps {
  spaceId: number
  root: RefObject<HTMLDivElement | null>
  st: CanvasState | null
  stRef: RefObject<CanvasState | null>
  edit: (fn: (s: CanvasState) => CanvasState, o?: { flip?: boolean }) => boolean
  /** An undo step for the board as it is now; `revert` also runs on undo (closes or moves back tabs). */
  record: (label: string, state: CanvasState, merge?: boolean, revert?: () => void) => void
  selRef: RefObject<Set<string>>
  setSel: (s: Set<string>) => void
  byId: Map<number, TabInfo>
  toastNow: (text: string) => void
}

export interface BoardClip {
  /** Ctrl+C / Ctrl+X: hold everything selected (cards, notes, drawings, sections, arrows). False when nothing is. */
  copy: (cut: boolean) => boolean
  /** Ctrl+D: copies of everything selected beside it. False when nothing is selected. */
  duplicate: () => boolean
  /** Ctrl+V or a menu's Paste: what is on the clipboard (a board copy, or addresses) centred on `at` (board units). */
  pasteAt: (at: Pt) => Promise<boolean>
  /** The board's paste event: true when it was ours (a board copy, or a list of several addresses). */
  onPaste: (text: string, html: string, at: Pt) => boolean
  /** Something is held to paste (addresses copied elsewhere also paste, but cannot be known without reading). */
  canPaste: boolean
}

const plural = (n: number, one: string): string => (n === 1 ? `1 ${one}` : `${n} ${one}s`)
/** What the toast counts: things, not the arrows between them. */
const counted = (entries: ClipEntry[]): number => entries.filter(isPlaced).length || entries.length

/** Tab copies on their way, and the arrows waiting for them. */
interface Pending {
  targets: Array<{ id: number } & Pt>
  at: Pt
  /** original tab id -> its copy */
  ids: Map<number, number>
  links: PendingConnector[]
  t: number
}

/** Cut, copy, duplicate and paste on the board. The pure parts are in shared/tabClip.ts. */
export function useBoardClip(d: BoardClipDeps): BoardClip {
  const ref = useRef(d)
  useLayoutEffect(() => {
    ref.current = d
  })
  const held = useClip()

  // notes and items cut here are dimmed only on this space's board (their ids are per board)
  useEffect(() => {
    // not data-board: boot.js sets that on <html> (opened on the board), which matched every board for space 1
    d.root.current?.setAttribute('data-board-space', String(d.spaceId))
  }, [d.root, d.spaceId])

  // tab copies arrive as cards a moment after they are made: each is put at its place when its card shows up, and
  // the arrows to it are drawn once both of their ends are here
  const pending = useRef<Pending | null>(null)
  useEffect(() => {
    const p = pending.current
    if (!p || !d.st) return
    if (Date.now() - p.t > 8000) {
      pending.current = null
      return
    }
    const st = d.st
    const here = p.targets.filter((t) => st.cards.some((c) => c.id === t.id))
    const has = (id: number): boolean => st.cards.some((c) => c.id === id)
    const ready = p.links.filter((l) =>
      [l.connector.from, l.connector.to].every(
        (e) => e.kind !== 'card' || e.id < 0 || has(p.ids.get(e.id) ?? -1)
      )
    )
    if (here.length === 0 && ready.length === 0) return
    pending.current = {
      ...p,
      targets: p.targets.filter((t) => !here.includes(t)),
      links: p.links.filter((l) => !ready.includes(l))
    }
    if (pending.current.targets.length === 0 && pending.current.links.length === 0)
      pending.current = null
    d.edit((s) => linkTabs(here.length ? placeCards(s, here, p.at) : s, ready, p.ids), {
      flip: true
    })
  })

  // made once (its functions read the latest board through `ref` when they run)
  const [api] = useState<BoardClip>(() => {
    const selected = (): ClipEntry[] => {
      const { stRef, selRef, byId } = ref.current
      const s = stRef.current
      if (!s) return []
      return selectionEntries(s, selRef.current, (id) => {
        const t = byId.get(id)
        return t ? { url: t.url, title: t.title } : undefined
      })
    }
    /** Where each thing is now on this board, else where it was when held; tabs from the sidebar have no place. */
    const boxOf = (s: CanvasState, e: ClipEntry, here: boolean): Box | undefined => {
      if (e.kind === 'note') return (here && s.notes.find((n) => n.id === e.note.id)) || e.note
      if (e.kind === 'mark') return (here && marksOf(s).find((m) => m.id === e.mark.id)) || e.mark
      if (e.kind === 'frame') return (here && s.frames.find((f) => f.id === e.frame.id)) || e.frame
      if (e.kind === 'connector') return undefined
      const card = (e.kind === 'tab' || here) && s.cards.find((c) => c.id === e.id)
      return card ? cardBox(card) : e.box
    }
    const boxesFor = (s: CanvasState, clip: Clip, here: boolean): Box[] =>
      layoutBoxes(clip.entries.filter(isPlaced).map((e) => boxOf(s, e, here)))
    const paste = async (
      clip: Clip,
      boxes: Box[],
      off: { dx: number; dy: number },
      at: Pt
    ): Promise<boolean> => {
      const { stRef, spaceId, edit, record, setSel } = ref.current
      const s = stRef.current
      if (!s) return false
      const here = clip.space === spaceId
      const cut = clip.mode === 'cut'
      const r = pasteOnBoard(s, clip.entries, boxes, off, at, cut && here)
      const reverts: Array<() => void> = []
      const n = counted(clip.entries)
      record(cut ? `Moved ${plural(n, 'item')}` : `Pasted ${plural(n, 'item')}`, s, false, () =>
        reverts.reverse().forEach((f) => f())
      )
      edit(() => r.state, { flip: true })
      if (cut) dispatchClip({ type: 'pasted' })
      // cut on another space's board: what is not a tab leaves that board (put back on undo)
      if (cut && !here && clip.entries.some((e) => e.kind !== 'tab')) {
        const src = await window.api.canvas.load(clip.space)
        const before = src?.state
        if (before) {
          window.api.canvas.save(clip.space, removeFromBoard(before, clip.entries))
          reverts.push(() => {
            void window.api.canvas.load(clip.space).then((now) => {
              if (now?.state)
                window.api.canvas.save(clip.space, restoreOnBoard(now.state, before, clip.entries))
            })
          })
        }
      }
      let ids: Array<number | null> = []
      if (r.tabs.length && (!cut || !here)) {
        const tabIds = r.tabs.map((t) => t.entry.id)
        if (cut) {
          // a tab of another space comes here; undo sends it back
          for (const id of tabIds) window.api.moveTabToSpace(id, spaceId)
          reverts.push(() => tabIds.forEach((id) => window.api.moveTabToSpace(id, clip.space)))
          ids = tabIds
        } else {
          ids = await window.api.duplicateTabs(tabIds, spaceId)
          const made = ids.filter((i): i is number => i !== null)
          reverts.push(() => made.forEach((id) => window.api.closeTab(id)))
        }
        const targets = r.tabs.flatMap((t, i) => {
          const id = ids[i]
          return id === null || id === undefined ? [] : [{ id, x: t.x, y: t.y }]
        })
        const map = new Map<number, number>()
        r.tabs.forEach((t, i) => {
          const id = ids[i]
          if (id !== null && id !== undefined) map.set(t.entry.id, id)
        })
        pending.current = { targets, at, ids: map, links: r.pending, t: Date.now() }
        // some may already be cards (the tab list came back first)
        ref.current.edit((s0) => linkTabs(placeCards(s0, targets, at), r.pending, map), {
          flip: true
        })
      }
      const tabKeys = ids.flatMap((id) => (id === null ? [] : [`c:${id}`]))
      setSel(new Set([...r.keys, ...tabKeys]))
      return true
    }
    const pasteWhat = (
      system: string | null,
      board: Clip | null,
      at: Pt,
      onlyMany: boolean
    ): boolean | Promise<boolean> => {
      const s = ref.current.stRef.current
      if (!s) return false
      const what = resolvePaste(getClip(), system, board)
      if (what.kind === 'clip') {
        const boxes = boxesFor(s, what.clip, what.clip.space === ref.current.spaceId)
        void paste(what.clip, boxes, pasteOffset(boxes, at), at)
        return true
      }
      // one address is the board's own paste (a link card); several are laid out in a row as link cards
      if (what.kind !== 'urls' || (onlyMany && what.urls.length < 2)) return false
      const boxes = layoutBoxes(what.urls.map(() => undefined))
      const entries: ClipEntry[] = what.urls.map((u, i) => ({
        kind: 'item',
        id: 0,
        item: itemFor(u, '', { source: 'web' }),
        box: boxes[i]
      }))
      void paste(
        { id: '', mode: 'copy', space: ref.current.spaceId, entries, text: '' },
        boxes,
        pasteOffset(boxes, at),
        at
      )
      return true
    }
    return {
      copy: (cut) => {
        const entries = selected()
        if (entries.length === 0) return false
        copyEntries(cut ? 'cut' : 'copy', ref.current.spaceId, entries)
        ref.current.toastNow(`${cut ? 'Cut' : 'Copied'} ${plural(counted(entries), 'item')}`)
        return true
      },
      duplicate: () => {
        const entries = selected()
        const s = ref.current.stRef.current
        if (entries.length === 0 || !s) return false
        const clip: Clip = { id: '', mode: 'copy', space: ref.current.spaceId, entries, text: '' }
        const boxes = boxesFor(s, clip, true)
        const b = boundsOf(boxes)!
        const at = { x: b.x + b.w / 2 + 32, y: b.y + b.h / 2 + 32 }
        void paste(clip, boxes, { dx: 32, dy: 32 }, at)
        return true
      },
      pasteAt: async (at) => {
        const { text, board } = await readClipboard()
        return !!(await pasteWhat(text, board, at, false))
      },
      onPaste: (text, html, at) => pasteWhat(text, boardInHtml(html), at, true) === true,
      canPaste: false
    }
  })
  return { ...api, canPaste: held !== null }
}
