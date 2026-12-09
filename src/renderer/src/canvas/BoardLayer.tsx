import {
  CARD_H,
  CARD_W,
  boundsOf,
  emptyState,
  type CanvasFrame,
  fitView,
  type Box,
  shownCards,
  type CanvasState,
  type Viewport
} from '@shared/ai/canvas'
import { CardView, FrameHead, FrameView, NoteView } from './Cards'
import { WidgetView } from './Widgets'
import { type Widget } from '@shared/widgets'
import { ExpandIcon, UnsplitIcon } from './icons'
import { Connectors, type ConnectorsHandle, type Style } from './Connectors'
import type { CardModel } from './model'
import { RemoteCursors } from './Presence'
import { Marks } from './Marks'
import { MarkBar } from './MarkBar'
import { FrameBar } from './FrameBar'
import { NoteBar } from './NoteBar'
import {
  alignMarks,
  distributeMarks,
  reorderMarks,
  type CanvasMark,
  type MarkPatch
} from '@shared/ai/canvasMarks'
import { selectionBox } from '@shared/ai/canvasSelection'
import { type Tool } from './Toolbar'
import {
  memo,
  useCallback,
  useMemo,
  type RefObject,
  type Dispatch,
  type SetStateAction
} from 'react'
import type { SharePerson } from '@shared/types'
import type { BoardLabel } from '@shared/ai/canvasLabels'
import { type Phase, type Pos, BAR_ROOM } from './boardShared'
import { grow, type Rect } from '@shared/boardCull'
import { useCulled } from './useCull'

/** A board with fewer of a kind than these mounts them all, as it always did (see useCulled). */
const CULL_FRAMES = 40
const CULL_NOTES = 40
const CULL_MARKS = 60
/** How far a drawing may reach past its box (a rotated shape, a pen line's width), board units. */
const MARK_REACH = 40
const NO_MARKS: CanvasMark[] = []
const NO_FRAMES: CanvasFrame[] = []
const NO_NOTES: CanvasState['notes'] = []

/** The board's world layer: frames, notes, cards, drawings, connectors and the map's labels, moved and scaled by the viewport. */
export const BoardLayer = memo(function BoardLayer({
  layer,
  people,
  s,
  counts,
  sel,
  editing,
  fanOut,
  onNoteText,
  onWidget,
  setEditing,
  onNoteColor,
  onNoteSize,
  firstKey,
  splitFrame,
  expandRef,
  splitIds,
  vis,
  modelFor,
  fresh,
  ranks,
  onClose,
  onExpand,
  onPdf,
  onCardView,
  onCardLink,
  onPlace,
  onVideoAspect,
  onStill,
  streams,
  zoomPct,
  calls,
  onRename,
  startRename,
  markEdit,
  onMarkText,
  onMarkToggle,
  onMarkFit,
  draft,
  conn,
  selLinks,
  freshLink,
  tool,
  linkStyle,
  reduced,
  onLinkLabel,
  onLinkPatch,
  deleteLinks,
  guides,
  labels,
  size,
  vp,
  selMarkBar,
  phase,
  patchSel,
  selMarkIds,
  edit,
  groupSel,
  duplicateSel,
  deleteSelected,
  barFrame,
  onFrameColor,
  onFrameDelete,
  cull
}: {
  layer: RefObject<HTMLDivElement | null>
  /** Who else is on this shared board (their pointers). */
  people: SharePerson[]
  s: CanvasState | null
  counts: Map<string, number>
  sel: Set<string>
  editing: string | null
  fanOut: (id: string) => void
  onNoteText: (id: string, text: string | null) => void
  onWidget: (id: string, fn: (w: Widget) => Widget) => void
  setEditing: Dispatch<SetStateAction<string | null>>
  onNoteColor: (ids: string[], c: number) => void
  onNoteSize: (id: string, textH: number) => void
  firstKey: string | null
  splitFrame: (Box & { inFrame: boolean }) | null
  expandRef: RefObject<(id: number, live?: boolean) => void>
  splitIds: number[]
  vis: Set<number>
  modelFor: (card: {
    id: number
    url?: string
    shared?: boolean
    sharedSite?: string
  }) => CardModel | null
  fresh: Set<number>
  ranks: Map<number, number>
  onClose: (id: number) => void
  onExpand: (id: number) => void
  onPdf: (id: number, f: { pages: number }) => void
  onCardView: (id: number) => void
  onCardLink: (href: string) => void
  onPlace: (id: number, x: number, y: number) => void
  onVideoAspect: (id: number, ar: number) => void
  onStill: (id: number, src: string) => void
  streams: Set<number>
  zoomPct: number
  calls: Set<number>
  onRename: (id: string, name: string | null) => void
  startRename: (id: string) => void
  markEdit: string | null
  onMarkText: (id: string, text: string | null) => void
  onMarkToggle: (id: string, line: number) => void
  onMarkFit: (id: string, size: { w?: number; h?: number }) => void
  draft: RefObject<SVGPathElement | null>
  conn: RefObject<ConnectorsHandle | null>
  selLinks: string[]
  freshLink: string | null
  tool: Tool
  linkStyle: Style
  reduced: boolean
  onLinkLabel: (id: string, text: string | null) => void
  onLinkPatch: (id: string, patch: Partial<Style>) => void
  deleteLinks: (ids: string[]) => void
  guides: RefObject<SVGSVGElement | null>
  labels: BoardLabel[]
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
  selMarkBar: { marks: CanvasMark[]; box: Box; units: number } | null
  phase: Phase
  patchSel: (p: MarkPatch, label?: string) => void
  selMarkIds: () => string[]
  edit: (
    fn: (s: CanvasState) => CanvasState,
    o?: { flip?: boolean; stagger?: boolean; off?: Pos; undo?: string; merge?: boolean }
  ) => boolean
  groupSel: (on: boolean) => void
  duplicateSel: () => void
  deleteSelected: () => void
  /** The section whose bar shows (one section selected, its name not being edited), else null. */
  barFrame: CanvasFrame | null
  onFrameColor: (id: string, c: number | null) => void
  onFrameDelete: (id: string) => void
  /** The area around the screen sections, notes and drawings are mounted in on a large board (null: everywhere). */
  cull: Rect | null
}): React.JSX.Element {
  // the selected cards, whose trails (a link's arrow) show: ",1,2," (Connectors)
  let trailsOf = ','
  for (const k of sel) if (k.startsWith('c:')) trailsOf += k.slice(2) + ','
  // several things selected: one box round them (a group of drawings is outlined only as a whole)
  const many = s ? selectionBox(s, sel) : null
  // only sticky notes selected, none being written in: their bar
  const barNotes = (() => {
    if (!s || phase !== 'open' || sel.size === 0) return null
    const notes = s.notes.filter((n) => sel.has(`n:${n.id}`) && !n.widget)
    if (notes.length !== sel.size || notes.some((n) => n.id === editing)) return null
    const box = boundsOf(notes)
    return box ? { notes, box } : null
  })()
  // where the bars are placed, as the board is drawn (they move with it after)
  const view = vp.get()
  const boardW = size().w
  const where = useCallback(() => ({ view: vp.get(), boardW: size().w }), [vp, size])
  // The mounted cards, from the mounted set (a few dozen) in the board's order (which card is over which), not a
  // pass over every card of the board for each render.
  const order = useMemo(() => {
    const m = new Map<number, { c: CanvasState['cards'][number]; i: number }>()
    shownCards(s ?? emptyState()).forEach((c, i) => m.set(c.id, { c, i }))
    return m
  }, [s])
  const mounted = useMemo(
    () =>
      [...vis]
        .flatMap((id) => order.get(id) ?? [])
        .sort((a, b) => a.i - b.i)
        .map((x) => x.c),
    [vis, order]
  )
  // sections (and their names), notes and drawings around the screen; what is selected or being edited stays, and
  // what sits in a selected section (a drag of it carries them)
  const frames = useCulled(
    s?.frames ?? NO_FRAMES,
    (f) => f.id,
    // its name sits above its top edge
    (f) => ({ x: f.x, y: f.y - 80, w: f.w, h: f.h + 80 }),
    cull,
    (f) => sel.has(`f:${f.id}`) || editing === f.id,
    CULL_FRAMES,
    [sel, editing]
  )
  const notes = useCulled(
    s?.notes ?? NO_NOTES,
    (n) => n.id,
    (n) => n,
    cull,
    (n) => sel.has(`n:${n.id}`) || editing === n.id || (!!n.frame && sel.has(`f:${n.frame}`)),
    CULL_NOTES,
    [sel, editing]
  )
  const allMarks = s?.marks ?? NO_MARKS
  const marks = useCulled(
    allMarks,
    (m) => m.id,
    (m) => grow(m, Math.max(m.w, m.h) / 2 + MARK_REACH),
    cull,
    (m) => sel.has(`m:${m.id}`) || markEdit === m.id || (!!m.frame && sel.has(`f:${m.frame}`)),
    CULL_MARKS,
    [sel, markEdit]
  )
  return (
    <div ref={layer} className={'cv-board' + (many ? ' many' : '')}>
      <RemoteCursors people={people} />
      {frames.map((f) => (
        <FrameView
          key={f.id}
          frame={f}
          count={counts.get(f.id) ?? 0}
          selected={sel.has(`f:${f.id}`)}
          editing={editing === f.id}
          onFan={fanOut}
        />
      ))}
      {notes.map((n) =>
        n.widget ? (
          <WidgetView
            key={n.id}
            note={n as typeof n & { widget: Widget }}
            selected={sel.has(`n:${n.id}`)}
            onText={onNoteText}
            onWidget={onWidget}
          />
        ) : (
          <NoteView
            key={n.id}
            note={n}
            selected={sel.has(`n:${n.id}`)}
            editing={editing === n.id}
            onText={onNoteText}
            onEdit={setEditing}
            onSize={onNoteSize}
            first={editing === n.id ? firstKey : null}
          />
        )
      )}
      {(() => {
        const b = splitFrame
        return b ? (
          <div
            className={'cv-splitbox' + (b.inFrame ? ' framed' : '')}
            data-splitbox=""
            style={{
              transform: `translate(${b.x}px, ${b.y}px)`,
              width: b.w,
              height: b.h
            }}
          >
            <div className="cv-splithead">
              <span data-splithead="" title="Drag to move the split view">
                Split view
              </span>
              <button
                type="button"
                title="Open the split view: its pages side by side"
                aria-label="Open the split view"
                onClick={() => expandRef.current(splitIds[0], true)}
              >
                <ExpandIcon />
              </button>
              <button
                type="button"
                className="cv-unsplit"
                title="Unsplit: the tabs stay open, each on its own"
                aria-label="Unsplit"
                onClick={() => window.api.unsplit()}
              >
                <UnsplitIcon />
              </button>
            </div>
          </div>
        ) : null
      })()}
      {mounted.map((c) => {
        const m = modelFor(c)
        if (!m) return null
        const cw = c.w ?? CARD_W
        const ch = c.h ?? CARD_H
        return (
          <CardView
            key={c.id}
            m={m}
            x={c.x}
            y={c.y}
            w={cw}
            h={ch}
            selected={sel.has(`c:${c.id}`)}
            fresh={fresh.has(c.id)}
            rank={ranks.get(c.id) ?? 0}
            onClose={onClose}
            onExpand={onExpand}
            onPdf={onPdf}
            onView={onCardView}
            onLink={onCardLink}
            onPlace={onPlace}
            onVideoAspect={onVideoAspect}
            onStill={onStill}
            live={streams.has(c.id) ? Math.max(40, Math.round((cw * zoomPct) / 100 / 40) * 40) : 0}
            call={calls.has(c.id)}
          />
        )
      })}
      {frames.map((f) => (
        <FrameHead
          key={f.id}
          frame={f}
          count={counts.get(f.id) ?? 0}
          editing={editing === f.id}
          onRename={onRename}
          onEdit={startRename}
        />
      ))}
      {s && allMarks.length > 0 && (
        <Marks
          marks={marks}
          selected={sel}
          only={sel.size === 1 && [...sel][0].startsWith('m:') ? [...sel][0].slice(2) : null}
          bare={!!many?.oneGroup}
          editing={markEdit}
          onText={onMarkText}
          onToggle={onMarkToggle}
          first={firstKey}
          onFit={onMarkFit}
        />
      )}
      <svg className="cv-marks" aria-hidden="true">
        <path ref={draft} className="cv-draft" d="" />
      </svg>
      {many && (
        <div
          className="cv-gbox"
          aria-hidden="true"
          style={{
            transform: `translate(${many.box.x}px, ${many.box.y}px)`,
            width: many.box.w,
            height: many.box.h
          }}
        />
      )}
      {s && (
        <Connectors
          ref={conn}
          state={s}
          selected={selLinks}
          trailsOf={trailsOf}
          editing={editing}
          fresh={freshLink}
          handles={tool === 'select' || tool === 'connector'}
          style={linkStyle}
          reduced={reduced}
          onLabel={onLinkLabel}
          onPatch={onLinkPatch}
          onEditLabel={setEditing}
          onDelete={deleteLinks}
          where={where}
          area={cull}
        />
      )}
      <svg ref={guides} className="cv-guides" width="1" height="1" overflow="visible" />
      {/* sections name themselves (their header grows as the board shrinks): the map names only loose groups */}
      {labels
        .filter((l) => !l.frame)
        .map((l) => (
          <button
            key={l.key}
            type="button"
            className="cv-blabel"
            title={`Go to ${l.title}`}
            style={{ transform: `translate(${l.x + l.w / 2}px, ${l.y}px)` }}
            onPointerDown={(e) => e.stopPropagation()}
            onClick={() => {
              const { w, h } = size()
              vp.animateTo(fitView(l, w, h - BAR_ROOM, 110, 1), 460)
            }}
          >
            <span className="cv-blabel-in">
              <b>{l.title}</b>
              <span>{l.count}</span>
            </span>
          </button>
        ))}
      {selMarkBar && phase === 'open' && (
        <MarkBar
          marks={selMarkBar.marks}
          box={selMarkBar.box}
          view={view}
          boardW={boardW}
          units={selMarkBar.units}
          onPatch={(p) =>
            patchSel(p, p.locked !== undefined ? (p.locked ? 'Locked' : 'Unlocked') : 'Restyled')
          }
          onAlign={(how) => {
            const ids = selMarkIds()
            edit((s0) => alignMarks(s0, ids, how), { undo: 'Aligned' })
          }}
          onDistribute={(axis) => {
            const ids = selMarkIds()
            edit((s0) => distributeMarks(s0, ids, axis), { undo: 'Spaced evenly' })
          }}
          onGroup={groupSel}
          onOrder={(to) => {
            const ids = selMarkIds()
            edit((s0) => reorderMarks(s0, ids, to), {
              undo: to === 'front' ? 'Brought to front' : 'Sent to back'
            })
          }}
          onDuplicate={duplicateSel}
          onDelete={deleteSelected}
        />
      )}
      {barFrame && (
        <FrameBar
          frame={barFrame}
          view={view}
          boardW={boardW}
          onColor={onFrameColor}
          onRename={startRename}
          onDelete={onFrameDelete}
        />
      )}
      {barNotes && (
        <NoteBar
          box={barNotes.box}
          view={view}
          boardW={boardW}
          color={
            barNotes.notes.every((n) => n.color === barNotes.notes[0].color)
              ? barNotes.notes[0].color
              : null
          }
          onColor={(c) =>
            onNoteColor(
              barNotes.notes.map((n) => n.id),
              c
            )
          }
          onDelete={deleteSelected}
        />
      )}
    </div>
  )
})
