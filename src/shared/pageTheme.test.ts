import { describe, expect, test } from 'bun:test'
import { applyPageTheme, parsePageTheme, schemeOf, type ThemeRoot } from './pageTheme'

describe('parsePageTheme', () => {
  test('keeps a valid theme', () => {
    expect(parsePageTheme({ mode: 'dark', vars: { '--accent': '#f00' } })).toEqual({
      mode: 'dark',
      vars: { '--accent': '#f00' }
    })
  })
  test('rejects missing or unknown modes and non-objects', () => {
    expect(parsePageTheme(null)).toBeNull()
    expect(parsePageTheme(undefined)).toBeNull()
    expect(parsePageTheme('dark')).toBeNull()
    expect(parsePageTheme({ vars: {} })).toBeNull()
    expect(parsePageTheme({ mode: 'sepia', vars: {} })).toBeNull()
  })
  test('drops vars that are not custom properties or not strings', () => {
    expect(
      parsePageTheme({
        mode: 'light',
        vars: { '--ok': 'a', color: 'red', '--num': 3, '--nul': null }
      })
    ).toEqual({ mode: 'light', vars: { '--ok': 'a' } })
  })
  test('missing or bad vars give an empty set', () => {
    expect(parsePageTheme({ mode: 'system' })).toEqual({ mode: 'system', vars: {} })
    expect(parsePageTheme({ mode: 'system', vars: 'x' })).toEqual({ mode: 'system', vars: {} })
  })
})

describe('schemeOf', () => {
  test('explicit modes win over the system', () => {
    expect(schemeOf('dark', false)).toBe('dark')
    expect(schemeOf('light', true)).toBe('light')
  })
  test('system follows prefers-color-scheme', () => {
    expect(schemeOf('system', true)).toBe('dark')
    expect(schemeOf('system', false)).toBe('light')
  })
})

describe('applyPageTheme', () => {
  const root = (): ThemeRoot & { props: Record<string, string> } => {
    const props: Record<string, string> = {}
    return { props, style: { setProperty: (k, v) => (props[k] = v) }, dataset: {} }
  }
  test('writes every var and the resolved scheme', () => {
    const r = root()
    applyPageTheme(r, { mode: 'system', vars: { '--a': '1', '--b': '2' } }, true)
    expect(r.props).toEqual({ '--a': '1', '--b': '2' })
    expect(r.dataset.scheme).toBe('dark')
  })
  test('an empty theme still sets the scheme', () => {
    const r = root()
    applyPageTheme(r, { mode: 'light', vars: {} }, true)
    expect(r.props).toEqual({})
    expect(r.dataset.scheme).toBe('light')
  })
})
