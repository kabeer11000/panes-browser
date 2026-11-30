import { describe, expect, test } from 'bun:test'
import { reuse } from './reuse'

interface T {
  id: number
  title: string
  attention: { count: number; unseen: boolean }
}
const tab = (id: number, title = 'T' + id): T => ({
  id,
  title,
  attention: { count: 0, unseen: false }
})

describe('reuse', () => {
  test('an equal push returns the previous state itself', () => {
    const prev = { tabs: [tab(1), tab(2)], activeId: 1, layout: null }
    const next = JSON.parse(JSON.stringify(prev))
    expect(reuse(prev, next)).toBe(prev)
  })

  test('one changed tab: the others keep their identity, the list and state are new', () => {
    const prev = { tabs: [tab(1), tab(2), tab(3)], activeId: 1 }
    const next = { tabs: [tab(1), tab(2, 'changed'), tab(3)], activeId: 1 }
    const r = reuse(prev, next)
    expect(r).not.toBe(prev)
    expect(r.tabs).not.toBe(prev.tabs)
    expect(r.tabs[0]).toBe(prev.tabs[0])
    expect(r.tabs[2]).toBe(prev.tabs[2])
    expect(r.tabs[1]).toEqual(tab(2, 'changed'))
  })

  test('a changed nested field makes only its path new', () => {
    const prev = { tabs: [tab(1), tab(2)] }
    const next = JSON.parse(JSON.stringify(prev))
    next.tabs[1].attention.count = 3
    const r = reuse(prev, next)
    expect(r.tabs[0]).toBe(prev.tabs[0])
    expect(r.tabs[1]).not.toBe(prev.tabs[1])
    expect(r.tabs[1].attention.count).toBe(3)
  })

  test('reordered tabs are new where the place changed', () => {
    const prev = { tabs: [tab(1), tab(2)] }
    const r = reuse(prev, { tabs: [tab(2), tab(1)] })
    expect(r.tabs.map((t) => t.id)).toEqual([2, 1])
    expect(r.tabs).not.toBe(prev.tabs)
  })

  test('added and removed entries and keys', () => {
    const prev = { tabs: [tab(1)], a: 1 } as Record<string, unknown>
    expect(reuse(prev, { tabs: [tab(1), tab(2)], a: 1 })).not.toBe(prev)
    expect(reuse(prev, { tabs: [], a: 1 })).not.toBe(prev)
    expect(reuse(prev, { tabs: [tab(1)] })).not.toBe(prev)
    expect(reuse(prev, { tabs: [tab(1)], a: 1, b: undefined })).not.toBe(prev)
  })

  test('null, primitives and type changes', () => {
    expect(reuse(null, null)).toBe(null)
    expect(reuse({ layout: null }, { layout: { a: 1 } }).layout).toEqual({ a: 1 })
    expect(reuse({ v: [1] } as { v: unknown }, { v: { 0: 1 } }).v).toEqual({ 0: 1 })
    expect(reuse(NaN, NaN)).toBeNaN()
  })
})
