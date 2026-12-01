import { memo } from 'react'
import { computeFrames } from '@shared/layout'
import type { StackEntry } from '@shared/stack'
import { sizedThumb } from '@shared/thumbSize'
import type { TabInfo } from '@shared/types'
import { displayHost } from '@shared/url'
import { TabFavicon } from './TabFavicon'

const MINI_GAP = 1.4 // gap between tiles in a group card, in percent of the card

/** Stand-in for a tab with no snapshot yet (it has not been on screen): its icon and site name. */
function Placeholder({ tab, compact }: { tab: TabInfo; compact?: boolean }): React.JSX.Element {
  return (
    <div className="thumb-skeleton" aria-hidden="true">
      <TabFavicon tab={tab} />
      {!compact && <span>{displayHost(tab.url) || 'New tab'}</span>}
    </div>
  )
}

/**
 * Snapshot for a single tab, or a tiled group drawn as its layout with each tile's snapshot. Memoised: a card renders
 * whenever the view crosses a card, and its picture only changes with the tab's. `width` is about twice the card's
 * width in pixels: the picture is asked for that small (sizedThumb) and decoded off the main thread.
 */
export const CardThumb = memo(function CardThumb({
  entry,
  thumbs,
  width
}: {
  entry: StackEntry
  thumbs: Record<number, string>
  width?: number
}): React.JSX.Element {
  const src = (id: number, share = 100): string | undefined => {
    const s = thumbs[id]
    return s && width ? sizedThumb(s, (width * share) / 100) : s
  }
  if (!entry.layout) {
    const tab = entry.tabs[0]
    const pic = src(tab.id)
    return pic ? (
      <img src={pic} alt="" draggable={false} decoding="async" />
    ) : (
      <Placeholder tab={tab} />
    )
  }
  const byId = new Map(entry.tabs.map((t) => [t.id, t]))
  const { leaves } = computeFrames(entry.layout, { x: 0, y: 0, w: 100, h: 100 }, MINI_GAP)
  return (
    <div className="mini-layout">
      {[...leaves].map(([id, f]) => {
        const tab = byId.get(id)
        const pic = src(id, f.w)
        return (
          <div
            key={id}
            className="mini-pane"
            style={{ left: `${f.x}%`, top: `${f.y}%`, width: `${f.w}%`, height: `${f.h}%` }}
          >
            {pic ? (
              <img src={pic} alt="" draggable={false} decoding="async" />
            ) : (
              tab && <Placeholder tab={tab} compact />
            )}
          </div>
        )
      })}
    </div>
  )
})
