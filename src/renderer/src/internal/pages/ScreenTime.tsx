import { useCallback, useEffect, useState } from 'react'
import type { ScreenSummary } from '@shared/screenTime'
import { formatDuration } from '@shared/screenTime'
import { FOCUS_CHOICES, focusLeft, weekChange } from '@shared/wellbeing'
import { HourglassIcon } from '@renderer/components/icons'
import { EmptyState } from '@renderer/internal/ui'
import { Gate, isGate } from './ScreenTimeGate'

/**
 * Screen time (shared/screenTime.ts, main/screenTime.ts): how long each site was in front of you, today and this
 * week, and how often it was opened, kept on this computer only; daily limits per site, fixed or easing down week by
 * week, a pause for sites opened again and again, and focus sessions (shared/wellbeing.ts). Opened with a gate's
 * address it is the page a tab shows instead of a site (ScreenTimeGate.tsx).
 */

const LIMIT_CHOICES = [15, 30, 60, 120]
const GOAL_CHOICES = [15, 30, 60]
const dayName = (day: string): string =>
  new Date(`${day}T12:00:00`).toLocaleDateString([], { weekday: 'short' })
const times = (n: number): string => (n === 1 ? 'once' : `${n} times`)

type Site = ScreenSummary['sites'][number]

/** "This week 9 h, 20% less than the week before. Opened most: x.com, 11 times a day." */
function insight(sum: ScreenSummary): string {
  const week = sum.week.reduce((a, d) => a + d.seconds, 0)
  const change = weekChange(week, sum.lastWeekTotal)
  let text = `This week ${formatDuration(week)}`
  if (change !== null && change !== 0)
    text += `, ${Math.abs(change)}% ${change < 0 ? 'less' : 'more'} than the week before`
  text += '.'
  if (sum.mostChecked && sum.mostChecked.perDay >= 2)
    text += ` Opened most: ${sum.mostChecked.site}, ${sum.mostChecked.perDay} times a day.`
  return text
}

/** The limit menu's value: "" none, "m<minutes>" a fixed limit, "w<minutes>" easing down to a goal. */
const limitValue = (s: Site): string =>
  s.plan ? `w${s.plan.goal}` : s.limit !== null ? `m${s.limit}` : ''

/** The choices with the one in use added, in order. */
const withCurrent = (choices: number[], current: number | undefined): number[] =>
  [...new Set([...choices, ...(current !== undefined ? [current] : [])])].sort((a, b) => a - b)

function limitText(s: Site, over: boolean): string {
  if (s.limit === null) return ''
  let text = ` · limit ${formatDuration(s.limit * 60)}`
  if (s.plan && s.plan.weeksLeft > 0)
    text += ` this week, easing to ${formatDuration(s.plan.goal * 60)} in ${s.plan.weeksLeft} wk`
  if (s.extra) text += ` + ${s.extra} min today`
  if (over) text += ' (reached)'
  return text
}

function SiteRow({ s, reload }: { s: Site; reload: () => void }): React.JSX.Element {
  const api = window.panesInternal
  const allowed = s.limit !== null ? (s.limit + s.extra) * 60 : 0
  const over = s.limit !== null && s.today >= allowed
  const pick = (v: string): void => {
    const n = Number(v.slice(1))
    const done = v.startsWith('w')
      ? api.screenTimePlan(s.site, n)
      : api.screenTimeLimit(s.site, v ? n : null)
    void done.then(reload)
  }
  return (
    <div className="u-row int-item st-site">
      <div className="int-link static">
        <span className="int-title">{s.site}</span>
        <span className="int-sub">
          Today {formatDuration(s.today)} &middot; this week {formatDuration(s.week)}
          {s.opens > 0 && ` · opened ${times(s.opens)}`}
          {limitText(s, over)}
          {s.often && !s.pause && ' · checked often'}
        </span>
        {s.limit !== null && (
          <span className="st-meter" aria-hidden="true">
            <i
              className={over ? 'over' : ''}
              style={{ width: `${Math.min(100, (s.today / allowed) * 100)}%` }}
            />
          </span>
        )}
      </div>
      <button
        type="button"
        className={'int-btn small st-pause' + (s.often && !s.pause ? ' suggest' : '')}
        aria-pressed={s.pause}
        title="When you open this site again and again within an hour, wait a few seconds first"
        onClick={() => void api.screenTimePause(s.site, !s.pause).then(reload)}
      >
        {s.pause ? 'Pausing' : 'Pause first'}
      </button>
      <select
        className="st-limit"
        aria-label={`Daily limit for ${s.site}`}
        value={limitValue(s)}
        onChange={(e) => pick(e.target.value)}
      >
        <option value="">No limit</option>
        <optgroup label="Daily limit">
          {withCurrent(LIMIT_CHOICES, s.plan ? undefined : (s.limit ?? undefined)).map((m) => (
            <option key={m} value={`m${m}`}>
              {formatDuration(m * 60)} a day
            </option>
          ))}
        </optgroup>
        <optgroup label="Ease down week by week to">
          {withCurrent(GOAL_CHOICES, s.plan?.goal).map((m) => (
            <option key={m} value={`w${m}`}>
              {formatDuration(m * 60)} a day
            </option>
          ))}
        </optgroup>
      </select>
    </div>
  )
}

function Focus({
  sum,
  now,
  reload
}: {
  sum: ScreenSummary
  now: number
  reload: () => void
}): React.JSX.Element {
  const left = focusLeft(sum.focusUntil, now)
  const start = (minutes: number | null): void =>
    void window.panesInternal.screenTimeFocus(minutes).then(reload)
  return (
    <div className="u-group st-focus">
      <div className="u-row">
        <div className="u-text">
          <div className="u-label">{left ? `Focusing, ${left} min left` : 'Focus'}</div>
          <div className="u-hint">
            {sum.holds
              ? 'Sites you limit or pause wait until the session ends.'
              : 'Set a limit or a pause on a site first: a focus session holds those sites.'}
          </div>
        </div>
        {left ? (
          <button type="button" className="int-btn small" onClick={() => start(null)}>
            End focus
          </button>
        ) : (
          <div className="st-focus-choices">
            {FOCUS_CHOICES.map((m) => (
              <button
                key={m}
                type="button"
                className="int-btn small"
                disabled={!sum.holds}
                onClick={() => start(m)}
              >
                {m} min
              </button>
            ))}
          </div>
        )}
      </div>
    </div>
  )
}

function Overview(): React.JSX.Element {
  // `at`: when the summary came, for the minutes a focus session has left (not read while rendering)
  const [state, setState] = useState<{ sum: ScreenSummary; at: number } | null>(null)
  const load = useCallback(
    () =>
      void window.panesInternal
        .screenTime()
        .then((sum) => setState(sum ? { sum, at: Date.now() } : null)),
    []
  )
  useEffect(() => {
    load()
    const t = setInterval(load, 15_000)
    return () => clearInterval(t)
  }, [load])
  // clearing the history asks for a second click (as passwords do), and stands down after a few seconds
  const [armed, setArmed] = useState(false)
  useEffect(() => {
    if (!armed) return
    const t = setTimeout(() => setArmed(false), 4000)
    return () => clearTimeout(t)
  }, [armed])

  if (!state) return <></>
  const { sum, at } = state
  const peak = Math.max(60, ...sum.week.map((d) => d.seconds))
  // over the days since counting began, at most the week: two days in, a week's average would be a third of it
  const first = sum.week.findIndex((d) => d.seconds > 0)
  const avg = sum.week.reduce((a, d) => a + d.seconds, 0) / (first < 0 ? 7 : 7 - first)

  return (
    <>
      <section className="st-head">
        <div>
          <span className="st-label">Today</span>
          <b className="st-big">{formatDuration(sum.todayTotal)}</b>
        </div>
        <div>
          <span className="st-label">Daily average this week</span>
          <b className="st-mid">{formatDuration(avg)}</b>
        </div>
        <div>
          <span className="st-label">Sites opened today</span>
          <b className="st-mid">{sum.checksToday}</b>
        </div>
      </section>

      <div className="st-week" role="img" aria-label="Time per day this week">
        {sum.week.map((d) => (
          <div key={d.day} className={'st-day' + (d.day === sum.today ? ' today' : '')}>
            <span className="st-bar-box">
              <span
                className="st-bar"
                style={{ height: `${Math.round((d.seconds / peak) * 100)}%` }}
              />
            </span>
            <span className="st-day-name">{dayName(d.day)}</span>
            <span className="st-day-time">{d.seconds >= 60 ? formatDuration(d.seconds) : ''}</span>
          </div>
        ))}
      </div>

      {sum.sites.length === 0 ? (
        <EmptyState icon={<HourglassIcon />} title="Nothing counted yet">
          Time on sites is counted while Panes is the window you use. It stays on this computer;
          private and Tor tabs are never counted.
        </EmptyState>
      ) : (
        <>
          <p className="st-insight">{insight(sum)}</p>
          <Focus sum={sum} now={at} reload={load} />
          <h2 className="st-h2">Sites</h2>
          <div className="u-group">
            {sum.sites.slice(0, 40).map((s) => (
              <SiteRow key={s.site} s={s} reload={load} />
            ))}
          </div>
          <p className="st-foot">
            Counted only while Panes is in front and you are there (or a video plays). A site is
            opened again when it comes back after half a minute away. Easing down starts at your own
            daily average and steps down each week. Kept on this computer for 60 days.{' '}
            <button
              type="button"
              className="int-linkbtn"
              onClick={() => {
                if (!armed) return setArmed(true)
                setArmed(false)
                void window.panesInternal.screenTimeClear().then(load)
              }}
            >
              {armed ? 'Click again to clear (limits stay)' : 'Clear history'}
            </button>
          </p>
        </>
      )}
    </>
  )
}

export function ScreenTime(): React.JSX.Element {
  return isGate ? <Gate /> : <Overview />
}
