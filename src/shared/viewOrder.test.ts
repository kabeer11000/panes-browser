import { describe, expect, test } from 'bun:test'
import { pageSlot } from './viewOrder'

const page = (v: string): boolean => v.startsWith('page')
const ui = (v: string): boolean => v === 'ui'

describe('pageSlot', () => {
  test('a new page goes over the pages, under the floating views', () => {
    expect(pageSlot(['ui', 'page1', 'menu', 'dock'], 'page2', page, ui)).toBe(2)
  })
  test('a page already there moves to the top of the pages, still under the floats', () => {
    // final order: ui, page2, page1, menu
    expect(pageSlot(['ui', 'page1', 'page2', 'menu'], 'page1', page, ui)).toBe(2)
  })
  test('no pages yet: just over the interface', () => {
    expect(pageSlot(['ui', 'menu'], 'page1', page, ui)).toBe(1)
  })
  test('nothing at all: first', () => {
    expect(pageSlot([], 'page1', page, ui)).toBe(0)
  })
  test('a float made before the pages stays over them', () => {
    expect(pageSlot(['ui', 'menu', 'page1'], 'page2', page, ui)).toBe(3)
  })
})
