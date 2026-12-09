import { motion } from 'motion/react'
import {
  memo,
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type PointerEvent,
  type WheelEvent
} from 'react'
import { leaves, type LayoutNode } from '@shared/layout'
import { itemStarts, overlapping, spanWith, windowPieces } from '@shared/windowing'
import { useListWindow } from '@renderer/hooks/useListWindow'
import { useOrderKey } from '@renderer/hooks/useOrderKey'
import type { TabGroup } from '@shared/tabgroups'
import type { LoginEdits, PasswordPrompt, Settings, Space, TabInfo, TabsState } from '@shared/types'
import { TabRow } from './TabRow'
import { useKeyedPresence } from '@renderer/hooks/useKeyedPresence'
import { AddressBar } from './AddressBar'
import { SavePrompt } from './SavePrompt'
import { SharingBar } from './SharingBar'
import {
  BookmarkIcon,
  CloseIcon,
  CanvasIcon,
  ChatIcon,
  FeedbackIcon,
  GridIcon,
  MoreIcon,
  ShieldIcon,
  HistoryIcon,
  PlusIcon,
  SettingsIcon,
  SidebarIcon,
  SplitIcon
} from './icons'
import { NavButtons } from './NavButtons'
import { StatusChips } from './StatusChips'
import { SpaceSwitcher } from './SpaceSwitcher'
import { TabGroupHeader } from './TabGroupHeader'
import { WindowControls } from './WindowControls'
import { useGlider } from '@renderer/hooks/useGlider'
import { useJoinColor } from '@renderer/hooks/useJoinColor'
import { useHostViews } from '@renderer/liveHost'

/** How long a closed row or label is kept to fold away (the slower of the two: the label's spring). */
const LIST_EXIT_MS = 350

interface Props {
  tabs: TabInfo[]
  tabGroups: TabGroup[]
  tor: TabsState['tor']
  notice: TabsState['notice']
  activeId: number | null
  active: TabInfo | null
  layout: LayoutNode | null
  spaces: Space[]
  activeSpaceId: number
  urlDisplay: Settings['urlDisplay']
  /** 1 or -1: the side the active space sits on relative to the one before it. */
  dir: number
  onTabPointerDown: (e: PointerEvent, id: number) => void
  /** Tabs picked with Shift or Ctrl; the right-click menu then acts on all of them. */
  picked: ReadonlySet<number>
  onOpenSearch: () => void
  rowH: number
  passwordPrompt: PasswordPrompt | null
  /** Version of a downloaded update waiting for a restart, or null. */
  updateVersion: string | null
  /** Offer to make Panes the default browser. */
  defaultPrompt: boolean
  onAnswerPassword: (answer: 'save' | 'never' | 'dismiss', edits?: LoginEdits) => void
  /** The pointer brought the sidebar out; the toggle then keeps it open. */
  peeking: boolean
  onToggle: () => void
  /** The chat panel's button, and whether the panel is open. */
  onChat?: () => void
  /** A private or Tor tab is in front: the chat button is there but off. */
  chatBlocked?: boolean
  chatOpen?: boolean
  /** The canvas view's button, and whether the view is open. */
  onCanvas?: () => void
  canvasOpen?: boolean
  onTaskView?: () => void
  onWheel: (e: WheelEvent) => void
}

/**
 * Memoised: it draws every tab, and App re-renders for many things that do not concern it (a drag over the panes,
 * popovers). App hands it stable handlers (useStableCallback) so the memo holds.
 */
export const Sidebar = memo(function Sidebar({
  tabs,
  tabGroups,
  tor,
  notice,
  activeId,
  active,
  layout,
  spaces,
  activeSpaceId,
  urlDisplay,
  dir,
  onTabPointerDown,
  picked,
  onOpenSearch,
  rowH,
  passwordPrompt,
  updateVersion,
  defaultPrompt,
  onAnswerPassword,
  peeking,
  onToggle,
  onChat,
  chatBlocked = false,
  chatOpen,
  onCanvas,
  canvasOpen,
  onTaskView,
  onWheel
}: Props): React.JSX.Element {
  // the tab shown live to a shared space wears a LIVE tag, so it is never forgotten (liveHost.ts)
  const liveKey = useHostViews()
    .map((v) => v.tabId)
    .join(',')
  // stable for the memoised rows (TabRow): the latest handler and picked set, read when used
  const downRef = useRef(onTabPointerDown)
  const pickedRef = useRef(picked)
  useEffect(() => {
    downRef.current = onTabPointerDown
    pickedRef.current = picked
  })
  // The row pressed, until the pointer is let go: a row dragged away keeps its place mounted (see the window below).
  const [pressed, setPressed] = useState<number | null>(null)
  const onRowDown = useCallback((e: PointerEvent, id: number) => {
    setPressed(id)
    downRef.current(e, id)
  }, [])
  useLayoutEffect(() => {
    if (pressed === null) return
    const up = (): void => setPressed(null)
    window.addEventListener('pointerup', up, true)
    window.addEventListener('pointercancel', up, true)
    return () => {
      window.removeEventListener('pointerup', up, true)
      window.removeEventListener('pointercancel', up, true)
    }
  }, [pressed])
  const pickedIds = useCallback(() => [...pickedRef.current], [])
  const group = useMemo(() => (layout ? leaves(layout) : []), [layout])
  const [renamingGroup, setRenamingGroup] = useState<number | null>(null)
  useEffect(() => window.api.onRenameGroup(setRenamingGroup), [])
  const pairHasActive = group.includes(activeId ?? -1)
  // the tab you are on is a card that glides from row to row (not each row lighting up on its own)
  const listRef = useRef<HTMLDivElement>(null)
  const gliderRef = useRef<HTMLSpanElement>(null)
  // (while the tab you are on is dragged the list is marked drag-active and the card hides: see DragMarks)
  const glides = !pairHasActive
  const orderKey = useOrderKey(tabs)
  const rowsKey = `${activeSpaceId}|${activeId}|${orderKey}|${rowH}`
  useGlider(listRef, gliderRef, '.tab-row.active', rowsKey, !glides)
  // the tab you are on wears the colour of the page it flows into (only when it joins the page: .tabs-join)
  useJoinColor(listRef, `${rowsKey}|${group.join(',')}`, true)
  const headH = Math.round(rowH * 0.78)

  // The rows and group labels, in and out by a light keyed presence (useKeyedPresence): a change of the list (the
  // drop of a split, a reorder) draws only the rows that changed, not all of them through AnimatePresence. Worked out
  // again only when what they show changes, not when the list scrolls.
  const listItems = useMemo(() => {
    const liveTabs = new Set(liveKey ? liveKey.split(',').map(Number) : [])
    const groupById = new Map(tabGroups.map((g) => [g.id, g]))
    const members = new Map<number, TabInfo[]>()
    for (const t of tabs) {
      if (t.groupId === null) continue
      const m = members.get(t.groupId)
      if (m) m.push(t)
      else members.set(t.groupId, [t])
    }
    // Which tiles of the split are on screen: a folded group hides all of its tabs but the one you are on.
    const drawnSplit = tabs
      .filter((t) => {
        const g = t.groupId === null ? undefined : groupById.get(t.groupId)
        return !(g?.collapsed && t.id !== activeId) && group.includes(t.id)
      })
      .map((t) => t.id)
    const headerFor = (g: TabGroup): React.JSX.Element => {
      const m = members.get(g.id) ?? []
      return (
        <TabGroupHeader
          key={`g${g.id}`}
          group={g}
          count={m.length}
          members={m}
          height={headH}
          renaming={renamingGroup === g.id}
          onStartRename={() => setRenamingGroup(g.id)}
          onDoneRenaming={() => setRenamingGroup(null)}
        />
      )
    }
    return tabs
      .flatMap((t, i) => {
        const tg = t.groupId === null ? undefined : groupById.get(t.groupId)
        // A folded group shows only its header (and the tab you are on, so you never lose it).
        if (tg?.collapsed && t.id !== activeId) {
          return tg && tabs[i - 1]?.groupId !== t.groupId ? [headerFor(tg)] : []
        }
        const header = tg && tabs[i - 1]?.groupId !== t.groupId ? headerFor(tg) : null
        const gi = group.indexOf(t.id)
        const inSplit = gi !== -1
        // The split as drawn (a folded group hides some tiles): its first and last tile carry the curved ends.
        const firstDrawn = inSplit && drawnSplit[0] === t.id
        const lastDrawn = inSplit && drawnSplit[drawnSplit.length - 1] === t.id
        const lone = t.id === activeId && !inSplit
        const footTop = lone || (pairHasActive && firstDrawn)
        const footBottom = lone || (pairHasActive && lastDrawn)
        const row = (
          <TabRow
            key={t.id}
            tab={t}
            className={
              'tab-row' +
              (t.id === activeId ? ' active' : '') +
              (picked.has(t.id) ? ' picked' : '') +
              (t.pinned ? ' pinned' : '') +
              (tg ? ' grouped' : '') +
              (inSplit ? ' in-split' : '') +
              (inSplit && pairHasActive ? ' pair-active' : '') +
              (firstDrawn ? ' pair-first' : '') +
              (lastDrawn ? ' pair-last' : '') +
              (t.unloaded ? ' unloaded' : '') +
              (t.attention.unseen || t.attention.count > 0 ? ' attn' : '') +
              (t.attention.call === 'ringing' ? ' ringing' : '') +
              (gi === 0 ? ' group-first' : '') +
              (inSplit && gi === group.length - 1 ? ' group-last' : '')
            }
            rowH={rowH}
            groupColor={tg?.color ?? null}
            footTop={footTop}
            footBottom={footBottom}
            inSplit={inSplit}
            isActive={t.id === activeId}
            live={liveTabs.has(t.id)}
            picked={picked.has(t.id)}
            onDown={onRowDown}
            pickedIds={pickedIds}
          />
        )
        return header ? [header, row] : [row]
      })
      .map((node) => ({ key: String(node.key), node }))
  }, [
    tabs,
    tabGroups,
    activeId,
    group,
    pairHasActive,
    picked,
    liveKey,
    rowH,
    headH,
    renamingGroup,
    onRowDown,
    pickedIds
  ])
  const listNodes = useKeyedPresence(
    listItems,
    LIST_EXIT_MS,
    activeSpaceId // the list is remounted per space (below): it starts over too
  )

  // Windowed (shared/windowing.ts): only the rows near the part of the list in view are mounted, each run of the
  // others stood in for by one empty block of its height, so with thousands of tabs a render, a style pass or a layout
  // of the list touches a few dozen rows. Rows have fixed heights (rowH, a label 0.78 of it), so where each one sits
  // is known without mounting it. Mounted wherever they are: the tab you are on and the split's tiles (the gliding
  // card and the page colour are measured from them), and, while a row is pressed, every row between it and the view,
  // so a dragged tab, the rows it passes and the slot it opens are one unbroken run (useTabSlide works out the slide
  // from the rows' boxes) however far the list scrolls under it.
  const view = useListWindow(listRef, 'y', activeSpaceId)
  const sizes = useMemo(
    () => listNodes.map((n) => (String(n.key).startsWith('g') ? headH : rowH)),
    [listNodes, headH, rowH]
  )
  const starts = useMemo(() => itemStarts(sizes, view.gap, view.pad), [sizes, view.gap, view.pad])
  const indexOf = useMemo(() => new Map(listNodes.map((n, i) => [String(n.key), i])), [listNodes])
  const at = (id: number): number => indexOf.get(String(id)) ?? -1
  let range = overlapping(starts, sizes, view.from, view.to)
  if (pressed !== null)
    range = spanWith(range, (group.includes(pressed) ? group : [pressed]).map(at))
  const listShown = windowPieces(starts, sizes, range, [at(activeId ?? -1), ...group.map(at)]).map(
    (p) =>
      p.kind === 'item' ? (
        listNodes[p.index]
      ) : (
        <div
          key={`space-${p.from}`}
          className="list-space"
          aria-hidden="true"
          style={{ height: p.size, flex: 'none' }}
        />
      )
  )

  return (
    <div className="sidebar-inner">
      <div className="sidebar-top drag">
        {window.api.platform !== 'darwin' && <WindowControls />}
        <span className="spacer" />
        <button
          className={'icon-btn no-drag' + (peeking ? ' pin' : '')}
          onClick={onToggle}
          title={peeking ? 'Keep sidebar open (Ctrl+B)' : 'Hide sidebar (Ctrl+B)'}
          aria-pressed={peeking ? false : undefined}
        >
          <SidebarIcon />
        </button>
      </div>

      {/* history buttons grouped on the left, view buttons on the right: the row balances */}
      <div className="sidebar-nav">
        <div className="nav-capsule">
          <NavButtons active={active} />
        </div>
        <span className="spacer" />
        <button
          className="icon-btn no-drag"
          onClick={window.api.toggleSplit}
          title="Split view (Ctrl+\)"
        >
          <SplitIcon />
        </button>
        {onCanvas && (
          <button
            className={'icon-btn no-drag' + (canvasOpen ? ' active' : '')}
            onClick={onCanvas}
            title="Canvas (Ctrl+Shift+K)"
            aria-label="Canvas"
            aria-pressed={canvasOpen}
          >
            <CanvasIcon />
          </button>
        )}
        {onChat && (
          <button
            className={'icon-btn no-drag' + (chatOpen ? ' active' : '')}
            onClick={onChat}
            disabled={chatBlocked}
            title={chatBlocked ? 'Chat is off in private and Tor tabs' : 'Chat (Ctrl+Shift+L)'}
            aria-label="Chat"
            aria-pressed={chatOpen}
          >
            <ChatIcon />
          </button>
        )}
        {onTaskView && (
          <button className="icon-btn no-drag" onClick={onTaskView} title="All tabs (Ctrl+Shift+A)">
            <GridIcon />
          </button>
        )}
        <button
          className="icon-btn no-drag"
          title="Menu: private tab, bookmarks, history, settings"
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
      <AddressBar
        active={active}
        onOpen={onOpenSearch}
        urlDisplay={urlDisplay}
        paneFocus={group.includes(activeId ?? -1)}
        onWheel={onWheel}
      />
      <StatusChips
        tor={tor}
        notice={notice}
        space={{
          id: activeSpaceId,
          shared: !!spaces.find((s) => s.id === activeSpaceId)?.shared
        }}
      />
      <SharingBar tabs={tabs} activeId={activeId} />
      {passwordPrompt && (
        <SavePrompt
          key={`${passwordPrompt.origin}|${passwordPrompt.username}|${passwordPrompt.kind}`}
          prompt={passwordPrompt}
          reveal={window.api.revealPendingPassword}
          onAnswer={onAnswerPassword}
        />
      )}

      <motion.div
        ref={listRef}
        className={'tab-list' + (glides ? ' glides' : '')}
        key={activeSpaceId}
        // slides in from the side the new space sits on (up or down the row of spaces), landing with a hair of
        // overshoot: the shared 'space' spring (0.30 s, damping 0.8)
        initial={{ opacity: 0, y: 22 * dir }}
        animate={{ opacity: 1, y: 0 }}
        transition={{
          type: 'spring',
          visualDuration: 0.3,
          bounce: 0.2,
          opacity: { duration: 0.14 }
        }}
      >
        <span className="tab-glider" ref={gliderRef} aria-hidden="true" />
        {listShown}
        <button className="tab-row new" onClick={() => window.api.createTab()}>
          <PlusIcon />
          <span className="tab-title">New tab</span>
        </button>
      </motion.div>

      <div className="sidebar-foot no-drag">
        <SpaceSwitcher
          spaces={spaces}
          activeSpaceId={activeSpaceId}
          placement="up"
          caption
          dir={dir}
        />
        {defaultPrompt && (
          <div className="update-pill default-pill">
            <button
              type="button"
              className="pill-main"
              onClick={() => void window.api.setDefaultBrowser()}
              title="Open web links and files in Panes"
            >
              <i />
              {/* short enough for the narrowest sidebar: the long form was cut to "default bro..." */}
              <span>Set as default browser</span>
            </button>
            <button
              type="button"
              className="pill-x"
              aria-label="Do not ask again"
              title="Do not ask again"
              onClick={() => window.api.dismissDefaultBrowser()}
            >
              <CloseIcon />
            </button>
          </div>
        )}
        {updateVersion && (
          <button
            type="button"
            className="update-pill"
            title="A new version of Panes is ready"
            onClick={() => window.api.openInternal('software')}
          >
            <i />
            <span>Update ready: {updateVersion}</span>
          </button>
        )}
        <div className="foot-icons">
          <button
            className="icon-btn"
            title="Settings (Ctrl+,)"
            aria-label="Settings"
            onClick={() => window.api.openInternal('settings')}
          >
            <SettingsIcon />
          </button>
          <button
            className="icon-btn"
            title="Send feedback"
            aria-label="Send feedback"
            onClick={window.api.sendFeedback}
          >
            <FeedbackIcon />
          </button>
          <button
            className="icon-btn"
            title="Bookmarks (Ctrl+Shift+O)"
            aria-label="Bookmarks"
            onClick={() => window.api.openInternal('bookmarks')}
          >
            <BookmarkIcon />
          </button>
          <button
            className="icon-btn"
            title="History (Ctrl+H)"
            aria-label="History"
            onClick={() => window.api.openInternal('history')}
          >
            <HistoryIcon />
          </button>
          <button
            className="icon-btn"
            title="Private tab and Tor"
            aria-label="Private tab and Tor"
            onClick={() => window.api.openInternal('privacy')}
          >
            <ShieldIcon />
          </button>
          <span className="spacer" />
        </div>
      </div>
    </div>
  )
})
