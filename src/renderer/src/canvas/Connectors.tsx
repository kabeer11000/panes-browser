import {
  memo,
  useCallback,
  useEffect,
  useImperativeHandle,
  useLayoutEffect,
  useMemo,
  useRef,
  useState
} from 'react'
import type { CanvasState, Viewport } from '@shared/ai/canvas'
import {
  anchorOn,
  connectorsOf,
  endKey,
  endBox,
  routeAll,
  routeDraft,
  type CanvasConnector,
  type ConnectorHeads,
  type ConnectorShape,
  type End,
  type Offsets,
  type Side
} from '@shared/ai/connectors'
import {
  ArrowBothIcon,
  ArrowEndIcon,
  ArrowNoneIcon,
  CurvedIcon,
  ElbowIcon,
  LabelIcon,
  StraightIcon,
  TrashIcon
} from './icons'
import { onFollow } from './lift'
import { overlaps, type Rect } from '@shared/boardCull'
import { sameDeps } from '@shared/depsCache'
import { BarButton, BarSep, SelectionBar } from './SelectionBar'

export interface Draft {
  from: End
  to: End
  /** The object the moving end would attach to (outlined). */
  target: End | null
  /** A connector whose end is being moved: hidden while its draft is drawn. */
  hide: string | null
}
export interface ConnectorsHandle {
  /** Objects being dragged and by how much (null: the drag is over). */
  drag: (off: Offsets | null) => void
  draft: (d: Draft | null) => void
  hover: (e: End | null) => void
}
export interface Style {
  shape: ConnectorShape
  heads: ConnectorHeads
}

interface Props {
  state: CanvasState
  /** Ids of the selected connectors. */
  selected: string[]
  /** The selected cards' ids, as ",1,2," (a string, so this stays memoised): their trails show, no other trail. */
  trailsOf?: string
  editing: string | null
  /** A connector just made: it draws itself in. */
  fresh: string | null
  handles: boolean
  style: Style
  reduced: boolean
  onLabel: (id: string, text: string | null) => void
  onPatch: (id: string, patch: Partial<Style>) => void
  onEditLabel: (id: string) => void
  onDelete: (ids: string[]) => void
  /** The viewport and the board's width now, for placing the style bar. */
  where: () => { view: Viewport; boardW: number }
  /** On a large board, the area around the screen connectors are mounted in (null: all of them). */
  area?: Rect | null
  ref?: React.Ref<ConnectorsHandle>
}

const SIDES: Side[] = ['top', 'right', 'bottom', 'left']
/** A board with fewer connectors than this mounts them all. */
const CULL_LINKS = 60
/** How far a line may bow or turn past the box round its ends and middle (board units). */
const LINK_REACH = 120

type Placed = { x: number; y: number; w?: number; h?: number }

/**
 * What every connector's route is worked out from: the list, and each end's box. Lines between the same places route
 * the same, so a change elsewhere on the board (a card moved that no line touches) keeps the routes. Elbow lines also
 * keep out of the cards and notes between their ends (routeAll): with one of them, those count too.
 */
function routeInputs(s: CanvasState, list: CanvasConnector[]): unknown[] {
  // (none: the same empty inputs every time, whatever empty list the board holds)
  if (!list.length) return []
  const tied = new Map<string, Placed | undefined>()
  for (const c of list)
    for (const e of [c.from, c.to]) {
      const k = endKey(e)
      if (k !== null) tied.set(k, undefined)
    }
  // one pass over each kind, for only the objects the lines are tied to
  for (const c of s.cards) if (tied.has(`c${c.id}`)) tied.set(`c${c.id}`, c)
  for (const n of s.notes) if (tied.has(`n${n.id}`)) tied.set(`n${n.id}`, n)
  for (const f of s.frames) if (tied.has(`f${f.id}`)) tied.set(`f${f.id}`, f)
  for (const m of s.marks ?? []) if (!m.pts && tied.has(`m${m.id}`)) tied.set(`m${m.id}`, m)
  const out: unknown[] = [list]
  for (const c of list)
    for (const e of [c.from, c.to]) {
      const k = endKey(e)
      const b = k === null ? undefined : tied.get(k)
      out.push(b?.x, b?.y, b?.w, b?.h)
    }
  if (list.some((c) => c.shape === 'elbow')) out.push(s.cards, s.notes)
  return out
}

interface Pt {
  x: number
  y: number
}
/** The box round a route's ends and middle, grown by LINK_REACH. */
const routeBox = (r: { a: Pt; b: Pt; mid: Pt }): Rect => {
  const x = Math.min(r.a.x, r.b.x, r.mid.x)
  const y = Math.min(r.a.y, r.b.y, r.mid.y)
  return {
    x: x - LINK_REACH,
    y: y - LINK_REACH,
    w: Math.max(r.a.x, r.b.x, r.mid.x) - x + LINK_REACH * 2,
    h: Math.max(r.a.y, r.b.y, r.mid.y) - y + LINK_REACH * 2
  }
}

/** Whether moving these objects changes any connector's route. */
const movesLines = (s: CanvasState, o: Offsets): boolean => {
  const list = connectorsOf(s)
  if (!list.length) return false
  if (list.some((c) => c.shape === 'elbow')) return true
  for (const k of o.keys()) if (!/^[cnfm]./.test(k)) return true
  // a section's connectors hang off it; a card in a section is moved under its own key
  return list.some((c) => {
    const a = endKey(c.from)
    const b = endKey(c.to)
    return (a !== null && o.has(a)) || (b !== null && o.has(b))
  })
}
const NX: Record<Side, [number, number]> = {
  top: [0, -1],
  right: [1, 0],
  bottom: [0, 1],
  left: [-1, 0]
}

/**
 * The board's connectors: one SVG inside the transformed board layer (pan and zoom move it for free), labels and
 * the style bar as HTML beside it. Geometry is pure (shared/ai/connectors.ts) and comes from the state, plus the
 * offsets of a drag in progress, which only this layer redraws.
 */
export const Connectors = memo(function Connectors({
  state,
  selected,
  trailsOf = '',
  editing,
  fresh,
  handles,
  style,
  reduced,
  onLabel,
  onPatch,
  onEditLabel,
  onDelete,
  where,
  area = null,
  ref
}: Props): React.JSX.Element {
  // a drawing being dragged (marks): only whether one is, for the handles; where its lines go is written directly
  const [off, setOff] = useState<boolean>(false)
  const [draft, setDraft] = useState<Draft | null>(null)
  const [hover, setHover] = useState<End | null>(null)
  const svg = useRef<SVGSVGElement>(null)
  const stateRef = useRef(state)
  /** The `d` each connector shows now (React's, or the last one written while something moved). */
  const shown = useRef(new Map<string, string>())
  /** Some line shows a route React did not render (something is moving). */
  const dirty = useRef(false)
  useLayoutEffect(() => {
    stateRef.current = state
  })
  /**
   * Things are moving (a drag, its settle, a glide): the lines follow every frame, written straight into the paths of
   * the connectors whose route changed, no render. Null: all still again, every line back to React's own route.
   */
  const follow = useCallback((o: Offsets | null): void => {
    const s = stateRef.current
    const root = svg.current
    if (!root) return
    // most motion touches no connector: nothing to route then
    if (o && !movesLines(s, o)) o = null
    if (!o && !dirty.current) return
    const list = connectorsOf(s)
    const all = routeAll(s, list, o ?? undefined)
    const labels = root.parentElement
    list.forEach((c, i) => {
      const r = all[i]
      if (!r || shown.current.get(c.id) === r.d) return
      shown.current.set(c.id, r.d)
      const g = root.querySelector(`g[data-kid="${c.id}"]`)
      if (!g) return
      const paths = g.children
      // hit line, line, then the heads (the render's order)
      ;(paths[0] as SVGPathElement | undefined)?.setAttribute('d', r.d)
      ;(paths[1] as SVGPathElement | undefined)?.setAttribute('d', r.d)
      r.heads.forEach((h, j) => (paths[2 + j] as SVGPathElement | undefined)?.setAttribute('d', h))
      const lab = labels?.querySelector<HTMLElement>(`.cv-klabel[data-kid="${c.id}"]`)
      if (lab) {
        lab.style.left = `${r.mid.x}px`
        lab.style.top = `${r.mid.y}px`
      }
    })
    dirty.current = o !== null
  }, [])
  useEffect(() => onFollow(follow), [follow])
  useImperativeHandle(
    ref,
    () => ({
      drag: (o) => {
        setOff(o !== null)
        follow(o)
      },
      draft: (d) => setDraft(d),
      hover: (e) =>
        setHover((cur) =>
          cur === e || (cur && e && JSON.stringify(cur) === JSON.stringify(e)) ? cur : e
        )
    }),
    [follow]
  )
  const list = connectorsOf(state)
  const sel = new Set(selected)
  // the routes, worked out again only when a line or one of its ends changed (a hover, a selection or an edit
  // elsewhere on the board renders this with the same lines)
  const inputs = routeInputs(state, list)
  const [routed, setRouted] = useState(() => ({ inputs, all: routeAll(state, list) }))
  let all = routed.all
  if (!sameDeps(routed.inputs, inputs)) {
    all = routeAll(state, list)
    // kept for the next render (React's own way of keeping a value worked out during a render)
    setRouted({ inputs, all })
  }
  const routes = useMemo(() => list.map((c, i) => ({ c, r: all[i] })), [list, all])
  // on a large board, the lines near the screen (and the selected, edited, new and hidden ones)
  const keepLine = (id: string): boolean =>
    sel.has(id) || editing === id || fresh === id || draft?.hide === id
  // a trail (a link's arrow, drawn by Panes) only with one of its cards selected
  const onCard = (e: End): boolean => e.kind === 'card' && trailsOf.includes(`,${e.id},`)
  const showing = routes.filter(
    ({ c }) => !c.trail || keepLine(c.id) || onCard(c.from) || onCard(c.to)
  )
  const drawn =
    area && showing.length >= CULL_LINKS
      ? showing.filter(({ c, r }) => keepLine(c.id) || (!!r && overlaps(routeBox(r), area)))
      : showing
  // what shows now, read back from the paths (a render writes only the props that changed, so a line written while
  // something moved may still show that): a follow writes only what differs from it. One pass over the lines
  // drawn, and only when the routes or the lines drawn changed.
  const drawnIds = drawn.map((x) => x.c.id).join(',')
  useLayoutEffect(() => {
    const m = shown.current
    m.clear()
    let differs = false
    const want = new Map(drawn.map((x) => [x.c.id, x.r?.d]))
    for (const line of svg.current?.querySelectorAll('g[data-kid] > .cv-kline') ?? []) {
      const id = line.parentElement?.getAttribute('data-kid')
      const d = line.getAttribute('d')
      if (!id || !d || !want.has(id)) continue
      m.set(id, d)
      if (d !== want.get(id)) differs = true
    }
    dirty.current = differs
    // drawn is what drawnIds names, with all's routes (and a line hidden for its draft comes back as React draws it)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [all, drawnIds, draft?.hide])
  const one = selected.length === 1 ? routes.find((x) => x.c.id === selected[0]) : undefined

  // a new connector draws itself in along its length, then its arrowheads appear
  useLayoutEffect(() => {
    if (!fresh || reduced) return
    const g = svg.current?.querySelector(`[data-kid="${fresh}"]`)
    const line = g?.querySelector<SVGPathElement>('.cv-kline')
    if (!line) return
    const l = line.getTotalLength()
    line.animate(
      [
        { strokeDasharray: `${l} ${l}`, strokeDashoffset: `${l}` },
        { strokeDasharray: `${l} ${l}`, strokeDashoffset: '0' }
      ],
      { duration: 380, easing: 'cubic-bezier(0.22, 1, 0.36, 1)' }
    )
    g?.querySelectorAll('.cv-khead').forEach((h) =>
      h.animate([{ opacity: 0 }, { opacity: 1 }], { duration: 160, delay: 300, fill: 'backwards' })
    )
  }, [fresh, reduced])

  const dr = draft ? routeDraft(state, draft.from, draft.to, style.shape, style.heads) : null
  const target = draft?.target ? endBox(state, draft.target) : null
  const hb = hover && !draft && !off && handles ? endBox(state, hover) : null

  return (
    <>
      <svg
        ref={svg}
        className="cv-links"
        width="1"
        height="1"
        overflow="visible"
        aria-hidden="true"
      >
        {drawn.map(({ c, r }) =>
          !r || draft?.hide === c.id ? null : (
            <g key={c.id} data-kid={c.id} className={'cv-link' + (sel.has(c.id) ? ' sel' : '')}>
              <path className="cv-khit" d={r.d} data-kid={c.id} />
              <path className="cv-kline" d={r.d} />
              {r.heads.map((h, i) => (
                <path key={i} className="cv-khead" d={h} />
              ))}
              {/* under the pointer or selected: the selection's 1px path on the line (selection.css) */}
              <path className="cv-ksel" d={r.d} />
            </g>
          )
        )}
        {target && (
          <rect
            className="cv-ktarget"
            x={target.x - 4}
            y={target.y - 4}
            width={target.w + 8}
            height={target.h + 8}
            rx={draft?.target?.kind === 'frame' ? 22 : 16}
          />
        )}
        {dr && (
          <g className="cv-link draft">
            <path className="cv-kline" d={dr.d} />
            {dr.heads.map((h, i) => (
              <path key={i} className="cv-khead" d={h} />
            ))}
          </g>
        )}
        {one?.r && !draft && !off && (
          <>
            <circle
              className="cv-kend"
              cx={one.r.a.x}
              cy={one.r.a.y}
              r="4"
              data-kend="from"
              data-kid={one.c.id}
            />
            <circle
              className="cv-kend"
              cx={one.r.b.x}
              cy={one.r.b.y}
              r="4"
              data-kend="to"
              data-kid={one.c.id}
            />
          </>
        )}
        {hb &&
          hover &&
          SIDES.map((side) => {
            const p = anchorOn(hb, side, 0)
            const [nx, ny] = NX[side]
            return (
              <circle
                key={side}
                className="cv-handle"
                cx={p.x}
                cy={p.y}
                r="4"
                style={{ '--nx': nx, '--ny': ny } as React.CSSProperties}
                data-handle={side}
                data-hkind={hover.kind}
                data-hid={hover.kind === 'point' ? '' : String(hover.id)}
              />
            )
          })}
      </svg>
      {drawn.map(({ c, r }) =>
        !r || draft?.hide === c.id || (!c.label && editing !== c.id) ? null : (
          <div
            key={c.id}
            className={'cv-klabel' + (sel.has(c.id) ? ' sel' : '')}
            data-kid={c.id}
            style={{ left: r.mid.x, top: r.mid.y }}
          >
            {editing === c.id ? <LabelInput id={c.id} value={c.label} onDone={onLabel} /> : c.label}
          </div>
        )
      )}
      {one?.r && !draft && !off && editing !== one.c.id && (
        <SelectionBar
          // the line's middle (above its label when it has one)
          box={{ x: one.r.mid.x, y: one.r.mid.y - (one.c.label ? 16 : 0), w: 0, h: 0 }}
          {...where()}
          label="Connector style"
        >
          <StyleButtons c={one.c} onPatch={onPatch} />
          <BarSep />
          <BarButton label="Label (double-click the line)" onClick={() => onEditLabel(one.c.id)}>
            <LabelIcon />
          </BarButton>
          <BarButton label="Delete" keys="Del" onClick={() => onDelete([one.c.id])}>
            <TrashIcon />
          </BarButton>
        </SelectionBar>
      )}
    </>
  )
})

function StyleButtons({
  c,
  onPatch
}: {
  c: CanvasConnector
  onPatch: Props['onPatch']
}): React.JSX.Element {
  const shapes: Array<[ConnectorShape, string, React.JSX.Element]> = [
    ['straight', 'Straight', <StraightIcon key="s" />],
    ['curved', 'Curved', <CurvedIcon key="c" />],
    ['elbow', 'Elbow', <ElbowIcon key="e" />]
  ]
  const heads: Array<[ConnectorHeads, string, React.JSX.Element]> = [
    ['none', 'No arrows', <ArrowNoneIcon key="n" />],
    ['end', 'Arrow at the end', <ArrowEndIcon key="e" />],
    ['both', 'Arrows at both ends', <ArrowBothIcon key="b" />]
  ]
  return (
    <>
      {shapes.map(([v, label, icon]) => (
        <BarButton
          key={v}
          label={label}
          on={c.shape === v}
          aria-pressed={c.shape === v}
          onClick={() => onPatch(c.id, { shape: v })}
        >
          {icon}
        </BarButton>
      ))}
      <BarSep />
      {heads.map(([v, label, icon]) => (
        <BarButton
          key={v}
          label={label}
          on={c.heads === v}
          aria-pressed={c.heads === v}
          onClick={() => onPatch(c.id, { heads: v })}
        >
          {icon}
        </BarButton>
      ))}
    </>
  )
}
function LabelInput({
  id,
  value,
  onDone
}: {
  id: string
  value: string
  onDone: (id: string, text: string | null) => void
}): React.JSX.Element {
  const input = useRef<HTMLInputElement>(null)
  useEffect(() => {
    input.current?.focus({ preventScroll: true })
    input.current?.select()
  }, [])
  return (
    <input
      ref={input}
      className="cv-klabel-input"
      defaultValue={value}
      maxLength={60}
      size={Math.max(6, value.length + 1)}
      aria-label="Connector label"
      placeholder="Label"
      spellCheck={false}
      onPointerDown={(e) => e.stopPropagation()}
      onInput={(e) => (e.currentTarget.size = Math.max(6, e.currentTarget.value.length + 1))}
      onKeyDown={(e) => {
        e.stopPropagation()
        if (e.key === 'Enter') onDone(id, e.currentTarget.value)
        else if (e.key === 'Escape') onDone(id, null)
      }}
      onBlur={(e) => onDone(id, e.currentTarget.value)}
    />
  )
}
