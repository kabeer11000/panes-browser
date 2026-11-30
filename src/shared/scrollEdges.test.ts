import { describe, expect, test } from 'bun:test'
import { scrollEdges } from './scrollEdges'

describe('scrollEdges', () => {
  test('content that fits shows no fades', () => {
    expect(scrollEdges(0, 800, 800)).toEqual({ top: false, bottom: false })
    expect(scrollEdges(0, 800, 500)).toEqual({ top: false, bottom: false })
  })
  test('at the top only the bottom fades', () => {
    expect(scrollEdges(0, 800, 2000)).toEqual({ top: false, bottom: true })
  })
  test('in the middle both fade', () => {
    expect(scrollEdges(400, 800, 2000)).toEqual({ top: true, bottom: true })
  })
  test('at the end only the top fades', () => {
    expect(scrollEdges(1200, 800, 2000)).toEqual({ top: true, bottom: false })
  })
  test('sub-pixel rounding at either end counts as the end', () => {
    expect(scrollEdges(0.4, 800, 2000).top).toBe(false)
    expect(scrollEdges(1199.6, 800, 2000).bottom).toBe(false)
  })
})
