import { describe, expect, test } from 'bun:test'
import { needsRotate, PROCESS_LOG_MAX, processLine, shouldReloadUi, whereOf } from './processLog'

describe('whereOf', () => {
  test('a website gives its host only', () => {
    expect(whereOf('https://mail.example.com/inbox/123?token=abc#x')).toBe('mail.example.com')
  })
  test("Panes' own pages are kept in full, without the query", () => {
    expect(whereOf('panes://settings/?q=1')).toBe('panes://settings/')
    expect(whereOf('http://localhost:5173/menu.html#x')).toBe('http://localhost:5173/menu.html')
  })
  test('a file gives no path', () => {
    expect(whereOf('file:///C:/Users/me/secret.pdf')).toBe('file')
  })
  test('nonsense gives nothing', () => {
    expect(whereOf('')).toBe('')
    expect(whereOf('not a url')).toBe('')
  })
})

describe('processLine', () => {
  test('leaves out empty fields and is one line', () => {
    const line = processLine({
      at: 1,
      kind: 'child-gone',
      type: 'GPU',
      reason: 'crashed',
      name: ''
    })
    expect(line).toBe('{"at":1,"kind":"child-gone","type":"GPU","reason":"crashed"}')
    expect(line.includes('\n')).toBe(false)
  })
})

describe('needsRotate', () => {
  test('only past the cap', () => {
    expect(needsRotate(0, 100)).toBe(false)
    expect(needsRotate(PROCESS_LOG_MAX - 100, 100)).toBe(false)
    expect(needsRotate(PROCESS_LOG_MAX - 100, 101)).toBe(true)
  })
})

describe('shouldReloadUi', () => {
  test('a clean exit is the window closing: no reload', () => {
    expect(shouldReloadUi('clean-exit', [], 1000)).toBe(false)
  })
  test('a crash reloads', () => {
    expect(shouldReloadUi('crashed', [], 1000)).toBe(true)
    expect(shouldReloadUi('oom', [], 1000)).toBe(true)
  })
  test('stops after three in a minute, and starts again later', () => {
    const now = 100_000
    expect(shouldReloadUi('crashed', [now - 1000, now - 2000, now - 3000], now)).toBe(false)
    expect(shouldReloadUi('crashed', [now - 1000, now - 2000, now - 70_000], now)).toBe(true)
  })
})
