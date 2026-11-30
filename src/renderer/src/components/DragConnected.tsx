import { memo, useLayoutEffect, useMemo, type ComponentProps } from 'react'
import { applyDrop, leaves, type Edge, type LayoutNode } from '@shared/layout'
import type { TabInfo } from '@shared/types'
import { useDragSelect, type DragState, type DragStore } from '@renderer/hooks/useTabDrag'
import { useTabSlide } from '@renderer/hooks/useTabSlide'
import { DragLayer, DropIndicator } from './DragLayer'
import { Panes } from './Panes'

/**
 * The tab view's drag readers. App starts drags but does not read the drag state (useTabDragStore), so the window
 * does not re-render as the pointer crosses drop targets; each piece below subscribes to its own slice and redraws
 * alone. Before, every change of drop target re-rendered all of App (twice in the dev build), and every render of
 * the tab list cost 200 ms in the dev build with 100 tabs (its animated list goes through every row).
 */

const dragIdOf = (d: DragState | null): number | null => d?.id ?? null

/** The split, showing the arrangement a drop would make while a tab or pane is over a pane. */
export const PanesWithDrag = memo(function PanesWithDrag({
  store,
  ...rest
}: Omit<ComponentProps<typeof Panes>, 'preview' | 'dragId'> & {
  store: DragStore
}): React.JSX.Element {
  const dragId = useDragSelect(store, dragIdOf)
  // a primitive, so the preview is worked out again only when the target changes
  const over = useDragSelect(store, (d) =>
    d?.target?.kind === 'pane' ? `${d.id}|${d.target.tabId}|${d.target.edge}` : null
  )
  const { layout, activeId } = rest
  const preview = useMemo((): LayoutNode | null | undefined => {
    if (over === null) return undefined
    const [id, tabId, edge] = over.split('|')
    const tiled = layout && leaves(layout).includes(activeId ?? -1) ? layout : null
    return applyDrop(tiled, Number(id), Number(tabId), edge as Edge | 'center')
  }, [over, layout, activeId])
  return <Panes {...rest} dragId={dragId} preview={preview} />
})

export function DropIndicatorFor({ store }: { store: DragStore }): React.JSX.Element | null {
  const drag = useDragSelect(store, (d) => d)
  return drag && <DropIndicator drag={drag} />
}

export function DragLayerFor({
  store,
  tabs
}: {
  store: DragStore
  tabs: TabInfo[]
}): React.JSX.Element | null {
  const drag = useDragSelect(store, (d) => d)
  // a tab dragged along its list rides in the list itself (useTabSlide), with no chip
  if (!drag || (drag.source === 'tab' && drag.target?.kind === 'list')) return null
  return <DragLayer drag={drag} tab={tabs.find((t) => t.id === drag.id)} />
}

/** The rows sliding aside for a tab dragged along the list (draws nothing itself). */
export const TabSlide = memo(function TabSlide({
  store,
  tabs,
  layout
}: {
  store: DragStore
  tabs: TabInfo[]
  layout: LayoutNode | null
}): null {
  const drag = useDragSelect(store, (d) => d)
  const order = useMemo(() => tabs.map((t) => t.id), [tabs])
  const group = useMemo(() => (layout ? leaves(layout) : []), [layout])
  useTabSlide(drag, order, group)
  return null
})

const ROWS = '.tab-row[data-tab-id], .htab[data-tab-id]'

/**
 * The drag drawn on the tab lists (sidebar and top strip) by classes on their rows, not by rendering them: the dragged
 * tab (dragging), the line where a pane dragged in would land (drop-before / drop-after), the group a drop would
 * join (drop-target), and the list whose tab you are on is dragged (drag-active: its gliding card hides). A list
 * render costs a frame budget many times over with many tabs; these are a few class changes.
 */
export const DragMarks = memo(function DragMarks({
  store,
  tabs
}: {
  store: DragStore
  tabs: TabInfo[]
}): null {
  const dragId = useDragSelect(store, dragIdOf)
  // a dragged tab is shown by the others sliding aside (TabSlide); a pane dragged in gets the line
  const dropIndex = useDragSelect(store, (d) =>
    d?.source === 'pane' && d.target?.kind === 'list' ? d.target.index : null
  )
  // the group a drop would put the tab in: its label lights up. Dropping on the label itself joins too.
  const dropGroupId = useDragSelect(store, (d) =>
    d?.target?.kind === 'group'
      ? d.target.groupId
      : d?.source === 'tab' && d.target?.kind === 'list'
        ? d.target.groupId
        : null
  )
  useLayoutEffect(() => {
    const marked: Array<[Element, string]> = []
    const mark = (el: Element | null, cls: string): void => {
      if (!el || el.classList.contains(cls)) return
      el.classList.add(cls)
      marked.push([el, cls])
    }
    const rowsOf = (id: number): Element[] =>
      [...document.querySelectorAll(ROWS)].filter(
        (el) => (el as HTMLElement).dataset.tabId === String(id)
      )
    if (dragId !== null) {
      for (const el of rowsOf(dragId)) {
        mark(el, 'dragging')
        if (el.classList.contains('active'))
          mark(el.closest('.tab-list, .htab-list'), 'drag-active')
      }
    }
    if (dropIndex !== null && tabs.length > 0) {
      const after = dropIndex >= tabs.length
      const at = tabs[after ? tabs.length - 1 : dropIndex]
      for (const el of rowsOf(at.id)) mark(el, after ? 'drop-after' : 'drop-before')
    }
    if (dropGroupId !== null) {
      for (const el of document.querySelectorAll(`[data-group-drop="${dropGroupId}"]`))
        mark(el, 'drop-target')
    }
    return () => {
      for (const [el, cls] of marked) el.classList.remove(cls)
    }
  }, [dragId, dropIndex, dropGroupId, tabs])
  return null
})
