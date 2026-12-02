import { describe, expect, test } from 'bun:test'
import { macButtonsY } from './macButtons'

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
