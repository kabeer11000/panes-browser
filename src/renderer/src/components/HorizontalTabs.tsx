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
import type { TabGroup } from '@shared/tabgroups'
import type { Space, TabInfo } from '@shared/types'
import { itemStarts, overlapping, spanWith, windowPieces } from '@shared/windowing'
import { TabTitle } from './TabTitle'
import { CloseIcon, PlusIcon, SpeakerIcon } from './icons'
import { CaptureBadge } from './CaptureBadge'
import { CallBadge } from './CallBadge'
import { SpaceSwitcher } from './SpaceSwitcher'
import { GroupAudio } from './TabGroupHeader'
import { TabFavicon } from './TabFavicon'
import { WindowControls } from './WindowControls'
import { useGlider } from '@renderer/hooks/useGlider'
import { useJoinColor } from '@renderer/hooks/useJoinColor'
import { useListWindow } from '@renderer/hooks/useListWindow'
import { useOrderKey } from '@renderer/hooks/useOrderKey'

interface Props {
  tabs: TabInfo[]
  tabGroups: TabGroup[]
  activeId: number | null
  layout: LayoutNode | null
  spaces: Space[]
  activeSpaceId: number
  dir: number
  onTabPointerDown: (e: PointerEvent, id: number) => void
  /** Tabs picked with Shift or Ctrl; the right-click menu then acts on all of them. */
  picked: ReadonlySet<number>
}

/** Group label chip: colour dot and name; click folds the group, double-click renames, right-click opens the menu. */
function GroupChip({
  group,
  count,
  members,
  renaming,
  onRename,
  onDone
}: {
  group: TabGroup
  count: number
  members: TabInfo[]
  renaming: boolean
  onRename: () => void
  onDone: () => void
}): React.JSX.Element {
  const input = useRef<HTMLInputElement>(null)
  const [draft, setDraft] = useState(group.name)
  useEffect(() => {
    if (renaming) input.current?.select()
  }, [renaming])
  const finish = (save: boolean): void => {
    if (save) window.api.updateGroup(group.id, { name: draft })
    onDone()
  }
  return (
    <div
      // a tab dragged over it gets drop-target from DragMarks (no render of the strip mid-drag)
      data-group-drop={group.id}
      className={'hgroup no-drag' + (group.collapsed ? ' collapsed' : '')}
      style={{ ['--gc' as string]: group.color }}
      role="button"
      tabIndex={0}
      aria-expanded={!group.collapsed}
      aria-label={`${group.name || 'Unnamed group'}, ${count} tab${count === 1 ? '' : 's'}`}
      onClick={() => !renaming && window.api.updateGroup(group.id, { collapsed: !group.collapsed })}
      onKeyDown={(e) => {
        if (renaming || (e.key !== 'Enter' && e.key !== ' ')) return
        e.preventDefault()
        window.api.updateGroup(group.id, { collapsed: !group.collapsed })
      }}
      onDoubleClick={() => {
        setDraft(group.name)
        onRename()
      }}
      onContextMenu={(e) => {
        e.preventDefault()
        window.api.groupMenu(group.id)
      }}
    >
      {renaming ? (
        <input
          ref={input}
          autoFocus
          className="hgroup-input"
          value={draft}
          maxLength={32}
          aria-label="Group name"
          onChange={(e) => setDraft(e.target.value)}
          onClick={(e) => e.stopPropagation()}
          onBlur={() => finish(true)}
          onKeyDown={(e) => {
            e.stopPropagation()
            if (e.key === 'Enter') finish(true)
            else if (e.key === 'Escape') finish(false)
          }}
        />
      ) : (
        <span className="hgroup-name">{group.name || 'Group'}</span>
      )}
      <span className="hgroup-count">{count}</span>
      <GroupAudio members={members} />
    </div>
  )
}

/**
 * One tab of the row. Memoised, as the sidebar's rows are (TabRow): a change anywhere in the row (the tab you are on,
 * a title loading) draws again only the tabs whose own props changed. The handlers are stable (kept in refs by the
 * row), so they never count as a change.
 */
const HTab = memo(function HTab({
  tab: t,
  active,
  className,
  groupColor,
  footLeft,
  footRight,
  picked,
  onDown,
  pickedIds
}: {
  tab: TabInfo
  active: boolean
  /** Every state class of the tab, worked out by the row. */
  className: string
  groupColor: string | null
  footLeft: boolean
  footRight: boolean
  picked: boolean
  onDown: (e: PointerEvent, id: number) => void
  /** The picked tabs, read when the menu opens. */
  pickedIds: () => number[]
}): React.JSX.Element {
  return (
    <div
      role="tab"
      aria-selected={active}
      data-tab-id={t.id}
      style={groupColor ? ({ ['--gc' as string]: groupColor } as React.CSSProperties) : undefined}
      className={className}
      onPointerDown={(e) => onDown(e, t.id)}
      onContextMenu={(e) => {
        e.preventDefault()
        window.api.tabMenu(t.id, picked ? pickedIds() : undefined)
      }}
      onAuxClick={(e) => e.button === 1 && window.api.closeTab(t.id)}
    >
      {footLeft && <span className="htab-foot l" aria-hidden="true" />}
      {footRight && <span className="htab-foot r" aria-hidden="true" />}
      <TabFavicon tab={t} />
      <TabTitle tab={t} className="htab-title" />
      <CallBadge call={t.attention.call} />
      <CaptureBadge capture={t.capture} />
      {(t.audible || t.muted) && (
        <button
          className={'htab-btn audio' + (t.muted ? ' muted' : '')}
          title={t.muted ? 'Unmute tab' : 'Mute tab'}
          aria-label={t.muted ? 'Unmute tab' : 'Mute tab'}
          onPointerDown={(e) => e.stopPropagation()}
          onClick={() => window.api.toggleMute(t.id)}
        >
          <SpeakerIcon muted={t.muted} />
        </button>
      )}
      <button
        className="htab-btn close"
        title="Close tab"
        aria-label="Close tab"
        onPointerDown={(e) => e.stopPropagation()}
        onClick={() => window.api.closeTab(t.id)}
      >
        <CloseIcon />
      </button>
    </div>
  )
})

type Item =
  | { kind: 'chip'; key: string; group: TabGroup; members: TabInfo[] }
  | {
      kind: 'tab'
      key: string
      tab: TabInfo
      className: string
      groupColor: string | null
      footLeft: boolean
      footRight: boolean
    }

/** Widths the row is laid out with once it overflows: a tab shrunk to its least, a pinned one, each group's chip. */
interface Metrics {
  tab: number
  pinned: number
  chips: Record<number, number>
}

// until measured: .htab's least width and a pinned tab's (redesign.css), and a chip of a short name
const GUESS: Metrics = { tab: 42, pinned: 36, chips: {} }
const CHIP_GUESS = 72

/** An element's width with its side margins (what it takes up in the row). */
const outerWidth = (el: HTMLElement): number => {
  const cs = getComputedStyle(el)
  return el.offsetWidth + (parseFloat(cs.marginLeft) || 0) + (parseFloat(cs.marginRight) || 0)
}

/**
 * Tabs laid out along the top, with the spaces at the left end. The same tabs, groups, split markers,
 * drag-to-reorder and menus as the sidebar, in a row.
 *
 * Memoised: App renders for many things that do not concern it. Once there are more tabs than room, every tab is at
 * its least width and the row scrolls; then only the tabs near the part in view are mounted, each run of the others
 * stood in for by one empty block as wide (shared/windowing.ts), as the sidebar does.
 */
export const HorizontalTabs = memo(function HorizontalTabs({
  tabs,
  tabGroups,
  activeId,
  layout,
  spaces,
  activeSpaceId,
  dir,
  onTabPointerDown,
  picked
}: Props): React.JSX.Element {
  const split = useMemo(() => (layout ? leaves(layout) : []), [layout])
  const list = useRef<HTMLDivElement>(null)
  const [renaming, setRenaming] = useState<number | null>(null)
  useEffect(() => window.api.onRenameGroup(setRenaming), [])
  // stable for the memoised tabs: the latest handler and picked set, read when used
  const downRef = useRef(onTabPointerDown)
  const pickedRef = useRef(picked)
  useEffect(() => {
    downRef.current = onTabPointerDown
    pickedRef.current = picked
  })
  // The tab pressed, until the pointer is let go: a tab dragged away keeps its place mounted (see the window below).
  const [pressed, setPressed] = useState<number | null>(null)
  const onDown = useCallback((e: PointerEvent, id: number) => {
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

  // Keep the tab you are on in view when there are more tabs than room.
  useEffect(() => {
    list.current
      ?.querySelector<HTMLElement>('.htab.active')
      ?.scrollIntoView({ inline: 'nearest', block: 'nearest' })
  }, [activeId, tabs.length])

  // A mouse wheel scrolls the row sideways.
  const onWheel = (e: WheelEvent): void => {
    const el = list.current
    if (!el || e.ctrlKey || Math.abs(e.deltaX) > Math.abs(e.deltaY)) return
    el.scrollLeft += e.deltaY
  }

  const pairHasActive = split.includes(activeId ?? -1)
  // the tab you are on is one raised card that glides along the row
  const glider = useRef<HTMLSpanElement>(null)
  const orderKey = useOrderKey(tabs)
  const rowsKey = `${activeSpaceId}|${activeId}|${orderKey}`
  useGlider(list, glider, '.htab.active', rowsKey, pairHasActive)
  // the tab you are on, the toolbar under it and the page are one surface in the page's colour (.tabs-join-top)
  useJoinColor(list, `${rowsKey}|${split.join(',')}`, true, 'top', '.app')

  // What is drawn, worked out only when what it shows changes (not when the row scrolls): a folded group shows only
  // the tab you are on. Tiles of a split are one joined unit when they sit next to each other as drawn and share a
  // group (a group's label never sits inside a pair).
  const items = useMemo((): Item[] => {
    const groupById = new Map(tabGroups.map((g) => [g.id, g]))
    const members = new Map<number, TabInfo[]>()
    for (const t of tabs) {
      if (t.groupId === null) continue
      const m = members.get(t.groupId)
      if (m) m.push(t)
      else members.set(t.groupId, [t])
    }
    const hidden = (t: TabInfo): boolean => {
      const g = t.groupId === null ? undefined : groupById.get(t.groupId)
      return !!g?.collapsed && t.id !== activeId
    }
    const drawn = tabs.filter((t) => !hidden(t))
    const drawnAt = new Map(drawn.map((t, i) => [t.id, i]))
    const inSplit = new Set(split)
    const joins = (a: TabInfo | undefined, b: TabInfo | undefined): boolean =>
      !!a && !!b && inSplit.has(a.id) && inSplit.has(b.id) && a.groupId === b.groupId
    const out: Item[] = []
    tabs.forEach((t, i) => {
      const tg = t.groupId === null ? undefined : groupById.get(t.groupId)
      if (tg && tabs[i - 1]?.groupId !== t.groupId)
        out.push({ kind: 'chip', key: `g${tg.id}`, group: tg, members: members.get(tg.id) ?? [] })
      // A folded group shows only its chip (and the tab you are on).
      if (tg?.collapsed && t.id !== activeId) return
      const tiled = inSplit.has(t.id)
      const pos = drawnAt.get(t.id) ?? -1
      const splitFirst = tiled && !joins(drawn[pos - 1], t)
      const splitLast = tiled && !joins(t, drawn[pos + 1])
      const lone = t.id === activeId && !tiled
      // the toolbar's surface curves up into the active tab, or into both ends of the split it belongs to
      const footLeft = lone || (tiled && pairHasActive && splitFirst)
      const footRight = lone || (tiled && pairHasActive && splitLast)
      out.push({
        kind: 'tab',
        key: String(t.id),
        tab: t,
        groupColor: tg?.color ?? null,
        footLeft,
        footRight,
        className:
          'htab' +
          (t.id === activeId ? ' active' : '') +
          (picked.has(t.id) ? ' picked' : '') +
          (t.pinned ? ' pinned' : '') +
          (tg ? ' grouped' : '') +
          (tiled ? ' in-split' : '') +
          (tiled && pairHasActive ? ' pair-active' : '') +
          (splitFirst ? ' split-first' : '') +
          (splitLast ? ' split-last' : '') +
          (footLeft ? ' foot-left' : '') +
          (footRight ? ' foot-right' : '') +
          (t.unloaded ? ' unloaded' : '') +
          (t.attention.unseen || t.attention.count > 0 ? ' attn' : '') +
          (t.attention.call === 'ringing' ? ' ringing' : '')
      })
    })
    return out
  }, [tabs, tabGroups, activeId, split, pairHasActive, picked])

  // The window. Only once the row overflows: then every tab is at its least width (flex shrinks them all alike), so
  // where each sits is known without mounting it. Group chips are always mounted (a few, of any width: measured).
  const [metrics, setMetrics] = useState<Metrics>(GUESS)
  const [overflows, setOverflows] = useState(() => tabs.length * GUESS.tab > window.innerWidth)
  const view = useListWindow(list, 'x')
  const sizes = useMemo(
    () =>
      items.map((it) =>
        it.kind === 'chip'
          ? (metrics.chips[it.group.id] ?? CHIP_GUESS)
          : it.tab.pinned
            ? metrics.pinned
            : metrics.tab
      ),
    [items, metrics]
  )
  const starts = useMemo(() => itemStarts(sizes, view.gap, view.pad), [sizes, view.gap, view.pad])
  const indexOf = useMemo(() => new Map(items.map((it, i) => [it.key, i])), [items])
  const at = (id: number): number => indexOf.get(String(id)) ?? -1
  let pieces: ReturnType<typeof windowPieces> | null = null
  if (overflows) {
    let range = overlapping(starts, sizes, view.from, view.to)
    if (pressed !== null)
      range = spanWith(range, (split.includes(pressed) ? split : [pressed]).map(at))
    const keep = [at(activeId ?? -1), ...split.map(at)]
    items.forEach((it, i) => it.kind === 'chip' && keep.push(i))
    pieces = windowPieces(starts, sizes, range, keep)
  }

  // The row resized (the window, the tab bar): whether it overflows is read again.
  const [resized, setResized] = useState(0)
  useEffect(() => {
    const el = list.current
    if (!el) return
    const ro = new ResizeObserver(() => setResized((n) => n + 1))
    ro.observe(el)
    return () => ro.disconnect()
  }, [])
  // After a render or a resize: whether the row overflows, and the widths the window works with, read off the mounted
  // tabs (only while it overflows: then they are the least widths). Set before the frame is painted.
  useLayoutEffect(() => {
    const el = list.current
    if (!el) return
    const over = el.scrollWidth > el.clientWidth + 1
    let next = metrics
    if (over) {
      const plain = el.querySelector<HTMLElement>('.htab[data-tab-id]:not(.pinned):not(.floating)')
      const pin = el.querySelector<HTMLElement>('.htab.pinned[data-tab-id]:not(.floating)')
      const chips: Record<number, number> = {}
      for (const c of el.querySelectorAll<HTMLElement>('.hgroup[data-group-drop]'))
        chips[Number(c.dataset.groupDrop)] = outerWidth(c)
      const measured: Metrics = {
        tab: plain ? outerWidth(plain) : metrics.tab,
        pinned: pin ? outerWidth(pin) : metrics.pinned,
        chips: { ...metrics.chips, ...chips }
      }
      const same =
        measured.tab === metrics.tab &&
        measured.pinned === metrics.pinned &&
        Object.entries(chips).every(([k, w]) => metrics.chips[Number(k)] === w)
      if (!same) next = measured
    }
    if (over !== overflows) setOverflows(over)
    if (next !== metrics) setMetrics(next)
  }, [items, pieces, overflows, metrics, resized])

  const node = (it: Item): React.JSX.Element =>
    it.kind === 'chip' ? (
      <GroupChip
        key={it.key}
        group={it.group}
        count={it.members.length}
        members={it.members}
        renaming={renaming === it.group.id}
        onRename={() => setRenaming(it.group.id)}
        onDone={() => setRenaming(null)}
      />
    ) : (
      <HTab
        key={it.key}
        tab={it.tab}
        active={it.tab.id === activeId}
        className={it.className}
        groupColor={it.groupColor}
        footLeft={it.footLeft}
        footRight={it.footRight}
        picked={picked.has(it.tab.id)}
        onDown={onDown}
        pickedIds={pickedIds}
      />
    )

  return (
    <div className="tabbar drag">
      {window.api.platform !== 'darwin' && <WindowControls />}
      <SpaceSwitcher
        spaces={spaces}
        activeSpaceId={activeSpaceId}
        placement="down"
        dir={dir}
        size={22}
      />
      <span className="tabbar-sep" aria-hidden="true" />
      <div
        className={'htab-list no-drag' + (pairHasActive ? '' : ' glides')}
        ref={list}
        onWheel={onWheel}
        role="tablist"
      >
        <span className="htab-glider" ref={glider} aria-hidden="true" />
        {pieces
          ? pieces.map((p) =>
              p.kind === 'item' ? (
                node(items[p.index])
              ) : (
                <div
                  key={`space-${p.from}`}
                  className="list-space"
                  aria-hidden="true"
                  style={{ width: p.size, flex: 'none' }}
                />
              )
            )
          : items.map(node)}
      </div>
      <button
        className="icon-btn no-drag htab-plus"
        title="New tab (Ctrl+T)"
        aria-label="New tab"
        onClick={() => window.api.createTab()}
      >
        <PlusIcon />
      </button>
    </div>
  )
})
