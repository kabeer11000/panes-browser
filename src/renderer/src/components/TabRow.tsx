import { motion } from 'motion/react'
import { memo, type PointerEvent } from 'react'
import type { TabInfo } from '@shared/types'
import type { PresenceProps } from '@renderer/hooks/useKeyedPresence'
import { TabTitle } from './TabTitle'
import { TabFavicon } from './TabFavicon'
import { CallBadge } from './CallBadge'
import { CaptureBadge } from './CaptureBadge'
import { CloseIcon, PinIcon, SpeakerIcon, SplitIcon } from './icons'

/** How fast a row leaves and the rest close up: a tenth of a second, eased out, with no spring to settle. */
const CLOSE_MOTION = { duration: 0.1, ease: [0.2, 0, 0, 1] } as const
const INITIAL = { opacity: 0, height: 0, scale: 0.96 }
// Closing is quick and does not bounce: the rows below slide up into place in about a tenth of a second, so the
// next close button is under the pointer again before the next click, however fast tabs are closed one after
// another. A spring there was still settling when the click came.
const EXIT = { opacity: 0, height: 0, scale: 0.96, transition: CLOSE_MOTION }
const TRANSITION = {
  type: 'spring',
  stiffness: 520,
  damping: 38,
  mass: 0.7,
  layout: CLOSE_MOTION
} as const
const stop = (e: PointerEvent): void => e.stopPropagation()

interface Props extends PresenceProps {
  tab: TabInfo
  /** Every state class of the row (active, picked, in a split, dragged, a drop line...), worked out by the list. */
  className: string
  rowH: number
  /** The colour of the tab group it is in. */
  groupColor: string | null
  /** The curved ends of the active tab's card, or of a split pair's first and last row. */
  footTop: boolean
  footBottom: boolean
  inSplit: boolean
  isActive: boolean
  /** Shown live to a shared space. */
  live: boolean
  /** Picked with Shift or Ctrl: the right-click menu acts on all picked tabs. */
  picked: boolean
  /** Stable across renders (the list keeps it in a ref), or every row would draw again on every list render. */
  onDown: (e: PointerEvent, id: number) => void
  /** The picked tabs, read when the menu opens. Stable, like onDown. */
  pickedIds: () => number[]
}

/**
 * One tab of the sidebar. Memoised: a list of a hundred tabs re-renders when anything in it changes (a drag's drop
 * line, the tab you are on), and each row only draws again when its own props change. Before, every row (a motion
 * element with icons) was drawn again for every change, 100-300 ms a time with many tabs, during a drag included.
 */
export const TabRow = memo(function TabRow({
  tab: t,
  className,
  rowH,
  groupColor,
  footTop,
  footBottom,
  inSplit,
  isActive,
  live,
  picked,
  onDown,
  pickedIds,
  appear = false,
  exiting = false
}: Props): React.JSX.Element {
  // in and out by the list's presence (useKeyedPresence): a closed tab's row stays a tenth of a second to fold away
  return (
    <motion.div
      layout="position"
      data-tab-id={exiting ? undefined : t.id}
      className={className}
      initial={appear ? INITIAL : false}
      animate={exiting ? EXIT : { opacity: 1, height: rowH, scale: 1 }}
      transition={TRANSITION}
      style={{
        ...(groupColor ? { ['--gc' as string]: groupColor } : null),
        ...(exiting ? { pointerEvents: 'none' as const } : null)
      }}
      onPointerDown={(e) => onDown(e, t.id)}
      onContextMenu={(e) => {
        e.preventDefault()
        window.api.tabMenu(t.id, picked ? pickedIds() : undefined)
      }}
      onAuxClick={(e) => e.button === 1 && window.api.closeTab(t.id)}
    >
      {footTop && <span className="trow-foot t" aria-hidden="true" />}
      {footBottom && <span className="trow-foot b" aria-hidden="true" />}
      <TabFavicon tab={t} />
      <TabTitle tab={t} className="tab-title" />
      {live && (
        <span className="tab-live" title="Shown live to your shared space">
          Live
        </span>
      )}
      {inSplit ? (
        <button
          className="tab-action split-on"
          title="Take out of split (tab stays open)"
          onPointerDown={stop}
          onClick={() => window.api.closePane(t.id)}
        >
          <SplitIcon />
        </button>
      ) : (
        !isActive && (
          <button
            className="tab-action"
            title="Open beside current tab"
            onPointerDown={stop}
            onClick={() => window.api.splitWith(t.id)}
          >
            <SplitIcon />
          </button>
        )
      )}
      <CallBadge call={t.attention.call} />
      <CaptureBadge capture={t.capture} />
      {(t.audible || t.muted) && (
        <button
          className={'tab-action tab-audio' + (t.muted ? ' muted' : '')}
          title={t.muted ? 'Unmute tab' : 'Mute tab'}
          onPointerDown={stop}
          onClick={() => window.api.toggleMute(t.id)}
        >
          <SpeakerIcon muted={t.muted} />
        </button>
      )}
      {t.pinned ? (
        <span className="tab-pin" title="Pinned tab" aria-label="Pinned tab">
          <PinIcon />
        </span>
      ) : (
        <button
          className="tab-close"
          title="Close tab"
          onPointerDown={stop}
          onClick={() => window.api.closeTab(t.id)}
        >
          <CloseIcon />
        </button>
      )}
    </motion.div>
  )
})
