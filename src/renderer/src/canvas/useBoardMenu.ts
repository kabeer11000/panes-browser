import { farBridge } from './farBridge'
import {
  startTransition,
  useCallback,
  useLayoutEffect,
  useRef,
  type RefObject,
  type Dispatch,
  type SetStateAction
} from 'react'
import { flushSync } from 'react-dom'
import {
  addFrame,
  addNote,
  addWidget,
  deleteFrame,
  deleteNote,
  fitView,
  frameAt,
  isVirtual,
  moveToFrame,
  NOTE_COLORS,
  NOTE_H,
  NOTE_W,
  patchNote,
  unsizeFrame,
  regridFrame,
  groupInto,
  type CanvasState,
  type Viewport
} from '@shared/ai/canvas'
import {
  arrangeLabel,
  boardMenu,
  cardMenu,
  isShareAct,
  othersMenu,
  type ShareAct,
  type ShareFacts,
  markMenu,
  noteMenu,
  sectionMenu,
  selectionMenu
} from '@shared/ai/canvasMenu'
import { type Placement } from '@shared/ai/canvasItems'
import type { Space, TabInfo } from '@shared/types'
import { WIDGET_LABEL, type WidgetKind } from '@shared/widgets'
import type { CardModel } from './model'
import { isMirror } from '@shared/share/doc'
import { type MenuEntry } from './ContextMenu'
import { type Command } from './CommandMenu'
import { PRESET_IDS, PRESETS, type PresetId } from '@shared/ai/canvasPresets'
import {
  addShape,
  contentBoxes,
  isShape,
  marksOf,
  patchMark,
  reorderMarks,
  withGroups,
  type BlockKind,
  type MarkPatch,
  type ShapeKind
} from '@shared/ai/canvasMarks'
import type { BoardClip } from './useBoardClip'
import { type Pos, BAR_ROOM } from './boardShared'

/** The right-click menu: what can be done with what is under the pointer. */
export function useBoardMenu({
  stRef,
  edit,
  setSel,
  root,
  world,
  setCtx,
  askInDock,
  setEditing,
  selRef,
  byId,
  canTab,
  aiAvailable,
  placeAs,
  joinOnBoard,
  fitSelection,
  closeCards,
  modelForRef,
  expandRef,
  leaveRef,
  splitRef,
  shareFactsOf,
  runShareAct,
  onCardView,
  boardClip,
  duplicateSel,
  groupSel,
  deleteSelected,
  startRename,
  size,
  vp,
  onFrameColor,
  onFrameDelete,
  undoStack,
  askNew,
  addBlockAt,
  runTidy,
  fitAll,
  undo,
  toastNow,
  exportBoard,
  spaces,
  spaceId,
  setQuick,
  openHistory,
  applyPreset
}: {
  stRef: RefObject<CanvasState | null>
  edit: (
    fn: (s: CanvasState) => CanvasState,
    o?: { flip?: boolean; stagger?: boolean; off?: Pos; undo?: string; merge?: boolean }
  ) => boolean
  setSel: (s: Set<string>) => void
  root: RefObject<HTMLDivElement | null>
  world: (cx: number, cy: number) => { x: number; y: number; sx: number; sy: number }
  setCtx: Dispatch<
    SetStateAction<{
      x: number
      y: number
      title?: string
      items: MenuEntry[]
      onPick: (id: string) => void
    } | null>
  >
  askInDock: () => void
  setEditing: Dispatch<SetStateAction<string | null>>
  selRef: RefObject<Set<string>>
  byId: Map<number, TabInfo>
  canTab: (id: number) => boolean
  aiAvailable: boolean
  placeAs: (id: number, to: Placement) => Promise<void>
  joinOnBoard: (id: number, onto: { id: number; edge: 'left' }) => Promise<void>
  fitSelection: () => void
  closeCards: (all: number[]) => void
  modelForRef: RefObject<(card: { id: number }) => CardModel | null>
  expandRef: RefObject<(id: number, live?: boolean) => void>
  leaveRef: RefObject<(pick: number | null) => void>
  splitRef: RefObject<number[]>
  shareFactsOf: (id: number) => ShareFacts
  runShareAct: (id: number, act: ShareAct) => void
  onCardView: (id: number) => void
  boardClip: BoardClip
  duplicateSel: () => void
  groupSel: (on: boolean) => void
  deleteSelected: () => void
  startRename: (id: string) => void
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
  onFrameColor: (id: string, c: number | null) => void
  onFrameDelete: (id: string) => void
  undoStack: RefObject<{ label: string; state: CanvasState; t: number; revert?: () => void }[]>
  askNew: (sx?: number, sy?: number) => void
  addBlockAt: (kind: BlockKind | 'heading' | 'body', where?: { x: number; y: number }) => void
  runTidy: (rearrange?: boolean) => Promise<void>
  fitAll: () => void
  undo: (steps?: number) => string | null
  toastNow: (text: string, undo?: () => void, label?: string) => void
  exportBoard: (kind: 'png' | 'pdf' | 'md') => Promise<void>
  spaces: Space[]
  spaceId: number
  setQuick: Dispatch<SetStateAction<string | null>>
  openHistory: () => void
  applyPreset: (id: PresetId, topic: string) => void
}): {
  openContext: (t: HTMLElement, cx: number, cy: number) => void
  onPlace: (id: number, x: number, y: number) => void
  commands: () => Command[]
  placeWidget: (kind: WidgetKind, at: { x: number; y: number }) => void
} {
  const openContextRef = useRef<(t: HTMLElement, cx: number, cy: number) => void>(() => undefined)
  /** A stopwatch, timer or reminder centred on `at` (board units), selected. */
  const placeWidget = (kind: WidgetKind, at: { x: number; y: number }): void => {
    const made = addWidget(stRef.current!, at, kind)
    edit(() => made.state, { undo: `Added a ${WIDGET_LABEL[kind].toLowerCase()}` })
    setSel(new Set([`n:${made.id}`]))
  }
  const openContext = (t: HTMLElement, cx: number, cy: number): void => {
    // what was right-clicked is selected after the menu is up: selecting renders the whole board (a 500-card board
    // held the menu back ~20 ms on a slow laptop), the menu itself only its own component (Canvas BoardContextMenu)
    const pick = (f: () => void): void => startTransition(f)
    const s0 = stRef.current
    const r = root.current?.getBoundingClientRect()
    if (!s0 || !r) return
    const w = world(cx, cy)
    const at = { x: cx - r.left, y: cy - r.top }
    const show = (items: MenuEntry[], onPick: (id: string) => void, title?: string): void => {
      setCtx({ ...at, title, items, onPick })
    }
    const ask = (): void => askInDock()
    const sections = s0.frames
      .filter((f) => f.kind !== 'private')
      .map((f) => ({ id: f.id, name: f.name }))
    const moveCards = (ids: number[], to: string): void => {
      if (to === 'new') {
        const g = groupInto(stRef.current ?? s0, 'Section', ids)
        if (!g) return
        flushSync(() => edit(() => g.state, { flip: true, undo: 'Made a section' }))
        setSel(new Set([`f:${g.frameId}`]))
        setEditing(g.frameId)
        return
      }
      edit((cur) => ids.reduce((s, cid) => moveToFrame(s, cid, to, true), cur), {
        flip: true,
        undo: ids.length === 1 ? 'Moved a card' : `Moved ${ids.length} cards`
      })
    }

    const cardEl = t.closest<HTMLElement>('[data-cid]')
    // zoomed out, cards are drawn by the board's GPU layer, not elements: the one under the pointer is found there,
    // so its menu (or the selection's) opens, not the section's
    const cardId = cardEl
      ? Number(cardEl.dataset.cid)
      : t.closest('[data-nid],[data-fhead]')
        ? null
        : (farBridge.cardAt?.(cx, cy) ?? null)
    if (cardId !== null) {
      const id = cardId
      const selCards = [...selRef.current]
        .filter((k) => k[0] === 'c')
        .map((k) => Number(k.slice(2)))
      // a card of a bigger selection: what is done to them all
      if (selCards.length > 1 && selCards.includes(id)) {
        const n = selCards.length
        const isPriv = (cid: number): boolean => {
          const it = isVirtual(cid) ? s0.items[String(cid)] : undefined
          const tb = isVirtual(cid)
            ? it?.tab !== undefined
              ? byId.get(it.tab)
              : undefined
            : byId.get(cid)
          return !!(tb && (tb.private || tb.tor))
        }
        const privCount = selCards.filter(isPriv).length
        const framesOf = [
          ...new Set(
            selCards
              .map((cid) => s0.cards.find((c) => c.id === cid)?.frame)
              .filter((fid): fid is string => !!fid)
          )
        ]
        return show(
          selectionMenu({
            n,
            private: privCount,
            canSplit: n === 2 && privCount === 0 && selCards.every(canTab),
            inSection: framesOf.length > 0,
            allTabs: selCards.every((cid) => !isVirtual(cid)),
            sections,
            ai: aiAvailable
          }),
          (act) => {
            if (act === 'ask') ask()
            else if (act === 'note') {
              for (const cid of selCards) if (!isPriv(cid)) void placeAs(cid, 'note')
            } else if (act === 'split')
              void joinOnBoard(selCards[0], { id: selCards[1], edge: 'left' })
            else if (act === 'group') moveCards(selCards, 'new')
            else if (act.startsWith('move:')) moveCards(selCards, act.slice(5))
            else if (act === 'tidy') {
              edit(
                (cur) =>
                  framesOf.reduce(
                    (s, fid) => regridFrame(s, fid, !!s.frames.find((x) => x.id === fid)?.sized),
                    cur
                  ),
                { flip: true, undo: 'Arranged sections' }
              )
            } else if (act === 'fit') fitSelection()
            else if (act === 'close') closeCards(selCards)
          },
          `${n} cards`
        )
      }
      const m = modelForRef.current({ id })
      if (!m || m.kind === 'pending') return
      pick(() => setSel(new Set([`c:${id}`])))
      // someone else's tab: theirs, so only what this person can do with it (shared/ai/canvasMenu.ts othersMenu)
      if (isMirror(id)) {
        const url = s0.items[String(id)]?.url ?? ''
        return show(
          othersMenu({
            owner: m.ownerName ?? 'Someone',
            live: !!m.liveBy,
            link: /^https?:/i.test(url)
          }),
          (act) => {
            if (act === 'open') expandRef.current(id, false)
            else if (act === 'pop') leaveRef.current(id)
            else if (act === 'copy') void navigator.clipboard.writeText(url)
            else if (act === 'hide') {
              setSel(new Set())
              edit(
                (s) => ({
                  ...s,
                  hiddenMirrors: [...(s.hiddenMirrors ?? []).filter((x) => x !== id), id],
                  cards: s.cards.filter((c) => c.id !== id)
                }),
                { undo: 'Hide a tab' }
              )
            }
          },
          m.title || m.site
        )
      }
      const card = s0.cards.find((c) => c.id === id)
      const item = isVirtual(id) ? s0.items[String(id)] : undefined
      const tab = isVirtual(id)
        ? item?.tab !== undefined
          ? byId.get(item.tab)
          : undefined
        : byId.get(id)
      const url = item?.url ?? tab?.url ?? ''
      const priv = !!(tab && (tab.private || tab.tor))
      const web = /^https?:/i.test(url)
      const canLive =
        (m.kind === 'page' || m.kind === 'video' || m.kind === 'pdf') && (!!tab || web)
      const media = m.isTab && (m.audible || m.muted || m.kind === 'video')
      return show(
        cardMenu({
          isTab: m.isTab,
          private: priv,
          canLive,
          canPop: m.isTab || !!tab || web,
          media,
          audible: m.audible,
          playing: m.playing,
          muted: m.muted,
          toggle: m.toggle,
          reader: m.reader,
          answer: m.kind === 'answer',
          note: m.kind === 'answer' && m.placement === 'note',
          // a web page is never shown as its text (no reader): only an answer with a source can be a document
          canDocument: !!item && item.kind === 'answer' && !!item.url,
          link: web,
          section: card?.frame ?? null,
          sections,
          split: splitRef.current.includes(id),
          pinned: !!tab?.pinned,
          ai: aiAvailable,
          ...shareFactsOf(id)
        }),
        (act) => {
          if (act === 'open') expandRef.current(id, false)
          else if (act === 'live') expandRef.current(id, true)
          else if (act === 'pop') leaveRef.current(id)
          else if (act === 'open-private' || act === 'open-tor')
            // its address in a tab of that kind, beside this card, straight into the preview
            void window.api.canvas
              .openKind(url, act === 'open-tor' ? 'tor' : 'private', tab?.id)
              .then((nid) => {
                if (nid !== null)
                  window.dispatchEvent(
                    new CustomEvent('panes:canvas-show', { detail: { id: nid } })
                  )
              })
          else if (act === 'unsplit') window.api.unsplit()
          else if (isShareAct(act)) runShareAct(id, act)
          else if (act === 'play')
            void window.api.mediaPlay?.(m.id, m.playing ? 'pause' : 'play').catch(() => undefined)
          else if (act === 'mute') window.api.toggleMute(m.id)
          else if (act === 'view') onCardView(id)
          else if (act === 'ask') ask()
          else if (act === 'note') void placeAs(id, 'note')
          else if (act === 'document') void placeAs(id, 'document')
          else if (act === 'copy') void navigator.clipboard.writeText(url)
          else if (act === 'duplicate') boardClip.duplicate()
          else if (act === 'pin' && tab) window.api.setPinned(tab.id, !tab.pinned)
          else if (act.startsWith('move:')) moveCards([id], act.slice(5))
          else if (act === 'close') closeCards([id])
        },
        priv ? 'Private tab' : m.title || m.site
      )
    }

    const noteEl = t.closest<HTMLElement>('[data-nid]')
    if (noteEl) {
      const nid = noteEl.dataset.nid!
      const note = s0.notes.find((n) => n.id === nid)
      pick(() => setSel(new Set([`n:${nid}`])))
      return show(
        noteMenu({ color: note?.color ?? 0 }),
        (act) => {
          if (act === 'edit') setEditing(nid)
          else if (act.startsWith('color:')) {
            const c = Number(act.slice(6)) % NOTE_COLORS
            edit((s1) => patchNote(s1, nid, { color: c }), { undo: 'Recoloured a note' })
          } else if (act === 'delete') {
            edit((s1) => deleteNote(s1, nid), { undo: 'Deleted 1 item' })
            setSel(new Set())
          }
        },
        'Note'
      )
    }

    const markEl = t.closest<HTMLElement>('[data-mid]')
    if (markEl) {
      const mid = markEl.dataset.mid!
      const curSel = [...selRef.current].filter((k) => k[0] === 'm').map((k) => k.slice(2))
      const ids = withGroups(s0, curSel.includes(mid) ? curSel : [mid])
      pick(() => setSel(new Set(ids.map((i) => `m:${i}`))))
      const all = marksOf(s0).filter((m) => ids.includes(m.id))
      if (all.length === 0) return
      const one = all.length === 1 ? all[0] : null
      const locked = all.some((m) => m.locked)
      const shapes = all.some((m) => isShape(m.kind))
      const colors = new Set(all.map((m) => (isShape(m.kind) && m.fill === -1 ? -1 : m.color)))
      return show(
        markMenu({
          n: all.length,
          editable: !!one && !locked && (one.kind === 'text' || isShape(one.kind)),
          shapes,
          locked,
          grouped: all.some((m) => !!m.group),
          color: colors.size === 1 ? [...colors][0] : null
        }),
        (act) => {
          if (act === 'edit' && one) setEditing(one.id)
          else if (act === 'color:none')
            edit((s1) => ids.reduce((n, i) => patchMark(n, i, { fill: -1 }), s1), {
              undo: 'Restyled'
            })
          else if (act.startsWith('color:')) {
            const c = Number(act.slice(6))
            edit(
              (s1) =>
                ids.reduce((n, i) => {
                  const cur = marksOf(n).find((x) => x.id === i)
                  const p: MarkPatch =
                    cur && isShape(cur.kind) && cur.fill === -1
                      ? { color: c, fill: c }
                      : { color: c }
                  return patchMark(n, i, p)
                }, s1),
              { undo: 'Restyled' }
            )
          } else if (act === 'front' || act === 'back')
            edit((s1) => reorderMarks(s1, ids, act), {
              undo: act === 'front' ? 'Brought to front' : 'Sent to back'
            })
          else if (act === 'duplicate') duplicateSel()
          else if (act === 'group') groupSel(true)
          else if (act === 'ungroup') groupSel(false)
          else if (act === 'lock')
            edit((s1) => ids.reduce((n, i) => patchMark(n, i, { locked: !locked }), s1), {
              undo: locked ? 'Unlocked' : 'Locked'
            })
          else if (act === 'delete') deleteSelected()
        },
        all.length > 1 ? `${all.length} drawings` : 'Drawing'
      )
    }

    const headEl = t.closest<HTMLElement>('[data-fhead]')
    const f = headEl ? s0.frames.find((x) => x.id === headEl.dataset.fhead) : frameAt(s0, w.x, w.y)
    if (f) {
      pick(() => setSel(new Set([`f:${f.id}`])))
      const inside = s0.cards.filter((c) => c.frame === f.id).length
      return show(
        sectionMenu({ inside, sized: !!f.sized, color: f.color ?? null }),
        (act) => {
          if (act === 'rename') startRename(f.id)
          else if (act === 'fit') {
            const { w: sw, h: sh } = size()
            vp.animateTo(fitView(f, sw, sh - BAR_ROOM, 120, 1.2))
          } else if (act.startsWith('color:')) {
            const v = act.slice(6)
            onFrameColor(f.id, v === 'none' ? null : Number(v))
          } else if (act === 'tidy')
            edit((s1) => regridFrame(s1, f.id, !!f.sized), {
              flip: true,
              undo: 'Arranged a section'
            })
          else if (act === 'shrink')
            edit((s1) => unsizeFrame(s1, f.id), { flip: true, undo: 'Fitted a section' })
          else if (act === 'ungroup')
            edit((s1) => deleteFrame(s1, f.id), { undo: 'Ungrouped a section' })
          else if (act === 'delete') onFrameDelete(f.id)
        },
        f.name
      )
    }

    // the board itself: what is made goes where it was clicked
    setSel(new Set())
    const topUndo = undoStack.current[undoStack.current.length - 1]?.label ?? null
    show(
      boardMenu({
        empty: contentBoxes(s0).length === 0,
        paste: true,
        canPaste: boardClip.canPaste,
        undo: topUndo,
        ai: aiAvailable,
        hidden: s0.hiddenMirrors?.length ?? 0
      }),
      (act) => {
        if (act === 'unhide')
          edit((st0) => ({ ...st0, hiddenMirrors: [] }), { undo: 'Show hidden tabs' })
        else if (act === 'page') askNew(at.x, at.y)
        else if (act === 'note') {
          const made = addNote(
            stRef.current!,
            { x: w.x - NOTE_W / 2, y: w.y - NOTE_H / 2 },
            stRef.current!.notes.length
          )
          edit(() => made.state, { undo: 'Added a note' })
          setSel(new Set([`n:${made.id}`]))
          setEditing(made.id)
        } else if (act.startsWith('widget:')) placeWidget(act.slice(7) as WidgetKind, w)
        else if (act === 'text') addBlockAt('body', { x: w.x, y: w.y })
        else if (act === 'section') {
          const made = addFrame(
            stRef.current!,
            { x: w.x - 280, y: w.y - 40, w: 560, h: 400 },
            'Section'
          )
          flushSync(() => edit(() => made.state, { flip: true, undo: 'Made a section' }))
          setSel(new Set([`f:${made.id}`]))
          setEditing(made.id)
        } else if (act === 'paste') void boardClip.pasteAt(w)
        else if (act === 'tidy') void runTidy(true)
        else if (act === 'save-session') window.api.runAction('save-session')
        else if (act === 'settings') window.api.openInternal('settings')
        else if (act === 'fit') fitAll()
        else if (act === 'all') {
          const cur = stRef.current
          if (cur)
            setSel(
              new Set([
                ...cur.cards.map((c) => `c:${c.id}`),
                ...cur.notes.map((n) => `n:${n.id}`),
                ...marksOf(cur).map((m) => `m:${m.id}`)
              ])
            )
        } else if (act === 'undo') {
          const said = undo()
          toastNow(said ? `Undid: ${said}` : 'Nothing to undo')
        } else if (act === 'ask') ask()
        else if (act === 'export:png') void exportBoard('png')
        else if (act === 'export:pdf') void exportBoard('pdf')
        else if (act === 'export:md') void exportBoard('md')
      }
    )
  }
  useLayoutEffect(() => {
    openContextRef.current = openContext
  })
  // a card's own menu button (and a right-click on it) open the same menu
  const onPlace = useCallback((id: number, x: number, y: number): void => {
    const el = root.current?.querySelector<HTMLElement>(`[data-cid="${id}"]`)
    if (el) openContextRef.current(el, x, y)
    // root is a ref
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])
  /** What the command menu offers; built when it opens, so it sees the board as it is. */
  const commands = (): Command[] => {
    const v = vp.get()
    const mid = { x: (size().w / 2 - v.x) / v.k, y: (size().h * 0.42 - v.y) / v.k }
    const shape = (k: ShapeKind, label: string, keys?: string): Command => ({
      id: `shape:${k}`,
      label: `Shape: ${label}`,
      also: 'draw',
      keys,
      run: () => {
        const made = addShape(stRef.current!, k, mid, { x: mid.x + 180, y: mid.y + 110 })
        if (made && edit(() => made.state, { undo: 'Drew a shape' }))
          setSel(new Set([`m:${made.id}`]))
      }
    })
    return [
      {
        id: 'note',
        label: 'New note',
        also: 'sticky',
        keys: 'S',
        run: () => {
          const r = addNote(
            stRef.current!,
            { x: mid.x - NOTE_W / 2, y: mid.y - NOTE_H / 2 },
            stRef.current!.notes.length
          )
          edit(() => r.state, { undo: 'Added a note' })
          setSel(new Set([`n:${r.id}`]))
          setEditing(r.id)
        }
      },
      {
        id: 'frame',
        label: 'New section',
        also: 'frame',
        keys: 'F',
        run: () => {
          const r = addFrame(
            stRef.current!,
            { x: mid.x - 280, y: mid.y - 200, w: 560, h: 400 },
            'Section'
          )
          flushSync(() => edit(() => r.state, { flip: true, undo: 'Made a section' }))
          setSel(new Set([`f:${r.id}`]))
          setEditing(r.id)
        }
      },
      {
        id: 'page',
        label: 'New page',
        also: 'tab open address',
        keys: 'Ctrl+T',
        run: () => askNew()
      },
      ...(['stopwatch', 'timer', 'reminder'] as const).map((k): Command => ({
        id: `widget:${k}`,
        label: WIDGET_LABEL[k],
        also:
          k === 'stopwatch'
            ? 'widget clock lap time'
            : k === 'timer'
              ? 'widget countdown alarm pomodoro clock'
              : 'widget alarm remind todo notify',
        run: () => placeWidget(k, mid)
      })),
      { id: 'heading', label: 'Heading', also: 'title text', run: () => addBlockAt('heading') },
      { id: 'body', label: 'Text', also: 'body label', keys: 'T', run: () => addBlockAt('body') },
      { id: 'table', label: 'Table', also: 'grid', run: () => addBlockAt('table') },
      {
        id: 'checklist',
        label: 'Checklist',
        also: 'todo tasks',
        run: () => addBlockAt('checklist')
      },
      { id: 'code', label: 'Code block', also: 'snippet', run: () => addBlockAt('code') },
      shape('rounded', 'Rounded rectangle', 'R'),
      shape('rect', 'Rectangle'),
      shape('ellipse', 'Ellipse', 'O'),
      shape('diamond', 'Diamond'),
      shape('arrow', 'Arrow'),
      shape('star', 'Star'),
      shape('bubble', 'Speech bubble'),
      {
        id: 'tidy',
        label: arrangeLabel(aiAvailable),
        also: 'tidy rearrange sort group reset',
        keys: 'Shift+T',
        run: () => void runTidy(true)
      },
      ...(aiAvailable
        ? [{ id: 'ask', label: 'Ask', also: 'question chat ai', keys: '', run: () => askInDock() }]
        : []),
      // the board's bar keeps no Back to tabs or space switcher: they are here (and on Ctrl+Shift+K, Ctrl+Alt+1-9)
      {
        id: 'tabs',
        label: 'Back to tabs',
        also: 'leave board exit tab view',
        keys: 'Ctrl+Shift+K',
        run: () => leaveRef.current(null)
      },
      ...spaces
        .filter((sp) => sp.id !== spaceId)
        .map((sp) => ({
          id: `space-${sp.id}`,
          label: `Switch to ${sp.name}`,
          also: 'space profile',
          run: () => window.api.switchSpace(sp.id)
        })),
      { id: 'new-space', label: 'New space', also: 'profile', run: () => window.api.createSpace() },
      {
        id: 'settings',
        label: 'Settings',
        also: 'preferences options',
        keys: '',
        run: () => window.api.openInternal('settings')
      },
      {
        id: 'find',
        label: 'Find a card',
        also: 'search tab look for',
        keys: 'Ctrl+F',
        run: () => setQuick((q) => q ?? '')
      },
      { id: 'fit', label: 'Fit everything', also: 'zoom', keys: 'Shift+1', run: fitAll },
      {
        id: 'history',
        label: 'Undo history',
        also: 'steps back',
        run: () => openHistory()
      },
      ...PRESET_IDS.map((p): Command => ({
        id: `preset:${p}`,
        label: `${PRESETS[p].label} board`,
        also: `preset template ${PRESETS[p].frames.join(' ')}`,
        run: (topic) => applyPreset(p, topic)
      })),
      {
        id: 'png',
        label: 'Export as image',
        also: 'png picture save',
        run: () => void exportBoard('png')
      },
      { id: 'pdf', label: 'Export as PDF', also: 'save print', run: () => void exportBoard('pdf') },
      {
        id: 'md',
        label: 'Export a Markdown digest',
        also: 'notes links summary save',
        run: () => void exportBoard('md')
      }
    ]
  }
  return { openContext, onPlace, commands, placeWidget }
}
