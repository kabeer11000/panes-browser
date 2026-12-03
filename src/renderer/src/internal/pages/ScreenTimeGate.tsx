import { useEffect, useState, type ReactNode } from 'react'
import { MORE_MINUTES } from '@shared/screenTime'
import { focusLeft } from '@shared/wellbeing'
import { HourglassIcon } from '@renderer/components/icons'

/**
 * The screen time page as a gate a tab is sent to (main/screenTime.ts): `?limit=<site>` when the site's time is up,
 * `?focus=<site>&until=<ms>` while a focus session holds it, `?pause=<site>&opens=<n>&wait=<s>` when it is opened
 * again and again (a checking loop, shared/wellbeing.ts). `back` is the address the tab left. Each has an honest way
 * through: a few more minutes, end the focus, continue after the wait.
 */

const params = new URLSearchParams(location.search)
const back = params.get('back')
const limited = params.get('limit')
const focused = params.get('focus')
const paused = params.get('pause')

/** Whether this page was opened as a gate rather than the screen time overview. */
export const isGate = !!(limited || focused || paused)

/** Back to before the site: two steps (the gate is one, the site's page the other), or one when that is all there is. */
function leave(): void {
  if (history.length > 2) history.go(-2)
  else history.back()
}

/** Out through the gate, to the page the tab left, after telling main. */
async function through(tell: () => Promise<unknown>): Promise<void> {
  await tell()
  if (back) location.replace(back)
}

function GateShell({
  title,
  text,
  children
}: {
  title: string
  text: string
  children: ReactNode
}): React.JSX.Element {
  return (
    <div className="st-up">
      <span className="st-up-icon" aria-hidden="true">
        <HourglassIcon />
      </span>
      <h2>{title}</h2>
      <p>{text}</p>
      {children}
    </div>
  )
}

function TimesUp({ site }: { site: string }): React.JSX.Element {
  const [busy, setBusy] = useState(false)
  return (
    <GateShell
      title={`Time’s up on ${site}`}
      text="You reached the daily limit you set for this site. It opens again tomorrow."
    >
      <div className="st-up-actions">
        <button
          type="button"
          className="int-btn"
          disabled={busy}
          onClick={() => {
            setBusy(true)
            void through(() => window.panesInternal.screenTimeMore(site))
          }}
        >
          {MORE_MINUTES} more minutes
        </button>
        <button type="button" className="int-btn primary" onClick={leave}>
          Go back
        </button>
      </div>
    </GateShell>
  )
}

function FocusHold({ site }: { site: string }): React.JSX.Element {
  const [busy, setBusy] = useState(false)
  const [left] = useState(() => focusLeft(Number(params.get('until')) || 0, Date.now()))
  return (
    <GateShell
      title={`${site} can wait`}
      text={
        left
          ? `You are focusing for ${left} more min. Sites you limit or pause wait until then.`
          : 'Your focus session is over.'
      }
    >
      <div className="st-up-actions">
        <button
          type="button"
          className="int-btn"
          disabled={busy}
          onClick={() => {
            setBusy(true)
            void through(() => window.panesInternal.screenTimeFocus(null))
          }}
        >
          {left ? 'End focus' : 'Continue'}
        </button>
        <button type="button" className="int-btn primary" onClick={leave}>
          Go back
        </button>
      </div>
    </GateShell>
  )
}

function Pause({ site }: { site: string }): React.JSX.Element {
  const opens = Number(params.get('opens')) || 0
  const [wait, setWait] = useState(() => Math.max(0, Math.min(20, Number(params.get('wait')) || 0)))
  const [busy, setBusy] = useState(false)
  useEffect(() => {
    if (wait <= 0) return
    const t = setTimeout(() => setWait((w) => w - 1), 1000)
    return () => clearTimeout(t)
  }, [wait])
  const go = (): void => {
    if (wait > 0 || busy) return
    setBusy(true)
    void through(() => window.panesInternal.screenTimeContinue(site))
  }
  return (
    <GateShell
      title={`A moment before ${site}`}
      text={`You have opened it ${opens} times in the last hour.`}
    >
      <input
        className="st-intent"
        placeholder="What are you here for?"
        aria-label="What are you here for?"
        autoFocus
        onKeyDown={(e) => e.key === 'Enter' && go()}
      />
      <div className="st-up-actions">
        <button type="button" className="int-btn" disabled={wait > 0 || busy} onClick={go}>
          {wait > 0 ? `Continue in ${wait}` : 'Continue'}
        </button>
        <button type="button" className="int-btn primary" onClick={leave}>
          Not now
        </button>
      </div>
    </GateShell>
  )
}

export function Gate(): React.JSX.Element {
  if (limited) return <TimesUp site={limited} />
  if (focused) return <FocusHold site={focused} />
  return <Pause site={paused ?? ''} />
}
