import { describe, expect, test } from 'bun:test'
import { readTypeAhead, typeAheadKey, typeAheadSince, type KeyLike } from './typeAhead'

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
  test('keys seen before the late Ctrl+T message: an Enter among them counts too', () => {
    const at = (key: string, t: number): KeyLike & { at: number } => ({ ...k(key), at: t })
    expect(readTypeAhead(typeAheadSince([at('a', 101), at('Enter', 102)], 100))).toEqual({
      text: 'a',
      submit: true
    })
  })
  test('keys seen before the late Ctrl+T message: only those pressed after Ctrl+T count', () => {
    const at = (key: string, t: number): KeyLike & { at: number } => ({ ...k(key), at: t })
    const keys = [at('x', 90), at('g', 105), at('ArrowDown', 110), at('m', 120)]
    expect(typeAheadSince(keys, 100)).toBe('gm')
    expect(typeAheadSince(keys, 200)).toBe('')
    expect(typeAheadSince([], 100)).toBe('')
  })
})
