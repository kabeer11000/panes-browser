import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  type RefObject,
  type Dispatch,
  type SetStateAction
} from 'react'
import { cardBox, type CanvasState, type TabLite, type Viewport } from '@shared/ai/canvas'
import type { TabInfo } from '@shared/types'
import { landingCard } from '@shared/landing'
import { type Tool } from './Toolbar'
import type { Phase } from './boardShared'

/** Small shared pieces: phase and selection setters, the bars, the tabs as the layout sees them, the board size. */
export function useBoardBasics({
  phaseRef,
  setPhaseState,
  selRef,
  setSelState,
  shutRef,
  toolRef,
  setTool,
  stRef,
  tabsRef,
  root,
  headingRef
}: {
  phaseRef: RefObject<Phase>
  setPhaseState: Dispatch<SetStateAction<Phase>>
  selRef: RefObject<Set<string>>
  setSelState: Dispatch<SetStateAction<Set<string>>>
  shutRef: RefObject<() => void>
  toolRef: RefObject<Tool>
  setTool: Dispatch<SetStateAction<Tool>>
  stRef: RefObject<CanvasState | null>
  tabsRef: RefObject<TabInfo[]>
  root: RefObject<HTMLDivElement | null>
  headingRef: RefObject<(v: Viewport) => void>
}): {
  size: () => { w: number; h: number }
  lite: () => TabLite[]
  setPhase: (p: Phase) => void
  setSel: (s: Set<string>) => void
  setToolBoth: (t: Tool) => void
  rootRect: RefObject<{ left: number; top: number; w: number; h: number }>
  measureRoot: () => void
  shutBar: () => void
  barShut: Set<string> | null
} {
  const setPhase = useCallback(
    (p: Phase): void => {
      phaseRef.current = p
      setPhaseState(p)
    },
    [phaseRef, setPhaseState]
  )
  const setSel = useCallback(
    (s: Set<string>): void => {
      // nothing selected, nothing selected: no new set, so the board does not render again (a right-click or a press
      // on the empty board cleared an empty selection, and the whole board rendered in the click)
      if (s.size === 0 && selRef.current.size === 0) return
      selRef.current = s
      setSelState(s)
    },
    [selRef, setSelState]
  )
  // The frame's popover closes once the board moves or anything is dragged, and stays closed for that selection:
  // clicking the frame again (a new selection) brings it back.
  const [barShut, setBarShut] = useState<Set<string> | null>(null)
  const shutBar = (): void => {
    if ([...selRef.current].some((k) => k[0] === 'f')) setBarShut(selRef.current)
  }
  useLayoutEffect(() => {
    shutRef.current = shutBar
  })
  const setToolBoth = useCallback(
    (t: Tool): void => {
      toolRef.current = t
      setTool(t)
    },
    [setTool, toolRef]
  )

  const lite = useCallback((): TabLite[] => {
    // a tab that only holds a card's live page (a web result, an assistant's page) is that card, not another one
    const backing = new Set(
      Object.values(stRef.current?.items ?? {}).flatMap((it) =>
        it.tab !== undefined ? [it.tab] : []
      )
    )
    const all = tabsRef.current
    // the blank tab main keeps so the window is never without one (the last card was closed) is not a card: it would
    // come back each time it was closed; it becomes one once something is opened in it
    const filler =
      all.length === 1 && !all[0].url && !all[0].private && !all[0].tor ? all[0].id : null
    return all
      .filter((t) => !backing.has(t.id) && t.id !== filler)
      .map((t) => ({ id: t.id, url: t.url, private: t.private || t.tor }))
  }, [stRef, tabsRef])
  // Where the board is on screen. Measuring it during a pan or drag, right after the board was moved, makes the
  // browser lay the whole board out again then and there; so it is measured when it resizes (after layout, free)
  // and when a gesture starts, and read from here.
  const rootRect = useRef({ left: 0, top: 0, w: 0, h: 0 })
  const measureRoot = (): void => {
    const r = root.current?.getBoundingClientRect()
    if (r) rootRect.current = { left: r.left, top: r.top, w: r.width, h: r.height }
  }
  useEffect(() => {
    const el = root.current
    if (!el) return
    const ro = new ResizeObserver(measureRoot)
    ro.observe(el)
    return () => ro.disconnect()
    // measureRoot only reads refs
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])
  // one function for the board's life (it reads refs only), so what takes it as a prop does not render again for it
  const size = useCallback((): { w: number; h: number } => {
    if (rootRect.current.w === 0) measureRoot()
    return rootRect.current
    // measureRoot only reads refs
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])

  // A movement heading for a card that will fill the window: its page gets ready now (a paused one runs again, an
  // unloaded one loads), so it is there when the board stops. Told once per card, per movement's heading.
  const landedOn = useRef<number | null>(null)
  const onHeading = (v: Viewport): void => {
    const s = stRef.current
    if (!s) return
    const id = landingCard(
      s.cards.map((c) => ({ id: c.id, box: cardBox(c) })),
      v,
      size()
    )
    if (id === landedOn.current) return
    landedOn.current = id
    if (id !== null && tabsRef.current.some((t) => t.id === id)) window.api.tabIntent(id)
  }
  useEffect(() => {
    headingRef.current = onHeading
  })
  return { size, lite, setPhase, setSel, setToolBoth, rootRect, measureRoot, shutBar, barShut }
}
