import { flushSync } from 'react-dom'
import { boundsOf, fitView, type CanvasState, type Viewport } from '@shared/ai/canvas'
import type { TabInfo } from '@shared/types'
import { boardDigest } from '@shared/ai/canvasDigest'
import { addPreset, PRESETS, presetAsk, presetBox, type PresetId } from '@shared/ai/canvasPresets'
import { contentBoxes } from '@shared/ai/canvasMarks'
import type { RefObject } from 'react'
import type { AskApi } from './useAsk'
import { type Phase, type Pos, BAR_ROOM } from './boardShared'

/** Exporting: a picture or PDF of the whole board, or a Markdown digest. */
export function useBoardExport({
  stRef,
  root,
  phaseRef,
  privateNow,
  toastNow,
  tabsRef,
  vp,
  selRef,
  setSel,
  size,
  edit,
  chatReadyRef,
  asker
}: {
  stRef: RefObject<CanvasState | null>
  root: RefObject<HTMLDivElement | null>
  phaseRef: RefObject<Phase>
  privateNow: () => boolean
  toastNow: (text: string, undo?: () => void, label?: string) => void
  tabsRef: RefObject<TabInfo[]>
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
  selRef: RefObject<Set<string>>
  setSel: (s: Set<string>) => void
  size: () => { w: number; h: number }
  edit: (
    fn: (s: CanvasState) => CanvasState,
    o?: { flip?: boolean; stagger?: boolean; off?: Pos; undo?: string; merge?: boolean }
  ) => boolean
  chatReadyRef: RefObject<boolean>
  asker: AskApi
}): {
  exportBoard: (kind: 'png' | 'pdf' | 'md') => Promise<void>
  applyPreset: (id: PresetId, topic: string) => void
} {
  const exportBoard = async (kind: 'png' | 'pdf' | 'md'): Promise<void> => {
    const s0 = stRef.current
    const el = root.current
    if (!s0 || !el || phaseRef.current !== 'open') return
    if (privateNow()) return toastNow('Nothing is exported from a private window')
    const name = 'Canvas board'
    if (kind === 'md') {
      const text = boardDigest(
        s0,
        tabsRef.current.map((t) => ({
          id: t.id,
          url: t.url,
          title: t.aiTitle ?? t.title,
          private: t.private || t.tor
        })),
        name
      )
      if (await window.api.canvas.saveFile({ kind, name, text })) toastNow('Saved the digest')
      return
    }
    // the whole board, fitted, with nothing of the canvas's own controls over it
    const before = vp.get()
    const was = selRef.current
    flushSync(() => setSel(new Set()))
    el.classList.add('exporting')
    const { w, h } = size()
    vp.set(fitView(boundsOf(contentBoxes(s0)), w, h - BAR_ROOM, 32, 2))
    await new Promise((r) => setTimeout(r, 450)) // cards that came into view draw their pictures
    const r = el.getBoundingClientRect()
    const data = await window.api.canvas.capture({
      x: r.left,
      y: r.top,
      width: r.width,
      height: r.height
    })
    el.classList.remove('exporting')
    vp.set(before)
    setSel(was)
    if (!data) return toastNow('Could not take a picture of the board')
    if (await window.api.canvas.saveFile({ kind, name, data }))
      toastNow(kind === 'pdf' ? 'Saved the PDF' : 'Saved the picture')
  }
  const applyPreset = (id: PresetId, topic: string): void => {
    const s0 = stRef.current
    if (!s0) return
    const v = vp.get()
    const near = { x: (size().w * 0.2 - v.x) / v.k, y: (size().h * 0.3 - v.y) / v.k }
    const made = addPreset(s0, id, near)
    edit(() => made.state, { flip: true, undo: `Added the ${PRESETS[id].label} board` })
    const b = presetBox(made.state, made.ids)
    if (b) vp.animateTo(fitView(b, size().w, size().h - BAR_ROOM, 80, 1), 460)
    if (!topic.trim())
      return toastNow(`Type a topic after "${PRESETS[id].label}" to have it filled`)
    if (!chatReadyRef.current || privateNow())
      return toastNow('Turn on AI to have the sections filled')
    const frames = made.state.frames.filter((f) => made.ids.includes(f.id))
    asker.ask(presetAsk(id, topic, frames))
  }
  return { exportBoard, applyPreset }
}
