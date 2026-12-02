import { describe, expect, test } from 'bun:test'
import { PAGE_FIRST, shortcutOf, unclaimed, watched, type PressState } from './pageKeys'

const press = (
  key: string,
  mods: Partial<Record<'ctrl' | 'meta' | 'shift' | 'alt', boolean>> = {}
): string =>
  shortcutOf({
    key,
    ctrlKey: !!mods.ctrl,
    metaKey: !!mods.meta,
    shiftKey: !!mods.shift,
    altKey: !!mods.alt
  })

const left: PressState = { prevented: false, editable: false, browserUse: false, reacted: false }

describe('shortcut names', () => {
  test('Ctrl and Cmd are the same; the key is lower-cased', () => {
    expect(press('b', { ctrl: true })).toBe('mod+b')
    expect(press('B', { meta: true, shift: true })).toBe('mod+shift+b')
    expect(press('ArrowLeft', { alt: true, shift: true })).toBe('alt+shift+arrowleft')
    expect(press('Escape')).toBe('escape')
  })
})

describe('who goes first', () => {
  test("the page has Ctrl+B, Ctrl+F, the board's Ctrl+Shift keys", () => {
    for (const c of [
      'mod+b',
      'mod+f',
      'mod+d',
      'mod+p',
      'mod+shift+k',
      'mod+shift+ ',
      'alt+p',
      'f3'
    ])
      expect(PAGE_FIRST.has(c)).toBe(true)
  })
  test("tabs, the address, reload, DevTools and full screen stay Panes'", () => {
    for (const c of [
      'mod+t',
      'mod+w',
      'mod+n',
      'mod+shift+n',
      'mod+shift+t',
      'mod+tab',
      'mod+shift+tab',
      'mod+pagedown',
      'mod+1',
      'mod+l',
      'mod+r',
      'f5',
      'f6',
      'f11',
      'f12',
      'mod+shift+i',
      'mod+shift+j',
      'mod+shift+c',
      'alt+arrowleft',
      'alt+d',
      'escape'
    ])
      expect(PAGE_FIRST.has(c)).toBe(false)
  })
  test('Esc is reported (for the preview), plain typing is not', () => {
    expect(watched('escape')).toBe(true)
    expect(watched('a')).toBe(false)
    expect(watched('mod+t')).toBe(false)
  })
})

describe('left alone', () => {
  test("a press the page did nothing with is Panes'", () => {
    expect(unclaimed('mod+b', left)).toBe(true)
    expect(unclaimed('escape', left)).toBe(true)
  })
  test('preventDefault claims any key', () => {
    expect(unclaimed('mod+f', { ...left, prevented: true })).toBe(false)
    expect(unclaimed('escape', { ...left, prevented: true })).toBe(false)
  })
  test("in a text field, Ctrl+B and Ctrl+U are the field's; Ctrl+F is still find", () => {
    expect(unclaimed('mod+b', { ...left, editable: true })).toBe(false)
    expect(unclaimed('mod+u', { ...left, editable: true })).toBe(false)
    expect(unclaimed('mod+f', { ...left, editable: true })).toBe(true)
  })
  test("Esc that closed something of the page, or a dialog or full screen, is the page's", () => {
    expect(unclaimed('escape', { ...left, reacted: true })).toBe(false)
    expect(unclaimed('escape', { ...left, browserUse: true })).toBe(false)
  })
})
