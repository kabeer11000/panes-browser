import { describe, expect, test } from 'bun:test'
import { emptyState, type CanvasState } from './canvas'
import type { CanvasMark } from './canvasMarks'
import { selectionBox } from './canvasSelection'

const mark = (id: string, x: number, y: number, group?: string): CanvasMark => ({
  id,
  kind: 'rect',
  x,
  y,
  w: 10,
  h: 10,
  color: 0,
  ...(group ? { group } : {})
})

const board = (): CanvasState => ({
  ...emptyState('b'),
  notes: [{ id: 'n1', text: '', color: 0, x: 0, y: 0, w: 100, h: 50 }],
  marks: [mark('a', 200, 200, 'g1'), mark('b', 300, 300, 'g1'), mark('c', -50, 10)]
})

describe('selectionBox', () => {
  test('one thing or nothing: no box', () => {
    expect(selectionBox(board(), new Set())).toBeNull()
    expect(selectionBox(board(), new Set(['n:n1']))).toBeNull()
  })
  test('several things: the box round all of them', () => {
    const r = selectionBox(board(), new Set(['n:n1', 'm:c']))
    expect(r).toEqual({ box: { x: -50, y: 0, w: 150, h: 50 }, oneGroup: false })
  })
  test('one group of drawings is one thing, outlined as a whole', () => {
    const r = selectionBox(board(), new Set(['m:a', 'm:b']))
    expect(r?.oneGroup).toBe(true)
    expect(r?.box).toEqual({ x: 200, y: 200, w: 110, h: 110 })
  })
  test('a group with something else is a plain selection of several', () => {
    expect(selectionBox(board(), new Set(['m:a', 'm:b', 'm:c']))?.oneGroup).toBe(false)
    expect(selectionBox(board(), new Set(['m:a', 'm:b', 'n:n1']))?.oneGroup).toBe(false)
  })
  test('arrows and missing things are left out', () => {
    expect(selectionBox(board(), new Set(['n:n1', 'k:x', 'm:gone']))).toBeNull()
  })
})
