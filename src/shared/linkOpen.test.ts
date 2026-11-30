import { describe, expect, test } from 'bun:test'
import { linkMenuLabels, linkOpensBehind } from './linkOpen'

describe('linkOpensBehind', () => {
  test('Ctrl+click and middle click open behind, whatever the setting', () => {
    expect(linkOpensBehind('background-tab', false)).toBe(true)
    expect(linkOpensBehind('background-tab', true)).toBe(true)
  })
  test('a link that opens a tab by itself comes to the front, unless the setting sends it behind', () => {
    expect(linkOpensBehind('foreground-tab', false)).toBe(false)
    expect(linkOpensBehind('foreground-tab', true)).toBe(true)
    expect(linkOpensBehind('other', false)).toBe(false)
  })
})

describe('linkMenuLabels', () => {
  test('the second item is always the other way', () => {
    expect(linkMenuLabels(false).other).toBe('Open link in background tab')
    expect(linkMenuLabels(true).other).toBe('Open link in new tab and switch to it')
    expect(linkMenuLabels(true).usual).toBe(linkMenuLabels(false).usual)
  })
})
