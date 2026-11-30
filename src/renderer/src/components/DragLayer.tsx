import { useLayoutEffect, useRef } from 'react'
import { ROOT_TARGET } from '@shared/layout'
import type { TabInfo } from '@shared/types'
import type { DragState } from '@renderer/hooks/useTabDrag'
import { TabTitle } from './TabTitle'
import { TabFavicon } from './TabFavicon'

const LABELS = {
  left: 'Split left',
  right: 'Split right',
  top: 'Split above',
  bottom: 'Split below',
  center: 'Swap here'
} as const

const ROOT_LABELS = {
  left: 'Dock on the left',
  right: 'Dock on the right',
  top: 'Dock along the top',
  bottom: 'Dock along the bottom',
  center: ''
} as const

/** The chip that follows the pointer while dragging a tab. */
export function DragLayer({
  drag,
  tab
}: {
  drag: DragState
  tab?: TabInfo
}): React.JSX.Element | null {
  const ref = useRef<HTMLDivElement>(null)
  const { pointer } = drag
  // follows the pointer by itself, a style write per move, with no render (see shared/dragFeed.ts)
  useLayoutEffect(() => {
    const place = (): void => {
      if (ref.current)
        ref.current.style.transform = `translate(${pointer.x + 14}px, ${pointer.y + 10}px)`
    }
    place()
    return pointer.subscribe(place)
  }, [pointer, tab])
  if (!tab) return null
  return (
    <div ref={ref} className="drag-ghost">
      <TabFavicon tab={tab} />
      <TabTitle tab={tab} className="tab-title" />
      {drag.count > 1 && <span className="ghost-count">+{drag.count - 1}</span>}
    </div>
  )
}

/** Highlights where a drop would tile; glides between panes and edges as the pointer moves. */
export function DropIndicator({ drag }: { drag: DragState }): React.JSX.Element | null {
  const stage = document.querySelector('.stage')?.getBoundingClientRect()
  if (!stage || !drag.box) return null
  const active = drag.target?.kind === 'pane'
  const edge = drag.target?.kind === 'pane' ? drag.target.edge : 'center'
  return (
    <div
      className={'drop-indicator' + (active ? ' active' : '')}
      style={{
        // moved by a transform (composited); only a change of size lays it out
        transform: `translate(${drag.box.x - stage.left}px, ${drag.box.y - stage.top}px)`,
        width: drag.box.w,
        height: drag.box.h
      }}
    >
      <span>
        {drag.target?.kind === 'pane' && drag.target.tabId === ROOT_TARGET
          ? ROOT_LABELS[edge]
          : LABELS[edge]}
      </span>
    </div>
  )
}
