import { describe, expect, test } from 'bun:test'
import {
  keepDone,
  keepKey,
  keepStart,
  NOT_KEEPING,
  readTypeAhead,
  TYPE_AHEAD_MAX_MS,
  typeAheadKey,
  type Keeping,
  type KeyLike
} from './typeAhead'

const k = (key: string, mods: Partial<KeyLike> = {}): KeyLike => ({
  key,
  ctrlKey: false,
  metaKey: false,
  altKey: false,
  ...mods
})

describe('type-ahead', () => {
  test('keeps letters, spaces and symbols in order', () => {
    let b = ''
    for (const ch of 'gmail.com x') b = typeAheadKey(b, k(ch)) ?? b
    expect(b).toBe('gmail.com x')
  })
  test('Backspace takes the last one back', () => {
    expect(typeAheadKey('abc', k('Backspace'))).toBe('ab')
    expect(typeAheadKey('', k('Backspace'))).toBe('')
  })
  test('shortcuts and named keys are not typing', () => {
    expect(typeAheadKey('a', k('v', { ctrlKey: true }))).toBeNull()
    expect(typeAheadKey('a', k('ArrowDown'))).toBeNull()
    expect(typeAheadKey('a', k('t', { altKey: true }))).toBeNull()
  })
  test('Enter after typing is kept: the field goes with it as soon as it is there', () => {
    let b = ''
    for (const ch of ['g', 'h', 'Enter']) b = typeAheadKey(b, k(ch)) ?? b
    expect(readTypeAhead(b)).toEqual({ text: 'gh', submit: true })
    expect(readTypeAhead('gh')).toEqual({ text: 'gh', submit: false })
    expect(readTypeAhead('')).toEqual({ text: '', submit: false })
  })
  test('Enter with nothing typed is held from the page but does nothing', () => {
    expect(typeAheadKey('', k('Enter'))).toBe('')
    expect(readTypeAhead(typeAheadKey('', k('Enter'))!)).toEqual({ text: '', submit: false })
  })
  test('after Enter, typing keys are held but change nothing; other keys go to the page', () => {
    const done = typeAheadKey('ab', k('Enter'))!
    expect(typeAheadKey(done, k('x'))).toBe(done)
    expect(typeAheadKey(done, k('Backspace'))).toBe(done)
    expect(typeAheadKey(done, k('Enter'))).toBe(done)
    expect(typeAheadKey(done, k('ArrowDown'))).toBeNull()
    expect(readTypeAhead(done)).toEqual({ text: 'ab', submit: true })
  })
})

describe('keeping keys after Ctrl+T (main)', () => {
  test('from Ctrl+T, typing keys are kept and numbered in order; other keys go where they land', () => {
    let s = keepStart(1000)
    const seqs: (number | null)[] = []
    for (const e of [
      k('g'),
      k('ArrowDown'),
      k('m'),
      k('v', { ctrlKey: true }),
      k('Backspace'),
      k('Enter')
    ]) {
      const r = keepKey(s, 1010, e)
      s = r.keep
      seqs.push(r.seq)
    }
    expect(seqs).toEqual([1, null, 2, null, 3, 4])
    expect(s.sent).toBe(4)
  })
  test('nothing is kept without a Ctrl+T', () => {
    expect(keepKey(NOT_KEEPING, 5, k('a')).seq).toBeNull()
  })
  test('done for the last key sent ends it; done for an earlier one does not (keys on their way)', () => {
    let s = keepStart(0)
    s = keepKey(s, 1, k('a')).keep
    s = keepKey(s, 2, k('b')).keep
    expect(keepDone(s, 1).open).toBe(true)
    expect(keepDone(s, 2).open).toBe(false)
    expect(keepDone(keepStart(0), 0).open).toBe(false) // done before any key
    expect(keepDone(NOT_KEEPING, 3)).toBe(NOT_KEEPING)
  })
  test('a window that never says it is done is let go of after TYPE_AHEAD_MAX_MS', () => {
    const s = keepKey(keepStart(0), 1, k('a')).keep
    expect(keepKey(s, TYPE_AHEAD_MAX_MS, k('b')).seq).toBe(2)
    const late = keepKey(s, TYPE_AHEAD_MAX_MS + 1, k('c'))
    expect(late.seq).toBeNull()
    expect(late.keep.open).toBe(false)
  })
})

/**
 * Ctrl+T at 0 and keys typed at `typed` ms, with the window busy until `busyUntil`, its field there `fieldAt` ms after
 * it runs again, and `lag` ms each way between main and the window. Main keeps keys as shared/typeAhead says; the
 * window (as renderer/typeAhead.ts) keeps them for the field, gives them to it, and says done. A key main does not
 * keep reaches the window straight from the keyboard, ahead of anything queued for it (as a busy page does).
 * Returns what the field ends up with and what reached the page outside the field (a board shortcut).
 */
function handOff(
  typed: { key: string; at: number }[],
  busyUntil: number,
  fieldAt: number,
  lag = 1,
  oldMain = false
): { field: string | null; leaked: string[]; keeping: boolean } {
  let keep: Keeping = keepStart(0)
  type Msg = { at: number; kind: 'start' } | { at: number; kind: 'key'; key: string; seq: number }
  const queue: Msg[] = [{ at: lag, kind: 'start' }]
  const direct: { at: number; key: string }[] = []
  const dones: { at: number; seq: number }[] = []
  let buf: string | null = null
  let field: string | null = null
  let seen = 0
  let seq0 = 0
  const leaked: string[] = []
  const end = Math.max(busyUntil, ...typed.map((t) => t.at)) + fieldAt + 50 * lag + 100
  const fieldTime = busyUntil + fieldAt
  for (let t = 0; t <= end; t++) {
    // main: the window's done messages that have arrived, then the keys typed now
    for (const d of dones.filter((x) => x.at === t)) keep = keepDone(keep, d.seq)
    for (const e of typed.filter((x) => x.at === t)) {
      // before: keys were kept for a fixed 1.5 s from Ctrl+T, whatever the window said
      const r = oldMain
        ? { keep, seq: t < 1500 && typeAheadKey('', k(e.key)) !== null ? ++seq0 : null }
        : keepKey(keep, t, k(e.key))
      keep = r.keep
      if (r.seq !== null) queue.push({ at: t + lag, kind: 'key', key: e.key, seq: r.seq })
      else direct.push({ at: t, key: e.key })
    }
    if (t < busyUntil) continue
    // the window: its field appears; input straight from the keyboard first, then one queued message
    if (t === fieldTime && field === null) {
      field = buf ?? ''
      buf = null
      dones.push({ at: t + lag, seq: seen })
    }
    const d = direct.findIndex((x) => x.at <= t)
    if (d >= 0) {
      const [x] = direct.splice(d, 1)
      if (field !== null) field += x.key
      else if (buf !== null) buf += x.key
      else leaked.push(x.key)
      continue
    }
    const m = queue.findIndex((x) => x.at <= t)
    if (m < 0) continue
    const [msg] = queue.splice(m, 1)
    if (msg.kind === 'start') buf = ''
    else {
      seen = Math.max(seen, msg.seq)
      if (field !== null) {
        field += msg.key
        dones.push({ at: t + lag, seq: seen })
      } else if (buf !== null) buf += msg.key
      else leaked.push(msg.key)
    }
  }
  return { field, leaked, keeping: keep.open }
}

const typing = (text: string, from: number, every: number): { key: string; at: number }[] =>
  [...text].map((key, i) => ({ key, at: from + i * every }))

describe('the Ctrl+T hand-off, main and window together', () => {
  test('before: with a fixed window, keys typed after it while the window was busy jumped the queue', () => {
    const r = handOff(typing('127.0.0.1:8793/abcdefgh', 5, 100), 2500, 20, 1, true)
    expect(r.field).not.toBe('127.0.0.1:8793/abcdefgh')
  })
  test('a window busy for 300 ms right after Ctrl+T: every key reaches the field, in order', () => {
    const r = handOff(typing('127.0.0.1:8793/abc', 5, 15), 300, 20)
    expect(r.field).toBe('127.0.0.1:8793/abc')
    expect(r.leaked).toEqual([])
    expect(r.keeping).toBe(false)
  })
  test('typing that goes on past the old 1.5 s window while the window is busy for 2.5 s', () => {
    const r = handOff(typing('127.0.0.1:8793/abcdefgh', 5, 100), 2500, 20)
    expect(r.field).toBe('127.0.0.1:8793/abcdefgh')
    expect(r.leaked).toEqual([])
  })
  test('keys typed while the done message is on its way still arrive in order, then main lets go', () => {
    const r = handOff(typing('abcdefghij', 2, 3), 0, 10, 8)
    expect(r.field).toBe('abcdefghij')
    expect(r.leaked).toEqual([])
    expect(r.keeping).toBe(false)
  })
  test('an idle window: the field takes what came before it and the rest goes into it', () => {
    const r = handOff(typing('gmail.com', 1, 30), 0, 40)
    expect(r.field).toBe('gmail.com')
    expect(r.leaked).toEqual([])
  })
})
