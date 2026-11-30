import { describe, expect, test } from 'bun:test'
import { CHAT_KEYS, hasMarks, isFormatKey, markFor, parseInline, toggleMark } from './noteMarks'

describe('bold, italic and struck words in a note', () => {
  test('markers become styles', () => {
    expect(parseInline('a **bold** and _soft_ ~~gone~~ word')).toEqual([
      { t: 'a ' },
      { t: 'bold', b: true },
      { t: ' and ' },
      { t: 'soft', i: true },
      { t: ' ' },
      { t: 'gone', s: true },
      { t: ' word' }
    ])
  })
  test('nested: bold and italic at once', () => {
    expect(parseInline('**very _much_ so**')).toEqual([
      { t: 'very ', b: true },
      { t: 'much', b: true, i: true },
      { t: ' so', b: true }
    ])
  })
  test('what is not a pair is shown as typed', () => {
    expect(parseInline('2 ** 3 and **not closed')).toEqual([{ t: '2 ** 3 and **not closed' }])
    expect(parseInline('snake_case_name')).toEqual([{ t: 'snake_case_name' }])
    expect(parseInline('** spaced **')).toEqual([{ t: '** spaced **' }])
    expect(parseInline('**over\nlines**')).toEqual([{ t: '**over\nlines**' }])
    expect(hasMarks('plain text, 5 * 3')).toBe(false)
    expect(hasMarks('a **b**')).toBe(true)
  })
})

describe('Ctrl+B and Ctrl+I while writing', () => {
  test('wraps the selection, keeping it selected', () => {
    expect(toggleMark('make this bold', 5, 9, '**')).toEqual({
      value: 'make **this** bold',
      start: 7,
      end: 11
    })
  })
  test('a double-clicked word with its space: the space stays outside', () => {
    expect(toggleMark('one two three', 4, 8, '_')).toEqual({
      value: 'one _two_ three',
      start: 5,
      end: 8
    })
  })
  test('pressed again, unwraps (markers just outside, or selected with it)', () => {
    expect(toggleMark('make **this** bold', 7, 11, '**')).toEqual({
      value: 'make this bold',
      start: 5,
      end: 9
    })
    expect(toggleMark('make **this** bold', 5, 13, '**')).toEqual({
      value: 'make this bold',
      start: 5,
      end: 9
    })
  })
  test('nothing selected: a pair with the caret between', () => {
    expect(toggleMark('ab', 1, 1, '~~')).toEqual({ value: 'a~~~~b', start: 3, end: 3 })
  })
})

describe('markFor (the formatting keys in notes, labels and shapes)', () => {
  const k = (
    key: string,
    mods: Partial<Record<'ctrlKey' | 'metaKey' | 'altKey' | 'shiftKey', boolean>> = {}
  ): Parameters<typeof markFor>[0] => ({
    key,
    ctrlKey: false,
    metaKey: false,
    altKey: false,
    shiftKey: false,
    ...mods
  })
  test('Ctrl+B, Ctrl+I and Ctrl+Shift+X (Cmd on a Mac)', () => {
    expect(markFor(k('b', { ctrlKey: true }))).toBe('**')
    expect(markFor(k('I', { metaKey: true }))).toBe('_')
    expect(markFor(k('X', { ctrlKey: true, shiftKey: true }))).toBe('~~')
  })
  test('cut, plain letters, Alt and Shift with B or I are left alone', () => {
    expect(markFor(k('x', { ctrlKey: true }))).toBeUndefined()
    expect(markFor(k('b'))).toBeUndefined()
    expect(markFor(k('b', { ctrlKey: true, altKey: true }))).toBeUndefined()
    expect(markFor(k('b', { ctrlKey: true, shiftKey: true }))).toBeUndefined()
    expect(markFor(k('a', { ctrlKey: true }))).toBeUndefined()
  })
})

describe('chat formatting keys', () => {
  const key = (
    k: string,
    o: { shift?: boolean; alt?: boolean } = {}
  ): { key: string; ctrlKey: boolean; metaKey: boolean; altKey: boolean; shiftKey: boolean } => ({
    key: k,
    ctrlKey: true,
    metaKey: false,
    altKey: !!o.alt,
    shiftKey: !!o.shift
  })
  test("the chat map adds underline and code to the notes' three", () => {
    expect(markFor(key('b'), CHAT_KEYS)).toBe('**')
    expect(markFor(key('i'), CHAT_KEYS)).toBe('_')
    expect(markFor(key('u'), CHAT_KEYS)).toBe('++')
    expect(markFor(key('e'), CHAT_KEYS)).toBe('`')
    expect(markFor(key('x', { shift: true }), CHAT_KEYS)).toBe('~~')
    expect(markFor(key('x'), CHAT_KEYS)).toBeUndefined() // Ctrl+X stays cut
    expect(markFor(key('u'))).toBeUndefined() // notes do not draw underline
  })
  test('toggleMark wraps and unwraps any marker', () => {
    const on = toggleMark('make it plain', 8, 13, '++')
    expect(on.value).toBe('make it ++plain++')
    expect(toggleMark(on.value, on.start, on.end, '++').value).toBe('make it plain')
    expect(toggleMark('run x', 4, 5, '`').value).toBe('run `x`')
  })
  test('a marker under another one is taken off, not added again', () => {
    // **++bold++** with "bold" selected: Ctrl+B takes the bold off, the underline stays
    const v = 'make this **++bold++** please'
    const s = v.indexOf('bold')
    const r = toggleMark(v, s, s + 4, '**')
    expect(r.value).toBe('make this ++bold++ please')
    expect(r.value.slice(r.start, r.end)).toBe('bold')
    // and the inner one, likewise
    const u = toggleMark(v, s, s + 4, '++')
    expect(u.value).toBe('make this **bold** please')
    expect(u.value.slice(u.start, u.end)).toBe('bold')
  })
  test('a marker not round the selection is added inside the others', () => {
    const v = 'a **b** c'
    const r = toggleMark(v, 4, 5, '_')
    expect(r.value).toBe('a **_b_** c')
  })
  test('isFormatKey reads Electron input', () => {
    expect(isFormatKey({ key: 'b', control: true })).toBe(true)
    expect(isFormatKey({ key: 'U', control: true })).toBe(true)
    expect(isFormatKey({ key: 'b', control: true, alt: true })).toBe(false)
    expect(isFormatKey({ key: 'b' })).toBe(false)
    expect(isFormatKey({ key: 'k', control: true })).toBe(false)
    expect(isFormatKey({ key: 'B', control: true, shift: true })).toBe(false)
  })
})
