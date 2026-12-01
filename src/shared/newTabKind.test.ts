import { describe, expect, test } from 'bun:test'
import { enterKind, torWait } from './newTabKind'
import { isTabKind } from './tabkind'

describe('enterKind', () => {
  test('plain Enter opens an ordinary tab', () => {
    expect(enterKind('normal', {})).toBe('normal')
  })
  test('Shift+Enter is private, Alt+Enter is Tor', () => {
    expect(enterKind('normal', { shiftKey: true })).toBe('private')
    expect(enterKind('normal', { altKey: true })).toBe('tor')
  })
  test('Ctrl or Cmd keeps it ordinary (the split), whatever else is held', () => {
    expect(enterKind('normal', { ctrlKey: true })).toBe('normal')
    expect(enterKind('normal', { metaKey: true, shiftKey: true })).toBe('normal')
    expect(enterKind('normal', { ctrlKey: true, altKey: true })).toBe('normal')
  })
  test('Shift and Alt together are neither', () => {
    expect(enterKind('normal', { shiftKey: true, altKey: true })).toBe('normal')
  })
  test('the chip wins over any modifier', () => {
    expect(enterKind('private', {})).toBe('private')
    expect(enterKind('private', { altKey: true })).toBe('private')
    expect(enterKind('tor', { shiftKey: true })).toBe('tor')
    expect(enterKind('tor', { ctrlKey: true })).toBe('tor')
  })
})

describe('torWait', () => {
  test('nothing once Tor is up', () => {
    expect(torWait({ state: 'ready', progress: 100 })).toBeNull()
  })
  test('connecting says how far, rounded and clamped', () => {
    expect(torWait({ state: 'starting', progress: 44.6 })).toEqual({
      text: 'Connecting to Tor 45%',
      progress: 45,
      failed: false
    })
    expect(torWait({ state: 'downloading', progress: 140 })?.progress).toBe(100)
    expect(torWait({ state: 'starting', progress: -3 })?.progress).toBe(0)
  })
  test('no percentage before Tor has said one', () => {
    expect(torWait({ state: 'starting', progress: 0 })?.text).toBe('Connecting to Tor')
  })
  test('an error or Tor off can be retried', () => {
    expect(torWait({ state: 'error', progress: 30 })).toEqual({
      text: 'Tor could not connect',
      progress: 0,
      failed: true
    })
    expect(torWait({ state: 'off', progress: 0 })?.failed).toBe(true)
  })
  test('off with nothing waiting on it is not a failure', () => {
    expect(torWait({ state: 'off', progress: 0 }, true)).toBeNull()
    expect(torWait({ state: 'error', progress: 0 }, true)?.failed).toBe(true)
  })
})

describe('isTabKind', () => {
  test('only the three kinds pass', () => {
    expect(isTabKind('normal')).toBe(true)
    expect(isTabKind('private')).toBe(true)
    expect(isTabKind('tor')).toBe(true)
    expect(isTabKind('incognito')).toBe(false)
    expect(isTabKind(undefined)).toBe(false)
    expect(isTabKind(1)).toBe(false)
  })
})
