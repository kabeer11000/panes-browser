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
import type { Settings } from '@shared/types'
import { DEFAULT_SETTINGS } from '@shared/settings'
import { SPRINGS, springCurve } from '@shared/spring'
import {
  GL_K,
  parseColor,
  parseShadows,
  SlotPool,
  smallCap,
  smallSlot,
  SpatialIndex,
  type Rgba
} from '@shared/farView'
import { Nearest } from '@shared/boardCull'
import { boardMoving, onBoardMotion } from './boardMotion'
import { FarGl, type FarInstance, type FarLook } from './farGl'
import { frameClass } from './frameClass'
import { bakeCell, type CellLook } from './farCells'
import { farBridge } from './farBridge'
import { noteZoom } from './cellCache'
import { full, picLook, prepare, small } from './pics'
import type { CardModel } from './model'
import { siteBeside } from './boardShared'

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
/** The most slots a tier grows to when the screen shows more cards of its size than it holds (see grow). */
const MID_MAX = 2048
const MID_UNIT = 5
const LARGE = 256
const LARGE_N = 128
const LARGE_MAX = 512
const LARGE_UNIT = 4
/** Cards zoomed in: their picture at its size on screen up to XL a side (beyond, drawn from that, a little soft). */
const XL = 512
const XL_N = 48
const XL_MAX = 160
const XL_UNIT = 6
/**
 * Cards zoomed in further, with sharper card pictures on (the setting): their picture at its size on screen up to XXL
 * a side. Few cards are this big on a screen at once; the texture starts at a few slots (4 MB each with its levels).
 */
const XXL = 1024
const XXL_N = 8
const XXL_MAX = 48
const XXL_UNIT = 7
/** The exact-size tiers as they start: empty, each at its first size. */
function freshTiers(): Array<{
  unit: number
  size: number
  n: number
  max: number
  pool: SlotPool<string>
  has: Map<number, string>
  area: Map<string, { w: number; h: number; under: boolean }>
}> {
  return [
    { unit: MID_UNIT, size: MID, n: MID_N, max: MID_MAX },
    { unit: LARGE_UNIT, size: LARGE, n: LARGE_N, max: LARGE_MAX },
    { unit: XL_UNIT, size: XL, n: XL_N, max: XL_MAX },
    { unit: XXL_UNIT, size: XXL, n: XXL_N, max: XXL_MAX }
  ].map((t) => ({
    ...t,
    pool: new SlotPool<string>(t.n),
    has: new Map<number, string>(),
    area: new Map<string, { w: number; h: number; under: boolean }>()
  }))
}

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
/** Added to the distance of a card off screen: every card on screen gets its picture first. */
const OFF_SCREEN = 1e15
/** How far a card not found in quick find fades (canvas.css `.cv.quick [data-cid]:not(.hit)`), and how fast. */
const QUICK_DIM = 0.22
const QUICK_MS = 150

type CardLike = CanvasState['cards'][number]
/** What the layer knows of a card: the card and its model, whether it draws it, its content key and picture box. */
interface Fact {
  card: CardLike
  m: CardModel
  able: boolean
  key: string
  w: number
  h: number
}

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
  `${m.snap ?? ''}|${m.snap ? '' : (m.favicon ?? '')}|${Math.round(w)}x${Math.round(h)}|${m.title}|${siteBeside(m.title, m.site)}` // the words as drawn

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
  /** Bumped when a lost context comes back: the layer is made again. */
  const [generation, setGeneration] = useState(0)
  const look = useRef<Look | null>(null)
  /** Sharper card pictures (the setting): the largest cards keep pictures up to XXL instead of XL a side. */
  const sharp = useRef(DEFAULT_SETTINGS.sharpCardPictures)
  /** The cell look the pictures in the slots were baked with, and its generation (a bake under an older one is dropped). */
  const bakedLook = useRef('')
  const lookGen = useRef(0)
  const probe = useRef<HTMLDivElement | null>(null)
  const frameLooks = useRef(new Map<string, FrameLook>())
  /** Card facts as of the last build: the card, its model, GL-able, picture box. */
  const facts = useRef(new Map<number, Fact>())
  /**
   * What the facts were last checked against (the board, and the cards' models). Either changed, each card's facts are
   * made again only if its card or its model did (models are kept per card until their inputs change, see
   * useBoardCardView): a hover or a tab push checks thousands of cards by identity and remakes a few.
   */
  const factsFor = useRef<{ st: CanvasState | null; model: unknown }>({ st: null, model: null })
  /** The cards the layer draws, in the board's order (bottom first), as of the last check. */
  const drawn = useRef<Fact[]>([])
  /** The cards the layer cannot draw (or that have no model), whatever the zoom: always elements when in view. */
  const domOnly = useRef<CardLike[]>([])
  /** Bumped when the cards the layer draws, or their order, changed: the instance list is made again then. */
  const shape = useRef(0)
  const index = useRef<SpatialIndex<{
    id: number
    x: number
    y: number
    w: number
    h: number
  }> | null>(null)
  /** Cards without their small picture of what they show now: the picture scan's work, instead of every card. */
  const missingSmall = useRef(new Set<number>())
  /** Cards whose picture may be another now (a slot landed or was let go): their pick is worked out again. */
  const picDirty = useRef(new Set<number>())
  /** Every card's pick again (a new instance list, a new look, another screen). */
  const picAll = useRef(true)
  /** The zoom the picks were made at (a card's exact-size picture is the one for its size now). */
  const pickK = useRef(0)
  /** The instance list's shape and frames as last sent whole (see build). */
  const builtFor = useRef<{ shape: number; frames: unknown }>({ shape: -1, frames: null })
  /**
   * Slots are keyed by card and content (`id|key`): a new picture goes into a slot nothing draws yet, and replaces the
   * old one only when the batch it belongs to is committed (see paint), every card at once.
   */
  const smallPool = useRef(new SlotPool<string>(SMALL_CHUNK * SMALL_UNITS))
  /** The exact-size tiers: what each slot holds (content and size) and the part of the slot it fills. */
  const tiers = useRef(freshTiers())
  /** The small picture each card shows (its content key), committed. */
  const smallHas = useRef(new Map<number, string>())
  /** Pictures in their slots, waiting for the rest of their batch. */
  const pending = useRef<
    Array<{ tier: number; id: number; tagKey: string; unit: number; layer: number; key: string }>
  >([])
  /** The same, as slot keys (`id|tagKey`), for the slot pools' eviction check. */
  const pendingKeys = useRef(new Set<string>())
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
    // the shaders compile on the driver's threads (FarGl.ready): the layer starts once they are done, a frame or a
    // few later, the board drawing its cards as elements meanwhile instead of holding its first frames
    let p: HTMLDivElement | null = null
    let wait = 0
    const start = (): void => {
      wait = 0
      const g = gl.current
      if (!g) return
      try {
        if (!g.ready()) {
          wait = requestAnimationFrame(start)
          return
        }
      } catch {
        g.dispose()
        gl.current = null
        return // the shaders would not build: the board stays all elements
      }
      p = begin()
    }
    start()
    // The GPU's context can be taken away (its process crashed or was reset, often when memory runs out). The layer
    // then draws nothing while the cards' and sections' elements stay hidden for it: the board went blank. At once the
    // board goes back to all elements, and when the context comes back the layer starts again from nothing.
    const lost = (): void => {
      cancelAnimationFrame(wait)
      gl.current = null
      forgetSlots()
      for (const el of r.querySelectorAll('[data-pic], [data-words]')) {
        el.removeAttribute('data-pic')
        el.removeAttribute('data-words')
      }
      setReady(false)
      refresh.current?.()
    }
    const restored = (): void => setGeneration((n) => n + 1)
    c.addEventListener('webglcontextlost', lost)
    c.addEventListener('webglcontextrestored', restored)
    return () => {
      c.removeEventListener('webglcontextlost', lost)
      c.removeEventListener('webglcontextrestored', restored)
      cancelAnimationFrame(wait)
      p?.remove()
      gl.current?.dispose()
      gl.current = null
      setReady(false)
    }
    // begin only reads refs (and sets state)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [node, root, generation])

  /** Everything the slots held, forgotten: a new context starts with empty textures. */
  const forgetSlots = (): void => {
    lookGen.current++ // pictures being made for the old slots are dropped as they land
    smallPool.current = new SlotPool<string>(SMALL_CHUNK * SMALL_UNITS)
    smallHas.current.clear()
    tiers.current = freshTiers()
    pending.current = []
    pendingKeys.current.clear()
    uploads.current = []
    baking.current.clear()
    missingSmall.current = new Set(drawn.current.map((f) => f.card.id))
    builtFor.current = { shape: -1, frames: null }
    picAll.current = true
    dirty.current = true
  }

  /** The layer's first set-up once its program is linked: the stylesheet's look read, then it is ready to draw. */
  const begin = (): HTMLDivElement | null => {
    const r = root.current
    if (!r || !gl.current) return null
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
    bakedLook.current = JSON.stringify([look.current.cell, look.current.radius])
    gl.current.setLook(look.current.far)
    // a new context holds no instances: the next build sends them whole
    builtFor.current = { shape: -1, frames: null }
    dirty.current = true
    setReady(true)
    return p
  }

  // the setting changed: every card's pick again (the largest ones' sizes on screen differ)
  useEffect(() => {
    const take = (st: Partial<Settings>): void => {
      const v = st.sharpCardPictures ?? DEFAULT_SETTINGS.sharpCardPictures
      if (v === sharp.current) return
      sharp.current = v
      picAll.current = true
      dirty.current = true
      schedule()
    }
    void window.api.getSettings().then(take)
    return window.api.onSettings(take)
    // schedule only reads refs
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])

  // the theme or the space's colour changed: read the look again, and the sections' looks
  useEffect(() => {
    if (!ready) return
    const html = document.documentElement
    const again = (): void => {
      if (!probe.current || !gl.current) return
      const L = readLook(probe.current)
      look.current = L
      gl.current.setLook(L.far)
      frameLooks.current.clear()
      // While the window's colours ease between kinds (kindEase.ts) the values read here are in between: the frames,
      // fills and shadows follow them frame by frame, but the pictures are baked again only once they have settled.
      const easing = html.hasAttribute('data-kind-ease')
      const cellKey = JSON.stringify([L.cell, L.radius])
      if (!easing && cellKey !== bakedLook.current) {
        bakedLook.current = cellKey
        lookGen.current++
        // the ground under every picture changed: every slot again
        smallHas.current.clear()
        for (const t of tiers.current) t.has.clear()
        missingSmall.current = new Set(drawn.current.map((f) => f.card.id))
      }
      // the frames' looks, and the cards' fill and radius, may differ
      picAll.current = true
      builtFor.current = { shape: -1, frames: null }
      dirty.current = true
      schedule()
    }
    // During the ease, read again every frame: a style change only marks its start, and the computed colours at that
    // moment are still the old kind's (the board's sections stayed purple after leaving a Tor page).
    // Not while a preview at rest covers the board (preview.css): it is not drawn then, and each read re-probes every
    // section's style, about 100 ms of a switch between a private and a normal page. Read once as the ease ends (the
    // observer below), or every frame again as soon as the preview starts closing over it.
    const cv = root.current
    const hidden = (): boolean =>
      !!cv && cv.hasAttribute('data-covered') && !cv.hasAttribute('data-closing')
    let raf = 0
    const follow = (): void => {
      if (!hidden()) again()
      raf = html.hasAttribute('data-kind-ease') ? requestAnimationFrame(follow) : 0
    }
    const mo = new MutationObserver(() => {
      if (html.hasAttribute('data-kind-ease')) {
        if (!raf) raf = requestAnimationFrame(follow)
      } else again()
    })
    mo.observe(html, {
      attributes: true,
      attributeFilter: ['data-scheme', 'style', 'class', 'data-kind-ease']
    })
    if (root.current) mo.observe(root.current, { attributes: true, attributeFilter: ['style'] })
    return () => {
      mo.disconnect()
      cancelAnimationFrame(raf)
    }
    // schedule only reads refs
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [ready, root])

  /** A section's look by its classes (its element's, or what its element's would be when it has none). */
  const frameLook = (key: string): FrameLook => {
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
  /**
   * The cards' facts again, for a changed board or changed models: each card's remade only when its card or model
   * object is another; the index of where they are only when one moved, came, went or changed order.
   */
  const checkFacts = (s: CanvasState): void => {
    const model = modelForRef.current
    const prev = facts.current
    const next = new Map<number, Fact>()
    const list: Fact[] = []
    let moved = false
    for (const c of shownCards(s)) {
      const m = model(c)
      if (!m) continue
      let f = prev.get(c.id)
      if (!f || f.m !== m || f.card !== c) {
        const was = f
        const w = c.w ?? CARD_W
        const h = (c.h ?? CARD_H) - CARD_UNDER
        const key = was && was.m === m && was.w === w && was.h === h ? was.key : contentKey(m, w, h)
        f = { card: c, m, able: glAble(m), key, w, h }
        if (
          !was ||
          was.able !== f.able ||
          was.card.x !== c.x ||
          was.card.y !== c.y ||
          was.w !== w ||
          was.h !== h
        )
          moved = true
        if (!was || was.key !== key || was.able !== f.able) {
          picDirty.current.add(c.id)
          if (f.able && smallHas.current.get(c.id) !== key) missingSmall.current.add(c.id)
          else missingSmall.current.delete(c.id)
        }
      }
      next.set(c.id, f)
      if (f.able) list.push(f)
    }
    // gone from the board (or no longer shown)
    for (const id of missingSmall.current) if (!next.has(id)) missingSmall.current.delete(id)
    const before = drawn.current
    const reordered =
      list.length !== before.length || list.some((f, i) => before[i].card.id !== f.card.id)
    if (reordered) shape.current++
    if (reordered || moved || next.size !== prev.size)
      index.current = new SpatialIndex(
        list.map((f) => ({ id: f.card.id, x: f.card.x, y: f.card.y, w: f.w, h: f.h }))
      )
    // the cards that are elements whatever the zoom: when another card joins them, the visibility asks again
    const only: CardLike[] = []
    for (const c of s.cards) if (!next.get(c.id)?.able) only.push(c)
    const was = domOnly.current
    const changed = only.length !== was.length || only.some((c, i) => was[i].id !== c.id)
    domOnly.current = only
    facts.current = next
    drawn.current = list
    factsFor.current = { st: s, model }
    if (changed) refreshSoon()
  }

  /** The picture a card shows now, onto its instance: its slot (texture unit and layer) and the share it fills. */
  const pickFor = (f: Fact, kNow: number, it: FarInstance): void => {
    const id = f.card.id
    const key = f.key
    let rank = -1
    it.unit = -1
    it.layer = 0
    it.uvW = 1
    it.uvH = 1
    it.under = 0
    // the picture at its size on screen now; else this content at another size; else the small one; else whatever
    // it showed before (a page's new picture replaces its old one, never a blank box)
    let want: string | null = null
    for (const t of tiers.current) {
      const h = t.has.get(id)
      if (h === undefined) continue
      const sk = `${id}|${h}`
      const slot = t.pool.get(sk)
      const a = t.area.get(sk)
      if (slot === undefined || !a) continue
      want ??= exact(f, kNow)
      const r = h === want ? 5 : h.startsWith(`${key}@`) ? 3 + t.size / 1000 : 1 + t.size / 1000
      if (r <= rank) continue
      rank = r
      it.unit = t.unit
      it.layer = slot
      it.uvW = a.w / t.size
      it.uvH = a.h / t.size
      it.under = a.under ? CARD_UNDER : 0
    }
    const sh = smallHas.current.get(id)
    const sm = sh === undefined ? undefined : smallPool.current.get(`${id}|${sh}`)
    if (sm !== undefined && (sh === key ? 2 : 0.5) > rank) {
      const at = smallSlot(sm, SMALL_UNITS)
      it.unit = at.unit
      it.layer = at.layer
      it.uvW = 1
      it.uvH = 1
      it.under = 0
    }
  }

  /**
   * The sections and cards as instances, bottom first: every section, and every card the layer can draw, the ones
   * shown by their elements hidden. So the list itself changes only when the board's cards or sections do; a hover,
   * a selection, a card mounted or a picture landing patches the few instances it changed (see FarGl.patch).
   */
  const build = (): void => {
    const g = gl.current
    const s = stRef.current
    if (!g || !s || !look.current) return
    const L = look.current
    const stChanged = factsFor.current.st !== s
    if (stChanged || factsFor.current.model !== modelForRef.current) checkFacts(s)
    // the sections' elements (their classes say how they look; a dragged one draws itself), and the cards' elements
    // that are mounted but hidden (handed over, or waiting to be shown together): the layer draws those
    const frameEls = new Map<string, HTMLElement>()
    const held = new Set<number>()
    for (const el of layer.current?.querySelectorAll<HTMLElement>(
      ':scope > .cv-frame, .cv-card[data-cid]'
    ) ?? []) {
      if (el.dataset.fid) frameEls.set(el.dataset.fid, el)
      else if (el.hasAttribute('data-pic')) held.add(Number(el.dataset.cid))
    }
    const v = visRef.current
    const kNow = vp.get().k
    const q = quickRef.current
    const sel = selRef.current
    // one thing selected is an element (its grips); in a selection of several each is only outlined, drawn here
    const many = sel.size > 1
    const whole = builtFor.current.shape !== shape.current || builtFor.current.frames !== s.frames
    const all = whole || picAll.current
    picAll.current = false
    if (all) pickK.current = kNow
    else if (pickK.current !== kNow) {
      // which exact-size picture is the right one depends on the zoom: the cards that have any are picked again
      pickK.current = kNow
      for (const t of tiers.current) for (const id of t.has.keys()) picDirty.current.add(id)
    }
    const out: FarInstance[] = whole ? [] : base.current
    let i = 0
    for (const f of s.frames) {
      const el = frameEls.get(f.id)
      const fl = frameLook(el ? el.className : frameClass(f, sel.has(`f:${f.id}`)))
      const it: FarInstance = whole ? ({} as FarInstance) : out[i]
      it.x = f.x
      it.y = f.y
      it.w = f.w
      it.h = f.h
      it.radius = fl.radius
      it.fill = fl.fill
      it.ring = fl.ring
      it.ringW = fl.ringW
      it.unit = -1
      it.layer = 0
      it.shadow = false
      it.asleep = false
      it.hidden =
        !!f.stack || !!el?.hasAttribute('data-lift') || (fl.fill[3] === 0 && fl.ringW === 0)
      if (whole) out.push(it)
      else g.patch(i, it)
      i++
    }
    const dirtyPics = picDirty.current
    for (const f of drawn.current) {
      const id = f.card.id
      const it: FarInstance = whole ? ({} as FarInstance) : out[i]
      it.x = f.card.x
      it.y = f.card.y
      it.w = f.w
      it.h = f.h
      it.radius = L.radius
      it.fill = L.cell.cardBg
      it.shadow = true
      it.asleep = !!f.m.asleep
      it.selected = many && sel.has(`c:${id}`)
      it.dim = q.on && !q.hits.has(id)
      it.hidden = v.has(id) && !held.has(id)
      if (all || dirtyPics.has(id)) pickFor(f, kNow, it)
      if (whole) out.push(it)
      else g.patch(i, it)
      i++
    }
    dirtyPics.clear()
    builds.current++
    if (whole) {
      base.current = out
      const n = s.frames.length
      slotOf.current = new Map(
        out.map((_, j) =>
          j < n ? [`f${s.frames[j].id}`, j] : [`c${drawn.current[j - n].card.id}`, j]
        )
      )
      builtFor.current = { shape: shape.current, frames: s.frames }
      g.setInstances(out)
    } else g.flush()
    if (stChanged && landing.current && drag.current === landing.current) {
      drag.current = null
      landing.current = null
    }
    applyGlides(performance.now(), true)
  }

  // ---- pictures: baked a few at a time, nearest the screen first, put in on the frame ----
  const wantAt = useRef(0)
  const wantLater = useRef(0)
  const want = (): void => {
    // nothing baked while the colours are between two kinds; the ease's end reads the look again and asks anew
    if (document.documentElement.hasAttribute('data-kind-ease')) return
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
    const k = view.k
    const cx = (W / 2 - view.x) / k
    const cy = (H / 2 - view.y) / k
    const moving = boardMoving()
    const ratio = dpr()
    const running = baking.current.size - uploads.current.length
    const room = uploads.current.length > 32 ? 0 : BAKING - running
    // the nearest pictures still to make (squared distance from the screen's centre; off screen after all on it)
    const todo = new Nearest<{ id: number; large: boolean }>(Math.max(0, room))
    let any = false
    const dist = (f: Fact): number => {
      const dx = f.card.x + f.w / 2 - cx
      const dy = f.card.y + f.h / 2 - cy
      return dx * dx + dy * dy
    }
    // on screen: exact-size pictures (at rest) and small ones, from the index, not every card
    const shown = new Set<number>()
    for (const b of index.current?.within({ x: -view.x / k, y: -view.y / k, w: W / k, h: H / k }) ??
      []) {
      const f = facts.current.get(b.id)
      if (!f) continue
      shown.add(b.id)
      const d = dist(f)
      // (offered before its small one: of the two, a card's large picture goes first)
      if (!moving && b.w * k * ratio > EXACT_FROM && !hasExact(b.id, f, k)) {
        any = true
        if (!baking.current.has(`L${b.id}`)) todo.offer({ id: b.id, large: true }, d)
      }
      if (smallHas.current.get(b.id) !== f.key) {
        any = true
        if (!baking.current.has(`S${b.id}`)) todo.offer({ id: b.id, large: false }, d)
      }
    }
    // off screen: the cards still without a small picture
    for (const id of missingSmall.current) {
      if (shown.has(id)) continue
      const f = facts.current.get(id)
      if (!f?.able || smallHas.current.get(id) === f.key) {
        missingSmall.current.delete(id)
        continue
      }
      any = true
      if (!baking.current.has(`S${id}`)) todo.offer({ id, large: false }, OFF_SCREEN + dist(f))
    }
    // nothing to do here: not looked at again until something changes
    scanned.current = any ? '' : scan
    for (const t of todo.list) {
      const f = facts.current.get(t.id)!
      const tag = `${t.large ? 'L' : 'S'}${t.id}`
      baking.current.add(tag)
      const area = t.large ? areaOf(f, view.k) : undefined
      const tier = area ? tierFor(area) : null
      const size = tier ? tier.size : SMALL
      const tagKey = t.large ? exact(f, view.k) : f.key
      const gen = lookGen.current
      void bakeCell(
        {
          w: f.w,
          h: f.h,
          snap: f.m.snap,
          favicon: f.m.favicon,
          words: area?.under
            ? { title: f.m.title, site: siteBeside(f.m.title, f.m.site), under: CARD_UNDER }
            : undefined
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
            if (!gg || facts.current.get(t.id)?.key !== f.key || lookGen.current !== gen)
              return drop()
            const pool = tier ? tier.pool : smallPool.current
            const has = tier ? tier.has : smallHas.current
            const sk = `${t.id}|${tagKey}`
            const split = (k: string): [number, string] => {
              const i = k.indexOf('|')
              return [Number(k.slice(0, i)), k.slice(i + 1)]
            }
            // never the slot a card on screen draws from, nor one waiting to be committed
            const keep = (k: string): boolean => {
              if (pendingKeys.current.has(k)) return true
              const [id, rest] = split(k)
              return shown.has(id) && has.get(id) === rest
            }
            let got = pool.take(sk, keep)
            // Every slot is in use on screen (a big screen at a middle zoom shows more cards of this size than the
            // tier starts with): the tier grows, keeping what it holds. Without room the card stayed on its small
            // picture, stretched and blocky, and its picture was made again and thrown away on every look.
            if (!got && tier && tier.n < tier.max) {
              tier.n = Math.min(tier.max, Math.ceil(tier.n * 1.5))
              tier.pool.grow(tier.n)
              got = pool.take(sk, keep)
            }
            if (!got) return drop()
            if (got.evicted !== null) {
              const [id, rest] = split(got.evicted)
              if (has.get(id) === rest) {
                has.delete(id)
                picDirty.current.add(id)
                if (!tier && facts.current.get(id)?.able) missingSmall.current.add(id)
                dirty.current = true
              }
              tier?.area.delete(got.evicted)
            }
            const { unit, layer } = tier
              ? { unit: tier.unit, layer: got.slot }
              : smallSlot(got.slot, SMALL_UNITS)
            // the texture grows as its slots fill (the pools hand out the lowest slot first), in the background
            const cap = tier
              ? tier.n
              : smallCap(facts.current.size, SMALL_UNITS, SMALL_CHUNK, layer)
            gg.put(unit, size, layer, cap, size >= XXL ? 4 : 32, mips)
            drop() // in the texture now (or waiting there for it to grow)
            if (tier && area) tier.area.set(sk, area)
            if (!pending.current.length) pendingSince.current = performance.now()
            pending.current.push({
              tier: tier ? tiers.current.indexOf(tier) : -1,
              id: t.id,
              tagKey,
              unit,
              layer,
              key: sk
            })
            pendingKeys.current.add(sk)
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
    const fitIn = Math.min(1, (sharp.current ? XXL : XL) / Math.max(w, h))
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
        : Math.max(a.w, a.h) <= XL
          ? tiers.current[2]
          : tiers.current[3]
  /** Whether the card has its picture at its size on screen at zoom `k`. */
  const hasExact = (id: number, f: { key: string; w: number; h: number }, k: number): boolean =>
    tierFor(areaOf(f, k)).has.get(id) === exact(f, k)
  /** What an exact-size slot holds when it is right for zoom `k`. */
  const exact = (f: { key: string; w: number; h: number }, k: number): string => {
    const a = areaOf(f, k)
    return `${f.key}@${a.w}x${a.h}${a.under ? '+w' : ''}`
  }

  // ---- drawing ----
  /** The pixel ratio the layer was last sized for. */
  const sizedDpr = useRef(0)
  const sizeTo = (): void => {
    const r = root.current
    if (!node || !r || !gl.current) return
    // another screen (its pixel ratio): every card's exact-size picture is another. Not on a mere change of size: the
    // board's box changes on every frame of its opening and of the sidebar sliding, and each picked every card again
    if (dpr() !== sizedDpr.current) {
      sizedDpr.current = dpr()
      picAll.current = true
    }
    dirty.current = true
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
    // a growing texture copies a few layers a frame (never a stall), and takes over once it has them all
    const growing = g.stepGrowth()
    // a batch of new pictures shows all at once: when nothing more is on its way, or after COMMIT_MS at most; one
    // whose texture is still growing to hold it shows once it has
    if (
      pending.current.length &&
      ((baking.current.size === 0 && uploads.current.length === 0) ||
        performance.now() - pendingSince.current > COMMIT_MS)
    ) {
      const wait: typeof pending.current = []
      for (const q of pending.current) {
        if (!g.drawable(q.unit, q.layer)) {
          wait.push(q)
          continue
        }
        ;(q.tier < 0 ? smallHas.current : tiers.current[q.tier].has).set(q.id, q.tagKey)
        picDirty.current.add(q.id)
        pendingKeys.current.delete(q.key)
        if (q.tier < 0 && facts.current.get(q.id)?.key === q.tagKey)
          missingSmall.current.delete(q.id)
      }
      if (wait.length < pending.current.length) {
        dirty.current = true
        landed.current = true
        needPics.current = true
      }
      pending.current = wait
      // the rest go in the next batch, not one frame at a time (each batch rebuilds the cards' instances)
      if (wait.length) pendingSince.current = performance.now()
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
    noteZoom(v.k)
    g.draw(v, dpr())
    if (
      uploads.current.length ||
      pending.current.length ||
      growing ||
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

  // the cards' models changed (a tab push, a picture, the tab in front): their facts are checked on the next frame
  useLayoutEffect(() => {
    if (!ready || factsFor.current.model === modelForRef.current) return
    dirty.current = true
    schedule()
  })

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
      const still = !boardMoving() && !e.buttons
      // looked up once: each lookup measures the board (a layout, when something changed since the last frame)
      const id = over ? Number(over.dataset.cid) : still ? at(e.clientX, e.clientY) : null
      setHot(id)
      if (!still) return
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
    farBridge.domCandidates = (st0) => {
      if (!gl.current || farBridge.forceDom || factsFor.current.st !== st0) return null
      const out = [...domOnly.current]
      const sel0 = selRef.current
      const one = sel0.size === 1 ? [...sel0][0] : ''
      for (const id of [hoverRef.current, one.startsWith('c:') ? Number(one.slice(2)) : null]) {
        const f = id === null ? undefined : facts.current.get(id)
        if (f?.able) out.push(f.card)
      }
      return out
    }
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
      xl: tiers.current[2].has.size,
      xxl: tiers.current[3].has.size,
      // cards in view big enough for an exact-size picture that do not have one (drawn from a smaller copy)
      inexact: (() => {
        const r = root.current
        const v = vp.get()
        if (!r) return 0
        let n = 0
        for (const b of index.current?.within({
          x: -v.x / v.k,
          y: -v.y / v.k,
          w: r.clientWidth / v.k,
          h: r.clientHeight / v.k
        }) ?? []) {
          const f = facts.current.get(b.id)
          if (f?.able && b.w * v.k * dpr() > EXACT_FROM && !hasExact(b.id, f, v.k)) n++
        }
        return n
      })(),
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
      farBridge.domCandidates = null
      farBridge.mountNow = null
      farBridge.glide = null
      farBridge.dragStart = null
      farBridge.dragMove = null
      farBridge.dragEnd = null
      farBridge.refresh = null
    }
    // the bridge's functions only read refs
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [ready, root, vp, refresh, setVis])

  return { canvas: setNode, ready }
}
