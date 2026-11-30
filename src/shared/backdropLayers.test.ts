import { describe, expect, test } from 'bun:test'
import { visibleLayers, type UnderLayer } from './backdropLayers'

const r = (x: number, y: number, width: number, height: number): UnderLayer<string>['rect'] => ({
  x,
  y,
  width,
  height
})
const ui: UnderLayer<string> = { rect: r(0, 0, 1000, 800), opaque: true, value: 'ui' }
const page: UnderLayer<string> = { rect: r(100, 50, 900, 750), opaque: true, value: 'page' }

describe('visibleLayers', () => {
  test('a menu wholly over a page: the interface under the page is left out', () => {
    expect(visibleLayers([ui, page], r(300, 200, 200, 300))).toEqual(['page'])
  })

  test('a menu over the page and the sidebar: both are kept', () => {
    expect(visibleLayers([ui, page], r(50, 200, 200, 300))).toEqual(['ui', 'page'])
  })

  test("Panes' own see-through views never hide what is under them", () => {
    const overlay: UnderLayer<string> = {
      rect: r(0, 0, 1000, 800),
      opaque: false,
      value: 'overlay'
    }
    expect(visibleLayers([ui, page, overlay], r(300, 200, 200, 300))).toEqual(['page', 'overlay'])
  })

  test('the topmost covering page wins over one below it', () => {
    const top: UnderLayer<string> = { rect: r(200, 100, 500, 500), opaque: true, value: 'top' }
    expect(visibleLayers([ui, page, top], r(300, 200, 100, 100))).toEqual(['top'])
  })

  test('a menu only partly over a page keeps the interface', () => {
    expect(visibleLayers([ui, page], r(950, 700, 100, 200))).toEqual(['ui', 'page'])
  })

  test('nothing under it', () => {
    expect(visibleLayers([], r(0, 0, 10, 10))).toEqual([])
  })
})
