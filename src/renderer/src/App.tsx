import { AnimatePresence, motion, useMotionValue } from 'motion/react'
import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { boardStep, browseWith, type BrowseSeen } from '@shared/browse'
import { leaves } from '@shared/layout'
import { buttonsHost as buttonsHostOf, macButtonsY } from '@shared/macButtons'
import { NONE, click, type Selection } from '@shared/selection'
import { stackEntries, type StackEntry } from '@shared/stack'
import { KIND_THEME, WELCOME_THEME, isWelcome, type TabKind } from '@shared/tabkind'
import { paletteKind } from '@shared/privacy'
import { useKindEase, usePreviewKind } from './kindEase'
import type { UpdateState } from '@shared/update'
import { ChatPanel, type ChatDraft } from './components/chat/ChatPanel'
import { loadChatWidth } from './components/chat/width'
import { SearchPalette, type Anchor } from './components/SearchPalette'
import type { CanvasSearchRequest } from './canvas/askSearch'
import { pageKey, startTypeAhead } from './typeAhead'
import { TabStack } from './components/TabStack'
import { TaskView } from './components/TaskView'
import { Canvas } from './canvas/Canvas'
import { AddressBar } from './components/AddressBar'
import { SharingBar } from './components/SharingBar'
import {
  CanvasIcon,
  ChatIcon,
  FeedbackIcon,
  GridIcon,
  MoreIcon,
  SidebarIcon,
  SplitIcon
} from './components/icons'
import { NavButtons } from './components/NavButtons'
import { StatusChips } from './components/StatusChips'
import { Tour } from './components/Tour'
import { SpaceSwitcher } from './components/SpaceSwitcher'
import { WindowControls } from './components/WindowControls'
import { useSpaceDir } from './hooks/useSpaceDir'
import { holdOverlay, releaseOverlay, releaseOverlayLater } from './overlay'
import { getSlide, getSlideY, slideTarget, slideTo, slideYTo } from './slide'
import { useScheme } from './useScheme'
import { useSwipe } from './hooks/useSwipe'
import { useTabDragStore, type ClickMods } from './hooks/useTabDrag'
import { useStableCallback } from './hooks/useStableCallback'
import { useListTab, useListTabs } from './hooks/useListTabs'
import { useStackEntries } from './hooks/useStackEntries'
import { useTabHover } from './hooks/useTabHover'
import { useTabs } from './hooks/useTabs'
import { useSidebarClip } from '@renderer/tabClip'
import { DEFAULT_SETTINGS, SEARCH_ENGINES } from '@shared/settings'
import type { LoginEdits, PasswordPrompt, Settings } from '@shared/types'
import { promptBox } from '@shared/anchor'
import { chromeVars } from '@shared/color'
import {
  DragLayerFor,
  DragMarks,
  DropIndicatorFor,
  PanesWithDrag,
  TabSlide
} from './components/DragConnected'
import { Sidebar } from './components/Sidebar'
import { HorizontalTabs } from './components/HorizontalTabs'
import { Recover } from './Recover'
import { LiveHosts } from './LiveHosts'
import { startFileTransfers } from './fileSend'
import { LiveWatchPanel } from './canvas/LiveShare'
import { NowPlaying } from './canvas/TabStrip'
import { narrowStep } from '@shared/narrow'

/** The board's own search does not offer opening the board. */
const ON_BOARD_HIDDEN = ['canvas']
type Mode = 'grid' | 'stack' | 'search' | 'canvas' | null

/** The all-tabs grid is switched off for now: no button, shortcut or palette entry opens it. */
const GRID_VIEW = false

/** Why the chat button is off. */
const CHAT_BLOCKED = 'Chat is off in private and Tor tabs'

const BASE_ROW_H = 38 // tab row height at density 1

const WHEEL_PER_CARD = 160 // DOM wheel units that move the stack by one card
const SNAP_MS = 160 // idle time before the stack settles on the nearest card

const clamp = (v: number, lo: number, hi: number): number => Math.min(hi, Math.max(lo, v))

// The window closed on the canvas board last time (public/boot.js read it before the first paint): it opens on the
// board, so the tabs, sidebar and page are never painted on the way there. Main says for sure (getState's `canvas`)
// once it is asked; until then this keeps the chrome away.
const BOOT_BOARD = document.documentElement.dataset.board === '1'

function App(): React.JSX.Element {
  const {
    tabs,
    tabGroups,
    activeId,
    layout,
    thumbs,
    active,
    spaces,
    activeSpaceId,
    activeSpace,
    tor,
    notice,
    nowPlaying,
    screenKind
  } = useTabs()
  const [sidebarOpen, setSidebarOpen] = useState(true)
  // Opened by the pointer touching the left edge (a setting): it closes itself when the pointer leaves.
  const [openedByHover, setOpenedByHover] = useState(false)
  const openedByHoverRef = useRef(false)
  useEffect(() => {
    openedByHoverRef.current = openedByHover
  }, [openedByHover])
  // Any deliberate open or close (button, shortcut) takes the sidebar out of that automatic mode.
  const setSidebar = useCallback((next: boolean | ((open: boolean) => boolean)) => {
    setOpenedByHover(false)
    setSidebarOpen(next)
  }, [])
  // The toggle (button, Ctrl+B) on a sidebar the pointer brought out keeps it open instead of closing it.
  const toggleSidebar = useCallback(() => {
    if (openedByHoverRef.current) setOpenedByHover(false)
    else setSidebar((o) => !o)
  }, [setSidebar])
  const [mode, setModeState] = useState<Mode>(null)
  // starting toward the board (BOOT_BOARD): no chrome and no page until the board is up or it turns out there is none
  const [booting, setBooting] = useState(BOOT_BOARD)
  // whether main brought the session back on the board (null until asked)
  const [startBoard, setStartBoard] = useState<boolean | null>(null)
  const [settings, setSettings] = useState<Settings>(DEFAULT_SETTINGS)
  const [settingsReady, setSettingsReady] = useState(false)
  // The chat panel: docked beside the page, so the page views are laid out smaller while it is open.
  const [chatOpen, setChatOpen] = useState(false)
  const [chatWidth, setChatWidth] = useState(loadChatWidth)
  const [chatResizing, setChatResizing] = useState(false)
  const [chatFocus, setChatFocus] = useState(0)
  const [chatDraft, setChatDraft] = useState<ChatDraft | null>(null) // a selection to ask about, put in the box
  // the chat panel stays shut on the canvas board (it has its own Ask bar), whatever asks for it
  const inCanvasRef = useRef(false)
  // The chat entry is always there in the tab view: with AI off or no model ready the panel opens on a short note
  // saying why, with the way to Settings (hiding the button left people unable to find chat at all). A private or Tor
  // tab in front: the button is there but off, and says so.
  const chatBlockedRef = useRef(false)
  const toggleChat = useCallback(() => {
    if (inCanvasRef.current || chatBlockedRef.current) return
    setChatOpen((o) => !o)
    setChatDraft(null)
    setChatFocus((k) => k + 1)
  }, [])
  const chatBlocked = !!active && (active.private || active.tor)
  useEffect(() => {
    chatBlockedRef.current = chatBlocked
  }, [chatBlocked])
  // Canvas is immersive: the chat panel and the sidebar fold away and the top bar goes (none of them is mounted on
  // the board), and leaving the canvas puts every one of them back as it was.
  // Any switch to a tab while canvas is shown (sidebar, Ctrl+Tab, Ctrl+1..9, the command bar) opens that tab in the
  // board's preview: the board stays, and the preview's recent tabs switch between them.
  const canvasTab = useRef<number | null>(null)
  // switching space while on the board shows that space's board: the tab change that comes with it is not a pick
  const spaceSwitchAt = useRef(0)
  /** The space on screen, for live tabs shown in it (the Watch chip and its viewer). */
  const activeSpaceInfo = {
    id: activeSpaceId,
    shared: !!spaces.find((x) => x.id === activeSpaceId)?.shared
  }
  const lastSpace = useRef(activeSpaceId)
  useEffect(() => {
    if (lastSpace.current !== activeSpaceId) spaceSwitchAt.current = performance.now()
    lastSpace.current = activeSpaceId
  }, [activeSpaceId])
  useEffect(() => {
    if (mode !== 'canvas') {
      canvasTab.current = null
      return
    }
    if (canvasTab.current === null) canvasTab.current = activeId
    else if (activeId !== null && performance.now() - spaceSwitchAt.current < 1500)
      canvasTab.current = activeId
    else if (activeId !== null && activeId !== canvasTab.current) {
      // the tab it was on closed (its card was closed on the board): main moved on to another, nobody picked it
      const closed = !tabs.some((t) => t.id === canvasTab.current)
      canvasTab.current = activeId
      if (!closed)
        window.dispatchEvent(new CustomEvent('panes:canvas-show', { detail: { id: activeId } }))
    }
  }, [mode, activeId, tabs])
  useEffect(() => {
    inCanvasRef.current = mode === 'canvas'
  }, [mode])
  const beforeCanvas = useRef<{ chat: boolean; sidebar: boolean } | null>(null)
  const chatOpenRef = useRef(false)
  const sidebarOpenRef = useRef(true)
  useEffect(() => {
    chatOpenRef.current = chatOpen
    sidebarOpenRef.current = sidebarOpen
  }, [chatOpen, sidebarOpen])
  // A narrow window keeps its width for the page: the pinned sidebar tucks away, and comes back when it is wide again
  useEffect(() => {
    let state = { narrow: false, tucked: false }
    const check = (): void => {
      const step = narrowStep(
        state,
        innerWidth,
        sidebarOpenRef.current && !openedByHoverRef.current
      )
      state = step.next
      if (step.sidebar) setSidebar(step.sidebar === 'open')
    }
    check()
    addEventListener('resize', check)
    return () => removeEventListener('resize', check)
  }, [setSidebar])
  useEffect(() => {
    if (mode === 'canvas') {
      if (beforeCanvas.current) return
      beforeCanvas.current = { chat: chatOpenRef.current, sidebar: sidebarOpenRef.current }
      setChatOpen(false)
      setSidebar(false)
    } else if (beforeCanvas.current) {
      const was = beforeCanvas.current
      beforeCanvas.current = null
      setChatOpen(was.chat)
      setSidebar(was.sidebar)
    }
  }, [mode, setSidebar])
  // "Ask AI about ..." in a right-click menu: open the panel, with the selection quoted in its box
  useEffect(
    () =>
      window.api.onAskAi((text) => {
        if (inCanvasRef.current) return
        setChatOpen(true)
        setChatFocus((k) => k + 1)
        if (text)
          setChatDraft({
            text: `About this: "${text}"

`,
            key: Date.now()
          })
      }),
    []
  )
  const [passwordPrompt, setPasswordPrompt] = useState<PasswordPrompt | null>(null)
  useEffect(() => window.api.onPasswordPrompt(setPasswordPrompt), [])
  const answerPassword = (answer: 'save' | 'never' | 'dismiss', edits?: LoginEdits): void => {
    window.api.answerPassword(answer, edits)
    setPasswordPrompt(null)
  }
  // The version waiting to be installed, if any: the sidebar shows a pill for it.
  const [updateVersion, setUpdateVersion] = useState<string | null>(null)
  // Set from the moment Restart is chosen until the window goes: a veil says what is happening.
  const [installing, setInstalling] = useState<string | null>(null)
  useEffect(() => {
    if (!installing) return
    void holdOverlay('installing')
    return () => void releaseOverlay('installing')
  }, [installing])
  useEffect(() => {
    const apply = (s: UpdateState): void => {
      setUpdateVersion(s.kind === 'ready' ? s.version : null)
      setInstalling(s.kind === 'installing' ? s.version : null)
    }
    void window.api.getUpdateState().then(apply)
    return window.api.onUpdateState(apply)
  }, [])
  // Whether the system already opens links with Panes; asked again when you come back from its settings.
  const [isDefault, setIsDefault] = useState(true)
  useEffect(() => {
    const check = (): void => void window.api.isDefaultBrowser().then(setIsDefault)
    check()
    window.addEventListener('focus', check)
    return () => window.removeEventListener('focus', check)
  }, [])
  const [anchor, setAnchor] = useState<Anchor | null>(null) // where the command bar grows out of
  const [peekBar, setPeekBar] = useState(false) // pointer at the top edge brings an auto-hidden top bar back
  const [searchPending, setSearchPending] = useState(false) // search is opening: the bar comes out first, so it can attach to it
  const autoHideRef = useRef(false)

  // Event handlers outlive renders, so they read the latest values through refs.
  const modeRef = useRef<Mode>(null)
  // the split view's tabs, offered as one row in search while another tab is in front
  const splitTabs = useMemo(() => (layout ? leaves(layout) : []), [layout])
  const latest = useRef({ tabs, activeId, layout })
  useEffect(() => {
    latest.current = { tabs, activeId, layout }
  }, [tabs, activeId, layout])
  const setMode = useCallback((m: Mode) => {
    modeRef.current = m
    setModeState(m)
  }, [])
  // The canvas borrows the address bar's search popover (its new-tab prompt, a card's address): the pick goes back
  // to the board instead of opening anything.
  const [cvSearch, setCvSearch] = useState<CanvasSearchRequest | null>(null)
  useEffect(() => {
    const ask = (e: Event): void => {
      const d = (e as CustomEvent<CanvasSearchRequest>).detail
      if (d && modeRef.current === 'canvas') setCvSearch(d)
    }
    window.addEventListener('panes:canvas-search', ask)
    return () => window.removeEventListener('panes:canvas-search', ask)
  }, [])
  const answerCvSearch = useCallback((req: number, text: string | null, kind?: TabKind): void => {
    setCvSearch((cur) => (cur?.req === req ? null : cur))
    window.dispatchEvent(
      new CustomEvent('panes:canvas-search-result', { detail: { req, text, kind } })
    )
  }, [])
  // the tab view's search, opened in private or Tor mode (Ctrl+Shift+N, the menus): what is typed opens in that kind
  // of tab, with no blank tab made first. Back to ordinary whenever the search closes.
  const [searchKind, setSearchKind] = useState<TabKind | undefined>(undefined)
  // the board itself is about to switch tabs (two cards joined in split view): stay on the board for that one
  useEffect(() => {
    const expect = (e: Event): void => {
      const id = (e as CustomEvent<{ id?: unknown }>).detail?.id
      if (modeRef.current === 'canvas' && typeof id === 'number') canvasTab.current = id
    }
    window.addEventListener('panes:canvas-expect', expect)
    return () => window.removeEventListener('panes:canvas-expect', expect)
  }, [])

  // ---- overlays (the native view sits above the UI, so hide it before showing one) ----
  const opening = useRef(false)
  /** The board was asked for while something else was still opening (the address popover of a blank tab at start):
   * it is not dropped, it takes over once that is up. */
  const boardWaiting = useRef(false)
  // The first board, opened as the window starts, comes in without the page-to-card entrance (and without waiting
  // for fresh pictures of pages nobody has seen yet). A ref for openOverlay, state for the render.
  const quietRef = useRef(BOOT_BOARD)
  const [quietBoard, setQuietState] = useState(BOOT_BOARD)
  const setQuiet = useCallback((q: boolean) => {
    quietRef.current = q
    setQuietState(q)
  }, [])
  const releasedEarly = useRef(false)
  // Letting go of Ctrl must not commit: the view was opened by a one-shot shortcut (a touchpad gesture sends it,
  // Ctrl is already up) or by Ctrl+wheel, and from then on it stays open until a card is chosen or Esc.
  const stackSticky = useRef(false)
  const releaseRef = useRef<Settings['paneViewRelease']>('stay')
  const stackPos = useMotionValue(0)
  const snapTimer = useRef<number | undefined>(undefined)

  const closeOverlay = useCallback(() => {
    stackSticky.current = false
    setSearchKind(undefined)
    setMode(null)
  }, [setMode])
  // the board leaving, `pick` the tab to show; one function for its whole life, so the window's own renders (a
  // setting, the sidebar) do not render the board again (Canvas is memoised)
  const exitCanvas = useCallback(
    (pick: number | null) => {
      setQuiet(false)
      if (pick !== null) window.api.activateTab(pick)
      closeOverlay()
    },
    [setQuiet, closeOverlay]
  )

  const commitStack = useCallback(() => {
    const { tabs: ts, layout: l, activeId: a } = latest.current
    const entries = stackEntries(ts, l, a)
    const entry = entries[clamp(Math.round(stackPos.get()), 0, entries.length - 1)]
    if (entry) window.api.activateTab(entry.primaryId)
    closeOverlay()
  }, [stackPos, closeOverlay])

  const openOverlay = useCallback(
    async (m: 'grid' | 'stack' | 'search' | 'canvas') => {
      if (m === 'grid' && !GRID_VIEW) return
      if (modeRef.current) return setMode(m) // already hidden, just switch
      if (opening.current) {
        if (m === 'canvas') boardWaiting.current = true
        return
      }
      opening.current = true
      if (m === 'search') {
        const findBar = (): HTMLElement | undefined =>
          [...document.querySelectorAll<HTMLElement>('.address')]
            .filter((el) => !el.closest('[inert]'))
            .find((el) => {
              const r = el.getBoundingClientRect()
              return r.width > 0 && r.height > 0
            })
        let barEl = findBar()
        if (!barEl && autoHideRef.current) {
          // the top bar is tucked away: bring it out and wait for it to settle, then grow the popover from it
          setSearchPending(true)
          await new Promise((r) => setTimeout(r, 200))
          barEl = findBar()
        }
        const bar = barEl?.getBoundingClientRect()
        const radius = barEl ? parseFloat(getComputedStyle(barEl).borderTopLeftRadius) || 8 : 8
        const stage = document.querySelector('.stage')?.getBoundingClientRect()
        setAnchor(
          bar
            ? { left: bar.left, top: bar.top, width: bar.width, height: bar.height, radius }
            : stage
              ? {
                  left: stage.left + Math.max(0, (stage.width - 600) / 2),
                  top: stage.top + 6,
                  width: Math.min(600, stage.width),
                  height: 40,
                  radius
                }
              : null
        )
      }
      // the board opened as the window starts needs no fresh pictures of pages nobody has seen yet
      // only the search popover leaves the page in view (it goes on live under it); the rest cover it. Search still
      // takes a quick picture of a page that changed, so what shows before the live stream lands is the page as it is
      await holdOverlay(
        'app',
        m === 'search' ? 'changed' : !(m === 'canvas' && quietRef.current),
        undefined,
        m === 'search'
      )
      opening.current = false
      setMode(m)
      setSearchPending(false) // the open search holds the bar from here
      if (boardWaiting.current) {
        boardWaiting.current = false
        if (m !== 'canvas') setMode('canvas')
      }
      if (m === 'stack' && releasedEarly.current) {
        releasedEarly.current = false
        commitStack()
      }
    },
    [setMode, commitStack]
  )

  // closed on the board: the board again, straight away
  useEffect(() => {
    void window.api.getState().then((d) => {
      // (over the address popover a restored blank tab may already have opened: the board replaces it)
      if (d.canvas && modeRef.current !== 'canvas') {
        setQuiet(true)
        void openOverlay('canvas')
      }
      setStartBoard(!!d.canvas)
    })
  }, [openOverlay, setQuiet])
  // While booting toward the board the pages are held off screen from the start (no page, and no fresh pictures to
  // wait for: nothing has been seen yet), and let go once the board holds them itself or there is to be no board.
  useEffect(() => {
    if (!booting) return
    void holdOverlay('boot', false)
    const stuck = window.setTimeout(() => setBooting(false), 5000) // never left without a window
    return () => {
      window.clearTimeout(stuck)
      void releaseOverlay('boot')
    }
  }, [booting])
  useEffect(() => {
    try {
      if (mode === 'canvas') localStorage.setItem('panes:board', '1')
      else if (mode === null && !booting) localStorage.setItem('panes:board', '0')
    } catch {
      // storage off: the next start goes by tabs first, as before
    }
  }, [mode, booting])

  // how the space on screen was last seen browsed (see the board effect below, boardStep)
  const browseSeen = useRef<BrowseSeen | null>(null)
  const toggleCanvas = useCallback(() => {
    if (modeRef.current === 'canvas') window.dispatchEvent(new Event('panes:canvas-exit'))
    // from nothing, or from another overlay (the address popover a new tab opens, the overview): to the board
    else void openOverlay('canvas')
  }, [openOverlay])

  const nudgeStack = useCallback(
    (cards: number, snapNow = false) => {
      const { tabs: ts, layout: l, activeId: a } = latest.current
      const n = stackEntries(ts, l, a).length
      stackPos.set(clamp(stackPos.get() + cards, 0, n - 1))
      window.clearTimeout(snapTimer.current)
      const snap = (): void => stackPos.set(clamp(Math.round(stackPos.get()), 0, n - 1))
      if (snapNow) snap()
      else snapTimer.current = window.setTimeout(snap, SNAP_MS)
    },
    [stackPos]
  )

  const onStackWheel = useCallback(
    (dy: number) => {
      if (modeRef.current === null && !opening.current) {
        const { tabs: ts, layout: l, activeId: id } = latest.current
        stackPos.jump(
          Math.max(
            0,
            stackEntries(ts, l, id).findIndex((e) => e.tabs.some((t) => t.id === id))
          )
        )
        releasedEarly.current = false
        // With "stay open" (Settings), letting go of Ctrl once the view is up leaves it open and the wheel alone keeps
        // scrolling; a flick that ends before it has opened still lands on the tab it reached (see releasedEarly).
        stackSticky.current = releaseRef.current === 'stay'
        void openOverlay('stack')
      } else if (modeRef.current === 'grid') {
        setMode('stack')
      }
      nudgeStack(dy / WHEEL_PER_CARD)
    },
    [stackPos, openOverlay, nudgeStack, setMode]
  )

  // keys typed into a page just after Ctrl+T, before the window had the keyboard: the search's
  useEffect(() => window.api.onTypeAheadKey(pageKey), [])
  // files sent straight to and from people in shared spaces (fileSend.ts)
  useEffect(() => startFileTransfers(), [])
  useEffect(() => {
    const offCmd = window.api.onCommand((cmd) => {
      if (cmd === 'type-ahead') return startTypeAhead()
      if (cmd === 'new-private' || cmd === 'new-tor') {
        setSearchKind(cmd === 'new-tor' ? 'tor' : 'private')
        if (modeRef.current !== 'search') void openOverlay('search') // (open already: it takes the mode)
        return
      }
      if (cmd === 'focus-address') {
        setSearchKind(undefined)
        // on the canvas board a new tab asks what to open there, instead of swapping the board for search
        if (modeRef.current === 'canvas') window.dispatchEvent(new Event('panes:canvas-new'))
        else if (modeRef.current === 'search') {
          // already open, but a click took the keyboard away: give it back to the search's input
          const input = document.querySelector<HTMLInputElement>('.pal-input input')
          input?.focus()
          input?.select()
        } else void openOverlay('search')
      } else if (cmd === 'toggle-sidebar') {
        toggleSidebar()
      } else if (cmd === 'toggle-chat') {
        toggleChat()
      } else if (cmd === 'open-stack') {
        if (modeRef.current === 'stack') return closeOverlay()
        const { tabs: ts, layout: l, activeId: id } = latest.current
        const at = stackEntries(ts, l, id).findIndex((e) => e.tabs.some((t) => t.id === id))
        stackPos.jump(Math.max(0, at))
        stackSticky.current = true
        void openOverlay('stack')
      } else if (cmd === 'toggle-canvas') {
        toggleCanvas()
      } else if (cmd === 'toggle-taskview') {
        if (modeRef.current === 'grid') closeOverlay()
        else void openOverlay('grid')
      }
    })
    const offWheel = window.api.onStackWheel(onStackWheel)
    const offRelease = window.api.onStackRelease(() => {
      // Letting go of Ctrl lands on the card, unless the pointer is on a close button: then the stack
      // stays open (click a card or press Esc to leave), so a card can be closed with the mouse.
      if (modeRef.current === 'stack') {
        if (stackSticky.current) return
        if (!document.querySelector('.stack-close:hover')) commitStack()
      } else if (opening.current) releasedEarly.current = true
    })
    // Ctrl+wheel over the UI itself (not a page view).
    // A touchpad pinch arrives as a wheel event with ctrlKey set but no Ctrl key down: only the real key opens the view.
    let ctrlDown = false
    const onKeyState = (e: KeyboardEvent): void => {
      if (e.key === 'Control' || e.key === 'Meta') ctrlDown = e.type === 'keydown'
    }
    const onBlur = (): void => {
      ctrlDown = false
    }
    const onDomWheel = (e: WheelEvent): void => {
      if (e.ctrlKey && !ctrlDown && modeRef.current !== 'stack') return e.preventDefault() // a pinch: nothing to do
      if (!e.ctrlKey && modeRef.current !== 'stack') return
      e.preventDefault()
      onStackWheel(e.deltaY)
    }
    window.addEventListener('keydown', onKeyState)
    window.addEventListener('keyup', onKeyState)
    window.addEventListener('blur', onBlur)
    window.addEventListener('wheel', onDomWheel, { passive: false })
    return () => {
      offCmd()
      offWheel()
      offRelease()
      window.removeEventListener('wheel', onDomWheel)
      window.removeEventListener('keydown', onKeyState)
      window.removeEventListener('keyup', onKeyState)
      window.removeEventListener('blur', onBlur)
    }
  }, [
    closeOverlay,
    openOverlay,
    onStackWheel,
    commitStack,
    toggleSidebar,
    toggleChat,
    toggleCanvas,
    stackPos
  ])

  // Global settings, overridden per space; everything visual hangs off CSS variables on the root.
  useEffect(() => {
    const apply = (raw: Settings): void => {
      const s = { ...DEFAULT_SETTINGS, ...raw } // older saved files lack newer keys
      setSettings(s)
      // AI turned off: the chat goes, and does not come back by itself when AI is turned on again
      if (!s.ai.enabled) setChatOpen(false)
    }
    void window.api.getSettings().then((s) => {
      apply(s)
      setSettingsReady(true)
    })
    return window.api.onSettings(apply)
  }, [])
  const effective = { ...settings, ...activeSpace?.ui }
  // the tour: whenever "Take the tour" is picked (never by itself)
  const [tourOpen, setTourOpen] = useState(false)
  /** A quick action picked in the search popover, from a tab or from the canvas alike. */
  const runSearchAction = (id: string): void => {
    if (id === 'new-space') window.api.createSpace()
    else if (id === 'sidebar') toggleSidebar()
    else if (id === 'grid') void openOverlay('grid')
    else if (id === 'canvas') toggleCanvas()
    else if (id === 'tour') setTourOpen(true)
    else if (id === 'chat' && !inCanvasRef.current && !chatBlockedRef.current) {
      setChatOpen(true)
      setChatFocus((k) => k + 1)
    } else if (id === 'ai-settings') window.api.chatAction('settings')
    else window.api.runAction(id) // everything else main does (TabManager.runAction)
  }
  // Onboarding done: straight into the way of browsing it picked (the board opens below, once onboarded). The tour is
  // not shown by itself any more; it is there when asked for ("Take the tour" in search).
  // Browse with tabs or the canvas: a canvas space opens straight into its board, and one switched to tabs leaves it
  const browse = browseWith(settings.browseWith, activeSpace)
  const spaceKnown = activeSpace !== null
  useEffect(() => {
    if (!settingsReady || !spaceKnown) return // the defaults before the real settings and spaces are not a choice
    // the first-run tour (and the tour after it) come first: a board picked there opens once they are done
    if (!settings.onboarded || tourOpen) return
    const next = { space: activeSpaceId, browse }
    const step = boardStep(browseSeen.current, next)
    browseSeen.current = next
    if (step === 'open') void openOverlay('canvas')
    else if (step === 'close' && modeRef.current === 'canvas')
      window.dispatchEvent(new Event('panes:canvas-exit'))
  }, [settingsReady, spaceKnown, activeSpaceId, browse, openOverlay, settings.onboarded, tourOpen])
  // The other way round: onto the board or off it by hand (the canvas button, Ctrl+Shift+K, Esc, a card popped out),
  // and the space's "Browse with" follows, so its settings say what the person is doing and it opens that way next
  // time. Marked as seen, so the effect above does not act on it again.
  useEffect(() => {
    if (!settingsReady || !spaceKnown || booting || (mode !== 'canvas' && mode !== null)) return
    const now = mode === 'canvas' ? 'canvas' : 'tabs'
    if (browse === now) return
    browseSeen.current = { space: activeSpaceId, browse: now }
    window.api.updateSpace(activeSpaceId, { browseWith: now })
    // only a move on or off the board is a choice: a space switched to (or its setting changed) already agrees
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [mode])
  // Booting ends with the board up, or once everything is known and nothing is going to open it (main did not bring
  // the session back on the board, and this space is not browsed with it).
  const noBoard =
    settingsReady &&
    spaceKnown &&
    startBoard === false &&
    !(browse === 'canvas' && settings.onboarded && !tourOpen)
  if (booting && (mode === 'canvas' || noBoard)) {
    setBooting(false)
    if (mode !== 'canvas') setQuietState(false) // the next board is opened by hand: it gets its entrance
  }
  useEffect(() => {
    quietRef.current = quietBoard
  }, [quietBoard])
  useEffect(() => {
    releaseRef.current = settings.paneViewRelease
  }, [settings.paneViewRelease])
  const rowH = Math.round(BASE_ROW_H * effective.density)
  // Along the top there is no sidebar at all: the tab bar and the toolbar row are always there.
  const horizontal = effective.tabLayout === 'horizontal'
  // The canvas board is a way to browse of its own, not a layer over the tabs: while it is up the sidebar, the top
  // bar(s), the tab stack and the edge watchers that bring them out are not there at all.
  const board = mode === 'canvas' || booting
  // the welcome tour is shown on its own, with no sidebar or bars, so the whole window is the page. Only in the
  // tab view: on the board the tour is a tab behind it like any other, and must not dress the board
  const immersive = !board && isWelcome(active?.url)
  const showSidebar = !horizontal && sidebarOpen && !immersive && !board
  // The search popover hangs off the address bar, which moves when the sidebar opens or closes: it ends with it.
  useEffect(() => {
    if (modeRef.current === 'search') closeOverlay()
  }, [showSidebar, closeOverlay])
  // A sidebar the pointer asked for floats over the page instead of pushing it: the page keeps its size, so
  // nothing in it is laid out or repainted for what is a glance at the tab list.
  const pushed = showSidebar && !openedByHover
  const spaceDir = useSpaceDir(spaces, activeSpaceId)
  // The hover sidebar slides in from the left while the page area, at its own size, slides over by the same
  // amount; the page views are moved by the main process in step (no layout, no snapshots, nothing resized).
  const [hoverShown, setHoverShown] = useState(false)
  useEffect(() => {
    const target = openedByHover && showSidebar ? effective.sidebarWidth : 0
    if (getSlide() === target) return
    // shown from the first frame of the slide (the spring moves it on that frame too)
    const shown = target > 0 ? requestAnimationFrame(() => setHoverShown(true)) : 0
    let current = true
    // on a spring: a sidebar the pointer leaves on its way in turns back with the speed it has, never a jolt
    void slideTo(target, effective.sidebarWidth).then(() => {
      if (!current || target !== 0) return
      // Leaving hover mode hands the sidebar back to the ordinary rules, whose width transition would run from
      // the hover width down to nothing and shove the page along with it: switch transitions off across the change.
      const root = document.documentElement.classList
      root.add('no-anim')
      setHoverShown(false)
      requestAnimationFrame(() => requestAnimationFrame(() => root.remove('no-anim')))
    })
    return () => {
      current = false
      cancelAnimationFrame(shown)
    }
  }, [openedByHover, showSidebar, effective.sidebarWidth])
  const barAutoHidden = !pushed && !horizontal && !board && settings.autoHideTopBar
  // the sidebar and the top bar are never both brought out by the pointer: whichever came first keeps the stage
  const peeking = peekBar && !openedByHover
  const peekRef = useRef(false)
  useEffect(() => {
    peekRef.current = peeking
  }, [peeking])
  // with top tabs the bar that comes out is the tab strip (34) and the toolbar (its 6 of padding more) together
  const barPx = Math.round(
    ((horizontal ? 46 : 6) + 26 * effective.addressSize) * effective.density * effective.uiScale
  )
  // The top bar the pointer brings out slides down over the page area while the page area, at its own size, slides
  // down with it (the page views follow from the main process): the page is not laid out or repainted for a glance
  // at the bar, and a little of its foot runs off the window instead.
  const [barShown, setBarShown] = useState(false)
  // the bar stays out while search, a save-password prompt or find is using it, whatever the pointer does
  const barHeld = mode === 'search' || searchPending || !!passwordPrompt
  useEffect(() => {
    autoHideRef.current = barAutoHidden
  }, [barAutoHidden])
  const barOver = barAutoHidden && (peeking || barHeld || barShown)
  const stripHidden = pushed || (barAutoHidden && !peeking && !barHeld && !barShown)
  const barTarget = barAutoHidden && (peeking || barHeld) ? barPx : 0
  useEffect(() => {
    if (getSlideY() === barTarget) return
    // shown from the first frame of the slide (the spring moves it on that frame too)
    const shown = barTarget > 0 ? requestAnimationFrame(() => setBarShown(true)) : 0
    let current = true
    void slideYTo(barTarget, barPx).then(() => {
      if (!current || barTarget !== 0) return
      // the bar goes back into the ordinary rules, whose transitions must not run across the change
      const root = document.documentElement.classList
      root.add('no-anim')
      setBarShown(false)
      requestAnimationFrame(() => requestAnimationFrame(() => root.remove('no-anim')))
    })
    return () => {
      current = false
      cancelAnimationFrame(shown)
    }
  }, [barTarget, barPx])
  useEffect(() => {
    window.api.watchTopBar(barAutoHidden, barPx)
  }, [barAutoHidden, barPx])
  useEffect(() => window.api.onPeekBar(setPeekBar), [])
  // split view headers on hover: main watches the cursor at the top of the split's pages (shared/paneHead.ts)
  useEffect(() => {
    window.api.watchPaneHeads(settings.paneHeadsOnHover)
    return () => window.api.watchPaneHeads(false)
  }, [settings.paneHeadsOnHover])
  useEffect(() => {
    window.api.watchSidebar(
      settings.sidebarHover && !horizontal && !board,
      sidebarOpen,
      openedByHover,
      effective.sidebarWidth
    )
  }, [settings.sidebarHover, board, horizontal, sidebarOpen, openedByHover, effective.sidebarWidth])
  useEffect(
    () =>
      window.api.onSideHover((action) => {
        // The search popover hangs off the address bar, which moves when the sidebar does; leave the
        // layout alone until it is dismissed (the pointer keeps asking, so a close still follows).
        if (modeRef.current !== null) return
        if (action === 'open' && peekRef.current) return // the top bar is out: leave the sidebar for later
        setSidebarOpen(action === 'open')
        setOpenedByHover(action === 'open')
      }),
    []
  )

  const { accent, uiScale, density, addressSize, pageMargin, sidebarWidth } = effective
  // a private or Tor page on screen makes the whole window dark, Tor's in its own purple; on the board that is the page
  // open in its preview, not the tab left active behind it (main's screenKind), so closing the preview puts it back
  // On the board the preview says its kind itself (kindEase.ts) as the page or the split's pane in front changes, so
  // the look follows at once instead of on main's next push; with no preview the board is never private.
  const previewKind = usePreviewKind()
  const kind = mode === 'canvas' ? (previewKind ?? 'normal') : screenKind
  // and the colours ease into it (about 180 ms) rather than flip
  useKindEase(kind)
  // macOS: the window's own buttons sit centred on the bar that hosts them, where the other platforms draw
  // WindowControls, and go while nothing does (the board's preview covers the window, a hidden top bar, the welcome)
  const buttonsHost = buttonsHostOf({
    board,
    preview: !!previewKind,
    immersive,
    horizontal,
    sidebar: showSidebar,
    stripHidden,
    right: window.api.macButtonsRight
  })
  useEffect(() => {
    if (window.api.platform !== 'darwin') return
    window.api.setMacButtons(
      buttonsHost && macButtonsY(buttonsHost, { s: uiScale, d: density, addr: addressSize })
    )
  }, [buttonsHost, uiScale, density, addressSize])
  // the welcome tour follows the space's light or dark as it is picked there (it is the space being set up)
  const scheme = useScheme(kind !== 'normal' ? 'dark' : activeSpace?.mode)
  const theme = immersive
    ? WELCOME_THEME
    : kind !== 'normal'
      ? KIND_THEME[kind]
      : (activeSpace ?? { color: accent, color2: null, tint: 0, grain: 0 })
  useEffect(() => {
    const root = document.documentElement.style
    // colours, readable tint and the highlight, worked out once for the window and its popover views alike
    const vars: Record<string, string> = {
      '--s': String(uiScale),
      '--d': String(density),
      '--addr': String(addressSize),
      '--edge': `${pageMargin}px`,
      '--sidebar-full': `${sidebarWidth}px`,
      ...chromeVars(
        { color: theme.color, color2: theme.color2, tint: theme.tint },
        scheme === 'dark',
        accent,
        DEFAULT_SETTINGS.accent
      ),
      '--grain': String(theme.grain)
    }
    for (const [k, v] of Object.entries(vars)) root.setProperty(k, v)
    document.documentElement.dataset.scheme = scheme
    // Kept for the next start, which puts it back before its first paint (public/boot.js). Only the everyday theme: a
    // private or Tor tab's dark one, or the welcome page's, would otherwise be what the next start opens in.
    if (kind === 'normal' && !immersive) {
      try {
        localStorage.setItem('panes:boot', JSON.stringify({ scheme, vars }))
      } catch {
        // storage full or off: the next start just has the default for a moment
      }
    }
  }, [
    kind,
    immersive,
    accent,
    uiScale,
    density,
    addressSize,
    pageMargin,
    sidebarWidth,
    theme.color,
    theme.color2,
    theme.tint,
    theme.grain,
    scheme
  ])

  // With the sidebar closed the save prompt is a popover view over the page; tell it what to hang under: the
  // address bar, or on the canvas (no top bar, no sidebar) the open page's header, else the top of the window.
  const promptOpen = passwordPrompt !== null
  useEffect(() => {
    if (showSidebar || !promptOpen) return
    let last = ''
    const send = (): void => {
      const head = document.querySelector('.cv-panel-head')?.getBoundingClientRect()
      const title = document.querySelector('.cv-panel-title')?.getBoundingClientRect()
      const box = promptBox(
        [
          document.querySelector('.strip .address')?.getBoundingClientRect(),
          head && title
            ? { x: title.left, y: head.top, width: title.width, height: head.height }
            : null
        ],
        window.innerWidth
      )
      const anchor = {
        ...box,
        theme: { scheme, color: theme.color, color2: theme.color2 ?? theme.color }
      }
      const key = JSON.stringify(anchor)
      if (key === last) return
      last = key
      window.api.setPromptAnchor(anchor)
    }
    send()
    // The top bar may still be sliding in when the prompt arrives; measure again once it has settled.
    const settled = window.setTimeout(send, 400)
    window.addEventListener('resize', send)
    // A page opening or closing on the canvas moves what the card hangs under.
    let frame = 0
    const observer = new MutationObserver(() => {
      cancelAnimationFrame(frame)
      frame = requestAnimationFrame(send)
    })
    observer.observe(document.body, { childList: true, subtree: true })
    return () => {
      window.clearTimeout(settled)
      window.removeEventListener('resize', send)
      observer.disconnect()
      cancelAnimationFrame(frame)
      window.api.setPromptAnchor(null)
    }
  }, [showSidebar, promptOpen, board, scheme, theme.color, theme.color2])

  const toggleGrid = (): void => (mode === 'grid' ? closeOverlay() : void openOverlay('grid'))

  // Tabs picked with Shift (a run) or Ctrl (one at a time). A plain click, Escape, or any change of layout ends it.
  const [picked, setPicked] = useState<Selection>(NONE)
  const pickedRef = useRef(picked)
  useEffect(() => {
    pickedRef.current = picked
  }, [picked])
  const onTabClick = useCallback((id: number, mods: ClickMods) => {
    if (!mods.shift && !mods.ctrl) {
      setPicked(NONE)
      // the tab canvas opened over shows as not selected: clicking it must leave canvas too (activeId won't change)
      if (modeRef.current === 'canvas')
        window.dispatchEvent(new CustomEvent('panes:canvas-exit', { detail: { pick: id } }))
      window.api.activateTab(id)
      return
    }
    const { tabs: ts, activeId: a } = latest.current
    // a selection starts from the tab on screen, so Shift-clicking another tab picks the run between them
    const seed: Selection = a === null ? NONE : { ids: new Set([a]), anchor: a }
    const from = pickedRef.current.ids.size > 0 ? pickedRef.current : seed
    const next = click(
      from,
      ts.map((t) => t.id),
      id,
      mods
    )
    setPicked(next.ids.size > 1 ? next : NONE)
  }, [])
  const pickedIds = picked.ids
  // a new layout, space or tab count means the picked tabs are no longer what was picked
  const [seen, setSeen] = useState({ layout, activeSpaceId, count: tabs.length })
  if (
    seen.layout !== layout ||
    seen.activeSpaceId !== activeSpaceId ||
    seen.count !== tabs.length
  ) {
    setSeen({ layout, activeSpaceId, count: tabs.length })
    setPicked(NONE)
  }
  useEffect(() => {
    if (pickedIds.size === 0) return
    const onKey = (e: KeyboardEvent): void => {
      if (e.key === 'Escape') setPicked(NONE)
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [pickedIds])

  useTabHover()
  useSidebarClip({ tabs, activeId, picked: pickedIds, spaceId: activeSpaceId, off: mode !== null })
  // the downloads bin is tucked off the window while the pane view is open over that edge, and during the welcome tour
  useEffect(() => {
    window.api.hideDock(mode === 'stack' || mode === 'grid' || immersive)
  }, [mode, immersive])

  // App starts drags but does not read them: the pieces that show a drag subscribe to it (DragConnected.tsx)
  const { store: dragStore, start: startDrag } = useTabDragStore(onTabClick, () => ({
    order: latest.current.tabs.map((t) => t.id),
    groups: latest.current.tabs.map((t) => t.groupId),
    group: latest.current.layout ? leaves(latest.current.layout) : [],
    picked: [...pickedRef.current.ids],
    tiled:
      !!latest.current.layout &&
      latest.current.activeId !== null &&
      leaves(latest.current.layout).includes(latest.current.activeId)
  }))

  // The sidebar is memoised (it draws every tab): what it is handed keeps its identity, so a drag over the panes, a
  // popover or any other change of App leaves it alone.
  const onSidebarTabDown = useStableCallback((e: React.PointerEvent, id: number) =>
    startDrag(e, id, 'tab')
  )
  // what the tab lists draw: a push that only moved the tabs' used times leaves them alone (useListTabs)
  const listTabs = useListTabs(tabs)
  const listActive = useListTab(listTabs, activeId)
  const onPaneHeadDown = useStableCallback((e: React.PointerEvent, id: number) =>
    startDrag(e, id, 'pane')
  )
  const onSidebarSearch = useStableCallback(() => void openOverlay('search'))
  const onSidebarPassword = useStableCallback(answerPassword)
  const onSidebarGrid = useStableCallback(toggleGrid)
  const swipe = useSwipe(
    (dir) => window.api.activateTab(stepTab(tabs, activeId, dir)),
    // a swipe up on the address bar opens the panes view (the card stack), not the grid
    () => {
      const { tabs: ts, layout: l, activeId: id } = latest.current
      const at = stackEntries(ts, l, id).findIndex((e) => e.tabs.some((t) => t.id === id))
      stackPos.jump(Math.max(0, at))
      void openOverlay('stack')
    }
  )

  const onSidebarWheel = useStableCallback(swipe)
  // the panes view's cards and handlers, stable so its memoised cards and rail names skip App's renders
  const stackList = useStackEntries(listTabs, layout, activeId, mode === 'stack')
  const onStackStep = useStableCallback((d: number) => nudgeStack(d, true))
  const onStackJump = useStableCallback((i: number) => stackPos.set(i))
  const onStackClose = useStableCallback((entry: StackEntry) =>
    entry.tabs.forEach((t) => window.api.closeTab(t.id))
  )

  return (
    <div
      className={
        'app themed' +
        // split view headers show on hover: in the tab view and in the board's preview alike (shell.css)
        (settings.paneHeadsOnHover ? ' heads-hover' : '') +
        (showSidebar ? '' : ' sidebar-closed') +
        (hoverShown ? ' hover-open' : '') +
        (barOver ? ' bar-over' : '') +
        (mode === 'search' && settings.searchStyle === 'dropdown' ? ' search-drop' : '') +
        (immersive ? ' immersive' : '') +
        (horizontal ? ' horizontal' : '') +
        // side tabs beside the page (not floating over it, not the board): the tab you are on flows into the page
        (pushed && !horizontal && !board ? ' tabs-join' : '') +
        // top tabs: the tab you are on, the toolbar under it and the page are one surface
        (horizontal && !board ? ' tabs-join-top' : '') +
        (mode ? ' overlay-open' : '')
      }
      style={{ '--sidebar-w': pushed ? 'var(--sidebar-full)' : '0px' } as React.CSSProperties}
    >
      {/* tabs shown live in shared spaces keep going away from the board (LiveHosts.tsx) */}
      <LiveHosts spaces={spaces} tabs={tabs} />
      {/* watching someone's live tab in tab view (the board has its own) */}
      {mode !== 'canvas' && activeSpaceInfo && (
        <LiveWatchPanel spaceId={activeSpaceInfo.id} shared={activeSpaceInfo.shared} />
      )}
      <aside className="sidebar" inert={!showSidebar} ref={slideTarget}>
        {!board && (
          <Sidebar
            tor={tor}
            notice={notice}
            tabs={listTabs}
            tabGroups={tabGroups}
            activeId={activeId}
            active={listActive}
            layout={layout}
            spaces={spaces}
            activeSpaceId={activeSpaceId}
            urlDisplay={effective.urlDisplay}
            dir={spaceDir}
            onTabPointerDown={onSidebarTabDown}
            picked={pickedIds}
            onOpenSearch={onSidebarSearch}
            rowH={rowH}
            passwordPrompt={passwordPrompt}
            onAnswerPassword={onSidebarPassword}
            updateVersion={updateVersion}
            // the welcome tour asks first, on its last step
            defaultPrompt={settings.askDefaultBrowser && settings.onboarded && !isDefault}
            peeking={openedByHover}
            onToggle={toggleSidebar}
            onTaskView={GRID_VIEW ? onSidebarGrid : undefined}
            onChat={toggleChat}
            chatBlocked={chatBlocked}
            chatOpen={chatOpen}
            onCanvas={toggleCanvas}
            canvasOpen={false}
            onWheel={onSidebarWheel}
          />
        )}
      </aside>

      <main className="main" ref={slideTarget}>
        {board && <div className="board-drag" aria-hidden="true" />}
        {!board && (
          <div className="topbars">
            {horizontal && (
              <HorizontalTabs
                tabs={listTabs}
                tabGroups={tabGroups}
                activeId={activeId}
                layout={layout}
                spaces={spaces}
                activeSpaceId={activeSpaceId}
                dir={spaceDir}
                onTabPointerDown={onSidebarTabDown}
                picked={pickedIds}
              />
            )}
            <div
              className={
                'strip drag' +
                (stripHidden ? ' hidden' : '') +
                (barAutoHidden && peeking ? ' peeking' : '') +
                (horizontal ? ' hstrip' : '') +
                (horizontal && effective.fullWidthAddress ? ' full' : '')
              }
              inert={stripHidden}
              ref={slideTarget}
            >
              {/* controls on the left, buttons on the right, and the address bar in the true middle of the window */}
              <div className="strip-side start">
                {!horizontal && window.api.platform !== 'darwin' && <WindowControls />}
                {!horizontal && (
                  <button
                    className="icon-btn no-drag"
                    onClick={() => setSidebar(true)}
                    title="Show sidebar (Ctrl+B)"
                  >
                    <SidebarIcon />
                  </button>
                )}
                {!horizontal && <span className="tabbar-sep" aria-hidden="true" />}
                {!horizontal && (
                  <SpaceSwitcher
                    spaces={spaces}
                    activeSpaceId={activeSpaceId}
                    placement="down"
                    dir={spaceDir}
                    size={22}
                  />
                )}
                <NavButtons active={active} />
                {/* now playing in every space, beside the address (the board and its preview have it in their strip) */}
                <div className="strip-island no-drag">
                  <NowPlaying
                    items={nowPlaying}
                    spaces={spaces}
                    activeSpaceId={activeSpaceId}
                    here={activeId}
                    onList={(open) =>
                      open ? void holdOverlay('island') : releaseOverlayLater('island')
                    }
                  />
                </div>
              </div>
              <AddressBar
                active={active}
                onOpen={() => void openOverlay('search')}
                urlDisplay={effective.urlDisplay}
                paneFocus={!!layout && leaves(layout).includes(activeId ?? -1)}
                onWheel={swipe}
              />
              <div className="strip-side end">
                {!showSidebar && <StatusChips tor={tor} notice={notice} space={activeSpaceInfo} />}
                {!showSidebar && <SharingBar tabs={tabs} activeId={activeId} />}
                <button
                  className="icon-btn no-drag"
                  onClick={window.api.toggleSplit}
                  title="Split view (Ctrl+\)"
                >
                  <SplitIcon />
                </button>
                <button
                  className="icon-btn no-drag"
                  onClick={toggleCanvas}
                  title="Canvas (Ctrl+Shift+K)"
                  aria-label="Canvas"
                >
                  <CanvasIcon />
                </button>
                <button
                  className={'icon-btn no-drag' + (chatOpen ? ' active' : '')}
                  onClick={toggleChat}
                  disabled={chatBlocked}
                  title={chatBlocked ? CHAT_BLOCKED : 'Chat (Ctrl+Shift+L)'}
                  aria-label="Chat"
                  aria-pressed={chatOpen}
                >
                  <ChatIcon />
                </button>
                {GRID_VIEW && (
                  <button
                    className="icon-btn no-drag"
                    onClick={toggleGrid}
                    title="All tabs (Ctrl+Shift+A)"
                  >
                    <GridIcon />
                  </button>
                )}
                <button
                  className="icon-btn no-drag"
                  title="Send feedback"
                  aria-label="Send feedback"
                  onClick={window.api.sendFeedback}
                >
                  <FeedbackIcon />
                </button>
                <button
                  className="icon-btn no-drag"
                  title="Menu: bookmarks, history, downloads, settings"
                  aria-label="Menu"
                  aria-haspopup="menu"
                  onClick={(e) => {
                    const r = e.currentTarget.getBoundingClientRect()
                    window.api.appMenu(r.left, r.bottom + 4)
                  }}
                >
                  <MoreIcon />
                </button>
              </div>
            </div>
          </div>
        )}
        <div
          className={
            'stage-wrap' +
            (pushed ? '' : ' with-strip') +
            (horizontal ? ' hlayout' : '') +
            (pushed && !horizontal ? ' plane' : '') +
            (!pushed && hoverShown && !horizontal ? ' plane-hover' : '') +
            ((stripHidden || barOver || board) && !pushed ? ' no-bar' : '')
          }
          ref={slideTarget}
        >
          {/* With the top bar tucked away, its loading bar is gone too: show progress on the window's top edge. */}
          <AnimatePresence>
            {stripHidden && !pushed && active?.loading && (
              <motion.div
                key="rim"
                className="rim-load"
                aria-hidden="true"
                initial={{ opacity: 0 }}
                animate={{ opacity: 1 }}
                exit={{ opacity: 0 }}
                transition={{ duration: 0.25 }}
              >
                <span />
              </motion.div>
            )}
          </AnimatePresence>
          <div className="stage">
            {/* not under the board: its snapshots, headers and focus ring would peek round the board's edges */}
            {!board && (
              <PanesWithDrag
                store={dragStore}
                newTabPhoto={settings.newTabPhoto}
                newTabPhotoId={settings.newTabPhotoId}
                smartNewTab={settings.ai.enabled}
                dither={settings.newTabDither ? { color: theme.color, color2: theme.color2 } : null}
                tabs={tabs}
                activeId={activeId}
                layout={layout}
                thumbs={thumbs}
                onHeaderPointerDown={onPaneHeadDown}
              />
            )}
            <DropIndicatorFor store={dragStore} />
            {mode === 'stack' && effective.paneView === 'side' && (
              // the page stays in view beside the strip: a click anywhere on it leaves the view
              <div className="stack-scrim" onClick={closeOverlay} />
            )}
            <AnimatePresence
              onExitComplete={() => {
                if (modeRef.current === null) void releaseOverlay('app')
              }}
            >
              {mode === 'grid' && (
                <TaskView
                  key="grid"
                  entries={stackEntries(tabs, layout, activeId)}
                  tabs={tabs}
                  activeId={activeId}
                  thumbs={thumbs}
                  onPick={(id) => {
                    window.api.activateTab(id)
                    closeOverlay()
                  }}
                  onNew={() => {
                    window.api.createTab()
                    closeOverlay()
                  }}
                  onClose={closeOverlay}
                />
              )}
              {booting && mode !== 'canvas' && (
                // the board's empty surface, so the window's first paint is already the board's colour
                <div key="boot" className="cv" aria-hidden="true" />
              )}
              {mode === 'canvas' && (
                <Recover
                  key={`canvas-${activeSpaceId}`}
                  what="the board"
                  leave={{ label: 'Back to pages', run: closeOverlay }}
                >
                  <Canvas
                    quiet={quietBoard}
                    tabs={tabs}
                    activeId={activeId}
                    thumbs={thumbs}
                    spaceId={activeSpaceId}
                    spaces={spaces}
                    nowPlaying={nowPlaying}
                    notice={notice}
                    layout={layout}
                    onExit={exitCanvas}
                  />
                </Recover>
              )}
              {mode === 'search' && (
                <SearchPalette
                  key="search"
                  tabs={tabs}
                  split={splitTabs}
                  thumbs={thumbs}
                  active={active}
                  engineName={SEARCH_ENGINES[settings.searchEngine].name}
                  variant={settings.searchStyle}
                  ai={settings.ai.enabled}
                  anchor={anchor}
                  kind={searchKind}
                  onClose={closeOverlay}
                  onAction={(id) => {
                    closeOverlay()
                    runSearchAction(id)
                  }}
                />
              )}
              {mode === 'stack' && (
                <TabStack
                  key="stack"
                  side={effective.paneView === 'side'}
                  entries={stackList}
                  activeId={activeId}
                  thumbs={thumbs}
                  target={stackPos}
                  onStep={onStackStep}
                  onJump={onStackJump}
                  onCommit={commitStack}
                  onCancel={closeOverlay}
                  onCloseEntry={onStackClose}
                />
              )}
            </AnimatePresence>
            <AnimatePresence>
              {mode === 'canvas' && cvSearch && (
                <SearchPalette
                  key={`cv-search-${cvSearch.req}`}
                  tabs={tabs}
                  split={splitTabs}
                  // the preview's own page is the one in front: typing words from its title must not make
                  // "switch to this tab" the Enter pick, which would leave the person where they are
                  active={
                    cvSearch.tab !== undefined
                      ? (tabs.find((t) => t.id === cvSearch.tab) ?? active)
                      : active
                  }
                  // what it types for: the card's tab, or a new card (normal); never the tab left active behind the
                  // board, which put a normal board's search in Tor mode (no suggestions, no history)
                  pageKind={paletteKind({
                    onBoard: true,
                    target:
                      cvSearch.tab !== undefined
                        ? tabs.find((t) => t.id === cvSearch.tab)
                        : undefined
                  })}
                  engineName={SEARCH_ENGINES[settings.searchEngine].name}
                  variant="dropdown"
                  ai={settings.ai.enabled}
                  hide={ON_BOARD_HIDDEN}
                  anchor={cvSearch.anchor}
                  initial={cvSearch.initial}
                  thumbs={thumbs}
                  kind={cvSearch.kind}
                  newTab={cvSearch.newTab}
                  onPick={(text) => answerCvSearch(cvSearch.req, text)}
                  // private or Tor: the board opens it in its preview (never a blank tab, never a second popover)
                  onKind={(text, k) => answerCvSearch(cvSearch.req, text, k)}
                  // an open tab: its card opens in the preview (the board's own way to a tab), nothing new is made
                  onPickTab={(id) =>
                    window.dispatchEvent(new CustomEvent('panes:canvas-show', { detail: { id } }))
                  }
                  onClose={() => answerCvSearch(cvSearch.req, null)}
                  onAction={(id) => {
                    answerCvSearch(cvSearch.req, null)
                    runSearchAction(id)
                  }}
                />
              )}
            </AnimatePresence>
          </div>
          <AnimatePresence>
            {chatOpen && (
              <ChatPanel
                key="chat"
                tabs={tabs}
                active={active}
                width={chatWidth}
                onWidth={setChatWidth}
                resizing={chatResizing}
                onResizing={setChatResizing}
                focusKey={chatFocus}
                draft={chatDraft}
                onClose={() => {
                  setChatOpen(false)
                  setChatDraft(null)
                }}
              />
            )}
          </AnimatePresence>
        </div>
      </main>
      <DragLayerFor store={dragStore} tabs={tabs} />
      <TabSlide store={dragStore} tabs={tabs} layout={layout} />
      <DragMarks store={dragStore} tabs={tabs} />
      {installing && (
        <div className="installing-veil" role="status" aria-live="polite">
          <span className="installing-spin" aria-hidden="true" />
          <b>Installing Panes {installing}</b>
          <span>Panes will close and open again by itself.</span>
        </div>
      )}
      {/* not over the welcome page or the board: it waits for the window it is about */}
      {tourOpen && mode !== 'canvas' && !immersive && <Tour onClose={() => setTourOpen(false)} />}
    </div>
  )
}

function stepTab(tabs: Array<{ id: number }>, activeId: number | null, dir: 1 | -1): number {
  const i = tabs.findIndex((t) => t.id === activeId)
  return tabs[(i + dir + tabs.length) % tabs.length].id
}

export default App
