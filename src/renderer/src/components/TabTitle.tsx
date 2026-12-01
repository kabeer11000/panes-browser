import { AnimatePresence, motion, useReducedMotion } from 'motion/react'
import { useLayoutEffect, useState } from 'react'
import type { TabInfo } from '@shared/types'
import { tabTitle } from '@renderer/tabTitle'

type Kind = 'ai' | 'page'

interface Drawn {
  kind: Kind
  text: string
  /** The title the first switch between the AI's and the page's own fades from; null until there is one. */
  from: { kind: Kind; text: string } | null
}

/**
 * A tab's title. When the shorter AI title takes the place of the page's own (or goes back) the two cross-fade
 * instead of jumping; an ordinary title change is just a change of text.
 *
 * Most tabs never switch, so the cross-fade (a presence and a motion element per title, in every row of every tab
 * list) is mounted only once one does: until then the title is plain text, as the presence drew it.
 */
export function TabTitle({
  tab,
  className
}: {
  tab: TabInfo
  className: string
}): React.JSX.Element {
  const kind: Kind = tab.aiTitle ? 'ai' : 'page'
  const text = tabTitle(tab)
  // the title as last drawn (React's "previous render" pattern), so a switch knows what it fades from
  const [drawn, setDrawn] = useState<Drawn>(() => ({ kind, text, from: null }))
  if (drawn.from === null && (drawn.kind !== kind || drawn.text !== text)) {
    setDrawn({
      kind,
      text,
      from: drawn.kind !== kind ? { kind: drawn.kind, text: drawn.text } : null
    })
  }
  return (
    <span className={className}>
      {drawn.from === null ? (
        <span className="tt" style={{ opacity: 1 }}>
          {text}
        </span>
      ) : (
        <CrossFade kind={kind} text={text} from={drawn.from} />
      )}
    </span>
  )
}

/**
 * Mounted at the first switch: drawn once as it was (`from`, as the presence's first child, which does not animate
 * in), then at once, before that frame is painted, as it is: the old title fades out as the new one fades in.
 */
function CrossFade({
  kind,
  text,
  from
}: {
  kind: Kind
  text: string
  from: { kind: Kind; text: string }
}): React.JSX.Element {
  const reduced = useReducedMotion()
  const [settled, setSettled] = useState(false)
  // eslint-disable-next-line react-hooks/set-state-in-effect -- the second draw must land before the first is painted
  useLayoutEffect(() => setSettled(true), [])
  const shown = settled ? { kind, text } : from
  return (
    <AnimatePresence initial={false} mode="popLayout">
      <motion.span
        key={shown.kind}
        className="tt"
        initial={{ opacity: 0 }}
        animate={{ opacity: 1 }}
        exit={{ opacity: 0 }}
        transition={{ duration: reduced ? 0 : 0.18, ease: [0.22, 1, 0.36, 1] }}
      >
        {shown.text}
      </motion.span>
    </AnimatePresence>
  )
}
