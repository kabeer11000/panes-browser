import { describe, expect, test } from 'bun:test'
import type { TabInfo, TabsState } from './types'
import {
  applyPatch,
  deepEqual,
  emptyPatch,
  PatchGap,
  patchLoadOnly,
  sameTabInfo,
  TAB_INFO_FIELDS,
  ATTENTION_FIELDS,
  TabsMirror,
  TabsPatcher,
  type TabsPatch
} from './tabPatch'
import { NO_ATTENTION } from './attention'

const tab = (id: number, over: Partial<TabInfo> = {}): TabInfo => ({
  id,
  url: `https://site${id}.test/`,
  title: `Tab ${id}`,
  favicon: null,
  loading: false,
  private: false,
  tor: false,
  pinned: false,
  capture: { camera: false, microphone: false, screen: false } as unknown as TabInfo['capture'],
  groupId: null,
  pip: false,
  unloaded: true,
  usedAt: 0,
  openedAt: 0,
  audible: false,
  playing: false,
  muted: false,
  attention: NO_ATTENTION,
  aiTitle: null,
  bookmarked: false,
  canGoBack: false,
  canGoForward: false,
  ...over
})

const state = (tabs: TabInfo[], over: Partial<TabsState> = {}): TabsState => ({
  tabs,
  activeId: tabs[0]?.id ?? null,
  layout: null,
  spaces: [],
  activeSpaceId: 1,
  tabGroups: [],
  spaceAudio: {},
  spaceAttention: {},
  nowPlaying: [],
  tor: { state: 'off', progress: 0, message: '', tabs: 0 },
  notice: null,
  screenKind: 'normal',
  ...over
})

/** Send `states` one after the other through a patcher and a mirror; the mirror must end up equal to each. */
function roundTrip(states: TabsState[]): { mirror: TabsMirror; patches: TabsPatch[] } {
  const patcher = new TabsPatcher()
  const mirror = new TabsMirror()
  const patches: TabsPatch[] = []
  for (const s of states) {
    // what IPC delivers is a copy
    const p = structuredClone(patcher.diff(s, true)!)
    patches.push(p)
    expect(mirror.apply(p)).toBe('applied')
    expect(deepEqual(mirror.state, s)).toBe(true)
  }
  return { mirror, patches }
}

describe('deepEqual', () => {
  test('plain data', () => {
    expect(deepEqual({ a: [1, { b: 2 }] }, { a: [1, { b: 2 }] })).toBe(true)
    expect(deepEqual({ a: 1 }, { a: 1, b: undefined })).toBe(false)
    expect(deepEqual({ a: undefined }, { b: undefined })).toBe(false)
    expect(deepEqual([1, 2], [2, 1])).toBe(false)
    expect(deepEqual([], {})).toBe(false)
    expect(deepEqual(null, {})).toBe(false)
    expect(deepEqual(NaN, NaN)).toBe(true)
  })
})

describe('sameTabInfo', () => {
  test('tells apart a change in any field, and agrees with deepEqual', () => {
    const a = tab(1, { opener: 2 })
    for (const k of Object.keys(TAB_INFO_FIELDS) as Array<keyof TabInfo>) {
      if (k === 'attention') continue // below, field by field
      const v = a[k]
      const other =
        typeof v === 'boolean'
          ? !v
          : typeof v === 'number'
            ? v + 1
            : typeof v === 'string'
              ? v + 'x'
              : v === null
                ? 'x'
                : { ...(v as object), changed: true }
      const b = { ...a, [k]: other } as TabInfo
      expect(sameTabInfo(a, b)).toBe(false)
      expect(deepEqual(a, b)).toBe(false)
    }
    expect(sameTabInfo(a, structuredClone(a))).toBe(true)
    const changed: Record<keyof TabInfo['attention'], unknown> = {
      count: 3,
      unseen: true,
      call: 'live',
      messages: [{ title: 't', body: 'b', at: 1 }]
    }
    for (const k of Object.keys(ATTENTION_FIELDS) as Array<keyof TabInfo['attention']>) {
      const b = { ...a, attention: { ...a.attention, [k]: changed[k] } } as TabInfo
      expect(sameTabInfo(a, b)).toBe(false)
      expect(deepEqual(a, b)).toBe(false)
    }
  })

  test('nested parts compared by value', () => {
    const a = tab(1, { attention: { count: 1, unseen: true, call: null, messages: [] } })
    expect(sameTabInfo(a, structuredClone(a))).toBe(true)
    const msg = { title: 'x', body: 'y', at: 1 } as unknown as TabInfo['attention']['messages'][0]
    expect(sameTabInfo(a, { ...a, attention: { ...a.attention, messages: [msg] } })).toBe(false)
    expect(sameTabInfo(a, { ...a, attention: { ...a.attention, call: 'ringing' } })).toBe(false)
    expect(sameTabInfo(a, { ...a, capture: { ...a.capture, rtc: true } })).toBe(false)
  })

  test('an optional field there or not', () => {
    const without = tab(1)
    delete without.opener
    expect(sameTabInfo(tab(1, { opener: undefined }), without)).toBe(false)
  })
})

describe('TabsPatcher', () => {
  test('the first patch is the whole state, then only what changed', () => {
    const p = new TabsPatcher()
    const a = state([tab(1), tab(2), tab(3)])
    const first = p.diff(a)!
    expect(first.full).toBeDefined()
    expect(first.base).toBe(0)
    const b = state([tab(1), tab(2, { title: 'New' }), tab(3)])
    const second = p.diff(b)!
    expect(second.base).toBe(first.v)
    expect(second.order).toBeUndefined()
    expect(second.tabs?.map((t) => t.id)).toEqual([2])
    expect(second.globals).toBeUndefined()
  })

  test('nothing changed: null, or an empty patch when asked for one', () => {
    const p = new TabsPatcher()
    p.diff(state([tab(1)]))
    expect(p.diff(state([tab(1)]))).toBeNull()
    const e = p.diff(state([tab(1)]), true)!
    expect(emptyPatch(e)).toBe(true)
    // the empty one is numbered: the next follows it
    expect(p.diff(state([tab(1, { title: 'x' })]))!.base).toBe(e.v)
  })

  test('a reorder sends the order and no tab', () => {
    const p = new TabsPatcher()
    p.diff(state([tab(1), tab(2), tab(3)]))
    const r = p.diff(state([tab(3), tab(1), tab(2)], { activeId: 1 }))!
    expect(r.order).toEqual([3, 1, 2])
    expect(r.tabs).toBeUndefined()
  })

  test('a field changed in place is still seen (the kept copy is not the live object)', () => {
    const p = new TabsPatcher()
    const spaces = [{ id: 1, name: 'Home' }] as unknown as TabsState['spaces']
    p.diff(state([tab(1)], { spaces }))
    ;(spaces[0] as { name: string }).name = 'Work'
    const r = p.diff(state([tab(1)], { spaces }))!
    expect(r.globals?.spaces).toBe(spaces)
  })

  test('knows the tabs it sent', () => {
    const p = new TabsPatcher()
    p.diff(state([tab(1)]))
    expect(p.knows(1)).toBe(true)
    expect(p.knows(2)).toBe(false)
    p.diff(state([tab(2)]))
    expect(p.knows(1)).toBe(false)
    expect(p.knows(2)).toBe(true)
  })

  test('snapshot is what was sent, numbered', () => {
    const p = new TabsPatcher()
    expect(p.snapshot()).toBeNull()
    p.diff(state([tab(1)]))
    const b = state([tab(1), tab(2)])
    const r = p.diff(b)!
    const snap = p.snapshot()!
    expect(snap.v).toBe(r.v)
    expect(deepEqual(snap.state, b)).toBe(true)
  })
})

describe('round trips', () => {
  test('changes, adds, removes, reorders, globals', () => {
    roundTrip([
      state([tab(1), tab(2), tab(3)]),
      state([tab(1), tab(2, { loading: true }), tab(3)]),
      state([tab(1), tab(2), tab(3), tab(4)]),
      state([tab(4), tab(1), tab(3)]),
      state([tab(4), tab(1), tab(3)], { activeId: 4, notice: { id: 1, text: 'Saved' } }),
      state([]),
      state([tab(9, { unloaded: false })])
    ])
  })

  test('removing a tab and adding one back with the same id', () => {
    const { patches } = roundTrip([
      state([tab(1), tab(2)]),
      state([tab(1)]),
      state([tab(1), tab(2, { title: 'Back' })])
    ])
    expect(patches[2].order).toEqual([1, 2])
    expect(patches[2].tabs?.map((t) => t.id)).toEqual([2])
  })

  test('the same id replaced with different contents in one patch', () => {
    roundTrip([state([tab(1), tab(2)]), state([tab(2, { url: 'https://x.test/' }), tab(1)])])
  })

  test('switching spaces: every tab new', () => {
    roundTrip([
      state([tab(1), tab(2)], { activeSpaceId: 1 }),
      state([tab(5), tab(6), tab(7)], { activeSpaceId: 2 }),
      state([tab(1), tab(2)], { activeSpaceId: 1 })
    ])
  })

  test('unloaded tabs loading and unloading', () => {
    roundTrip([
      state([tab(1, { unloaded: true }), tab(2, { unloaded: true })]),
      state([tab(1, { unloaded: false, loading: true }), tab(2, { unloaded: true })]),
      state([tab(1, { unloaded: false, loading: false, canGoBack: true }), tab(2)]),
      state([tab(1, { unloaded: true }), tab(2)])
    ])
  })

  test('optional fields coming and going (opener)', () => {
    roundTrip([state([tab(1), tab(2, { opener: 1 })]), state([tab(1), tab(2)])])
  })
})

describe('TabsMirror', () => {
  test('unchanged tabs keep their objects; a no-op patch keeps the state', () => {
    const patcher = new TabsPatcher()
    const mirror = new TabsMirror()
    mirror.apply(structuredClone(patcher.diff(state([tab(1), tab(2), tab(3)]))!))
    const before = mirror.state!
    mirror.apply(structuredClone(patcher.diff(state([tab(1), tab(2, { title: 'x' }), tab(3)]))!))
    const after = mirror.state!
    expect(after).not.toBe(before)
    expect(after.tabs[0]).toBe(before.tabs[0])
    expect(after.tabs[2]).toBe(before.tabs[2])
    expect(after.tabs[1]).not.toBe(before.tabs[1])
    // a changed tab keeps its unchanged parts
    expect(after.tabs[1].attention).toBe(before.tabs[1].attention)
    expect(after.layout).toBe(before.layout)
    expect(after.tor).toBe(before.tor)
    mirror.apply(
      structuredClone(patcher.diff(state([tab(1), tab(2, { title: 'x' }), tab(3)]), true)!)
    )
    expect(mirror.state).toBe(after)
  })

  test('a reorder keeps every tab object', () => {
    const patcher = new TabsPatcher()
    const mirror = new TabsMirror()
    mirror.apply(structuredClone(patcher.diff(state([tab(1), tab(2), tab(3)]))!))
    const before = mirror.state!
    mirror.apply(structuredClone(patcher.diff(state([tab(3), tab(1), tab(2)]))!))
    expect(mirror.state!.tabs.map((t) => t.id)).toEqual([3, 1, 2])
    expect(mirror.state!.tabs[0]).toBe(before.tabs[2])
  })

  test('nothing yet: a gap; the whole state then lets patches apply', () => {
    const patcher = new TabsPatcher()
    patcher.diff(state([tab(1)]))
    const p = structuredClone(patcher.diff(state([tab(1), tab(2)]))!)
    const mirror = new TabsMirror()
    expect(mirror.apply(p)).toBe('gap')
    const snap = structuredClone(patcher.snapshot()!)
    expect(mirror.take(snap.state, snap.v)).toBe(true)
    expect(mirror.apply(p)).toBe('stale') // already in the snapshot
    const q = structuredClone(patcher.diff(state([tab(2)]))!)
    expect(mirror.apply(q)).toBe('applied')
    expect(mirror.state!.tabs.map((t) => t.id)).toEqual([2])
  })

  test('a missed patch is a gap; an older snapshot is not taken', () => {
    const patcher = new TabsPatcher()
    const mirror = new TabsMirror()
    mirror.apply(structuredClone(patcher.diff(state([tab(1)]))!))
    const old = structuredClone(patcher.snapshot()!)
    patcher.diff(state([tab(1), tab(2)])) // lost
    const next = structuredClone(patcher.diff(state([tab(1), tab(2), tab(3)]))!)
    expect(mirror.apply(next)).toBe('gap')
    const snap = structuredClone(patcher.snapshot()!)
    expect(mirror.take(snap.state, snap.v)).toBe(true)
    expect(mirror.take(old.state, old.v)).toBe(false)
    expect(mirror.state!.tabs.map((t) => t.id)).toEqual([1, 2, 3])
  })

  test('a patch naming a tab it does not have is a gap, and leaves the state alone', () => {
    const mirror = new TabsMirror()
    mirror.take(state([tab(1)]), 1)
    const before = mirror.state
    expect(mirror.apply({ v: 2, base: 1, tabs: [tab(7)] })).toBe('gap')
    expect(mirror.apply({ v: 2, base: 1, order: [1, 8] })).toBe('gap')
    expect(mirror.state).toBe(before)
    expect(mirror.v).toBe(1)
  })

  test('a full patch replaces, keeping what is equal', () => {
    const mirror = new TabsMirror()
    mirror.take(state([tab(1), tab(2)]), 3)
    const before = mirror.state!
    expect(mirror.apply({ v: 1, base: 0, full: state([tab(5)]) })).toBe('stale')
    expect(mirror.apply({ v: 4, base: 0, full: structuredClone(state([tab(2), tab(6)])) })).toBe(
      'applied'
    )
    expect(mirror.state!.tabs[0]).toBe(before.tabs[1])
    expect(mirror.state!.tor).toBe(before.tor)
    // the same state again: nothing changes
    const now = mirror.state
    expect(mirror.take(structuredClone(now!), 5)).toBe(true)
    expect(mirror.state).toBe(now)
  })

  test('loadOnly: load fields alone, of tabs already there', () => {
    const patcher = new TabsPatcher()
    const mirror = new TabsMirror()
    mirror.apply(structuredClone(patcher.diff(state([tab(1), tab(2)]))!))
    mirror.apply(
      structuredClone(patcher.diff(state([tab(1, { title: 'a', loading: true }), tab(2)]))!)
    )
    expect(mirror.loadOnly).toBe(true)
    mirror.apply(
      structuredClone(patcher.diff(state([tab(1, { title: 'a', pinned: true }), tab(2)]))!)
    )
    expect(mirror.loadOnly).toBe(false)
    mirror.apply(
      structuredClone(patcher.diff(state([tab(2), tab(1, { title: 'a', pinned: true })]))!)
    )
    expect(mirror.loadOnly).toBe(false)
    mirror.apply(
      structuredClone(
        patcher.diff(state([tab(2), tab(1, { title: 'b', pinned: true })], { activeId: 1 }))!
      )
    )
    expect(mirror.loadOnly).toBe(false)
  })
})

describe('applyPatch', () => {
  test('throws PatchGap for a changed tab left out of the order', () => {
    const s = state([tab(1), tab(2)])
    expect(() => applyPatch(s, { v: 2, base: 1, order: [1], tabs: [tab(2)] })).toThrow(PatchGap)
  })

  test('patchLoadOnly needs every tab known', () => {
    expect(patchLoadOnly(() => undefined, { v: 2, base: 1, tabs: [tab(1)] })).toBe(false)
  })
})
