// Live tab streams on canvas cards: which cards stream, how big the capture is, and where the video sits in it.
// Pure so it can be tested; main (tabs.ts) and the board (Canvas.tsx, Cards.tsx) use it.

/** A playing video's picture inside a page, as fractions of the page's viewport (0..1). */
export interface VideoRegion {
  x: number
  y: number
  w: number
  h: number
  /** Width over height of the page's viewport (`innerWidth / innerHeight`), when known. */
  pageAspect?: number
  /** The video's own frames per second as it plays (its speed counted in), when the page could measure it. */
  fps?: number
}

/**
 * How many cards may stream at once: a 4-core/8-thread laptop with 8 GB gets 2, bigger machines 4. Takes the
 * renderer's `navigator` (deviceMemory is Chromium-only, rounded and at most 8, so cores decide above that).
 */
export function streamCap(nav: { hardwareConcurrency?: number; deviceMemory?: number }): number {
  const cores = nav.hardwareConcurrency || 4
  return cores <= 8 || (nav.deviceMemory !== undefined && nav.deviceMemory < 8) ? 2 : 4
}

/** Frames per second asked of every card's stream: motion stays smooth at any size; a small card costs less by
 *  being captured smaller (tierScale), not by dropping frames, which reads as stutter. */
export const STREAM_FPS = 30
/** The most a stream is asked for: a 50 or 60 fps video on a large card (see streamFps). */
export const STREAM_FPS_MAX = 60

/**
 * Frames per second to ask of a card's stream, from its sharpness tier (liveTier, after the budget's drop) and the
 * video's own rate (VideoRegion.fps). Tab capture follows the page's own frames up to this limit (it locks onto a
 * video's cadence), so a 24 or 25 fps video is already captured at its own rate under 30, without judder; only a
 * faster one would be halved. A large card gets that video's full rate; a smaller one stays at 30, which it hardly
 * shows, and costs half as much.
 */
export function streamFps(tier: 0 | 1 | 2, sourceFps?: number): number {
  return tier === 2 && sourceFps !== undefined && sourceFps > STREAM_FPS + 5
    ? STREAM_FPS_MAX
    : STREAM_FPS
}

/** Whether a video's measured rate changed enough to ask a different rate of its stream. */
export function sameStreamRate(a?: number, b?: number): boolean {
  return streamFps(2, a) === streamFps(2, b)
}

/** A card narrower than this share of the window is not streamed at all: it keeps its last frame. */
export const MIN_LIVE_SHARE = 0.12
/** Shares of the window where a card's stream steps up a tier (see tierScale). */
const TIER_AT = [0.2, 0.35] as const
/** A tier is left downwards only below this much of its threshold, so a zoom near one does not flip it back and forth. */
const TIER_DOWN = 0.8

/**
 * How sharp a card's stream is, from how much of the window's width it takes (`share`) and the tier it has now
 * (null: none yet): 0 and 1 are captured below the card's full pixel size, 2 at it (see tierScale). Every frame is
 * copied to the board, so a small card's frames are made smaller. Up at once, down only clearly below (TIER_DOWN).
 */
export function liveTier(share: number, cur: 0 | 1 | 2 | null): 0 | 1 | 2 {
  const want = share >= TIER_AT[1] ? 2 : share >= TIER_AT[0] ? 1 : 0
  if (cur === null || want >= cur) return want
  // going down: only past the lower edge of the current tier, by the margin
  return share < TIER_AT[cur - 1] * TIER_DOWN ? want : cur
}

/** How much of the card's own pixel size a tier captures (see liveTier): a small card hardly shows the difference. */
export function tierScale(tier: 0 | 1 | 2): number {
  return tier === 2 ? 1 : tier === 1 ? 0.8 : 0.6
}

/** The whole page, for a tab in a call: its people are many videos, not one to crop to. */
export const WHOLE_PAGE: VideoRegion = { x: 0, y: 0, w: 1, h: 1 }

/**
 * The tabs that stream now: tabs in a call (using the camera, microphone or screen) and playing (or muted) tabs
 * whose card is on screen, not the one open in the preview (its real page is shown then), none while zoomed out to
 * dots, at most `cap`: calls first, then the ones making sound.
 */
export function pickStreams(o: {
  tabs: Array<{ id: number; audible: boolean; muted: boolean; call?: boolean }>
  onScreen: ReadonlySet<number>
  open: number | null
  zoomedOut: boolean
  cap: number
  /**
   * Each card's width on screen (px) and the window's: a card under MIN_LIVE_SHARE of it is too small to be worth a
   * stream (a call still streams: its people matter at any size), and the larger cards come first.
   */
  cardPx?: ReadonlyMap<number, number>
  screenW?: number
}): number[] {
  if (o.zoomedOut || o.cap <= 0) return []
  const rank = (t: { audible: boolean; muted: boolean; call?: boolean }): number =>
    t.call ? 2 : t.audible && !t.muted ? 1 : 0
  const px = (id: number): number => o.cardPx?.get(id) ?? Infinity
  const big = (t: { id: number; call?: boolean }): boolean =>
    !!t.call || !o.screenW || px(t.id) >= o.screenW * MIN_LIVE_SHARE
  return o.tabs
    .filter(
      (t) => (t.call || t.audible || t.muted) && t.id !== o.open && o.onScreen.has(t.id) && big(t)
    )
    .sort((a, b) => rank(b) - rank(a) || px(b.id) - px(a.id))
    .slice(0, o.cap)
    .map((t) => t.id)
}

const STEP = 160
const MIN_W = 320
const MAX_W = 1280

/**
 * Width to capture the page at, so the video part of it is about as sharp as the card shows it and no sharper.
 * Rounded up to steps of 160 px so zooming the board does not restart the stream on every frame.
 */
export function captureWidth(cardPx: number, dpr: number, regionW: number): number {
  const need = (cardPx * dpr) / Math.max(regionW, 0.2)
  return Math.min(MAX_W, Math.max(MIN_W, Math.ceil(need / STEP) * STEP))
}

/**
 * The page script's answer, checked (the page could return anything): [left, top, width, height] of the <video>
 * element, the viewport size and the video's own size, all in CSS px. The picture sits letterboxed inside the
 * element (object-fit: contain), so the region is that picture, clipped to the viewport. A ninth number, when
 * there, is the video's frame rate (0: not measured). Null when there is no usable video (absent, tiny, off screen).
 */
export function videoRegion(raw: unknown): VideoRegion | null {
  if (!Array.isArray(raw) || (raw.length !== 8 && raw.length !== 9)) return null
  if (!raw.every((n) => typeof n === 'number' && Number.isFinite(n))) return null
  const [left, top, width, height, vw, vh, iw, ih, fps = 0] = raw as number[]
  if (width <= 0 || height <= 0 || vw <= 0 || vh <= 0 || iw <= 0 || ih <= 0) return null
  const aspect = iw / ih
  const cw = Math.min(width, height * aspect)
  const ch = cw / aspect
  const x0 = Math.max(0, left + (width - cw) / 2)
  const y0 = Math.max(0, top + (height - ch) / 2)
  const x1 = Math.min(vw, left + (width + cw) / 2)
  const y1 = Math.min(vh, top + (height + ch) / 2)
  const r: VideoRegion = {
    x: x0 / vw,
    y: y0 / vh,
    w: (x1 - x0) / vw,
    h: (y1 - y0) / vh,
    pageAspect: vw / vh
  }
  if (fps > 0) r.fps = Math.min(fps, 240)
  // a thumbnail-sized or mostly hidden video is not worth a stream
  return r.w > 0 && r.h > 0 && r.w * r.h >= 0.02 ? r : null
}

/**
 * Lay out the stream so only the video shows, whole, centered in the card (letterboxed): `clip` is the box the
 * video fills, in % of the card; `video` is the whole page frame inside that box, in % of the box.
 * When Chromium's tab capture frame (`frameAspect`) differs from the page's viewport (`r.pageAspect`), the page sits
 * letterboxed or pillarboxed inside the stream frame, and `video` accounts for those bars so only the video shows.
 */
export function fitRegion(
  r: VideoRegion,
  frameAspect: number,
  boxAspect: number
): {
  clip: { w: number; h: number }
  video: { x: number; y: number; w: number; h: number }
} {
  const pageAspect = r.pageAspect && r.pageAspect > 0 ? r.pageAspect : frameAspect
  const pw = frameAspect > pageAspect ? pageAspect / frameAspect : 1
  const ph = frameAspect > pageAspect ? 1 : frameAspect / pageAspect
  const px = (1 - pw) / 2
  const py = (1 - ph) / 2
  const rx = px + r.x * pw
  const ry = py + r.y * ph
  const rw = r.w * pw
  const rh = r.h * ph
  const regionAspect = (r.w * pageAspect) / r.h
  const clip =
    regionAspect > boxAspect
      ? { w: 100, h: (boxAspect / regionAspect) * 100 }
      : { w: (regionAspect / boxAspect) * 100, h: 100 }
  return {
    clip,
    video: { x: (-rx / rw) * 100, y: (-ry / rh) * 100, w: 100 / rw, h: 100 / rh }
  }
}

/**
 * Run in the tab's page: the biggest playing <video> in view, for `videoRegion`. Main frame only; a video inside
 * a cross-site frame is not found, and that card keeps its picture. Clips to any `overflow: hidden | clip` ancestor
 * (such as YouTube's player container) so surrounding page content never leaks into the crop.
 *
 * Asked every second or so for as long as a card streams, so the costly part is remembered in the page between
 * asks: which ancestors clip and how the video fits, looked up again only when the video changed size or parent (a
 * layout change, such as theatre mode) or every tenth ask. Its frame rate is measured once per video, size (a
 * site's lower qualities can have half the frames of its higher ones) and speed, from the media time between a few
 * of its frames (each is one frame's duration on), and the answer waits for that at most a quarter of a second.
 */
export const VIDEO_RECT_SCRIPT = `(() => {
  const K = Symbol.for('panes.videoRect')
  let st = window[K]
  if (!st) {
    st = { fit: new WeakMap(), rate: new WeakMap() }
    try { Object.defineProperty(window, K, { value: st }) } catch { /* a frozen window: nothing kept */ }
  }
  let best = null, area = 0, bestVideo = null
  for (const v of document.querySelectorAll('video')) {
    if (v.paused || v.readyState < 2 || !v.videoWidth || !v.videoHeight) continue
    const r = v.getBoundingClientRect()
    if (r.width <= 0 || r.height <= 0) continue
    const rw = Math.round(r.width), rh = Math.round(r.height)
    let c = st.fit.get(v)
    if (!c || c.parent !== v.parentElement || c.w !== rw || c.h !== rh || ++c.uses > 10) {
      const clips = []
      for (let p = v.parentElement; p && p !== document.body && p !== document.documentElement; p = p.parentElement) {
        const s = getComputedStyle(p)
        if (/(hidden|clip)/.test(s.overflowX + s.overflowY)) clips.push(p)
      }
      c = { parent: v.parentElement, w: rw, h: rh, uses: 0, fit: getComputedStyle(v).objectFit, clips }
      st.fit.set(v, c)
    }
    const fit = c.fit
    const ar = v.videoWidth / v.videoHeight
    const cw = fit === 'cover' || fit === 'fill' ? r.width : Math.min(r.width, r.height * ar)
    const ch = fit === 'cover' || fit === 'fill' ? r.height : cw / ar
    let x0 = r.left + (r.width - cw) / 2
    let y0 = r.top + (r.height - ch) / 2
    let x1 = x0 + cw
    let y1 = y0 + ch
    for (const p of c.clips) {
      const pr = p.getBoundingClientRect()
      x0 = Math.max(x0, pr.left)
      y0 = Math.max(y0, pr.top)
      x1 = Math.min(x1, pr.right)
      y1 = Math.min(y1, pr.bottom)
    }
    const vx0 = Math.max(0, x0), vy0 = Math.max(0, y0)
    const vx1 = Math.min(innerWidth, x1), vy1 = Math.min(innerHeight, y1)
    const w = vx1 - vx0, h = vy1 - vy0
    const a = Math.max(0, w) * Math.max(0, h)
    if (a > area) {
      area = a
      bestVideo = v
      best = [vx0, vy0, w, h, innerWidth, innerHeight, w, h]
    }
  }
  if (!best) return null
  const v = bestVideo
  const known = st.rate.get(v)
  if (known && known.src === v.currentSrc && known.size === v.videoWidth && known.speed === v.playbackRate) {
    return [...best, known.fps]
  }
  if (!v.requestVideoFrameCallback) return [...best, 0]
  return new Promise((done) => {
    const timer = setTimeout(() => done([...best, 0]), 250)
    let last = -1, gap = Infinity, n = 0
    const step = (now, m) => {
      if (last >= 0 && m.mediaTime > last) gap = Math.min(gap, m.mediaTime - last)
      last = m.mediaTime
      if (++n < 4) return void v.requestVideoFrameCallback(step)
      const fps = gap < Infinity ? v.playbackRate / gap : 0
      if (fps > 0) st.rate.set(v, { src: v.currentSrc, size: v.videoWidth, speed: v.playbackRate, fps })
      clearTimeout(timer)
      done([...best, fps])
    }
    v.requestVideoFrameCallback(step)
  })
})()`

/**
 * The capture width to keep, given the one running (`cur`, 0 for none) and the one the card asks for now. A new
 * size restarts the stream (the card shows its picture for a moment), so it only changes when it must: the card
 * needs it sharper, or it has shrunk to half or less (then the larger capture is work wasted). Zooming a little either
 * way keeps the stream as it is.
 */
export function keepCapture(cur: number, want: number): number {
  if (cur <= 0 || want <= 0) return want
  return want > cur || want <= cur / 2 ? want : cur
}
