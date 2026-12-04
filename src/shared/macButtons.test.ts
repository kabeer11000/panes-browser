import { describe, expect, test } from 'bun:test'
import { buttonsHost, macButtonsRight, macButtonsWide, macButtonsY } from './macButtons'

const plain = { s: 1, d: 1, addr: 1 }

describe('macButtonsY', () => {
  test('centres the buttons on each bar at default size', () => {
    expect(macButtonsY('sidebar', plain)).toBe(13) // 40px bar
    expect(macButtonsY('strip', plain)).toBe(12) // 6 + 26
    expect(macButtonsY('tabbar', plain)).toBe(12) // 4 + 30
    expect(macButtonsY('board', plain)).toBe(16) // 8 + 30
  })

  test('follows scale, density and address size', () => {
    expect(macButtonsY('sidebar', { s: 1.3, d: 1.3, addr: 1 })).toBe(27)
    expect(macButtonsY('strip', { s: 1, d: 1, addr: 1.5 })).toBe(19)
    expect(macButtonsY('board', { s: 1.3, d: 1.3, addr: 1.5 })).toBe(16)
  })

  test('never above the window', () => {
    expect(macButtonsY('sidebar', { s: 0.8, d: 0.6, addr: 1 })).toBe(3)
    expect(macButtonsY('tabbar', { s: 0.1, d: 0.1, addr: 1 })).toBe(0)
  })
})

const none = {
  board: false,
  preview: false,
  immersive: false,
  horizontal: false,
  sidebar: false,
  stripHidden: false,
  right: false
}

describe('buttonsHost', () => {
  test('the board hosts them, and nothing does under its preview', () => {
    expect(buttonsHost({ ...none, board: true })).toBe('board')
    expect(buttonsHost({ ...none, board: true, preview: true })).toBeNull()
    expect(buttonsHost({ ...none, board: true, right: true })).toBe('board')
  })

  test('nothing hosts them on the welcome', () => {
    expect(buttonsHost({ ...none, immersive: true, sidebar: true })).toBeNull()
  })

  test('tabs along the top host them, whatever else', () => {
    expect(buttonsHost({ ...none, horizontal: true, stripHidden: true })).toBe('tabbar')
    expect(buttonsHost({ ...none, horizontal: true, right: true })).toBe('tabbar')
  })

  test('the sidebar hosts them on the left, even with the top bar hidden', () => {
    expect(buttonsHost({ ...none, sidebar: true })).toBe('sidebar')
    expect(buttonsHost({ ...none, sidebar: true, stripHidden: true })).toBe('sidebar')
  })

  test('at the right, the top bar beside the sidebar hosts them, and nothing while it is hidden', () => {
    expect(buttonsHost({ ...none, sidebar: true, right: true })).toBe('strip')
    expect(buttonsHost({ ...none, sidebar: true, right: true, stripHidden: true })).toBeNull()
  })

  test('with no sidebar the top bar hosts them, and nothing while it is hidden', () => {
    expect(buttonsHost(none)).toBe('strip')
    expect(buttonsHost({ ...none, stripHidden: true })).toBeNull()
    expect(buttonsHost({ ...none, right: true })).toBe('strip')
  })
})

describe('macButtonsRight', () => {
  test('right-to-left languages', () => {
    for (const l of ['ar', 'he', 'iw', 'fa', 'ur', 'ar-EG', 'he_IL', 'AR'])
      expect(macButtonsRight(l)).toBe(true)
  })

  test('left-to-right languages, including ones that only start alike', () => {
    for (const l of ['en-US', 'de', 'fr', 'zh-CN', 'ja', 'hu', 'fil', 'arn', 'ure', '']) {
      expect(macButtonsRight(l)).toBe(false)
    }
  })
})

describe('macButtonsWide', () => {
  test('is macOS 26 and later', () => {
    expect(macButtonsWide('26.1.0')).toBe(true)
    expect(macButtonsWide('27.0')).toBe(true)
    expect(macButtonsWide('15.6.1')).toBe(false)
    expect(macButtonsWide('')).toBe(false)
  })
})
