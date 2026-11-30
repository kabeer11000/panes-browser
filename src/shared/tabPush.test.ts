import { describe, expect, test } from 'bun:test'
import { loadOnly } from './tabPush'

const tab = (
  id: number,
  over: Record<string, unknown> = {}
): Record<string, unknown> & { id: number } => ({
  id,
  url: `https://site${id}.test/`,
  title: `Site ${id}`,
  favicon: null,
  loading: false,
  canGoBack: false,
  canGoForward: false,
  usedAt: 0,
  aiTitle: null,
  audible: false,
  capture: { camera: false, microphone: false, screen: false },
  attention: { count: 0, unseen: false, call: null },
  groupId: null,
  ...over
})
type Tab = ReturnType<typeof tab>
interface State {
  tabs: Tab[]
  [k: string]: unknown
}
const state = (tabs: Tab[], over: Record<string, unknown> = {}): State => ({
  tabs,
  activeId: tabs[0]?.id ?? null,
  layout: null,
  spaces: [{ id: 1, name: 'Home' }],
  nowPlaying: [],
  notice: null,
  ...over
})
const copy = <T>(v: T): T => JSON.parse(JSON.stringify(v))

describe('loadOnly', () => {
  test('the pushes of a page loading are load-only', () => {
    const prev = state([tab(1), tab(2, { url: '', title: '', loading: true })])
    const steps = [
      { url: 'https://new.test/', title: 'new.test', loading: true },
      { title: 'New page' },
      { favicon: 'https://new.test/favicon.ico', loading: false },
      { usedAt: 1234, canGoBack: true },
      { aiTitle: 'New' }
    ]
    let cur = prev
    for (const s of steps) {
      const next = copy(cur)
      Object.assign(next.tabs[1], s)
      expect(loadOnly(cur, next)).toBe(true)
      cur = next
    }
  })

  test('a tab opened, closed or moved is urgent', () => {
    const prev = state([tab(1), tab(2)])
    expect(loadOnly(prev, state([tab(1), tab(2), tab(3)]))).toBe(false)
    expect(loadOnly(prev, state([tab(1)]))).toBe(false)
    expect(loadOnly(prev, state([tab(2), tab(1)]))).toBe(false)
  })

  test('any other field of a tab is urgent, even alongside load fields', () => {
    const prev = state([tab(1), tab(2)])
    for (const over of [
      { audible: true },
      { capture: { camera: true, microphone: false, screen: false } },
      { attention: { count: 1, unseen: true, call: null } },
      { groupId: 4 },
      { title: 'x', audible: true }
    ]) {
      const next = copy(prev)
      Object.assign(next.tabs[1], over)
      expect(loadOnly(prev, next)).toBe(false)
    }
    // a field that appears or goes away
    const next = copy(prev)
    ;(next.tabs[0] as Record<string, unknown>).opener = 2
    expect(loadOnly(prev, next)).toBe(false)
  })

  test('a change outside the tabs is urgent', () => {
    const prev = state([tab(1), tab(2)])
    const next = copy(prev)
    next.tabs[0].title = 'Changed'
    expect(loadOnly(prev, { ...next, activeId: 2 })).toBe(false)
    expect(loadOnly(prev, { ...next, notice: { id: 1, text: 'Saved' } })).toBe(false)
    expect(loadOnly(prev, { ...next, spaces: [{ id: 1, name: 'Work' }] })).toBe(false)
    expect(loadOnly(prev, { ...next, extra: 1 })).toBe(false)
  })

  test('nothing changed, or nothing to compare with, is not load-only', () => {
    const prev = state([tab(1)])
    expect(loadOnly(prev, copy(prev))).toBe(false)
    expect(loadOnly(prev, prev)).toBe(false)
    expect(loadOnly(null, prev)).toBe(false)
  })

  test('works on an empty tab list', () => {
    expect(loadOnly(state([]), state([]))).toBe(false)
    expect(loadOnly(state([]), state([], { activeId: 3 }))).toBe(false)
  })
})
