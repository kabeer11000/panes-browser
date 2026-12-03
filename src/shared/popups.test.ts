import { describe, expect, test } from 'bun:test'
import { offerableUrl, popupShim, popupVerdict, POPUP_URL_MAX } from './popups'

describe('popupShim', () => {
  const setup = (
    active: boolean | undefined,
    answer: unknown
  ): { g: { open: (...a: unknown[]) => unknown }; opened: unknown[][]; asked: string[] } => {
    const opened: unknown[][] = []
    const asked: string[] = []
    const g = {
      open: (...a: unknown[]) => (opened.push(a), { win: true }),
      navigator: active === undefined ? {} : { userActivation: { isActive: active } },
      location: { href: 'https://site.test/page/' }
    }
    popupShim({ allowed: (u) => (asked.push(u), answer) }, g as unknown as typeof globalThis)
    return { g, opened, asked }
  }
  test('an open on a click goes straight through, without asking', () => {
    const { g, opened, asked } = setup(true, false)
    expect(g.open('https://a.test/', '_blank', 'width=1')).toEqual({ win: true })
    expect(opened).toEqual([['https://a.test/', '_blank', 'width=1']])
    expect(asked).toEqual([])
  })
  test('without user activation it is blocked unless main allows it', () => {
    const blocked = setup(false, false)
    expect(blocked.g.open('x')).toBeNull()
    expect(blocked.opened).toEqual([])
    expect(blocked.asked).toEqual(['https://site.test/page/x'])
    const allowed = setup(false, true)
    expect(allowed.g.open('https://a.test/')).toEqual({ win: true })
    expect(allowed.opened).toEqual([['https://a.test/']])
  })
  test('only a true answer lets it through', () => {
    expect(setup(false, 'yes').g.open('https://a.test/')).toBeNull()
    expect(setup(false, undefined).g.open('https://a.test/')).toBeNull()
  })
  test('an empty open asks with the empty page address resolved', () => {
    const { g, asked } = setup(false, false)
    g.open()
    expect(asked).toEqual(['https://site.test/page/'])
  })
  test('a browser without userActivation is left alone', () => {
    const { g, asked } = setup(undefined, false)
    expect(g.open('https://a.test/')).toEqual({ win: true })
    expect(asked).toEqual([])
  })
  test('no window.open: nothing is replaced', () => {
    const g = {} as typeof globalThis
    popupShim({ allowed: () => true }, g)
    expect((g as { open?: unknown }).open).toBeUndefined()
  })
})

test('popupVerdict follows the site setting', () => {
  expect(popupVerdict('allow')).toBe('open')
  expect(popupVerdict('block')).toBe('quiet')
  expect(popupVerdict(undefined)).toBe('offer')
})

test('offerableUrl keeps web addresses only', () => {
  expect(offerableUrl('https://a.test/x?y')).toBe('https://a.test/x?y')
  expect(offerableUrl('http://a.test')).toBe('http://a.test/')
  expect(offerableUrl('javascript:alert(1)')).toBeNull()
  expect(offerableUrl('data:text/html,hi')).toBeNull()
  expect(offerableUrl('about:blank')).toBeNull()
  expect(offerableUrl('not a url')).toBeNull()
  expect(offerableUrl(42)).toBeNull()
  expect(offerableUrl('https://a.test/' + 'x'.repeat(POPUP_URL_MAX))).toBeNull()
})
