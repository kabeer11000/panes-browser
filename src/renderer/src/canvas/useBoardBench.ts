import { useEffect, type Dispatch, type SetStateAction, type RefObject } from 'react'
import { type CanvasState, type Viewport } from '@shared/ai/canvas'
import type { TabInfo } from '@shared/types'
import { NO_ATTENTION } from '@shared/attention'
import { addBlock, addShape, SHAPE_KINDS } from '@shared/ai/canvasMarks'
import type { AskApi } from './useAsk'
import { type Pos, benchThumbs } from './boardShared'

/** DEV only: a way to measure with 150 tabs. */
export function useBoardBench({
  setBench,
  vp,
  runTidy,
  runRef,
  askerRef,
  runToolRef,
  undo,
  edit,
  stRef,
  firstMsRef,
  root
}: {
  setBench: Dispatch<SetStateAction<TabInfo[]>>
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
  runTidy: (rearrange?: boolean) => Promise<void>
  runRef: RefObject<(query: string) => void>
  askerRef: RefObject<AskApi>
  runToolRef: RefObject<(name: string, args: unknown) => Promise<string>>
  undo: (steps?: number) => string | null
  edit: (
    fn: (s: CanvasState) => CanvasState,
    o?: { flip?: boolean; stagger?: boolean; off?: Pos; undo?: string; merge?: boolean }
  ) => boolean
  stRef: RefObject<CanvasState | null>
  firstMsRef: RefObject<number | null>
  root: RefObject<HTMLDivElement | null>
}): void {
  useEffect(() => {
    if (!import.meta.env.DEV) return
    const w = window as unknown as Record<string, unknown>
    w.__canvasBench = {
      fake: async (n: number): Promise<void> => {
        const out: TabInfo[] = []
        for (let i = 0; i < n; i++) {
          const id = 1_000_000 + i
          out.push({
            id,
            url: `https://site${i % 17}.example/page${i}`,
            title: `Benchmark page ${i} about topic ${i % 9}`,
            usedAt: Date.now() - i * 10 * 60_000,
            openedAt: 0,
            favicon: null,
            loading: false,
            private: false,
            tor: false,
            pinned: false,
            capture: { camera: false, mic: false, screen: false },
            groupId: null,
            pip: false,
            unloaded: false,
            audible: false,
            muted: false,
            attention: NO_ATTENTION,
            aiTitle: null,
            bookmarked: false,
            canGoBack: false,
            canGoForward: false
          })
          const c = new OffscreenCanvas(480, 300)
          const g = c.getContext('2d')!
          g.fillStyle = `hsl(${(i * 37) % 360} 40% 45%)`
          g.fillRect(0, 0, 480, 300)
          g.fillStyle = '#fff8'
          for (let j = 0; j < 12; j++) g.fillRect(24, 24 + j * 22, 300 - ((i * j) % 120), 12)
          const blob = await c.convertToBlob({ type: 'image/jpeg', quality: 0.7 })
          benchThumbs[id] = URL.createObjectURL(blob)
        }
        setBench(out)
      },
      pan: (dx: number, dy: number) => vp.panBy(dx, dy),
      zoom: (f: number, x: number, y: number) => vp.zoomAt(f, x, y),
      view: () => vp.get(),
      set: (v: Viewport) => vp.set(v),
      tidy: () => runTidy(true),
      prompt: (q: string) => runRef.current(q),
      ask: (q: string) => askerRef.current.ask(q),
      tool: (n: string, a: unknown) => runToolRef.current(n, a),
      undo: () => undo(),
      /** n shapes and blocks spread over the board, in one step (to measure). */
      shapes: (n: number) =>
        edit((s0) => {
          let s1 = s0
          for (let i = 0; i < n; i++) {
            const x = (i % 20) * 220
            const y = Math.floor(i / 20) * 160 + 2000
            const r =
              i % 10 === 9
                ? addBlock(s1, 'checklist', { x, y })
                : addShape(
                    s1,
                    SHAPE_KINDS[i % SHAPE_KINDS.length],
                    { x, y },
                    { x: x + 180, y: y + 110 },
                    { text: i % 3 ? `Step ${i}` : '', fill: i % 8 }
                  )
            if (r) s1 = r.state
          }
          return s1
        }),
      // every card out of its section, spread about: a board for Tidy to arrange
      scatter: () =>
        edit((s0) => ({
          ...s0,
          frames: [],
          cards: s0.cards.map((c, i) => ({
            ...c,
            frame: null,
            manual: false,
            x: (i * 733) % 4200,
            y: (i * 397) % 2600
          }))
        })),
      state: () => stRef.current,
      firstMs: () => firstMsRef.current,
      mounted: () => root.current?.querySelectorAll('[data-cid]').length ?? 0,
      cards: () => stRef.current?.cards.length ?? 0
    }
    return () => {
      delete w.__canvasBench
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])
}
