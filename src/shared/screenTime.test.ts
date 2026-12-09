import { describe, expect, test } from 'bun:test'
import {
  addOpen,
  addTime,
  cleanScreenTime,
  emptyScreenTime,
  formatDuration,
  grantMore,
  holds,
  limitOf,
  pausesNow,
  prune,
  setLimit,
  setPause,
  setPlan,
  siteOf,
  summarize,
  timeLeft,
  weekOf
} from './screenTime'

describe('screen time', () => {
  test('time adds up per site and day; sites are hosts without www', () => {
    expect(siteOf('https://www.YouTube.com/watch?v=1')).toBe('youtube.com')
    expect(siteOf('panes://settings')).toBeNull()
    let st = emptyScreenTime()
    st = addTime(st, '2026-11-23', 'youtube.com', 5)
    st = addTime(st, '2026-11-23', 'youtube.com', 5)
    st = addTime(st, '2026-11-22', 'news.example', 120)
    expect(st.days['2026-11-23']['youtube.com']).toBe(10)
    const s = summarize(st, '2026-11-23')
    expect(s.todayTotal).toBe(10)
    expect(s.week.map((d) => d.seconds)).toEqual([0, 0, 0, 0, 0, 120, 10])
    expect(s.sites.map((x) => x.site)).toEqual(['youtube.com', 'news.example'])
  })

  test('a week is the seven days ending today', () => {
    expect(weekOf('2026-11-03')).toEqual([
      '2026-10-28',
      '2026-10-29',
      '2026-10-30',
      '2026-10-31',
      '2026-11-01',
      '2026-11-02',
      '2026-11-03'
    ])
  })

  test('limits: time left counts extra minutes; no limit, no answer', () => {
    let st = setLimit(emptyScreenTime(), 'youtube.com', 30)
    st = addTime(st, '2026-11-23', 'youtube.com', 29 * 60)
    expect(timeLeft(st, '2026-11-23', 'youtube.com')).toBe(60)
    st = addTime(st, '2026-11-23', 'youtube.com', 120)
    expect(timeLeft(st, '2026-11-23', 'youtube.com')).toBe(-60)
    st = grantMore(st, '2026-11-23', 'youtube.com')
    expect(timeLeft(st, '2026-11-23', 'youtube.com')).toBe(14 * 60)
    expect(timeLeft(st, '2026-11-23', 'other.example')).toBeNull()
    expect(summarize(st, '2026-11-23').sites[0]).toMatchObject({
      site: 'youtube.com',
      limit: 30,
      extra: 15
    })
    expect(timeLeft(setLimit(st, 'youtube.com', null), '2026-11-23', 'youtube.com')).toBeNull()
  })

  test('old days and yesterday’s extra time are let go', () => {
    let st = addTime(emptyScreenTime(), '2026-08-01', 'a.example', 10)
    st = addTime(st, '2026-11-20', 'a.example', 10)
    st = grantMore(st, '2026-11-22', 'a.example')
    st = grantMore(st, '2026-11-23', 'a.example')
    const p = prune(st, '2026-11-23')
    expect(Object.keys(p.days)).toEqual(['2026-11-20'])
    expect(Object.keys(p.extra)).toEqual(['2026-11-23|a.example'])
  })

  test('durations read like people say them; stored data is checked', () => {
    expect(formatDuration(0)).toBe('0 min')
    expect(formatDuration(30)).toBe('< 1 min')
    expect(formatDuration(12 * 60)).toBe('12 min')
    expect(formatDuration(65 * 60)).toBe('1 h 5 min')
    expect(formatDuration(120 * 60)).toBe('2 h')
    expect(
      cleanScreenTime({
        days: { bad: {}, '2026-11-23': { 'a.example': -3, 'b.example': 7 } },
        limits: { x: 0 }
      })
    ).toEqual({
      ...emptyScreenTime(),
      days: { '2026-11-23': { 'b.example': 7 } }
    })
  })
})

describe('screen time: opens, plans, pauses, focus', () => {
  const day = '2026-11-23'

  test('stored opens, plans, pauses and focus are checked', () => {
    expect(
      cleanScreenTime({
        opens: { [day]: { 'a.example': 3, 'b.example': -1 }, nope: { 'a.example': 1 } },
        plans: {
          'a.example': { from: 60, goal: 30, start: day },
          'b.example': { from: 60, goal: 0, start: day },
          'c.example': { from: 60, goal: 30, start: 'yesterday' }
        },
        pauses: { 'a.example': true, 'b.example': 'yes' },
        focusUntil: 1234
      } as unknown)
    ).toEqual({
      ...emptyScreenTime(),
      opens: { [day]: { 'a.example': 3 } },
      plans: { 'a.example': { from: 60, goal: 30, start: day } },
      pauses: { 'a.example': true },
      focusUntil: 1234
    })
    expect(cleanScreenTime({ focusUntil: -5 }).focusUntil).toBe(0)
  })

  test('opens add up per day and are pruned with the days', () => {
    let st = addOpen(emptyScreenTime(), day, 'x.com')
    st = addOpen(st, day, 'x.com')
    st = addOpen(st, '2026-08-01', 'x.com')
    expect(st.opens[day]['x.com']).toBe(2)
    expect(Object.keys(prune(st, day).opens)).toEqual([day])
    expect(summarize(st, day).checksToday).toBe(2)
  })

  test('a plan starts at the average of the days used last week, and replaces a fixed limit', () => {
    let st = setLimit(emptyScreenTime(), 'x.com', 45)
    st = addTime(st, '2026-11-20', 'x.com', 100 * 60)
    st = addTime(st, '2026-11-21', 'x.com', 80 * 60)
    st = addTime(st, day, 'x.com', 500 * 60) // today does not count toward the start
    st = setPlan(st, day, 'x.com', 30)
    expect(st.limits['x.com']).toBeUndefined()
    expect(st.plans['x.com']).toEqual({ from: 90, goal: 30, start: day })
    expect(limitOf(st, day, 'x.com')).toBe(90)
    expect(limitOf(st, '2026-11-30', 'x.com')).toBe(80)
    expect(timeLeft(st, day, 'x.com')).toBe(90 * 60 - 500 * 60)
    const row = summarize(st, day).sites.find((s) => s.site === 'x.com')
    expect(row).toMatchObject({ limit: 90, plan: { goal: 30, weeksLeft: 6 } })
    // a fixed limit takes the plan's place, and no limit drops both
    expect(setLimit(st, 'x.com', 20).plans['x.com']).toBeUndefined()
    expect(limitOf(setPlan(st, day, 'x.com', null), day, 'x.com')).toBeNull()
  })

  test('a plan with no history is just its goal', () => {
    const st = setPlan(emptyScreenTime(), day, 'x.com', 30)
    expect(st.plans['x.com'].from).toBe(30)
    expect(limitOf(st, day, 'x.com')).toBe(30)
  })

  test('the pause comes on a loop of a paused site only', () => {
    const st = setPause(emptyScreenTime(), 'x.com', true)
    expect(pausesNow(st, 'x.com', 2)).toBe(false)
    expect(pausesNow(st, 'x.com', 3)).toBe(true)
    expect(pausesNow(st, 'y.com', 5)).toBe(false)
    expect(pausesNow(setPause(st, 'x.com', false), 'x.com', 5)).toBe(false)
  })

  test('focus holds sites with a limit, a plan or a pause', () => {
    let st = setLimit(emptyScreenTime(), 'a.com', 30)
    st = setPlan(st, day, 'b.com', 30)
    st = setPause(st, 'c.com', true)
    st = addTime(st, day, 'd.com', 60)
    expect(['a.com', 'b.com', 'c.com', 'd.com'].map((s) => holds(st, s))).toEqual([
      true,
      true,
      true,
      false
    ])
    expect(summarize(st, day).holds).toBe(3)
  })

  test('the summary compares weeks, finds the most opened site and suggests a pause', () => {
    let st = emptyScreenTime()
    st = addTime(st, '2026-11-10', 'x.com', 3600) // the week before
    st = addTime(st, day, 'x.com', 1800)
    for (let i = 0; i < 9; i++) st = addOpen(st, day, 'x.com')
    for (let i = 0; i < 3; i++) st = addOpen(st, '2026-11-22', 'x.com')
    st = addOpen(st, day, 'y.com')
    const s = summarize(st, day)
    expect(s.lastWeekTotal).toBe(3600)
    expect(s.mostChecked).toEqual({ site: 'x.com', perDay: 6 })
    const x = s.sites.find((r) => r.site === 'x.com')
    expect(x).toMatchObject({ opens: 9, often: false, pause: false })
    for (let i = 0; i < 4; i++) st = addOpen(st, '2026-11-22', 'x.com')
    expect(summarize(st, day).sites.find((r) => r.site === 'x.com')?.often).toBe(true)
  })
})
