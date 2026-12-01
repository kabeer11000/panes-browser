import { describe, expect, test } from 'bun:test'
import type { TabsState } from './types'
import { GlobalsFollower } from './tabGlobals'
import { NO_ATTENTION } from './attention'

type Marks = Pick<TabsState, 'spaceAudio' | 'spaceAttention'>

const follower = (): GlobalsFollower<'spaceAudio' | 'spaceAttention'> =>
  new GlobalsFollower(['spaceAudio', 'spaceAttention'], { spaceAudio: {}, spaceAttention: {} })

const playing = { 1: { playing: true, muted: false } }
const muted = { 1: { playing: true, muted: true } }
const waiting = { 2: NO_ATTENTION }

// only the fields the follower reads; the rest of a state does not matter to it
const state = (m: Partial<Marks>): TabsState =>
  ({ tabs: [], spaceAudio: {}, spaceAttention: {}, ...m }) as unknown as TabsState

describe('GlobalsFollower', () => {
  test('takes the followed fields from the whole state', () => {
    const f = follower()
    expect(f.snapshot(state({ spaceAudio: playing, spaceAttention: waiting }), 3)).toBe(true)
    expect(f.get()).toEqual({ spaceAudio: playing, spaceAttention: waiting })
  })

  test('takes a full patch like the whole state', () => {
    const f = follower()
    expect(f.patch({ v: 1, base: 0, full: state({ spaceAudio: playing }) })).toBe(true)
    expect(f.get().spaceAudio).toEqual(playing)
  })

  test('takes a field a patch changed, and keeps the others as they were', () => {
    const f = follower()
    f.snapshot(state({ spaceAudio: playing, spaceAttention: waiting }), 1)
    const before = f.get()
    expect(f.patch({ v: 2, base: 1, globals: { spaceAudio: muted } })).toBe(true)
    expect(f.get().spaceAudio).toEqual(muted)
    expect(f.get().spaceAttention).toBe(before.spaceAttention)
  })

  test('a patch that changes only tabs or other fields changes nothing, and keeps the same object', () => {
    const f = follower()
    f.snapshot(state({ spaceAudio: playing }), 1)
    const before = f.get()
    expect(f.patch({ v: 2, base: 1, order: [1, 2] })).toBe(false)
    expect(f.patch({ v: 3, base: 2, globals: { activeId: 4 } })).toBe(false)
    expect(f.get()).toBe(before)
  })

  test('the same content again is no change (no render)', () => {
    const f = follower()
    f.snapshot(state({ spaceAudio: playing }), 1)
    const before = f.get()
    expect(f.patch({ v: 2, base: 1, globals: { spaceAudio: { ...playing } } })).toBe(false)
    expect(f.get()).toBe(before)
  })

  test('an older whole state does not undo a newer patch, but fills in what that patch did not set', () => {
    const f = follower()
    f.patch({ v: 5, base: 4, globals: { spaceAudio: muted } })
    expect(f.snapshot(state({ spaceAudio: playing, spaceAttention: waiting }), 4)).toBe(true)
    expect(f.get()).toEqual({ spaceAudio: muted, spaceAttention: waiting })
  })

  test('a stale patch is ignored', () => {
    const f = follower()
    f.snapshot(state({ spaceAudio: muted }), 7)
    expect(f.patch({ v: 6, base: 5, globals: { spaceAudio: playing } })).toBe(false)
    expect(f.get().spaceAudio).toEqual(muted)
  })
})
