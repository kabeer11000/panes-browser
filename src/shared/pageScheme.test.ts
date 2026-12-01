import { describe, expect, test } from 'bun:test'
import { pageMedia, pageScheme } from './pageScheme'

describe('pageScheme', () => {
  test("a space's own light or dark, whatever the system", () => {
    expect(pageScheme('dark', false, false)).toBe('dark')
    expect(pageScheme('light', true, false)).toBe('light')
  })
  test("a space following the system: the system's", () => {
    expect(pageScheme('system', true, false)).toBe('dark')
    expect(pageScheme('system', false, false)).toBe('light')
  })
  test('a Tor tab is always light', () => {
    for (const mode of ['system', 'dark', 'light'] as const)
      for (const sys of [true, false]) expect(pageScheme(mode, sys, true)).toBe('light')
  })
})

describe('pageMedia', () => {
  test('scheme and motion together (one command replaces both)', () => {
    expect(pageMedia('dark', true).features).toEqual([
      { name: 'prefers-color-scheme', value: 'dark' },
      { name: 'prefers-reduced-motion', value: 'reduce' }
    ])
    expect(pageMedia('light', false).features[1]).toEqual({
      name: 'prefers-reduced-motion',
      value: ''
    })
  })
  test('motion left out when it is not ours to say (Tor)', () => {
    expect(pageMedia('light', null).features).toEqual([
      { name: 'prefers-color-scheme', value: 'light' }
    ])
  })
  test('the key changes exactly when what is sent does', () => {
    expect(pageMedia('dark', true).key).toBe(pageMedia('dark', true).key)
    expect(pageMedia('dark', true).key).not.toBe(pageMedia('light', true).key)
    expect(pageMedia('dark', true).key).not.toBe(pageMedia('dark', false).key)
    expect(pageMedia('dark', null).key).not.toBe(pageMedia('dark', false).key)
  })
})
