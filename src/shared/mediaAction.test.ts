import { afterEach, describe, expect, test } from 'bun:test'
import { mediaActionScript, pageMediaAction } from './mediaAction'

/** Just enough of an element for the menu's media actions. */
class FakeMedia {
  attrs = new Map<string, string>()
  sets: string[] = []
  loop = false
  controls = false
  loads = 0
  constructor(
    public tagName: string,
    public currentSrc: string
  ) {
    this.attrs.set('src', currentSrc)
  }
  get src(): string {
    return this.attrs.get('src') ?? ''
  }
  getAttribute(a: string): string | null {
    return this.attrs.get(a) ?? null
  }
  setAttribute(a: string, v: string): void {
    this.attrs.set(a, v)
    this.sets.push(`${a}=${v}`)
  }
}
class FakeVideo extends FakeMedia {
  load(): void {
    this.loads++
  }
}

const g = globalThis as { document?: unknown }
function page(at: FakeMedia | null, all: FakeMedia[]): void {
  g.document = { elementFromPoint: () => at, querySelectorAll: () => all }
}
afterEach(() => delete g.document)

describe('pageMediaAction', () => {
  test('a broken image is asked for again: its address set anew', () => {
    const img = new FakeMedia('IMG', 'https://x/a.png')
    page(img, [img])
    expect(pageMediaAction('load-image', 'https://x/a.png', 1, 1)).toBe(true)
    expect(img.sets).toEqual(['src=', 'src=https://x/a.png'])
  })

  test('its srcset too, so a responsive picture is fetched again', () => {
    const img = new FakeMedia('IMG', 'https://x/a.png')
    img.attrs.set('srcset', 'a.png 1x, b.png 2x')
    page(img, [img])
    pageMediaAction('load-image', 'https://x/a.png', 1, 1)
    expect(img.sets).toEqual([
      'srcset=',
      'srcset=a.png 1x, b.png 2x',
      'src=',
      'src=https://x/a.png'
    ])
  })

  test('loop and controls toggle, reload loads again', () => {
    const v = new FakeVideo('VIDEO', 'https://x/v.mp4')
    page(v, [v])
    pageMediaAction('loop', 'https://x/v.mp4', 1, 1)
    pageMediaAction('controls', 'https://x/v.mp4', 1, 1)
    pageMediaAction('reload', 'https://x/v.mp4', 1, 1)
    expect([v.loop, v.controls, v.loads]).toEqual([true, true, 1])
    pageMediaAction('loop', 'https://x/v.mp4', 1, 1)
    expect(v.loop).toBe(false)
  })

  test('not under the point (in a frame inside the page): found by its address', () => {
    const other = new FakeVideo('VIDEO', 'https://x/other.mp4')
    const v = new FakeVideo('VIDEO', 'https://x/v.mp4')
    page(null, [other, v])
    pageMediaAction('loop', 'https://x/v.mp4', 1, 1)
    expect([other.loop, v.loop]).toEqual([false, true])
  })

  test('a stream with no address: the one under the pointer', () => {
    const v = new FakeVideo('VIDEO', '')
    page(v, [v])
    expect(pageMediaAction('controls', '', 1, 1)).toBe(true)
    expect(v.controls).toBe(true)
  })

  test('nothing matching: nothing done', () => {
    const img = new FakeMedia('IMG', 'https://x/a.png')
    page(null, [img])
    expect(pageMediaAction('load-image', 'https://x/b.png', 1, 1)).toBe(false)
    expect(pageMediaAction('loop', '', 1, 1)).toBe(false)
    expect(img.sets).toEqual([])
  })

  test('an image cannot be looped', () => {
    const img = new FakeMedia('IMG', 'https://x/a.png')
    page(img, [img])
    expect(pageMediaAction('loop', 'https://x/a.png', 1, 1)).toBe(false)
  })

  test('the script runs on its own, with the address quoted safely', () => {
    const img = new FakeMedia('IMG', 'https://x/a".png')
    page(img, [img])
    expect(eval(mediaActionScript('load-image', 'https://x/a".png', 1, 1))).toBe(true)
  })
})
