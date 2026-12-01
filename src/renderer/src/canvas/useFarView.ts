/**
 * The board's GPU layer, wired to the board: which cards stay elements and which the layer draws, the pictures it
 * needs (baked a few at a time), drawing in the same frame as every pan and zoom, and the card under the pointer.
 *
 * The layer sits under the board's elements and always draws sections' fills (their elements are transparent while it
 * runs, `.cv.gl`) and every page card that is not mounted. Which cards are mounted is the visibility's choice, through
 * `wantDom`: zoomed in (GL_K and up), the cards near the screen, once their picture is decoded (so an element never
 * shows less than the layer did); zoomed out, only cards the layer cannot draw as they look (badges, live video,
 * answers...) and the ones in use (under the pointer, selected, open). Since the layer draws whatever is not mounted,
 * mounting and unmounting can take their time: nothing blanks or pops in between.
 */
import { useEffect, useLayoutEffect, useRef, useState, type RefObject } from 'react'
import { flushSync } from 'react-dom'
import {
  CARD_H,
  CARD_UNDER,
  CARD_W,
  shownCards,
  type CanvasState,
  type Viewport
} from '@shared/ai/canvas'
import { SPRINGS, springCurve } from '@shared/spring'
import { GL_K, parseColor, parseShadows, SlotPool, SpatialIndex, type Rgba } from '@shared/farView'
import { boardMoving, onBoardMotion } from './boardMotion'
import { FarGl, type FarInstance, type FarLook } from './farGl'
import { bakeCell, type CellLook } from './farCells'
import { farBridge } from './farBridge'
import { full, picLook, prepare, small } from './pics'
import type { CardModel } from './model'

/**
 * Small slots: every card has one, for cards a few dozen pixels across. Cards on screen bigger than that get their
 * picture again at exactly their size on screen, in a medium slot (up to MID px a side) or a large one (up to LARGE):
 * sampled one to one, as sharp as the card's own element.
 */
const SMALL = 48
const SMALL_CHUNK = 2048
const SMALL_UNITS = 4
const MID = 96
const MID_N = 512
const MID_UNIT = 5
const LARGE = 256
const LARGE_N = 128
const LARGE_UNIT = 4
/** Cards zoomed in: their picture at its size on screen up to XL a side (beyond, drawn from that, a little soft). */
const XL = 512
const XL_N = 48
const XL_UNIT = 6
/** The stylesheet's hover transition on a card's lift (`transition: box-shadow 0.22s ease`). */
const HOVER_MS = 220
/** A card on screen wider than this many device px is drawn from a picture at its size on screen. */
const EXACT_FROM = SMALL
/** Pictures baked at once (decoding and shrinking run off the main thread). */
const BAKING = 16
/** Main-thread time a frame may spend putting baked pictures into textures. */
const UPLOAD_MS = 3
/** A batch of new pictures shows together, waiting at most this long for its last ones. */
const COMMIT_MS = 600
/** How far a card not found in quick find fades (canvas.css `.cv.quick [data-cid]:not(.hit)`), and how fast. */
const QUICK_DIM = 0.22
const QUICK_MS = 150

type CardLike = CanvasState['cards'][number]

/** The glides' spring (lift.ts glides cards on SPRINGS.smooth), sampled at 60 Hz from 0 to 1. */
const CURVE = springCurve(SPRINGS.smooth).points
/** The spring's progress at `t` (0..1 of its time). */
const curveAt = (t: number): number => {
  const x = Math.min(1, Math.max(0, t)) * (CURVE.length - 1)
  const i = Math.floor(x)
  const a = CURVE[i]
  const b = CURVE[Math.min(CURVE.length - 1, i + 1)]
  return a + (b - a) * (x - i)
}

/** Whether the layer draws this card exactly as its element would look zoomed out (no words, nothing on top). */
export function glAble(m: CardModel): boolean {
  return (
    m.kind === 'page' &&
    !m.blank &&
    !m.reader &&
    !m.tor &&
    !m.liveBy &&
    m.liveRtc === undefined &&
    !m.sharedOut &&
    !m.ownerName &&
    !m.attnNew &&
    !m.ringing &&
    !m.camera &&
    !m.mic &&
    !m.screen &&
    !m.audible &&
    !m.muted &&
    !m.playing &&
    !m.chip &&
    // the current tab's mark, and a loading page's line, are the element's
    !m.current &&
    !m.loading
  )
}

/** The content a card's slot holds: when this changes, the slot is baked again. */
const contentKey = (m: CardModel, w: number, h: number): string =>
  `${m.snap ?? ''}|${m.snap ? '' : (m.favicon ?? '')}|${Math.round(w)}x${Math.round(h)}|${m.title}|${m.site}`

interface Look {
  far: FarLook
  cell: CellLook
  radius: number
}

const cs = (el: Element): CSSStyleDeclaration => getComputedStyle(el)
const color = (s: string, fallback: Rgba): Rgba => parseColor(s) ?? fallback

/** The card's look as the stylesheet computes it now (theme, scheme), read from hidden copies of its elements. */
function readLook(probe: HTMLElement): Look {
  const snap = probe.querySelector('.p-card > .cv-snap')!
  const tile = probe.querySelector('.cv-ph-icon')!
  const sleepy = probe.querySelector('.p-asleep > .cv-snap')!
  const selbox = probe.querySelector('.cv-selbox')!
  const lifted = probe.querySelector('.p-lift2')!
  const words = probe.querySelector('.p-card > .cv-under > b')!
  const siteWords = probe.querySelector('.p-card > .cv-under > span')!
  const s = cs(snap)
  const t = cs(tile)
  const z = cs(sleepy)
  const sat = /saturate\(([\d.]+)\)/.exec(z.filter)
  const tileShadow = parseShadows(t.boxShadow).find((x) => x.inset)
  return {
    far: {
      shadows: parseShadows(s.boxShadow),
      hoverShadows: parseShadows(cs(lifted).boxShadow),
      asleepSat: sat ? parseFloat(sat[1]) : 1,
      asleepAlpha: parseFloat(z.opacity) || 1,
      sel: color(s.getPropertyValue('--sel'), [0.05, 0.55, 0.91, 1]),
      selW: 1,
      selRadius: parseFloat(cs(selbox).borderTopLeftRadius) || 0
    },
    cell: {
      cardBg: color(s.backgroundColor, [1, 1, 1, 1]),
      tileBg: color(t.backgroundColor, [0, 0, 0, 0.07]),
      tileRim: tileShadow?.color ?? [0, 0, 0, 0.1],
      fgDim: color(t.color, [0.5, 0.5, 0.5, 1]),
      fg: color(cs(words).color, [0.1, 0.1, 0.1, 1]),
      site: color(cs(siteWords).color, [0.5, 0.5, 0.5, 1]),
      font: cs(words).fontFamily || 'system-ui'
    },
    radius: parseFloat(s.borderTopLeftRadius) || 14
  }
}

interface FrameLook {
  fill: Rgba
  ring: Rgba
  ringW: number
  radius: number
}

export function useFarView({
  root,
  layer,
  vp,
  st,
  vis,
  sel,
  modelForRef,
  refresh,
  setVis,
  wantDom,
  quick,
  fresh
}: {
  root: RefObject<HTMLDivElement | null>
  layer: RefObject<HTMLDivElement | null>
  vp: { get: () => Viewport; onPaint: (f: (v: Viewport) => void) => () => void }
  st: CanvasState | null
  vis: Set<number>
  sel: Set<string>
  modelForRef: RefObject<(c: CardLike) => CardModel | null>
  /** Work out the mounted cards again (wantDom changed its mind). */
  refresh: RefObject<() => void>
  setVis: (f: (prev: Set<number>) => Set<number>) => void
  /** Set here: whether a card in view should be an element now (the visibility asks, card by card). */
  wantDom: RefObject<(id: number) => boolean>
  /** Quick find: on, and the cards it found (the others fade). */
  quick: { on: boolean; hits: readonly number[] }
  /** Cards making their entrance (canvas.css `.fresh`): their element draws its own picture meanwhile. */
  fresh: Set<number>
}): {
  canvas: (el: HTMLCanvasElement | null) => void
  ready: boolean
} {
  // the element itself, not a ref: the layer starts when the board's canvas is in the page (not at first render,
  // which may be the loading board without it)
  const [node, setNode] = useState<HTMLCanvasElement | null>(null)
  const gl = useRef<FarGl | null>(null)
  const [ready, setReady] = useState(false)
  const look = useRef<Look | null>(null)
  const probe = useRef<HTMLDivElement | null>(null)
  const frameLooks = useRef(new Map<string, FrameLook>())
  /** Card facts as of the last build: model, GL-able, picture box. */
  const facts = useRef(
    new Map<number, { m: CardModel; able: boolean; key: string; w: number; h: number }>()
  )
  /** What the facts were worked out from (the board, and the cards' models): unchanged, they are reused. */
  const factsFor = useRef<{ st: CanvasState | null; model: unknown }>({ st: null, model: null })
  const index = useRef<SpatialIndex<{
    id: number
    x: number
    y: number
    w: number
    h: number
  }> | null>(null)
  /**
   * Slots are keyed by card and content (`id|key`): a new picture goes into a slot nothing draws yet, and replaces the
   * old one only when the batch it belongs to is committed (see paint), every card at once.
   */
  const smallPool = useRef(new SlotPool<string>(SMALL_CHUNK * SMALL_UNITS))
  /** The exact-size tiers: what each slot holds (content and size) and the part of the slot it fills. */
  const tiers = useRef(
    [
      { unit: MID_UNIT, size: MID, n: MID_N },
      { unit: LARGE_UNIT, size: LARGE, n: LARGE_N },
      { unit: XL_UNIT, size: XL, n: XL_N }
    ].map((t) => ({
      ...t,
      pool: new SlotPool<string>(t.n),
      has: new Map<number, string>(),
      area: new Map<string, { w: number; h: number; under: boolean }>()
    }))
  )
  /** The small picture each card shows (its content key), committed. */
  const smallHas = useRef(new Map<number, string>())
  /** Pictures in their slots, waiting for the rest of their batch. */
  const pending = useRef<Array<{ tier: number; id: number; tagKey: string }>>([])
  const pendingSince = useRef(0)

  const baking = useRef(new Set<string>())
  const uploads = useRef<Array<() => void>>([])
  const [hover, setHover] = useState<number | null>(null)
  const hoverRef = useRef<number | null>(null)
  const visRef = useRef(vis)
  const selRef = useRef(sel)
  const stRef = useRef(st)
  const quickRef = useRef({ on: quick.on, hits: new Set(quick.hits) })
  const freshRef = useRef(fresh)
  /** The card under the pointer (the layer draws its lift) and the one that just left it, with when each changed. */
  const hot = useRef({ id: null as number | null, at: 0, cold: null as number | null, coldAt: 0 })
  useLayoutEffect(() => {
    visRef.current = vis
    selRef.current = sel
    stRef.current = st
    freshRef.current = fresh
  })
  /** Quick find's fade, 0 (off) to 1 (the misses at QUICK_DIM), eased like the elements' opacity transition. */
  const dimT = useRef({ from: 0, to: 0, t0: 0 })
  const dimAt = (now: number): number => {
    const d = dimT.current
    const p = Math.min(1, (now - d.t0) / QUICK_MS)
    return d.from + (d.to - d.from) * (1 - (1 - p) * (1 - p))
  }
  /** The cards' and sections' glides (a tidy, a card closed and the rest filling in): by key, as lift.ts glides. */
  const glides = useRef(
    new Map<string, { dx: number; dy: number; t0: number; delay: number; dur: number }>()
  )
  /** A drag of what the layer draws: the keys, how far they are carried, and whether the drop is landing. */
  const drag = useRef<{ keys: Set<string>; dx: number; dy: number; ending: boolean } | null>(null)
  /** The drag that ended, carried until the board's state has the drop (the next build of a changed board). */
  const landing = useRef<{ keys: Set<string>; dx: number; dy: number; ending: boolean } | null>(
    null
  )
  /** Instance index by key (`c12`, `fid`), as of the last build, for moving them without building again. */
  const slotOf = useRef(new Map<string, number>())
  const base = useRef<FarInstance[]>([])
  /** Mounted elements, their states or the layer's pictures changed: which pictures are the layer's again. */
  const needPics = useRef(true)
  /** Builds so far: the picture scan is skipped when neither they nor the view changed since a scan found nothing. */
  const builds = useRef(0)
  const scanned = useRef('')
  const dpr = (): number => window.devicePixelRatio || 1
  /** A small slot landed since the visibility last asked: it may let that card's element go. */
  const landed = useRef(false)
  const dirty = useRef(true)
  const drawRaf = useRef(0)

  // ---- the context ----
  useLayoutEffect(() => {
    const c = node
    const r = root.current
    if (!c || !r) return
    try {
      gl.current = new FarGl(c)
    } catch {
      gl.current = null
      return // no WebGL2: the board stays all elements, as before
    }
    const max = gl.current.gl.getParameter(gl.current.gl.MAX_ARRAY_TEXTURE_LAYERS) as number
    if (max < SMALL_CHUNK) {
      gl.current.dispose()
      gl.current = null
      return
    }
    // hidden copies of a card and a section, for what the stylesheet makes of them
    const p = document.createElement('div')
    p.className = 'cv-probe'
    p.setAttribute('aria-hidden', 'true')
    p.innerHTML =
      '<div class="cv-card k-page titled p-card"><div class="cv-snap"><div class="cv-snap-ph"><span class="cv-ph-icon"></span></div></div><div class="cv-grips on"><div class="cv-selbox"></div></div><div class="cv-under"><b>x</b><span>y</span></div></div>' +
      '<div class="cv-card k-page titled asleep p-asleep"><div class="cv-snap"></div></div>' +
      '<div class="cv-card k-page titled"><div class="cv-snap p-lift2" style="box-shadow: var(--lift-2)"></div></div>'
    r.appendChild(p)
    probe.current = p
    look.current = readLook(p)
    gl.current.setLook(look.current.far)
    setReady(true)
    return () => {
      p.remove()
      gl.current?.dispose()
      gl.current = null
      setReady(false)
    }
  }, [node, root])

  // the theme or the space's colour changed: read the look again, and the sections' looks
  useEffect(() => {
    if (!ready) return
    const again = (): void => {
      if (!probe.current || !gl.current) return
      const before = JSON.stringify(look.current)
      look.current = readLook(probe.current)
      gl.current.setLook(look.current.far)
      frameLooks.current.clear()
      if (JSON.stringify(look.current) !== before) {
        // the ground under every picture changed: every slot again
        smallHas.current.clear()
        for (const t of tiers.current) t.has.clear()
      }
      dirty.current = true
      schedule()
    }
    const mo = new MutationObserver(again)
    mo.observe(document.documentElement, {
      attributes: true,
      attributeFilter: ['data-scheme', 'style', 'class']
    })
    if (root.current) mo.observe(root.current, { attributes: true, attributeFilter: ['style'] })
    return () => mo.disconnect()
    // schedule only reads refs
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [ready, root])

  const frameLook = (el: Element): FrameLook => {
    const key = el.className
    let f = frameLooks.current.get(key)
    if (f) return f
    // a copy outside the board: the board's own sections are transparent while the layer draws them
    const p = document.createElement('div')
    p.className = key
    probe.current?.appendChild(p)
    const s = cs(p)
    const ring = parseShadows(s.boxShadow).find((x) => x.inset)
    f = {
      fill: color(s.backgroundColor, [0, 0, 0, 0]),
      ring: ring?.color ?? [0, 0, 0, 0],
      ringW: ring ? ring.spread : 0,
      radius: parseFloat(s.borderTopLeftRadius) || 16
    }
    p.remove()
    frameLooks.current.set(key, f)
    return f
  }

  // ---- what to draw ----
  /** The cards and sections as instances, bottom first. */
  const build = (): void => {
    const g = gl.current
    const s = stRef.current
    if (!g || !s || !look.current) return
    const L = look.current
    const out: FarInstance[] = []
    /** Each instance's key (as positionsOf), for glides. */
    const keys: string[] = []
    // sections, from their elements (their classes say how they look; a dragged one draws itself)
    const els = layer.current?.querySelectorAll<HTMLElement>(':scope > .cv-frame') ?? []
    const byId = new Map<string, HTMLElement>()
    for (const el of els) if (el.dataset.fid) byId.set(el.dataset.fid, el)
    for (const f of s.frames) {
      const el = byId.get(f.id)
      if (!el || f.stack || el.hasAttribute('data-lift')) continue
      const fl = frameLook(el)
      if (fl.fill[3] === 0 && fl.ringW === 0) continue
      keys.push(`f${f.id}`)
      out.push({
        x: f.x,
        y: f.y,
        w: f.w,
        h: f.h,
        radius: fl.radius,
        fill: fl.fill,
        ring: fl.ring,
        ringW: fl.ringW,
        unit: -1,
        layer: 0,
        shadow: false,
        asleep: false
      })
    }
    const v = visRef.current
    const kNow = vp.get().k
    // elements that are mounted but hidden (handed over, or waiting to be shown together): the layer draws them
    const held = new Set<number>()
    for (const el of layer.current?.querySelectorAll<HTMLElement>('.cv-card[data-cid]') ?? [])
      if (el.hasAttribute('data-pic')) held.add(Number(el.dataset.cid))
    const q = quickRef.current
    // one thing selected is an element (its grips); in a selection of several each is only outlined, drawn here
    const many = selRef.current.size > 1
    const cards = shownCards(s)
    const fresh = factsFor.current.st !== s || factsFor.current.model !== modelForRef.current
    const next = fresh
      ? new Map<number, { m: CardModel; able: boolean; key: string; w: number; h: number }>()
      : facts.current
    const boxes: Array<{ id: number; x: number; y: number; w: number; h: number }> = []
    for (const c of cards) {
      let fc = next.get(c.id)
      if (fresh) {
        const m = modelForRef.current(c)
        if (!m) continue
        const w = c.w ?? CARD_W
        const h = (c.h ?? CARD_H) - CARD_UNDER
        fc = { m, able: glAble(m), key: contentKey(m, w, h), w, h }
        next.set(c.id, fc)
      }
      if (!fc?.able) continue
      const { m, w, h } = fc
      if (fresh) boxes.push({ id: c.id, x: c.x, y: c.y, w, h })
      if (v.has(c.id) && !held.has(c.id)) continue
      const key = fc.key
      // the picture at its size on screen now; else this content at another size; else the small one; else whatever
      // it showed before (a page's new picture replaces its old one, never a blank box)
      const want = exact(fc, kNow)
      type Pick = {
        unit: number
        layer: number
        uvW: number
        uvH: number
        under: boolean
        rank: number
      }
      let pick: Pick | null = null
      const offer = (
        rank: number,
        unit: number,
        layer: number,
        uvW = 1,
        uvH = 1,
        under = false
      ): void => {
        if (!pick || rank > pick.rank) pick = { unit, layer, uvW, uvH, under, rank }
      }
      for (const t of tiers.current) {
        const h = t.has.get(c.id)
        if (h === undefined) continue
        const sk = `${c.id}|${h}`
        const slot = t.pool.get(sk)
        const a = t.area.get(sk)
        if (slot === undefined || !a) continue
        const rank =
          h === want ? 5 : h.startsWith(`${key}@`) ? 3 + t.size / 1000 : 1 + t.size / 1000
        offer(rank, t.unit, slot, a.w / t.size, a.h / t.size, a.under)
      }
      const sh = smallHas.current.get(c.id)
      const sm = sh === undefined ? undefined : smallPool.current.get(`${c.id}|${sh}`)
      if (sm !== undefined)
        offer(sh === key ? 2 : 0.5, Math.floor(sm / SMALL_CHUNK), sm % SMALL_CHUNK)
      const pk = pick as Pick | null
      keys.push(`c${c.id}`)
      out.push({
        x: c.x,
        y: c.y,
        w,
        h,
        radius: L.radius,
        fill: L.cell.cardBg,
        unit: pk ? pk.unit : -1,
        layer: pk ? pk.layer : 0,
        uvW: pk ? pk.uvW : 1,
        uvH: pk ? pk.uvH : 1,
        under: pk?.under ? CARD_UNDER : 0,
        shadow: true,
        asleep: !!m.asleep,
        selected: many && selRef.current.has(`c:${c.id}`),
        dim: q.on && !q.hits.has(c.id)
      })
    }
    builds.current++
    if (fresh) {
      facts.current = next
      factsFor.current = { st: s, model: modelForRef.current }
      index.current = new SpatialIndex(boxes)
    }
    base.current = out
    slotOf.current = new Map(keys.map((k, i) => [k, i]))
    if (fresh && landing.current && drag.current === landing.current) {
      drag.current = null
      landing.current = null
    }
    g.setInstances(out)
    applyGlides(performance.now(), true)
  }

  // ---- pictures: baked a few at a time, nearest the screen first, put in on the frame ----
  const wantAt = useRef(0)
  const wantLater = useRef(0)
  const want = (): void => {
    const now = performance.now()
    if (now - wantAt.current < 100) {
      // asked again too soon: once, when the time is up
      if (!wantLater.current)
        wantLater.current = window.setTimeout(
          () => {
            wantLater.current = 0
            want()
          },
          100 - (now - wantAt.current)
        )
      return
    }
    wantAt.current = now
    const g = gl.current
    const s = stRef.current
    const r = root.current
    if (!g || !s || !r || !look.current) return
    const view = vp.get()
    const scan = `${builds.current}|${Math.round(view.x)}|${Math.round(view.y)}|${view.k.toFixed(4)}|${boardMoving()}`
    if (scan === scanned.current && baking.current.size === 0) return
    const W = r.clientWidth
    const H = r.clientHeight
    const cx = (W / 2 - view.x) / view.k
    const cy = (H / 2 - view.y) / view.k
    const onScreen = (b: { x: number; y: number; w: number; h: number }): boolean =>
      b.x * view.k + view.x < W &&
      (b.x + b.w) * view.k + view.x > 0 &&
      b.y * view.k + view.y < H &&
      (b.y + b.h) * view.k + view.y > 0
    const todo: Array<{ id: number; d: number; large: boolean }> = []
    const shown = new Set<number>()
    for (const b of index.current?.items ?? []) {
      const f = facts.current.get(b.id)
      if (!f) continue
      const on = onScreen(b)
      if (on) shown.add(b.id)
      const d = Math.hypot(b.x + b.w / 2 - cx, b.y + b.h / 2 - cy) + (on ? 0 : 1e6)
      if (smallHas.current.get(b.id) !== f.key) todo.push({ id: b.id, d, large: false })
      if (on && !boardMoving() && b.w * view.k * dpr() > EXACT_FROM && !hasExact(b.id, f, view.k))
        todo.push({ id: b.id, d: d - 1, large: true })
    }
    // nothing to do here: not looked at again until something changes
    scanned.current = todo.length ? '' : scan
    todo.sort((a, b) => a.d - b.d)
    let running = baking.current.size - uploads.current.length
    for (const t of todo) {
      if (running >= BAKING || uploads.current.length > 32) break
      const f = facts.current.get(t.id)!
      const tag = `${t.large ? 'L' : 'S'}${t.id}`
      if (baking.current.has(tag)) continue
      baking.current.add(tag)
      running++
      const area = t.large ? areaOf(f, view.k) : undefined
      const tier = area ? tierFor(area) : null
      const size = tier ? tier.size : SMALL
      const tagKey = t.large ? exact(f, view.k) : f.key
      void bakeCell(
        {
          w: f.w,
          h: f.h,
          snap: f.m.snap,
          favicon: f.m.favicon,
          words: area?.under ? { title: f.m.title, site: f.m.site, under: CARD_UNDER } : undefined
        },
        size,
        look.current.cell,
        area
      )
        .then((mips) => {
          uploads.current.push(() => {
            baking.current.delete(tag) // (held until here: queued, it must not be baked again)
            const gg = gl.current
            const drop = (): void => undefined // pixels: nothing to let go of
            if (!gg || facts.current.get(t.id)?.key !== f.key) return drop()
            const pool = tier ? tier.pool : smallPool.current
            const has = tier ? tier.has : smallHas.current
            const sk = `${t.id}|${tagKey}`
            const split = (k: string): [number, string] => {
              const i = k.indexOf('|')
              return [Number(k.slice(0, i)), k.slice(i + 1)]
            }
            // never the slot a card on screen draws from, nor one waiting to be committed
            const keep = (k: string): boolean => {
              const [id, rest] = split(k)
              return (
                (shown.has(id) && has.get(id) === rest) ||
                pending.current.some((q) => q.id === id && q.tagKey === rest)
              )
            }
            const got = pool.take(sk, keep)
            if (!got) return drop()
            if (got.evicted !== null) {
              const [id, rest] = split(got.evicted)
              if (has.get(id) === rest) {
                has.delete(id)
                dirty.current = true
              }
              tier?.area.delete(got.evicted)
            }
            const unit = tier ? tier.unit : Math.floor(got.slot / SMALL_CHUNK)
            const arr = gg.array(unit, size, tier ? tier.n : SMALL_CHUNK)
            arr.put(tier ? got.slot : got.slot % SMALL_CHUNK, mips)
            drop() // in the texture now
            if (tier && area) tier.area.set(sk, area)
            if (!pending.current.length) pendingSince.current = performance.now()
            pending.current.push({
              tier: tier ? tiers.current.indexOf(tier) : -1,
              id: t.id,
              tagKey
            })
          })
          schedule()
        })
        .catch(() => {
          baking.current.delete(tag)
          schedule()
        })
    }
  }
  /**
   * A card on screen at zoom `k`, in device px within a slot: its picture box, and near enough to read (GL_K, the
   * board's words), the title row under it too. Scaled down as a whole past XL (its shape kept).
   */
  const areaOf = (
    f: { w: number; h: number },
    k: number
  ): { w: number; h: number; under: boolean } => {
    const under = k >= GL_K
    const w = f.w * k * dpr()
    const h = (f.h + (under ? CARD_UNDER : 0)) * k * dpr()
    const fitIn = Math.min(1, XL / Math.max(w, h))
    return {
      w: Math.max(1, Math.round(w * fitIn)),
      h: Math.max(1, Math.round(h * fitIn)),
      under
    }
  }
  /** The tier that holds a picture of this size on screen. */
  const tierFor = (a: { w: number; h: number }): (typeof tiers.current)[number] =>
    Math.max(a.w, a.h) <= MID
      ? tiers.current[0]
      : Math.max(a.w, a.h) <= LARGE
        ? tiers.current[1]
        : tiers.current[2]
  /** Whether the card has its picture at its size on screen at zoom `k`. */
  const hasExact = (id: number, f: { key: string; w: number; h: number }, k: number): boolean =>
    tierFor(areaOf(f, k)).has.get(id) === exact(f, k)
  /** What an exact-size slot holds when it is right for zoom `k`. */
  const exact = (f: { key: string; w: number; h: number }, k: number): string => {
    const a = areaOf(f, k)
    return `${f.key}@${a.w}x${a.h}${a.under ? '+w' : ''}`
  }

  // ---- drawing ----
  const sizeTo = (): void => {
    const r = root.current
    if (!node || !r || !gl.current) return
    gl.current.resize(r.clientWidth, r.clientHeight, dpr())
  }
  /**
   * The cards' pictures are the layer's at every zoom: an element keeps its words, badges and buttons, its picture box
   * hidden (data-pic) while the layer draws it, so Chromium never draws a page's full picture again at each scale.
   * Not while the element moves or shows itself (dragged, resized, under the open preview, making its entrance), nor
   * before the layer has its picture.
   */
  const syncPics = (): void => {
    const resizing = root.current?.classList.contains('resizing') ?? false
    for (const [id, el] of elements()) {
      const f = facts.current.get(id)
      const own =
        !farBridge.forceDom &&
        !!f?.able &&
        !resizing &&
        !freshRef.current.has(id) &&
        !el.hasAttribute('data-lift') &&
        !el.classList.contains('away') &&
        hasPicture(id, f.key)
      const words = own && hasWords(id, f.key)
      if (own === el.hasAttribute('data-pic') && words === el.hasAttribute('data-words')) continue
      if (own) el.setAttribute('data-pic', '')
      else el.removeAttribute('data-pic')
      if (words) el.setAttribute('data-words', '')
      else el.removeAttribute('data-words')
      dirty.current = true
    }
  }
  /** The hover lift's instances and how far each is through its transition (CSS `ease`). */
  const hotUniforms = (g: FarGl): void => {
    const now = performance.now()
    const ease = (t: number): number => {
      const x = Math.min(1, Math.max(0, t))
      return x * x * (3 - 2 * x)
    }
    const h = hot.current
    const i = h.id === null ? -1 : (slotOf.current.get(`c${h.id}`) ?? -1)
    const j = h.cold === null ? -1 : (slotOf.current.get(`c${h.cold}`) ?? -1)
    g.hot[0] = i
    g.hot[1] = ease((now - h.at) / HOVER_MS)
    g.hot[2] = j
    g.hot[3] = 1 - ease((now - h.coldAt) / HOVER_MS)
    if (g.hot[1] < 1 || g.hot[3] > 0) schedule()
  }
  /** Whether the layer has this content with its words (a slot baked near enough to read them). */
  const hasWords = (id: number, key: string): boolean =>
    tiers.current.some((t) => {
      const h = t.has.get(id)
      return !!h?.startsWith(`${key}@`) && !!t.area.get(`${id}|${h}`)?.under
    })
  /** Whether the layer has this content's picture at some size (committed). */
  const hasPicture = (id: number, key: string): boolean =>
    smallHas.current.get(id) === key ||
    tiers.current.some((t) => t.has.get(id)?.startsWith(`${key}@`) === true)
  const paint = (v: Viewport): void => {
    const g = gl.current
    if (!g) return
    hotUniforms(g)
    if (needPics.current) {
      needPics.current = false
      syncPics()
    }
    // the pictures baked since the last frame, within a budget (a burst of them waits for the next frames)
    const t0 = performance.now()
    while (uploads.current.length && performance.now() - t0 < UPLOAD_MS) uploads.current.shift()!()
    // a batch of new pictures shows all at once: when nothing more is on its way, or after COMMIT_MS at most
    if (
      pending.current.length &&
      ((baking.current.size === 0 && uploads.current.length === 0) ||
        performance.now() - pendingSince.current > COMMIT_MS)
    ) {
      for (const q of pending.current)
        (q.tier < 0 ? smallHas.current : tiers.current[q.tier].has).set(q.id, q.tagKey)
      pending.current = []
      dirty.current = true
      landed.current = true
      needPics.current = true
    }
    if (dirty.current) {
      dirty.current = false
      build()
    }
    const now = performance.now()
    const gliding = applyGlides(now, false)
    const dim = dimAt(now)
    g.dim = 1 - (1 - QUICK_DIM) * dim
    g.words = !(root.current?.classList.contains('words-off') ?? true)
    g.draw(v, dpr())
    if (
      uploads.current.length ||
      pending.current.length ||
      gliding ||
      (dim !== dimT.current.to && dimT.current.from !== dimT.current.to)
    )
      schedule()
    if (landed.current && !boardMoving()) {
      landed.current = false
      refreshSoon()
    }
  }
  /** The cards' elements by id (mounted ones only: a few dozen). */
  const elements = (): Map<number, HTMLElement> => {
    const m = new Map<number, HTMLElement>()
    for (const el of layer.current?.querySelectorAll<HTMLElement>('.cv-card[data-cid]') ?? [])
      m.set(Number(el.dataset.cid), el)
    return m
  }
  const inUse = (id: number): boolean =>
    hoverRef.current === id || (selRef.current.size === 1 && selRef.current.has(`c:${id}`))
  /** Glide offsets for this frame onto the instances; true while any is still moving. */
  const applyGlides = (now: number, rebuilt: boolean): boolean => {
    const g = gl.current
    const dr = drag.current
    if (!g || (!glides.current.size && !dr && !rebuilt)) return false
    const moved: Array<[number, number, number]> = []
    if (dr && !dr.ending)
      for (const key of dr.keys) {
        const i = slotOf.current.get(key)
        if (i !== undefined) moved.push([i, base.current[i].x + dr.dx, base.current[i].y + dr.dy])
      }
    for (const [key, gd] of glides.current) {
      const i = slotOf.current.get(key)
      const t = (now - gd.t0 - gd.delay) / gd.dur
      if (t >= 1) {
        glides.current.delete(key)
        if (i !== undefined) moved.push([i, base.current[i].x, base.current[i].y])
        continue
      }
      if (i === undefined) continue
      const p = t <= 0 ? 0 : curveAt(t)
      const b = base.current[i]
      moved.push([i, b.x + gd.dx * (1 - p), b.y + gd.dy * (1 - p)])
    }
    if (moved.length) g.moveInstances(moved)
    return glides.current.size > 0
  }
  const refreshAt = useRef(0)
  /** Ask the visibility again soon (each answer may render the board, so not more often than asked). */
  const refreshSoon = (ms = 250): void => {
    if (refreshAt.current) return
    refreshAt.current = window.setTimeout(() => {
      refreshAt.current = 0
      refresh.current()
    }, ms)
  }
  /** Draw on the next frame (when the board is not moving: then its own frames draw). */
  function schedule(): void {
    if (drawRaf.current) return
    drawRaf.current = requestAnimationFrame(() => {
      drawRaf.current = 0
      paint(vp.get())
      want()
    })
  }

  // every frame the board's transform changes, the layer draws in that same frame
  useEffect(() => {
    if (!ready) return
    sizeTo()
    const off = vp.onPaint((v) => paint(v))
    const ro = new ResizeObserver(() => {
      sizeTo()
      schedule()
    })
    if (root.current) ro.observe(root.current)
    const offMotion = onBoardMotion((m) => {
      if (m) return
      want() // at rest: the pictures for where it stopped, at their size on screen
      needPics.current = true
      schedule()
    })
    schedule()
    return () => {
      off()
      ro.disconnect()
      offMotion()
      cancelAnimationFrame(drawRaf.current)
      drawRaf.current = 0
    }
    // paint, schedule and want only read refs
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [ready, vp, root])

  // the board, the mounted cards or the selection changed: the instances again, drawn in the same frame as the
  // elements come and go (a frame later, a card unmounted here would be missing for that frame)
  useLayoutEffect(() => {
    if (!ready) return
    dirty.current = true
    needPics.current = true
    paint(vp.get())
    // paint only reads refs
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [ready, st, vis, sel, hover, fresh])

  // quick find: the misses fade (as the elements' opacity transitions), the hits stay
  useLayoutEffect(() => {
    const was = quickRef.current.on
    quickRef.current = { on: quick.on, hits: new Set(quick.hits) }
    if (was !== quick.on) {
      const now = performance.now()
      dimT.current = { from: dimAt(now), to: quick.on ? 1 : 0, t0: now }
    }
    if (!ready) return
    dirty.current = true
    schedule()
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [ready, quick.on, quick.hits])

  // a section's look changed (dropping onto it, a drag lifting it)
  useEffect(() => {
    const l = layer.current
    if (!ready || !l) return
    const mo = new MutationObserver((recs) => {
      let frames = false
      let cards = false
      for (const r of recs) {
        const t = r.target as Element
        if (t.classList?.contains('cv-frame')) frames = true
        else if (t.classList?.contains('cv-card') && r.attributeName !== 'data-pic') cards = true
      }
      if (frames || cards) {
        dirty.current = true
        if (cards) needPics.current = true
        schedule()
      }
    })
    mo.observe(l, { attributes: true, attributeFilter: ['class', 'data-lift'], subtree: true })
    // resizing a card (the board's class): its element draws its own picture as it changes size
    const ro = new MutationObserver(() => {
      needPics.current = true
      schedule()
    })
    if (root.current) ro.observe(root.current, { attributes: true, attributeFilter: ['class'] })
    return () => {
      mo.disconnect()
      ro.disconnect()
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [ready, layer])

  // ---- which cards are elements ----
  const asked = useRef(new Set<string>())
  /**
   * Whether a card's element would show its picture at once, placed as here: decoded, and its shape known (without the
   * shape the element places it by the stylesheet first and moves it a moment later). Starts that work if not.
   */
  const elementReady = (src: string | undefined): boolean => {
    if (!src) return true
    if ((full.has(src) || small.has(src)) && picLook(src)) return true
    if (!asked.current.has(src)) {
      asked.current.add(src)
      void prepare(src).then(() => {
        asked.current.delete(src)
        refresh.current()
      })
    }
    return false
  }
  useLayoutEffect(() => {
    wantDom.current = (id: number): boolean => {
      if (!gl.current || farBridge.forceDom) return true
      const f = facts.current.get(id)
      // what the layer cannot draw as it looks (answers, videos, badges, live pictures): an element
      if (!f?.able) return true
      // in use (under the pointer, the one thing selected, dragged): an element, once it shows its picture at once
      if (inUse(id))
        return visRef.current.has(id) || hasPicture(id, f.key) || elementReady(f.m.snap)
      // the rest the layer draws, words and all, at every zoom: no element to mount, to paint, or to let go
      return false
    }
  })

  // ---- the card under the pointer: an element, so it can be hovered, clicked and dragged as always ----
  useEffect(() => {
    const r = root.current
    if (!ready || !r) return
    let leave = 0
    const at = (x: number, y: number): number | null => {
      const b = r.getBoundingClientRect()
      const v = vp.get()
      const hit = index.current?.at((x - b.left - v.x) / v.k, (y - b.top - v.y) / v.k)
      return hit ? hit.id : null
    }
    /** The pointer over a card (its element, or the layer's own at zoomed out): the layer draws its lift. */
    const setHot = (id: number | null): void => {
      const h = hot.current
      if (h.id === id) return
      const now = performance.now()
      hot.current = { id, at: now, cold: h.id, coldAt: now }
      schedule()
    }
    const leaveBoard = (): void => setHot(null)
    const move = (e: PointerEvent): void => {
      const over = (e.target as Element | null)?.closest?.(
        '.cv-card[data-cid]'
      ) as HTMLElement | null
      setHot(
        over
          ? Number(over.dataset.cid)
          : !boardMoving() && !e.buttons
            ? at(e.clientX, e.clientY)
            : null
      )
      if (boardMoving() || e.buttons) return
      const id = over ? Number(over.dataset.cid) : at(e.clientX, e.clientY)
      if (id === hoverRef.current) {
        window.clearTimeout(leave)
        return
      }
      if (id === null) {
        // off the card: let it go a moment later (back over it in between keeps it)
        window.clearTimeout(leave)
        leave = window.setTimeout(() => {
          hoverRef.current = null
          setHover(null)
          refresh.current()
        }, 250)
        return
      }
      window.clearTimeout(leave)
      hoverRef.current = id
      setHover(id)
      refresh.current()
    }
    r.addEventListener('pointermove', move, { passive: true })
    r.addEventListener('pointerleave', leaveBoard)
    farBridge.cardAt = (x, y) => at(x, y)
    farBridge.refresh = () => {
      needPics.current = true
      dirty.current = true
      refresh.current()
      schedule()
    }
    farBridge.setBias = (b) => {
      if (gl.current) gl.current.bias = b
      schedule()
    }
    farBridge.stats = () => ({
      cards: index.current?.items.length ?? 0,
      small: smallHas.current.size,
      mid: tiers.current[0].has.size,
      large: tiers.current[1].has.size,
      baking: baking.current.size,
      uploads: uploads.current.length
    })
    farBridge.glide = (moves) => {
      const now = performance.now()
      for (const m of moves)
        glides.current.set(m.key, { dx: m.dx, dy: m.dy, t0: now, delay: m.delay, dur: m.dur })
      schedule()
    }
    farBridge.dragStart = (keys) => {
      drag.current = { keys: new Set(keys), dx: 0, dy: 0, ending: false }
    }
    farBridge.dragMove = (dx, dy) => {
      const d = drag.current
      if (!d) return
      d.dx = dx
      d.dy = dy
      schedule()
    }
    farBridge.dragEnd = () => {
      const d = drag.current
      if (!d) return
      // still carried until the drop is in the board's state (its next build), or dropped nowhere: back now
      window.setTimeout(() => {
        if (drag.current !== d) return
        drag.current = null
        dirty.current = true
        schedule()
      }, 120)
      landing.current = d
    }
    farBridge.mountNow = (ids) => {
      const add = [...ids].filter((id) => !visRef.current.has(id))
      if (!add.length) return
      flushSync(() => setVis((prev) => new Set([...prev, ...add])))
    }
    return () => {
      r.removeEventListener('pointermove', move)
      r.removeEventListener('pointerleave', leaveBoard)
      window.clearTimeout(leave)
      farBridge.cardAt = null
      farBridge.mountNow = null
      farBridge.glide = null
      farBridge.dragStart = null
      farBridge.dragMove = null
      farBridge.dragEnd = null
      farBridge.refresh = null
    }
  }, [ready, root, vp, refresh, setVis])

  return { canvas: setNode, ready }
}
