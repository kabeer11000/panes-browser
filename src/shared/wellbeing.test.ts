import { describe, expect, test } from 'bun:test'
import {
  daysBetween,
  FOCUS_MAX,
  focusLeft,
  focusUntil,
  LOOP_WINDOW_MS,
  newPlan,
  OpenTracker,
  pauseSeconds,
  REOPEN_GAP_MS,
  weanedLimit,
  weanStep,
  weekChange,
  weeksToGoal
} from './wellbeing'

const MIN = 60_000

describe('opens', () => {
  test('staying on a site, or a quick switch away and back, is one open', () => {
    const o = new OpenTracker()
    expect(o.seen('x.com', 0)).toBe(1)
    expect(o.seen('x.com', 5000)).toBe(0)
    expect(o.seen('x.com', 5000 + REOPEN_GAP_MS)).toBe(0)
  })

  test('coming back after a while away is another open; the hour counts them', () => {
    const o = new OpenTracker()
    expect(o.seen('x.com', 0)).toBe(1)
    expect(o.seen('x.com', 5 * MIN)).toBe(2)
    expect(o.seen('y.com', 6 * MIN)).toBe(1) // other sites are their own
    expect(o.seen('x.com', 10 * MIN)).toBe(3)
    // the first open falls out of the hour
    expect(o.seen('x.com', LOOP_WINDOW_MS + 1 * MIN)).toBe(3)
    expect(o.seen('x.com', 3 * LOOP_WINDOW_MS)).toBe(1)
  })

  test('allow makes coming back the same visit', () => {
    const o = new OpenTracker()
    o.seen('x.com', 0)
    o.allow('x.com', 10 * MIN)
    expect(o.seen('x.com', 10 * MIN + 5000)).toBe(0)
  })

  test('a clock going back does not make a visit endless or count the future', () => {
    const o = new OpenTracker()
    o.seen('x.com', 10 * MIN)
    expect(o.seen('x.com', 0)).toBe(1)
  })

  test('sites long gone are let go', () => {
    const o = new OpenTracker()
    for (let i = 0; i < 501; i++) o.seen(`s${i}.com`, 0)
    o.seen('late.com', 2 * LOOP_WINDOW_MS)
    // s0 is new again (forgotten), not a reopen that counts the old open
    expect(o.seen('s0.com', 2 * LOOP_WINDOW_MS + 1)).toBe(1)
  })
})

describe('pause', () => {
  test('none before a loop, then growing, never past 20 s', () => {
    expect([1, 2, 3, 4, 5, 6, 20].map(pauseSeconds)).toEqual([0, 0, 5, 10, 15, 20, 20])
  })
})

describe('weaning', () => {
  test('days between days', () => {
    expect(daysBetween('2026-11-23', '2026-11-30')).toBe(7)
    expect(daysBetween('2026-11-30', '2026-11-23')).toBe(-7)
    expect(daysBetween('2026-03-01', '2026-04-01')).toBe(31) // across a clock change
  })

  test('it starts at the average rounded up to 5 min, never below the goal', () => {
    expect(newPlan(87, 30, '2026-11-23')).toEqual({ from: 90, goal: 30, start: '2026-11-23' })
    expect(newPlan(10, 30, '2026-11-23').from).toBe(30)
    expect(newPlan(0, 0, '2026-11-23').goal).toBe(1)
  })

  test('the limit steps down each week to the goal and stays there', () => {
    const p = newPlan(90, 30, '2026-11-23')
    expect(weanStep(p)).toBe(10)
    expect(weanedLimit(p, '2026-11-23')).toBe(90)
    expect(weanedLimit(p, '2026-11-29')).toBe(90)
    expect(weanedLimit(p, '2026-11-30')).toBe(80)
    expect(weanedLimit(p, '2027-01-04')).toBe(30)
    expect(weanedLimit(p, '2027-06-01')).toBe(30)
    expect(weanedLimit(p, '2026-11-01')).toBe(90) // before it started
    expect(weeksToGoal(p, '2026-11-23')).toBe(6)
    expect(weeksToGoal(p, '2026-11-30')).toBe(5)
    expect(weeksToGoal(p, '2027-06-01')).toBe(0)
  })

  test('a small gap still steps at least 5 min a week', () => {
    const p = newPlan(40, 30, '2026-11-23')
    expect(weanStep(p)).toBe(5)
    expect(weanedLimit(p, '2026-11-30')).toBe(35)
    expect(weanedLimit(p, '2026-12-07')).toBe(30)
  })
})

describe('focus', () => {
  test('a session ends after its minutes, capped; anything else is none', () => {
    expect(focusUntil(25, 1000)).toBe(1000 + 25 * MIN)
    expect(focusUntil(10_000, 0)).toBe(FOCUS_MAX * MIN)
    expect(focusUntil(null, 1000)).toBe(0)
    expect(focusUntil(0, 1000)).toBe(0)
    expect(focusUntil(Number.NaN, 1000)).toBe(0)
    expect(focusLeft(25 * MIN, 0)).toBe(25)
    expect(focusLeft(25 * MIN, 24.5 * MIN)).toBe(1)
    expect(focusLeft(25 * MIN, 25 * MIN)).toBe(0)
    expect(focusLeft(0, 5)).toBe(0)
  })
})

describe('weekly change', () => {
  test('percent against the week before, none with too little to compare', () => {
    expect(weekChange(8 * 3600, 10 * 3600)).toBe(-20)
    expect(weekChange(12 * 3600, 10 * 3600)).toBe(20)
    expect(weekChange(3600, 60)).toBeNull()
  })
})
