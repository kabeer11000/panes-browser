import { useEffect, useRef, useState } from 'react'
import { CARD_H, CARD_W } from '@shared/ai/canvas'
import {
  captureWidth,
  fitRegion,
  keepCapture,
  liveTier,
  sameStreamRate,
  STREAM_FPS,
  streamFps,
  tierScale,
  WHOLE_PAGE,
  type VideoRegion
} from '@shared/ai/tabStream'
import { onBoardMotion } from './boardMotion'
import { budgetTier, liveBudget } from '@shared/strain'
import { useStrain } from './strain'

/** How often the video's place in the page is asked again (theatre mode, scrolling): often at first and after
 * it moved, less once it has stayed put a while (each ask runs a script in the page). */
const REGION_MS = 1000
const REGION_SLOW_MS = 2500
/** And once it has stayed put a good while longer (a parked page's video rarely moves without a new video). */
const REGION_IDLE_MS = 5000
/** Unchanged answers in a row before the asking slows down, and before it slows down again. */
const STEADY = 4
const IDLE = 12
/** The frame rate a stream drops to while the board moves: its video holds a still frame then anyway. */
const MOVING_FPS = 1
const SIDES = ['x', 'y', 'w', 'h'] as const

function stop(s: MediaStream): void {
  for (const t of s.getTracks()) t.stop()
}

/**
 * Change a running capture's frame rate without restarting it (a restart shows the card's picture for a moment). The
 * size limits go along, since new constraints replace the old ones whole.
 */
function setRate(
  v: HTMLVideoElement,
  c: { width: number; height: number; fps: number } | null,
  fps: number
): void {
  const track = v.srcObject instanceof MediaStream ? v.srcObject.getVideoTracks()[0] : undefined
  if (!track || !c || track.readyState !== 'live') return
  void track
    .applyConstraints({
      width: { max: c.width },
      height: { max: c.height },
      frameRate: { max: fps }
    })
    .catch(() => undefined)
}

/** The frame on screen in `v`, cut to what the card shows of it (`f`: fitRegion's answer), as a small JPEG. */
function grabStill(
  v: HTMLVideoElement | HTMLCanvasElement,
  f: ReturnType<typeof fitRegion>
): string | null {
  const vw = v instanceof HTMLVideoElement ? v.videoWidth : v.width
  const vh = v instanceof HTMLVideoElement ? v.videoHeight : v.height
  if (!vw || !vh || f.video.w <= 0 || f.video.h <= 0) return null
  const sx = Math.max(0, (-f.video.x / f.video.w) * vw)
  const sy = Math.max(0, (-f.video.y / f.video.h) * vh)
  const sw = Math.min(vw - sx, (100 / f.video.w) * vw)
  const sh = Math.min(vh - sy, (100 / f.video.h) * vh)
  if (sw < 2 || sh < 2) return null
  const scale = Math.min(1, 640 / sw)
  const c = document.createElement('canvas')
  c.width = Math.round(sw * scale)
  c.height = Math.round(sh * scale)
  const g = c.getContext('2d')
  if (!g) return null
  g.drawImage(v, sx, sy, sw, sh, 0, 0, c.width, c.height)
  try {
    return c.toDataURL('image/jpeg', 0.82)
  } catch {
    return null
  }
}

/**
 * A playing tab, live on its card: the tab's own page streamed (tab capture, video only, so the sound stays in the
 * tab and is never doubled), cropped to the video playing in it. A tab with no playing video in view is not
 * streamed: the card keeps its picture and its media controls.
 */
export function LiveTab({
  id,
  cardPx,
  cardAspect = CARD_W / CARD_H,
  onAspect,
  onStill,
  whole = false
}: {
  id: number
  cardPx: number
  cardAspect?: number
  site?: string
  title?: string
  onAspect?: (id: number, aspect: number) => void
  /** The last frame shown, when the stream stops (the tab paused or left the screen): the card keeps it. */
  onStill?: (id: number, src: string) => void
  /** Show the whole page, not the video in it (a call). Fixed for the component's life: key it by this. */
  whole?: boolean
}): React.JSX.Element | null {
  const video = useRef<HTMLVideoElement>(null)
  // A tab drawn off screen (Settings, Draw pages inside the window) needs no capture: its own frames are drawn into a
  // canvas here (preload/osr.ts), the same GPU textures it is drawn with anywhere else, without a copy
  const [osr] = useState(() => !!window.api.isOffscreenTab?.(id))
  // a state, not a ref: the canvas is only there once the video's place is known, and the effect below waits for it
  const [canvas, setCanvas] = useState<HTMLCanvasElement | null>(null)
  // while the board moves the video holds its frame and the capture drops to a frame a second (it keeps running,
  // so it carries on at once at its own rate as the board settles), and it is not resized, restarted or started:
  // that waits for the board to settle (boardMoving)
  const moving = useRef(false)
  const [boardMoving, setBoardMoving] = useState(false)
  /** The running capture's size and frame rate, to put back after the board moved. */
  const capture = useRef<{ width: number; height: number; fps: number } | null>(null)
  useEffect(
    () =>
      onBoardMotion((m) => {
        moving.current = m
        const v = video.current
        if (v?.srcObject && !osr) {
          if (m) {
            v.pause()
            setRate(v, capture.current, MOVING_FPS)
          } else {
            setRate(v, capture.current, capture.current?.fps ?? STREAM_FPS)
            void v.play().catch(() => undefined)
          }
        }
        setBoardMoving(m)
      }),
    [osr]
  )
  const [region, setRegion] = useState<VideoRegion | null>(whole ? WHOLE_PAGE : null)
  const [streamAspect, setStreamAspect] = useState<number | null>(null)
  // The crop comes from the page's answer: the stream shows only once it has a frame and an answer asked after the
  // stream began, so a player that moved (scrolled, theatre mode, reflowed) never shows the page around it.
  const [hasFrame, setHasFrame] = useState(false)
  const [freshRegion, setFreshRegion] = useState(whole)
  const startedAt = useRef(Infinity)
  const fitRef = useRef<ReturnType<typeof fitRegion> | null>(null)
  const onStillRef = useRef(onStill)
  /** Ask the page where its video is now (set by the asking effect; the stream calls it the moment it starts). */
  const askNow = useRef<() => void>(() => undefined)
  const lastRegion = useRef<VideoRegion | null>(null)
  useEffect(() => {
    onStillRef.current = onStill
  })
  const on = hasFrame && freshRegion

  useEffect(() => {
    if (whole) return // the whole page: nothing to look for
    let dead = false
    let steady = 0
    let timer = 0
    const ask = (): void => {
      // not while the board moves (each ask runs a script in the page): again once it settles
      if (moving.current) {
        window.clearTimeout(timer)
        timer = window.setTimeout(ask, REGION_MS)
        return
      }
      const askedAt = performance.now()
      window.clearTimeout(timer)
      // optional: a renderer hot-reloaded over an older preload has no such call
      void window.api.canvas
        .videoRegion?.(id)
        ?.then((r) => {
          if (dead) return
          if (r && askedAt >= startedAt.current) setFreshRegion(true)
          // keep the same object when nothing moved, so the layout does not churn
          const was = lastRegion.current
          const same =
            !!r &&
            !!was &&
            SIDES.every((k) => Math.abs(r[k] - was[k]) < 0.002) &&
            Math.abs((r.pageAspect ?? 0) - (was.pageAspect ?? 0)) < 0.002 &&
            sameStreamRate(r.fps, was.fps)
          steady = same ? steady + 1 : 0
          if (!same) {
            lastRegion.current = r
            setRegion(r)
          }
        })
        .catch(() => undefined)
        .finally(() => {
          if (dead) return
          window.clearTimeout(timer)
          timer = window.setTimeout(
            ask,
            steady >= IDLE ? REGION_IDLE_MS : steady >= STEADY ? REGION_SLOW_MS : REGION_MS
          )
        })
    }
    askNow.current = () => {
      steady = 0
      ask()
    }
    ask()
    // and once more shortly after streaming begins, in case main resized the hidden tab view, reflowing the player
    const t1 = window.setTimeout(() => askNow.current(), 300)
    return () => {
      dead = true
      askNow.current = () => undefined
      window.clearTimeout(t1)
      window.clearTimeout(timer)
    }
  }, [id, whole])

  // how sharp: a card taking little of the window is captured below its full size (liveTier), at full frame rate
  const [tier, setTier] = useState<0 | 1 | 2 | null>(null)
  const nextTier = liveTier(cardPx / Math.max(1, window.innerWidth), tier)
  // the size the card asks for now, and the one captured: changed only when it must (keepCapture), never mid-move
  // as the computer strains, streams give up sharpness first, then frames (see liveBudget); a large card unstrained
  // follows a fast video's own rate (streamFps)
  const strain = useStrain()
  const shownTier = budgetTier(nextTier, liveBudget(strain, 1, STREAM_FPS).tierDrop)
  const budget = liveBudget(strain, 1, streamFps(shownTier, region?.fps))
  const want = region
    ? captureWidth(cardPx, (window.devicePixelRatio || 1) * tierScale(shownTier), region.w)
    : 0
  const [width, setWidth] = useState(0)
  const nextWidth = keepCapture(width, want)
  const [fpsWant, setFpsWant] = useState(budget.fps)
  if (!boardMoving && (nextWidth !== width || nextTier !== tier || budget.fps !== fpsWant)) {
    setWidth(nextWidth)
    setTier(nextTier)
    setFpsWant(budget.fps)
  }
  const fps = tier === null ? 0 : fpsWant
  const fallbackAr =
    typeof window !== 'undefined' && window.innerWidth > 0 && window.innerHeight > 0
      ? Math.max(800, window.innerWidth) / Math.max(600, window.innerHeight)
      : 16 / 10
  const pageAr = region?.pageAspect && region.pageAspect > 0 ? region.pageAspect : fallbackAr
  useEffect(() => {
    if (!region || !onAspect) return
    const ar = (region.w * pageAr) / region.h
    if (Number.isFinite(ar) && ar > 0.25 && ar < 4) onAspect(id, ar)
  }, [id, region, pageAr, onAspect])
  const height = width ? Math.max(180, Math.round(width / pageAr / 2) * 2) : 0
  // drawn off screen: shown once the first frame is in its canvas (the preload marks it)
  useEffect(() => {
    const c = canvas
    if (!osr || !c) return
    const seen = (): void => {
      if (!c.hasAttribute('data-osr-drawn')) return
      startedAt.current = Math.min(startedAt.current, performance.now())
      setStreamAspect(c.width && c.height ? c.width / c.height : null)
      setHasFrame(true)
      askNow.current()
    }
    startedAt.current = performance.now()
    const mo = new MutationObserver(seen)
    mo.observe(c, { attributes: true, attributeFilter: ['data-osr-drawn'] })
    seen()
    return () => {
      mo.disconnect()
      const f = fitRef.current
      const still = f && c.width ? grabStill(c, f) : null
      if (still) onStillRef.current?.(id, still)
      setHasFrame(false)
    }
  }, [id, osr, canvas])
  useEffect(() => {
    const v = video.current
    if (osr || !width || !height || !fps || !v) return
    let dead = false
    let stream: MediaStream | null = null
    void (async () => {
      const source = await window.api.canvas.streamSource?.(id)
      if (!source || dead) return
      // Chromium's tab capture takes the legacy `mandatory` form only; the id is bound to this page by main.
      const s = await navigator.mediaDevices.getUserMedia({
        audio: false,
        video: {
          mandatory: {
            chromeMediaSource: 'tab',
            chromeMediaSourceId: source,
            maxWidth: width,
            maxHeight: height,
            maxFrameRate: fps
          }
        }
      } as unknown as MediaStreamConstraints)
      if (dead) return stop(s) // unmounted while it was being opened: no track is left running
      stream = s
      capture.current = { width, height, fps }
      startedAt.current = performance.now()
      if (!whole) setFreshRegion(false)
      // the tab closed or its page went away: back to the picture
      s.getVideoTracks()[0]?.addEventListener('ended', () => setHasFrame(false))
      v.srcObject = s
      if (moving.current) setRate(v, capture.current, MOVING_FPS) // opened as the board began to move
      void v.play().catch(() => undefined)
      // where the video is, asked now that the stream runs: it shows as soon as both are in, not at the next tick
      askNow.current()
    })().catch(() => undefined)
    return () => {
      dead = true
      const f = fitRef.current
      const still = f && v.readyState >= 2 ? grabStill(v, f) : null
      if (still) onStillRef.current?.(id, still)
      if (stream) stop(stream)
      capture.current = null
      v.srcObject = null
      startedAt.current = Infinity
      setHasFrame(false)
    }
  }, [id, width, height, fps, whole, osr])

  const f = region
    ? fitRegion(
        region.pageAspect ? region : { ...region, pageAspect: pageAr },
        streamAspect ?? pageAr,
        cardAspect
      )
    : null
  useEffect(() => {
    fitRef.current = f
  })
  if (!f) return null
  const updateAspect = (el: HTMLVideoElement): void => {
    if (el.videoWidth && el.videoHeight) setStreamAspect(el.videoWidth / el.videoHeight)
  }
  return (
    <div className={'cv-live' + (on ? ' on' : '')} aria-hidden="true">
      <div className="cv-live-clip" style={{ width: `${f.clip.w}%`, height: `${f.clip.h}%` }}>
        {osr && (
          <canvas
            ref={setCanvas}
            data-osr-tab={id}
            data-osr-passive=""
            style={{
              left: `${f.video.x}%`,
              top: `${f.video.y}%`,
              width: `${f.video.w}%`,
              height: `${f.video.h}%`
            }}
          />
        )}
        <video
          ref={video}
          hidden={osr}
          muted
          playsInline
          disablePictureInPicture
          style={{
            left: `${f.video.x}%`,
            top: `${f.video.y}%`,
            width: `${f.video.w}%`,
            height: `${f.video.h}%`
          }}
          onLoadedMetadata={(e) => updateAspect(e.currentTarget)}
          onLoadedData={(e) => {
            updateAspect(e.currentTarget)
            setHasFrame(true)
            if (!freshRegion) askNow.current()
          }}
          onPlaying={(e) => {
            updateAspect(e.currentTarget)
            setHasFrame(true)
          }}
          onResize={(e) => updateAspect(e.currentTarget)}
        />
      </div>
    </div>
  )
}
