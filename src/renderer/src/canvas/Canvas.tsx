import { useNewBeside } from './useNewBeside'
import { useReducedMotion } from 'motion/react'
import { Presence } from '@renderer/components/Presence'
import {
  memo,
  startTransition,
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type Dispatch,
  type SetStateAction
} from 'react'
import {
  cardBox,
  isVirtual,
  unsizeFrame,
  setItem,
  type CanvasState,
  type Viewport,
  boardIsEmpty
} from '@shared/ai/canvas'
import { leaves, type LayoutNode } from '@shared/layout'
import { previewPanes } from '@shared/ai/split'
import { type CanvasPageContent } from '@shared/ai/canvasItems'
import { openerOf } from '@shared/ai/connectors'
import type { Rect } from '@shared/boardCull'
import type { PlayingTab, Space, TabInfo, TabsState } from '@shared/types'
import { WindowControls } from '@renderer/components/WindowControls'
import { AiGlow } from './AiGlow'
import { NowPlaying, StripInbox, StripTab } from './TabStrip'
import { ShareMenuContext } from './shareMenu'
import { SearchGlyph } from './icons'
import { type ConnectorsHandle, type Style } from './Connectors'
import { PresentingElsewhere, ShareButton } from './ShareButton'
import { BoardSpaces } from './BoardSpaces'
import { SpaceChat } from './SpaceChat'
import { FileDrop, SendingToasts } from './FileDrop'
import { useSelfWidth } from './useSelfWidth'
import { LiveShare } from './LiveShare'
import { ContextMenu, type MenuEntry } from './ContextMenu'
import { Expanded, type ExpandSource } from './Expanded'
import { AskDock } from './AskDock'
import { CommandMenu } from './CommandMenu'
import { CloseIcon } from '@renderer/components/icons'
import { UndoHistory } from './UndoHistory'
import { markAt, type ShapeKind } from '@shared/ai/canvasMarks'
import { Toolbar, type Tool } from './Toolbar'
import { type WidgetKind } from '@shared/widgets'
import { useStableCallback } from '@renderer/hooks/useStableCallback'
import { useViewport } from './useViewport'
import './canvas.css'
import './board.css'
import { resetLift } from './lift'
import { warmPics } from './pics'
import {
  CHROME,
  type Phase,
  boardSwap,
  holdLeaving,
  type Pos,
  type Gesture,
  isEditable,
  EMPTY_MODEL,
  type BoardLate,
  type NewAt
} from './boardShared'
import { useBoardPresence } from './useBoardPresence'
import { useBoardSurroundings } from './useBoardSurroundings'
import { useBoardStreams } from './useBoardStreams'
import { useBoardBasics } from './useBoardBasics'
import { useBoardVisibility } from './useBoardVisibility'
import { useBoardEdits } from './useBoardEdits'
import { useBoardTidy } from './useBoardTidy'
import { useBoardLoad } from './useBoardLoad'
import { useBoardLeave } from './useBoardLeave'
import { useBoardTabSync } from './useBoardTabSync'
import { useBoardActions } from './useBoardActions'
import { useBoardKeys } from './useBoardKeys'
import { useBoardIncoming } from './useBoardIncoming'
import { useBoardScroll } from './useBoardScroll'
import { useBoardGestures } from './useBoardGestures'
import { useBoardCardView } from './useBoardCardView'
import { useBoardQuickFind } from './useBoardQuickFind'
import { useBoardPlace } from './useBoardPlace'
import { useBoardOpen } from './useBoardOpen'
import { useBoardPrompt } from './useBoardPrompt'
import { useBoardAssistant } from './useBoardAssistant'
import { useBoardBench } from './useBoardBench'
import { useBoardConnectors } from './useBoardConnectors'
import { useBoardPreview } from './useBoardPreview'
import { useBoardSplit } from './useBoardSplit'
import { useBoardExport } from './useBoardExport'
import { useBoardMenu } from './useBoardMenu'
import { useBoardRenderBits } from './useBoardRenderBits'
import { BoardLayer } from './BoardLayer'
import { useFarView } from './useFarView'
import { farBridge } from './farBridge'
import { stripItems } from '@shared/ai/previewBar'
import type { CardModel } from './model'

const openSettings = (): void => window.api.openInternal('settings')

interface Props {
  /** Chrome (the sidebar or the top bar) is out over the board: it blurs and dims. */
  dim?: boolean
  tabs: TabInfo[]
  activeId: number | null
  thumbs: Record<number, string>
  spaceId: number
  /** Leave the canvas; `pick` is the tab to show (null: stay on the one that is open). */
  onExit: (pick: number | null) => void
  /** Opened as the window starts: the board is simply there, without the page shrinking into its card. */
  quiet?: boolean
  /** The tabs shown side by side (split view), if any: they sit on the board as one split card. */
  layout?: LayoutNode | null
  /** For the space switcher in the board's top bar: each space has its own board. */
  spaces?: Space[]
  /** Now playing in every space (TabsState.nowPlaying): the island in the strip and the preview. */
  nowPlaying?: PlayingTab[]
  /** What main has to say (TabsState.notice: a session saved, tabs dumped): shown as the board's toast. */
  notice?: TabsState['notice']
}

// memoised: the window re-renders for many things the board does not show (it took the board with it each time)
export const Canvas = memo(function Canvas({
  tabs: liveTabs,
  activeId,
  thumbs,
  spaceId,
  spaces = [],
  nowPlaying,
  notice = null,
  onExit,
  dim = false,
  layout = null,
  quiet = false
}: Props): React.JSX.Element {
  const reduced = !!useReducedMotion()
  // Tabs being closed from the board leave it at once, all together: main closes each page in its own time (a page
  // may run its unload handler first), and cards that left one by one as their pages went stuttered. Kept out until
  // main says they are gone; one whose page asked to stay ("Leave site?") comes back when the hold runs out.
  const [closing, setClosing] = useState<ReadonlySet<number>>(() => new Set())
  const tabs = useMemo(
    () => (closing.size ? liveTabs.filter((t) => !closing.has(t.id)) : liveTabs),
    [liveTabs, closing]
  )
  const moveRef = useRef<(v: Viewport) => void>(() => undefined)
  const stripWidth = useSelfWidth<HTMLDivElement>()
  const shutRef = useRef<() => void>(() => undefined)
  const headingRef = useRef<(v: Viewport) => void>(() => undefined)
  const prepareRef = useRef<(v: Viewport) => void>(() => undefined)
  const vp = useViewport(
    { x: 0, y: 0, k: 1 },
    (v) => {
      moveRef.current(v)
      shutRef.current()
    },
    (v) => {
      prepareRef.current(v)
      headingRef.current(v)
    }
  )
  const { root, grid, layer } = vp
  // the board on screen; on its way out for another space's board, its layer stays over that one until it is ready
  useLayoutEffect(() => {
    const r = root.current
    const l = layer.current
    boardSwap.liveRoot = r
    return () => {
      if (boardSwap.liveRoot === r) boardSwap.liveRoot = null
      resetLift()
      // after the commit (the new board is in by then; the old element is already out of the page)
      if (l) queueMicrotask(() => holdLeaving(l))
    }
    // once: the board is keyed by its space
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])
  const lastView = useRef<Viewport | null>(null)
  const ghost = useRef<HTMLDivElement>(null)
  const marquee = useRef<HTMLDivElement>(null)
  const drawBox = useRef<HTMLDivElement>(null)
  const [st, setStState] = useState<CanvasState | null>(null)
  const stRef = useRef<CanvasState | null>(null)
  const [phase, setPhaseState] = useState<Phase>('loading')
  const [swap] = useState(() => boardSwap.boardSpace !== null && boardSwap.boardSpace !== spaceId)
  // which way the board slides: down the row of spaces to a later one, the new board rises from below
  const [swapDir] = useState(() => {
    const from = spaces.findIndex((x) => x.id === boardSwap.boardSpace)
    const to = spaces.findIndex((x) => x.id === spaceId)
    const dir = to >= from ? 1 : -1
    if (boardSwap.boardSpace !== null && boardSwap.boardSpace !== spaceId)
      boardSwap.swapping = { at: performance.now(), dir }
    return dir
  })
  const phaseRef = useRef<Phase>('loading')
  const [vis, setVis] = useState<Set<number>>(new Set())
  const thumbsRef = useRef(thumbs)
  useEffect(() => {
    thumbsRef.current = thumbs
  }, [thumbs])
  // the instant find's words (null: closed) and which of its matches is picked
  const [quick, setQuick] = useState<string | null>(null)
  const [quickAt, setQuickAt] = useState(0)
  const inViewTimer = useRef<number | undefined>(undefined)
  /** The tab cards on screen now (no margin), as last told to main: only these may play live (tab streams). */
  const [onScreen, setOnScreen] = useState<Set<number>>(new Set())
  /** The area around the screen a large board's sections, notes and drawings are mounted in (see boardCull). */
  const [cull, setCull] = useState<Rect | null>(null)
  const spaceIdRef = useRef(spaceId)
  useLayoutEffect(() => {
    spaceIdRef.current = spaceId
  }, [spaceId])
  const [sel, setSelState] = useState<Set<string>>(new Set())
  const selRef = useRef(sel)
  const [tool, setTool] = useState<Tool>('select')
  const toolRef = useRef<Tool>('select')
  const [editing, setEditing] = useState<string | null>(null)
  const [zoomPct, setZoomPct] = useState(100)
  const [toast, setToast] = useState<{
    text: string
    undo?: () => void
    label?: string
    key: number
  } | null>(null)
  const [busy, setBusy] = useState(false)
  // the model naming sections the board just made (after a tidy): the edge light stays on, calmer
  const [naming, setNaming] = useState(0)
  const spaceHeld = useRef(false)
  const [lod, setLod] = useState(false)
  const [wordsOff, setWordsOff] = useState(false)
  // the small copies the cards show zoomed far out, made ahead while nothing else is going on: crossing that zoom
  // then only changes how sharp the pictures are (Pic.tsx)
  const [ghostId, setGhostId] = useState<number | null>(activeId)
  const [fresh, setFresh] = useState<Set<number>>(new Set())
  const [chips, setChips] = useState<Set<number>>(new Set())
  // The right-click menu's state lives in its own component (BoardContextMenu), not here: set here, opening a menu
  // rendered the whole board again (500 cards: ~150 ms on a slow laptop, in the click), and the board under the menu
  // stuttered as it opened. This hands the open to it without the board rendering.
  const ctxSet = useRef<Dispatch<SetStateAction<BoardCtx | null>>>(() => undefined)
  const setCtx = useCallback<Dispatch<SetStateAction<BoardCtx | null>>>(
    (v) => ctxSet.current(v),
    []
  )
  // `live`: open straight onto the live page (something the assistant just opened for the person)
  const [expanded, setExpanded] = useState<{
    id: number
    from: ExpandSource['from']
    live?: boolean
    /** It replaced this card's preview in place (no opening flight): the card it came from. */
    swap?: number
    /** A new tab from the preview (Ctrl+T): the page it replaced is not kept on screen until this one paints. */
    fresh?: boolean
  } | null>(null)
  const expandedRef = useRef(false)
  const expandRef = useRef<(id: number, live?: boolean) => void>(() => undefined)
  // the preview's recent tabs: set when it opens (that card first, then the three tabs used last) and kept in that
  // order while it stays open, so switching between them never reshuffles the row under the pointer
  const [strip, setStrip] = useState<number[]>([])
  /** The recent tabs row, one for the board and the preview, held still: see stableRow. */
  const [boardSeats, setBoardSeats] = useState<number[]>([])
  const [stage, setStage] = useState({ w: 0, h: 0 })
  const [contents, setContents] = useState<Record<number, CanvasPageContent>>({})
  const asked = useRef(new Map<number, string>())
  const [locals, setLocals] = useState<Record<string, string>>({})
  const flyRef = useRef<number[] | null>(null)
  const promptRef = useRef<HTMLInputElement>(null)
  const [ranks, setRanks] = useState<Map<number, number>>(new Map())
  const pendingFlip = useRef<{ before: Pos; stagger: boolean; off?: Pos } | null>(null)
  const gesture = useRef<Gesture | null>(null)
  const saveTimer = useRef<number | undefined>(undefined)
  /** An edit is waiting for saveTimer (not yet sent to main). */
  const savePending = useRef(false)
  const { sharedRef, liveHosts, thisSpace, liveTab, showLive, presenceRef, presence } =
    useBoardPresence({ spaces, spaceId })
  const bootRef = useRef('')
  const tries = useRef(new Map<string, number>())
  const conn = useRef<ConnectorsHandle>(null)
  const [shapeKind, setShapeKind] = useState<ShapeKind>('rounded')
  const shapeKindRef = useRef(shapeKind)
  useEffect(() => {
    shapeKindRef.current = shapeKind
  }, [shapeKind])
  const [markEdit, setMarkEdit] = useState<string | null>(null)
  /** The key that started typing into a selected shape or note (it is the first character). */
  const [firstKey, setFirstKey] = useState<string | null>(null)
  const [cmdOpen, setCmdOpen] = useState(false)
  // the find and the menu belong to the board as it is shown: a card opened, or the board left for a page, puts them
  // away (left open, the find sat over the open page's header and the preview's)
  const away = !!expanded || phase !== 'open'
  useEffect(() => {
    if (!away) return
    setQuick(null)
    setCmdOpen(false)
  }, [away])
  // the space chip's menu (spaces, and the steps that can be taken back): null while closed
  const [history, setHistory] = useState<Array<{ label: string; t: number }> | null>(null)
  const openHistory = (): void =>
    setHistory(undoStack.current.map((x) => ({ label: x.label, t: x.t })).reverse())
  const draft = useRef<SVGPathElement>(null)
  /** Steps that can be taken back, newest last: what was done, when, and the board before it. */
  // `revert`: what the step did outside the board (tabs pasted or moved), taken back with it
  const undoStack = useRef<
    Array<{ label: string; state: CanvasState; t: number; revert?: () => void }>
  >([])
  const [undoDepth, setUndoDepth] = useState(0)
  const [toolConfirm, setToolConfirm] = useState<{
    text: string
    answer: (ok: boolean) => void
  } | null>(null)
  const [freshLink, setFreshLink] = useState<string | null>(null)
  const [linkStyle, setLinkStyle] = useState<Style>({ shape: 'curved', heads: 'end' })
  const linkStyleRef = useRef(linkStyle)
  const guides = useRef<SVGSVGElement>(null)
  /** Something new asked for at a spot of the board (see NewAt). */
  const [newAt, setNewAt] = useState<NewAt | null>(null)
  /** A tab opened from the board: its card goes where it was asked for. */
  const placeNext = useRef<{ x: number; y: number; t: number } | null>(null)
  /** Where the cards of tabs closed lately were (by tab id), for Ctrl+Shift+T to put them back. */
  const goneAt = useRef(new Map<number, { x: number; y: number }>())
  const lastPointer = useRef<{ x: number; y: number } | null>(null)
  const hovFrame = useRef<string | undefined>(undefined)
  const splitRef = useRef<number[]>([])
  const expandedNow = useRef<number | null>(null)
  /** The tabs' layout as it is now, for handlers set up once (see the show handler). */
  const layoutRef = useRef(layout)
  useLayoutEffect(() => {
    layoutRef.current = layout
  })
  // filled as the board's later functions are made (see BoardLate)
  const late = {} as BoardLate
  const {
    strain,
    boardHidden,
    calls,
    openTab,
    cardPx,
    tabsRef,
    videoAspectOf,
    videoAspects,
    allTabs,
    byId,
    stills,
    setBench,
    island,
    waiting,
    onStill,
    goPlaying,
    peeks,
    boardInbox,
    setBoardInbox
  } = useBoardSurroundings({ tabs, nowPlaying, spaceId, expanded, st, onScreen, zoomPct, late })
  // the Ask dock's titles, made again only when the tabs change (inline, a new list of 500 every render of the board
  // rendered the dock again and redid its hints)
  const askTitles = useMemo(
    () => allTabs.filter((t) => !t.private && !t.tor && t.url).map((t) => t.aiTitle ?? t.title),
    [allTabs]
  )
  const { markFresh, setLiveCards, streams } = useBoardStreams({
    strain,
    boardHidden,
    tabs,
    calls,
    onScreen,
    openTab,
    lod,
    cardPx,
    stage,
    setFresh
  })
  const { size, lite, setPhase, setSel, setToolBoth, rootRect, measureRoot, shutBar, barShut } =
    useBoardBasics({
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
    })

  // ---- visibility (only cards near the screen are mounted; the GPU layer draws the rest, see useFarView) ----
  const wantDomRef = useRef<(id: number) => boolean>(() => true)
  const refreshVisRef = useRef<() => void>(() => undefined)
  const { saveSoon, updateVisible, refresh, zoomText } = useBoardVisibility({
    wantDom: wantDomRef,
    stRef,
    size,
    setVis,
    lastView,
    inViewTimer,
    spaceIdRef,
    thumbsRef,
    setOnScreen,
    saveTimer,
    savePending,
    phaseRef,
    spaceId,
    bootRef,
    expandedNow,
    sharedRef,
    setStState,
    setZoomPct,
    setLod,
    setWordsOff,
    moveRef,
    prepareRef,
    setCull
  })

  // ---- state edits ----
  const { edit, record, undo, pushUndo, fitCardSize, onVideoAspect } = useBoardEdits({
    undoStack,
    setUndoDepth,
    stRef,
    videoAspectOf,
    pendingFlip,
    setStState,
    saveSoon,
    videoAspects,
    lite,
    root,
    layer,
    reduced,
    updateVisible,
    vp,
    st,
    phaseRef,
    flyRef,
    promptRef,
    size
  })

  // ---- names from the model for frames the board just made ----
  const { reopen, nameFrames, runTidy } = useBoardTidy({
    setNaming,
    spaceId,
    stRef,
    edit,
    setToast,
    setBusy,
    lite,
    size,
    vp
  })
  // ---- load, reconcile, first layout, then open ----
  useBoardLoad({
    spaceId,
    reopen,
    bootRef,
    lite,
    videoAspectOf,
    stRef,
    setStState,
    size,
    activeId,
    vp,
    updateVisible,
    setRanks,
    markFresh,
    setPhase,
    nameFrames,
    saveTimer,
    phaseRef,
    expandedNow,
    phase,
    ghost,
    swap,
    reduced,
    layer,
    swapDir,
    quiet
  })

  // ---- leaving: the chosen card grows into the page ----
  const { openWaiting, linkOpened, withLink, showTab, leaveRef, showNowRef } = useBoardLeave({
    phaseRef,
    onExit,
    activeId,
    stRef,
    ghost,
    size,
    vp,
    reduced,
    setGhostId,
    setPhase,
    edit,
    setSel,
    layoutRef,
    expandedRef,
    expandedNow,
    late
  })
  late.openWaiting = openWaiting

  // ---- keep up with the tabs ----
  useBoardTabSync({
    allTabs,
    st,
    phaseRef,
    edit,
    lite,
    goneAt,
    linkOpened,
    withLink,
    placeNext,
    markFresh,
    setSel,
    phase,
    stRef,
    tries,
    spaceId
  })

  // ---- actions ----
  const {
    reveal,
    closeCards,
    typeInto,
    startRename,
    deleteSelected,
    stepZoom,
    fitAll,
    fitSelection,
    groupSel,
    boardClip,
    toastNow,
    duplicateSel,
    addBlockAt,
    onNoteText,
    onWidget,
    onNoteColor,
    onNoteSize,
    onRename,
    deleteLinks,
    patchSel,
    selMarkIds
  } = useBoardActions({
    setToast,
    toast,
    spaceId,
    root,
    st,
    stRef,
    edit,
    record,
    selRef,
    setSel,
    byId,
    setClosing,
    size,
    vp,
    setEditing,
    phaseRef,
    setMarkEdit,
    setToolBoth,
    setFirstKey
  })
  // Main's short messages (a saved session...) were shown only by the tab view's status chips, and the board has no
  // sidebar or strip: Save tabs as session said nothing there. A new one is the board's toast; one already showing
  // when the board opens is not shown again.
  const shownNotice = useRef<number | null>(notice?.id ?? null)
  useEffect(() => {
    if (!notice || notice.id === shownNotice.current) return
    shownNotice.current = notice.id
    toastNow(notice.text)
  }, [notice, toastNow])

  // ---- keyboard ----
  useBoardKeys({
    spaceHeld,
    root,
    phaseRef,
    expandedRef,
    stRef,
    selRef,
    activeId,
    setSel,
    toolRef,
    setToolBoth,
    edit,
    reveal,
    closeCards,
    setQuick,
    setCmdOpen,
    typeInto,
    expandRef,
    startRename,
    deleteSelected,
    stepZoom,
    fitAll,
    fitSelection,
    groupSel,
    setShapeKind,
    runTidy,
    spaceId,
    boardClip,
    undo,
    toastNow,
    duplicateSel
  })

  // ---- something new: Ctrl+T (main asks), and a link or text pasted onto the board ----
  const { privateNow, putDownloadRef, askNew, putAt, incoming } = useBoardIncoming({
    root,
    phaseRef,
    vp,
    setNewAt,
    goneAt,
    placeNext,
    tabsRef,
    activeId,
    lastPointer,
    toastNow,
    edit,
    setSel,
    stRef,
    reveal,
    expandedRef,
    expandedNow,
    boardClip
  })

  // ---- free touchpad scrolling on Windows (shared/freeScroll.ts): raw two-finger motion instead of railed wheels ----
  const { previewSwipe, previewBar, previewStyle } = useBoardScroll({
    setLiveCards,
    phase,
    vp,
    expandedRef,
    root,
    phaseRef,
    rootRect,
    measureRoot
  })

  // ---- pointer gestures ----
  const { world, onDown, edgeClickAt } = useBoardGestures({
    rootRect,
    measureRoot,
    vp,
    phaseRef,
    stRef,
    splitRef,
    root,
    toolRef,
    spaceHeld,
    selRef,
    conn,
    gesture,
    setSel,
    shapeKindRef,
    pushUndo,
    edit,
    setMarkEdit,
    setToolBoth,
    setEditing,
    draft,
    marquee,
    drawBox,
    shutBar,
    byId,
    fitCardSize,
    linkStyleRef,
    setFreshLink,
    late
  })

  // ---- what each card shows ----
  const { findItems, modelFor, modelForRef, shareFactsOf, runShareAct, shareMenu } =
    useBoardCardView({
      st,
      byId,
      liveHosts,
      thisSpace,
      onScreen,
      spaceId,
      activeId,
      contents,
      locals,
      stills,
      thumbs,
      chips,
      stRef,
      liveTab,
      showLive,
      edit
    })
  // ---- the instant find (Ctrl+F): matches light up as you type, the rest dims, the board glides to the one picked ----
  const { quickHits, quickPick } = useBoardQuickFind({
    quick,
    findItems,
    modelFor,
    st,
    allTabs,
    contents,
    quickAt,
    root,
    vis,
    stRef,
    reveal,
    setSel,
    setQuick,
    expandRef,
    modelForRef
  })
  // ---- the GPU layer under the board: sections' fills and the cards that are not elements ----
  useLayoutEffect(() => {
    refreshVisRef.current = refresh
  }, [refresh])
  const farQuick = useMemo(() => ({ on: !!quick, hits: quickHits }), [quick, quickHits])
  const far = useFarView({
    root,
    layer,
    vp,
    st,
    vis,
    sel,
    modelForRef,
    refresh: refreshVisRef,
    setVis,
    wantDom: wantDomRef,
    quick: farQuick,
    fresh
  })
  // without the GPU layer, the cards' small copies are made ahead (pics.ts); with it, the layer decodes its own and
  // an element (a card in use) asks for its picture when it mounts
  useEffect(() => (far.ready ? undefined : warmPics(Object.values(thumbs))), [thumbs, far.ready])

  // ---- how a card is placed: note, document or live page (never makes a tab by itself) ----
  const { byIdRef, placeAs } = useBoardPlace({
    byId,
    stRef,
    edit,
    markFresh,
    flyRef,
    toastNow,
    st,
    setChips
  })

  // ---- opening a card to read it ----
  const { expand, onExpand, onPreviewLive } = useBoardOpen({
    showTab,
    phaseRef,
    stRef,
    tabsRef,
    leaveRef,
    expandedNow,
    reveal,
    setSel,
    setExpanded,
    showNowRef,
    st,
    modelForRef,
    presenceRef,
    spaceId,
    vp,
    setNewAt,
    byId,
    contents,
    calls,
    expandRef,
    expandedRef,
    expanded,
    saveSoon,
    saveTimer,
    bootRef,
    lastView,
    phase,
    reopen,
    edit,
    root,
    setStage,
    allTabs,
    asked,
    setContents,
    privateNow,
    locals,
    setLocals
  })

  // ---- the prompt ----
  const {
    askerRef,
    showBox,
    asker,
    chatReady,
    privateWin,
    finder,
    chatReadyRef,
    askInDock,
    dockOpen,
    dockW,
    dockShown,
    openChat,
    chatOpen,
    setChatOpen,
    resizeDock,
    onPrompt,
    openSource,
    dockInput
  } = useBoardPrompt({
    size,
    vp,
    spaceId,
    stRef,
    edit,
    tabsRef,
    activeId,
    flyRef,
    setSel,
    toastNow,
    sel,
    st,
    expanded,
    allTabs,
    selRef,
    stage,
    phaseRef,
    reduced,
    byId,
    reveal,
    expandRef
  })
  // ---- the assistant works the board: each tool call is one step that can be taken back ----
  const {
    runRef,
    runToolRef,
    firstMsRef,
    pulse,
    aiAvailable,
    fanOut,
    onMarkText,
    onMarkToggle,
    onMarkFit,
    aiOff,
    aiOffSeen,
    seeAiOff,
    addToCanvas
  } = useBoardAssistant({
    setToolConfirm,
    stRef,
    phaseRef,
    tabsRef,
    selRef,
    vp,
    size,
    askerRef,
    pushUndo,
    runTidy,
    edit,
    lite,
    setSel,
    showBox,
    putDownloadRef,
    asker,
    flyRef,
    markFresh,
    markEdit,
    editing,
    setFirstKey,
    setMarkEdit,
    record,
    st,
    chatReady,
    privateWin,
    finder
  })

  // ---- DEV only: a way to measure with 150 tabs ----
  useBoardBench({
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
  })

  // ---- connectors ----
  const {
    snapMarks,
    drawGuides,
    snapMove,
    onCardView,
    onFrameColor,
    onFrameDelete,
    onHover,
    onCardLink,
    onLinkLabel,
    onLinkPatch
  } = useBoardConnectors({
    setEditing,
    edit,
    linkStyleRef,
    setLinkStyle,
    sharedRef,
    world,
    presence,
    root,
    gesture,
    vp,
    lastPointer,
    phaseRef,
    expandedRef,
    toolRef,
    spaceHeld,
    conn,
    hovFrame,
    stRef,
    guides,
    finder,
    modelForRef,
    byId,
    closeCards,
    setSel,
    newAt,
    activeId,
    setNewAt,
    showTab,
    findItems,
    reveal,
    pulse,
    toastNow,
    placeNext
  })
  late.snapMarks = snapMarks
  late.drawGuides = drawGuides
  late.snapMove = snapMove
  // ---- the preview: its neighbours in the same section, and opening it beside the page on screen ----
  const { switchPreview, closeTarget, stepExpanded, previewRow, boardRow } = useBoardPreview({
    tabs,
    st,
    boardSeats,
    setBoardSeats,
    expanded,
    strip,
    setStrip,
    island,
    spaceId,
    waiting,
    expandedRef,
    expandedNow,
    stRef,
    reveal,
    setSel,
    setExpanded,
    byId,
    byIdRef,
    modelForRef,
    layout,
    viewNow: vp.get
  })
  late.switchPreview = switchPreview
  // a new tab from the preview (Ctrl+T over it): beside its page, put in the preview in place
  const newBeside = useNewBeside({ cards: st?.cards, expandedNow, switchPreview })

  // ---- split view: the tabs side by side are one joined card on the board ----
  const { canTab, joinOnBoard, splitFrame, splitIds, selLinks } = useBoardSplit({
    st,
    layout,
    splitRef,
    phaseRef,
    stRef,
    edit,
    phase,
    tabsRef,
    toastNow,
    setSel,
    expandRef,
    sel
  })
  late.canTab = canTab
  late.joinOnBoard = joinOnBoard

  // ---- exporting: a picture or PDF of the whole board, or a Markdown digest ----
  const { exportBoard, applyPreset } = useBoardExport({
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
  })
  // ---- the right-click menu: what can be done with what is under the pointer ----
  const { openContext, onPlace, commands, placeWidget } = useBoardMenu({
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
  })

  // ---- render ----
  const { s, counts, onClose, onPdf, labels, selMarkBar, selFrame, ghostSrc } = useBoardRenderBits({
    st,
    lod,
    closeCards,
    stRef,
    edit,
    sel,
    markEdit,
    ghostId,
    byId,
    thumbs
  })

  // The bottom bar is memoised (its pencil, pad and icons are a large tree, redrawn with every change to the board):
  // its handlers keep one identity and call what is current, and the tabs it can @mention change only with the tabs.
  const mentionable = useMemo(
    () =>
      allTabs
        .filter((t) => !t.private && !t.tor && /^(https?|file):/i.test(t.url))
        .map((t) => ({ tab: t.id, title: t.aiTitle ?? t.title ?? t.url })),
    [allTabs]
  )
  const bar = {
    onBlock: useStableCallback(addBlockAt),
    onWidget: useStableCallback((k: WidgetKind) => {
      const v = vp.get()
      placeWidget(k, { x: (size().w / 2 - v.x) / v.k, y: (size().h * 0.42 - v.y) / v.k })
    }),
    onMention: useStableCallback(asker.mention),
    onPrompt: useStableCallback(onPrompt),
    onTidy: useStableCallback(() => void runTidy(true)),
    onFit: useStableCallback(fitAll)
  }

  // the tab open in the preview, and the split it shows: the tabs' own, every pane of it (a private or Tor one too),
  // not the board's joined card, which leaves those out
  const expandedTab = expanded
    ? isVirtual(expanded.id)
      ? st?.items[String(expanded.id)]?.tab
      : expanded.id
    : undefined
  const previewSplit = previewPanes(layout ? leaves(layout) : [], expandedTab)
  /** One tab of the board's recent row. */
  const boardStripTab = (r: CardModel): React.JSX.Element => (
    <StripTab
      key={r.id}
      m={r}
      tab={byId.get(r.id)}
      on={false}
      peek={peeks.get(r.id)}
      onPick={openWaiting}
    />
  )

  return (
    <ShareMenuContext.Provider value={shareMenu}>
      <div
        ref={root}
        className={
          'cv ' +
          phase +
          (swap ? ' swap' : '') +
          (reduced ? ' reduced' : '') +
          (lod ? ' lod' : '') +
          (wordsOff ? ' words-off' : '') +
          (tool === 'hand' ? ' hand' : '') +
          (tool === 'text' ? ' tool-text' : tool !== 'select' && tool !== 'hand' ? ' draw' : '') +
          (dim ? ' dim' : '') +
          (expanded ? ' reading' : '') +
          (far.ready ? ' gl' : '') +
          // (the preview at rest puts the board behind it away by hand: data-covered, see Expanded and preview.css)
          (dockOpen ? ' docked' : '')
        }
        style={{ '--dock-w': `${dockW}px` } as React.CSSProperties}
        role="application"
        aria-label="Tab canvas"
        onDragOver={(e) => {
          const types = e.dataTransfer.types
          if (phase !== 'open' || !(types.includes('Files') || types.includes('text/uri-list')))
            return
          e.preventDefault()
          e.dataTransfer.dropEffect = 'copy'
        }}
        onDrop={(e) => {
          if (phase !== 'open') return
          e.preventDefault()
          const w0 = world(e.clientX, e.clientY)
          const files = [...e.dataTransfer.files]
          const uri = e.dataTransfer
            .getData('text/uri-list')
            .split('\n')
            .find((l) => /^https?:/i.test(l.trim()))
          const text = files.length ? '' : (uri ?? e.dataTransfer.getData('text/plain'))
          void putAt({ x: w0.x, y: w0.y }, files.map(incoming), text)
        }}
        onPointerDown={onDown}
        onPointerMove={onHover}
        onPointerLeave={() => {
          conn.current?.hover(null)
          presence.point(null)
        }}
        onDoubleClick={(e) => {
          const t = e.target as HTMLElement
          if (e.timeStamp - edgeClickAt.current < 600) return // the edge's own double click (fitted already)
          const crz = t.closest<HTMLElement>('[data-crz]')
          if (crz?.dataset.crzc) {
            const cid = Number(crz.dataset.crzc)
            fitCardSize(cid)
            return
          }
          const rz = t.closest<HTMLElement>('[data-rz]')
          if (rz?.dataset.rzf) {
            const fid = rz.dataset.rzf
            edit((s0) => unsizeFrame(s0, fid), { flip: true, undo: 'Fitted a section' })
            return
          }
          // a drawing: type in it (a pen line has no text)
          const s0 = stRef.current
          if (
            s0 &&
            toolRef.current === 'select' &&
            !t.closest('.cv-sbar,.cv-bar,button,input,textarea')
          ) {
            const w0 = world(e.clientX, e.clientY)
            const mk = markAt(s0, w0.x, w0.y, 6 / vp.get().k)
            if (mk && !mk.pts && !mk.locked) {
              setSel(new Set([`m:${mk.id}`]))
              setMarkEdit(mk.id)
              return
            }
          }
          const link = (t as Element).closest?.('[data-kid]') as HTMLElement | null
          if (link?.dataset.kid && !t.closest('[data-cid],[data-nid],input')) {
            setSel(new Set([`k:${link.dataset.kid}`]))
            setEditing(link.dataset.kid)
            return
          }
          const el = t.closest<HTMLElement>('[data-cid]')
          // a card the GPU layer draws has no element under the pointer yet (zoomed far out)
          const drawn =
            el || t.closest(`[data-nid],[data-fhead],${CHROME},button,input,textarea,a`)
              ? null
              : (farBridge.cardAt?.(e.clientX, e.clientY) ?? null)
          if (el && !t.closest('.cv-expand,button')) expand(Number(el.dataset.cid))
          else if (drawn !== null) expand(drawn)
          else if (
            !el &&
            toolRef.current === 'select' &&
            !t.closest(`[data-nid],[data-fhead],${CHROME},button,input,textarea,a`)
          ) {
            const r = root.current!.getBoundingClientRect()
            askNew(e.clientX - r.left, e.clientY - r.top)
          }
        }}
        onContextMenu={(e) => {
          // text fields (the Ask box, a note, a frame's name) keep the usual cut / copy / paste menu
          if (isEditable(e.target)) return
          // the conversation, the preview and the board's own bars are not the board: no board menu there
          if ((e.target as HTMLElement).closest(CHROME)) return
          e.preventDefault()
          if (phaseRef.current === 'open')
            openContext(e.target as HTMLElement, e.clientX, e.clientY)
        }}
      >
        <div ref={grid} className="cv-grid" aria-hidden="true" />
        <canvas ref={far.canvas} className="cv-gl" aria-hidden="true" />
        <BoardLayer
          layer={layer}
          people={presence.people}
          s={s}
          counts={counts}
          sel={sel}
          editing={editing}
          fanOut={fanOut}
          onNoteText={onNoteText}
          onWidget={onWidget}
          setEditing={setEditing}
          onNoteColor={onNoteColor}
          onNoteSize={onNoteSize}
          firstKey={firstKey}
          splitFrame={splitFrame}
          expandRef={expandRef}
          splitIds={splitIds}
          vis={vis}
          modelFor={modelFor}
          fresh={fresh}
          ranks={ranks}
          onClose={onClose}
          onExpand={onExpand}
          onPdf={onPdf}
          onCardView={onCardView}
          onCardLink={onCardLink}
          onPlace={onPlace}
          onVideoAspect={onVideoAspect}
          onStill={onStill}
          streams={streams}
          zoomPct={zoomPct}
          calls={calls}
          onRename={onRename}
          startRename={startRename}
          markEdit={markEdit}
          onMarkText={onMarkText}
          onMarkToggle={onMarkToggle}
          onMarkFit={onMarkFit}
          draft={draft}
          conn={conn}
          selLinks={selLinks}
          freshLink={freshLink}
          tool={tool}
          linkStyle={linkStyle}
          reduced={reduced}
          onLinkLabel={onLinkLabel}
          onLinkPatch={onLinkPatch}
          deleteLinks={deleteLinks}
          guides={guides}
          labels={labels}
          size={size}
          vp={vp}
          selMarkBar={selMarkBar}
          phase={phase}
          patchSel={patchSel}
          selMarkIds={selMarkIds}
          edit={edit}
          groupSel={groupSel}
          duplicateSel={duplicateSel}
          deleteSelected={deleteSelected}
          barFrame={
            selFrame && editing !== selFrame.id && phase === 'open' && barShut !== sel
              ? selFrame
              : null
          }
          onFrameColor={onFrameColor}
          onFrameDelete={onFrameDelete}
          cull={cull}
        />
        {phase !== 'loading' && (
          <div
            className={'cv-top' + (expanded ? ' under' : '')}
            role="toolbar"
            aria-label="Canvas"
            inert={!!expanded}
          >
            {/* the board is the whole window (no top bar under it): the window's own buttons live here */}
            {window.api.platform !== 'darwin' && <WindowControls />}
            {/* the space's name is the board's title: a click lists the spaces, with this one's settings */}
            <div className="cv-spaces">
              <BoardSpaces spaces={spaces} activeSpaceId={spaceId} />
            </div>
            <ShareButton space={thisSpace} />
            <PresentingElsewhere spaceId={spaceId} />
            <LiveShare
              spaceId={spaceId}
              shared={!!thisSpace?.shared}
              people={presence.people}
              myName={presence.me?.name ?? 'Someone'}
            />
            <UndoHistory
              open={history !== null}
              onOpen={openHistory}
              onClose={() => setHistory(null)}
              steps={history ?? []}
              onUndo={(i) => {
                const said = undo(i + 1)
                if (said) toastNow(i === 0 ? `Undid: ${said}` : `Went back ${i + 1} steps`)
              }}
            />
          </div>
        )}
        <Presence>
          {cmdOpen && (
            <CommandMenu
              commands={commands}
              canAsk={aiAvailable}
              onAsk={(q) => asker.ask(q)}
              onFind={(q) => {
                asker.close()
                finder.run(q)
              }}
              onClose={() => setCmdOpen(false)}
              cards={() =>
                findItems(modelFor).map((it) => ({ ...it, icon: modelFor(it)?.favicon }))
              }
              onCard={(id) => expandRef.current(id)}
            />
          )}
        </Presence>
        <div ref={marquee} className="cv-marquee" />
        <div ref={drawBox} className="cv-draw" />
        {phase !== 'loading' && (
          <div ref={ghost} className="cv-ghost" aria-hidden="true">
            {ghostSrc && <img src={ghostSrc} alt="" draggable={false} />}
          </div>
        )}
        {s && boardIsEmpty(s) && phase === 'open' && (
          <p className="cv-empty">Nothing here yet. Open a page, or find or ask something below.</p>
        )}
        {quick !== null && (
          <div className="cv-quick" role="search">
            <SearchGlyph />
            <input
              autoFocus
              defaultValue={quick}
              placeholder="Find a card: title, site or words on the page"
              aria-label="Find a card on the board"
              spellCheck={false}
              onChange={(e) => {
                // the field shows the letter at once (its own value); the board finds and dims at low priority, so a
                // quick typist is never held up by a 500-card board rendering again for each letter
                const v = e.target.value
                startTransition(() => {
                  setQuick(v)
                  setQuickAt(0)
                })
              }}
              onKeyDown={(e) => {
                e.stopPropagation() // the board's own keys (tools, delete) stay out of it
                const n = quickHits.length
                if (e.key === 'Escape') setQuick(null)
                else if (e.key === 'Enter' && quickPick !== null) {
                  const id = quickPick
                  setQuick(null)
                  expandRef.current(id)
                } else if ((e.key === 'ArrowDown' || e.key === 'ArrowUp' || e.key === 'Tab') && n) {
                  e.preventDefault()
                  const back = e.key === 'ArrowUp' || (e.key === 'Tab' && e.shiftKey)
                  setQuickAt((i) => (Math.min(i, n - 1) + (back ? n - 1 : 1)) % n)
                }
              }}
              onBlur={(e) => {
                // focus gone elsewhere (the board, another window): the find is put away; to its own close button: kept
                if (!e.currentTarget.parentElement?.contains(e.relatedTarget as Node | null))
                  setQuick(null)
              }}
            />
            <span className="cv-quick-n" aria-live="polite">
              {quick
                ? quickHits.length
                  ? `${Math.min(quickAt, quickHits.length - 1) + 1} of ${quickHits.length}`
                  : 'No card has that'
                : 'One match opens by itself; Enter opens, arrows move'}
            </span>
            <button
              type="button"
              className="cv-quick-x"
              aria-label="Close find (Esc)"
              title="Close (Esc)"
              onClick={() => setQuick(null)}
            >
              <CloseIcon />
            </button>
          </div>
        )}
        {/* the board's toasts, one stack in the corner: files on their way from here, then what just happened */}
        <div className="cv-toasts">
          <SendingToasts spaceId={spaceId} shared={!!thisSpace?.shared} />
          {toast && (
            <div className="cv-toast" role="status" key={toast.key}>
              <span>{toast.text}</span>
              {toast.undo && (
                <button
                  type="button"
                  onClick={() => {
                    toast.undo?.()
                    setToast(null)
                  }}
                >
                  {toast.label ?? 'Undo'}
                </button>
              )}
            </div>
          )}
        </div>
        {aiOff && !aiOffSeen && !finder.confirm && (
          <div className="cv-aioff" role="status">
            <span>AI is off. Tabs still group by site, and the prompt finds by words.</span>
            <button type="button" onClick={() => seeAiOff(true)}>
              Not now
            </button>
            <button
              type="button"
              className="primary"
              onClick={() => window.api.chatAction('enable-ai')}
            >
              Turn on AI
            </button>
          </div>
        )}
        <Presence>
          {finder.confirm && (
            <div className="cv-confirm" role="alertdialog" aria-label="Confirm">
              <span>{finder.confirm.detail}</span>
              <button type="button" onClick={() => finder.answerConfirm(false)}>
                Not now
              </button>
              <button type="button" className="primary" onClick={() => finder.answerConfirm(true)}>
                Allow
              </button>
            </div>
          )}
        </Presence>
        {expanded && (
          <Expanded
            key={expanded.id}
            swapped={expanded.swap !== undefined}
            fresh={expanded.fresh}
            startLive={expanded.live}
            onLive={onPreviewLive}
            onAsk={aiAvailable ? askInDock : undefined}
            m={modelFor({ id: expanded.id }) ?? EMPTY_MODEL}
            from={expanded.from}
            // either side panel (the assistant or the shared space's chat) takes the right edge from the preview
            stage={dockOpen ? { w: Math.max(320, stage.w - dockShown), h: stage.h } : stage}
            tab={expandedTab}
            page={byId.get(expandedTab ?? -1)}
            url={st?.items[String(expanded.id)]?.url ?? byId.get(expanded.id)?.url}
            file={st?.items[String(expanded.id)]?.file}
            reduced={reduced}
            answerLinks={(href) => finder.openLink(href)}
            cardBox={() => {
              const c = stRef.current?.cards.find((x) => x.id === expanded.id)
              if (!c) return null
              const v = vp.get()
              const b = cardBox(c)
              return { x: b.x * v.k + v.x, y: b.y * v.k + v.y, w: b.w * v.k, h: b.h * v.k }
            }}
            split={
              previewSplit.length > 0
                ? previewSplit.map((id) => ({ tab: id, snap: thumbs[id] }))
                : undefined
            }
            layout={layout}
            allTabs={tabs}
            thumbs={thumbs}
            onClose={() => {
              setExpanded(null)
              // data-closing stays: the next preview takes it off as it opens (Expanded), and without data-covered
              // (taken off as this preview goes, see Expanded) it does nothing
            }}
            onBack={() => {
              // Ctrl+W on the preview's page: the preview stays, where closing lands (closeTarget: the other pane,
              // the tab it was opened from, the tab used just before it); a card with an arrow into it from another
              // page when there is none
              const s0 = stRef.current
              const to = closeTarget(expanded.id) ?? (s0 ? openerOf(s0, expanded.id) : null)
              if (to === null || to === undefined) return false
              switchPreview(to, true)
              return true
            }}
            onTab={(tabId) => {
              const it = st?.items[String(expanded.id)]
              if (it) edit((s0) => setItem(s0, expanded.id, { ...it, tab: tabId }))
            }}
            onText={(text) => {
              const it = st?.items[String(expanded.id)]
              if (it) edit((s0) => setItem(s0, expanded.id, { ...it, text }))
            }}
            onStep={(dir) => stepExpanded(dir)}
            recent={previewRow.flatMap((id) => modelFor({ id }) ?? [])}
            swapFrom={expanded.swap}
            onSwitch={(id) => switchPreview(id, true)}
            island={{ items: island, spaces: spaces ?? [], activeSpaceId: spaceId }}
            onPlaying={goPlaying}
            peeks={peeks}
            waiting={waiting}
            onOpenTab={openWaiting}
            swipe={previewSwipe}
            onNewTab={newBeside}
            bar={previewBar}
            focus={previewStyle === 'focus'}
          />
        )}
        <BoardContextMenu
          setRef={ctxSet}
          avoid={
            dockOpen
              ? [{ x: Math.max(0, stage.w - dockShown), y: 0, w: dockShown, h: stage.h }]
              : NO_AVOID
          }
        />
        <FileDrop spaceId={spaceId} shared={!!thisSpace?.shared} onChat={openChat} />
        <SpaceChat
          spaceId={spaceId}
          shared={!!thisSpace?.shared}
          open={chatOpen}
          onOpen={openChat}
          onClose={() => setChatOpen(false)}
          onResize={resizeDock}
        />
        <AskDock
          ask={asker}
          enabled={aiAvailable}
          busy={asker.streaming || finder.busy || busy}
          onShow={askInDock}
          onSubmit={onPrompt}
          mentionable={mentionable}
          titles={askTitles}
          onOpen={openSource}
          onAdd={addToCanvas}
          onExample={(q) => asker.ask(q)}
          onResize={resizeDock}
          inputRef={dockInput}
          confirm={toolConfirm}
          canUndo={undoDepth > 0}
          onUndo={() => {
            const said = undo()
            toastNow(said ? `Undid: ${said}` : 'Nothing to undo')
          }}
        />
        {/* the tab strip, top centre (as in the preview's header): what plays, the tabs used last, what is new */}
        {/* the bell beside it, on its own: always there, so the row never changes its shape when something comes in */}
        {phase === 'open' && !expanded && quick === null && (
          <div className="cv-strip-row" ref={stripWidth}>
            {(island.length > 0 || boardRow.length > 0) && (
              <div className="cv-strip board" role="toolbar" aria-label="Recent tabs">
                <NowPlaying
                  items={island}
                  spaces={spaces ?? []}
                  activeSpaceId={spaceId}
                  onGo={goPlaying}
                />
                {boardRow.length > 0 && (
                  <div className="cv-recent" role="tablist" aria-label="Recent tabs">
                    {/* a split's tabs as one joined pill, as in the preview's row */}
                    {stripItems(
                      boardRow.flatMap((id) => modelFor({ id }) ?? []),
                      splitIds
                    ).map((item) =>
                      Array.isArray(item) ? (
                        <span key="pair" className="cv-recent-pair">
                          {item.map(boardStripTab)}
                        </span>
                      ) : (
                        boardStripTab(item)
                      )
                    )}
                  </div>
                )}
              </div>
            )}
            <div className="cv-strip-bellbox">
              <StripInbox
                waiting={waiting}
                open={boardInbox}
                onOpen={() => setBoardInbox(true)}
                onClose={() => setBoardInbox(false)}
                onPick={(id) => {
                  setBoardInbox(false)
                  openWaiting(id)
                }}
              />
            </div>
          </div>
        )}
        <AiGlow level={busy ? 2 : naming > 0 ? 1 : 0} />
        <Toolbar
          tool={tool}
          zoom={zoomPct}
          zoomRef={zoomText}
          busy={busy}
          finding={finder.busy || asker.streaming}
          asking={asker.open}
          showPrompt={!aiAvailable}
          promptRef={promptRef}
          shapeKind={shapeKind}
          onShapeKind={setShapeKind}
          onBlock={bar.onBlock}
          onWidget={bar.onWidget}
          mentionable={mentionable}
          onMention={bar.onMention}
          onPrompt={bar.onPrompt}
          onTool={setToolBoth}
          onTidy={bar.onTidy}
          ai={aiAvailable}
          onSettings={openSettings}
          onFit={bar.onFit}
          onSearch={() => setCmdOpen(true)}
        />
      </div>
    </ShareMenuContext.Provider>
  )
})

interface BoardCtx {
  x: number
  y: number
  title?: string
  items: MenuEntry[]
  onPick: (id: string) => void
}
const NO_AVOID: Array<{ x: number; y: number; w: number; h: number }> = []

/** The board's right-click menu, with its own state, so opening and closing it renders only the menu. */
const BoardContextMenu = memo(function BoardContextMenu({
  setRef,
  avoid
}: {
  setRef: React.RefObject<Dispatch<SetStateAction<BoardCtx | null>>>
  avoid: Array<{ x: number; y: number; w: number; h: number }>
}): React.JSX.Element | null {
  const [ctx, setCtx] = useState<BoardCtx | null>(null)
  useLayoutEffect(() => {
    setRef.current = setCtx
  }, [setRef])
  const close = useCallback(() => setCtx(null), [])
  if (!ctx) return null
  return (
    <ContextMenu
      x={ctx.x}
      y={ctx.y}
      title={ctx.title}
      items={ctx.items}
      avoid={avoid}
      onPick={ctx.onPick}
      onClose={close}
    />
  )
})
