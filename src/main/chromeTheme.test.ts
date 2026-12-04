import { describe, expect, test } from 'bun:test'
import { paintView, raiseViews, setChromeThemeSource } from './chromeTheme'

const windowOf = (...kids: string[]): { win: never; added: string[]; kids: string[] } => {
  const added: string[] = []
  const win = {
    contentView: {
      children: kids,
      addChildView: (v: string) => {
        added.push(v)
        const i = kids.indexOf(v)
        if (i >= 0) kids.splice(i, 1)
        kids.push(v)
      }
    }
  }
  return { win: win as never, added, kids }
}

describe('raiseViews', () => {
  test('a view on top already is left where it is (no surface rebuilt)', () => {
    const w = windowOf('page', 'menu')
    raiseViews(w.win, 'menu' as never)
    expect(w.added).toEqual([])
  })

  test('one under a page, or not in the window yet, goes on top', () => {
    const w = windowOf('menu', 'page')
    raiseViews(w.win, 'menu' as never)
    raiseViews(w.win, 'popover' as never)
    expect(w.kids).toEqual(['page', 'menu', 'popover'])
  })

  test('several keep their order, and are left alone when already so', () => {
    const w = windowOf('dock', 'fan', 'page')
    raiseViews(w.win, 'dock' as never, 'fan' as never)
    expect(w.kids).toEqual(['page', 'dock', 'fan'])
    w.added.length = 0
    raiseViews(w.win, 'dock' as never, 'fan' as never)
    expect(w.added).toEqual([])
  })

  test('in the wrong order on top: put right', () => {
    const w = windowOf('page', 'fan', 'dock')
    raiseViews(w.win, 'dock' as never, 'fan' as never)
    expect(w.kids).toEqual(['page', 'dock', 'fan'])
  })
})

describe('paintView', () => {
  const page = (): { wc: never; ran: string[]; navigate: () => void } => {
    const ran: string[] = []
    const on = new Map<string, () => void>()
    const wc = {
      isDestroyed: () => false,
      isLoading: () => false,
      on: (ev: string, f: () => void) => void on.set(ev, f),
      executeJavaScript: (s: string) => (ran.push(s), Promise.resolve())
    }
    return { wc: wc as never, ran, navigate: () => on.get('did-navigate')?.() }
  }
  let accent = '#123456'
  setChromeThemeSource(() => ({ scheme: 'dark', vars: { '--accent': accent } }))

  test('painted once for the same colours, again when they change', () => {
    const p = page()
    paintView(p.wc)
    paintView(p.wc)
    expect(p.ran.length).toBe(1)
    accent = '#654321'
    paintView(p.wc)
    expect(p.ran.length).toBe(2)
    expect(p.ran[1]).toContain('#654321')
  })

  test('a page loaded anew is painted again', () => {
    const p = page()
    paintView(p.wc)
    p.navigate()
    paintView(p.wc)
    expect(p.ran.length).toBe(2)
  })
})
