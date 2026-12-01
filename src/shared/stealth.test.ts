import { afterEach, beforeEach, describe, expect, test } from 'bun:test'
import { readFileSync } from 'fs'
import { join } from 'path'
import { stealthKit, type StealthKit } from './stealth'
import { SURROGATES, substitute, surrogateFor, surrogateUrls } from './surrogates'
import { YOUTUBE_OFF, youtubeScript, type YouTubeConfig } from './youtube'

/**
 * The kit patches the test process's own built-ins, as it would a page's: everything it touches is put back after
 * each test. Bun runs JavaScriptCore, whose native functions print differently from Chromium's V8, so every check
 * compares against what this engine prints for the real thing rather than a fixed string.
 */
const nativeToString = Function.prototype.toString
const realParse = JSON.parse
const realJson = Response.prototype.json
const print = (fn: unknown): string => nativeToString.call(fn)

afterEach(() => {
  Function.prototype.toString = nativeToString
  JSON.parse = realParse
  Response.prototype.json = realJson
})

describe('stealthKit', () => {
  let kit: StealthKit
  beforeEach(() => {
    kit = stealthKit()
  })

  test('a stand-in prints as the native it replaces, by every route', () => {
    const parse = kit.wrap(realParse, (t, self, args) => kit.apply(t, self, args))
    expect(Function.prototype.toString.call(parse)).toBe(print(realParse))
    expect(String(parse)).toBe(print(realParse))
    expect(`${parse}`).toBe(print(realParse))
    expect(parse.name).toBe('parse')
    expect(parse.length).toBe(realParse.length)
  })

  test('toString itself still prints as native', () => {
    const ts = Function.prototype.toString
    expect(ts).not.toBe(nativeToString)
    expect(ts.call(ts)).toBe(print(nativeToString))
    expect(ts.toString()).toBe(print(nativeToString))
    expect(ts.name).toBe('toString')
  })

  test('functions it did not replace print as before', () => {
    function own(a: number): number {
      return a + 1
    }
    expect(String(own)).toBe(print(own))
    expect(String(Math.max)).toBe(print(Math.max))
  })

  test('toString on something that is not a function still throws a TypeError', () => {
    expect(() => Function.prototype.toString.call({})).toThrow(TypeError)
  })

  test('a stand-in behaves as its original', () => {
    const parse = kit.wrap(realParse, (t, self, args) => kit.apply(t, self, args))
    expect(parse('{"a":1}')).toEqual({ a: 1 })
    expect(() => parse('{')).toThrow(SyntaxError)
  })

  test('two kits chain: each prints what the other replaced', () => {
    const parse = kit.wrap(realParse, (t, self, args) => kit.apply(t, self, args))
    const second = stealthKit()
    const json = second.wrap(realJson, (t, self, args) => second.apply(t, self, args))
    expect(String(parse)).toBe(print(realParse))
    expect(String(json)).toBe(print(realJson))
    expect(Function.prototype.toString.call(Function.prototype.toString)).toBe(
      print(nativeToString)
    )
  })

  test('a trap defined on Object.prototype is never consulted', () => {
    const parse = kit.wrap(realParse, (t, self, args) => kit.apply(t, self, args))
    const seen: string[] = []
    const proto = Object.prototype as Record<string, unknown>
    for (const trap of ['get', 'has', 'ownKeys', 'getOwnPropertyDescriptor', 'apply']) {
      proto[trap] = () => seen.push(trap)
    }
    try {
      void parse.name
      void ('x' in parse)
      Object.getOwnPropertyNames(parse)
      parse('1')
      String(parse)
    } finally {
      for (const trap of ['get', 'has', 'ownKeys', 'getOwnPropertyDescriptor', 'apply']) {
        delete proto[trap]
      }
    }
    expect(seen).toEqual([])
  })

  test('helpers the page replaces later are never called by a stand-in', () => {
    const parse = kit.wrap(realParse, (t, self, args) => kit.apply(t, self, args))
    const realApply = Reflect.apply
    const realGet = WeakMap.prototype.get
    let seen = 0
    Reflect.apply = ((...a: Parameters<typeof Reflect.apply>) => {
      seen++
      return realApply(...a)
    }) as typeof Reflect.apply
    WeakMap.prototype.get = function (this: WeakMap<object, unknown>, k: object) {
      seen++
      return realApply(realGet, this, [k])
    }
    try {
      parse('1')
      String(parse)
    } finally {
      Reflect.apply = realApply
      WeakMap.prototype.get = realGet
    }
    expect(seen).toBe(0)
  })

  test('scrub takes the frames of injected code out of a stack, and nothing else', () => {
    const err = new Error('x')
    err.stack = [
      "SyntaxError: Expected property name or '}' in JSON at position 1",
      '    at JSON.parse (<anonymous>)',
      '    at Object.apply (<anonymous>:4:60)',
      '    at <anonymous>:12:3',
      '    at page (https://example.com/app.js:5:30)',
      '    at eval (eval at run (https://example.com/app.js:1:1), <anonymous>:6:2)'
    ].join('\n')
    expect(kit.scrub(err)).toBe(err)
    expect(err.stack).toBe(
      [
        "SyntaxError: Expected property name or '}' in JSON at position 1",
        '    at JSON.parse (<anonymous>)',
        '    at page (https://example.com/app.js:5:30)',
        '    at eval (eval at run (https://example.com/app.js:1:1), <anonymous>:6:2)'
      ].join('\n')
    )
  })

  test('scrub leaves alone what it should not touch', () => {
    expect(kit.scrub('text')).toBe('text')
    expect(kit.scrub(null)).toBeNull()
    let read = false
    const tricky = {
      get stack(): string {
        read = true
        return '    at <anonymous>:1:1'
      }
    }
    kit.scrub(tricky)
    expect(read).toBe(false) // a getter of the page's is never run
    const frozen = Object.freeze({ stack: 'x\n    at <anonymous>:1:1' })
    expect(() => kit.scrub(frozen)).not.toThrow()
  })

  test('an error thrown through a stand-in comes out scrubbed', () => {
    const boom = kit.wrap((() => undefined) as () => void, () => {
      const e = new Error('boom')
      e.stack =
        'Error: boom\n    at Object.apply (<anonymous>:1:2)\n    at page (https://a/b.js:1:1)'
      throw e
    })
    try {
      boom()
      throw new Error('did not throw')
    } catch (e) {
      expect((e as Error).stack).toBe('Error: boom\n    at page (https://a/b.js:1:1)')
    }
  })
})

describe('the YouTube page script', () => {
  const cfg: YouTubeConfig = { ...YOUTUBE_OFF, ads: true, cosmetic: true }
  const run = (window: Record<string, unknown>): void => {
    const globals = {
      document: { addEventListener: () => undefined, cookie: '' },
      window,
      location: { hostname: 'www.youtube.com' },
      navigator: {},
      HTMLMediaElement: class {},
      HTMLVideoElement: class {},
      MutationObserver: class {}
    }
    new Function(...Object.keys(globals), youtubeScript(cfg, 'chan'))(...Object.values(globals))
  }

  test('its JSON.parse and Response.json print as the natives', () => {
    run({ setTimeout })
    expect(JSON.parse).not.toBe(realParse)
    expect(String(JSON.parse)).toBe(print(realParse))
    expect(Function.prototype.toString.call(Response.prototype.json)).toBe(print(realJson))
    expect(JSON.parse('{"adSlots":[],"a":1}')).toEqual({ a: 1 })
  })

  test('Response.json still prunes, and still rejects as the native does', async () => {
    run({ setTimeout })
    expect(await new Response('{"playerAds":[],"a":1}').json()).toEqual({ a: 1 })
    await expect(new Response('{').json()).rejects.toThrow()
  })

  test('the first video is cleaned, then left as the plain property a `var` makes', () => {
    const window: Record<string, unknown> = { setTimeout }
    run(window)
    window.ytInitialPlayerResponse = { adPlacements: [], videoDetails: {} }
    expect(window.ytInitialPlayerResponse).toEqual({ videoDetails: {} })
    const d = Object.getOwnPropertyDescriptor(window, 'ytInitialPlayerResponse')
    expect(d?.get).toBeUndefined()
    expect(d?.writable).toBe(true)
    expect(d?.enumerable).toBe(true)
  })
})

describe('surrogates', () => {
  test('the well-known ad scripts each have a stand-in', () => {
    const cases: Array<[string, string]> = [
      [
        'https://pagead2.googlesyndication.com/pagead/js/adsbygoogle.js?client=ca-pub-123',
        'googlesyndication_adsbygoogle.js'
      ],
      ['https://securepubads.g.doubleclick.net/tag/js/gpt.js', 'googletagservices_gpt.js'],
      ['https://www.googletagservices.com/tag/js/gpt.js', 'googletagservices_gpt.js'],
      ['https://imasdk.googleapis.com/js/sdkloader/ima3.js', 'google-ima.js'],
      ['https://static.doubleclick.net/instream/ad_status.js', 'doubleclick_instream_ad_status.js'],
      ['https://www.googletagmanager.com/gtm.js?id=GTM-X', 'googletagmanager_gtm.js'],
      ['https://www.googletagmanager.com/gtag/js?id=G-X', 'googletagmanager_gtm.js'],
      ['https://www.google-analytics.com/analytics.js', 'google-analytics_analytics.js'],
      ['https://ssl.google-analytics.com/ga.js', 'google-analytics_ga.js'],
      ['https://c.amazon-adsystem.com/aax2/apstag.js', 'amazon_apstag.js'],
      ['https://sb.scorecardresearch.com/beacon.js', 'scorecardresearch_beacon.js'],
      ['https://widgets.outbrain.com/outbrain.js', 'outbrain-widget.js']
    ]
    for (const [url, resource] of cases) expect(surrogateFor(url)).toBe(resource)
  })

  test('look-alikes and other files get none', () => {
    for (const url of [
      'https://googlesyndication.com.evil.net/pagead/js/adsbygoogle.js',
      'https://evil.net/pagead2.googlesyndication.com/pagead/js/adsbygoogle.js',
      'https://pagead2.googlesyndication.com/pagead/js/adsbygoogle.jsx',
      'https://pagead2.googlesyndication.com/pagead/show_ads_impl.js',
      'https://www.youtube.com/',
      'not a url'
    ]) {
      expect(surrogateFor(url)).toBeNull()
    }
  })

  test('a script gets its stand-in; a probe of it as data goes through; anything else stays blocked', () => {
    const url = 'https://pagead2.googlesyndication.com/pagead/js/adsbygoogle.js'
    expect(substitute(url, 'script', 'GET')).toEqual({
      resource: 'googlesyndication_adsbygoogle.js'
    })
    expect(substitute(url, 'xmlhttprequest', 'HEAD')).toBe('allow')
    expect(substitute(url, 'xmlhttprequest', 'get')).toBe('allow')
    expect(substitute(url, 'xmlhttprequest', 'POST')).toBeNull()
    expect(substitute(url, 'image', 'GET')).toBeNull()
    expect(substitute('https://ads.example.com/x.js', 'script', 'GET')).toBeNull()
  })

  test('every stand-in is in the bundled resources, as a data: URL of its own type', () => {
    const file = join(import.meta.dir, '../../resources/adblock-resources.json')
    const urls = surrogateUrls(JSON.parse(readFileSync(file, 'utf8')))
    for (const { resource } of SURROGATES) {
      expect(urls.get(resource)).toMatch(/^data:application\/javascript;base64,[A-Za-z0-9+/=]+$/)
    }
    const status = urls.get('doubleclick_instream_ad_status.js')!.split(',')[1]
    expect(Buffer.from(status, 'base64').toString()).toContain('google_ad_status')
  })

  test('resources it cannot read are skipped, not fatal', () => {
    expect(surrogateUrls(null).size).toBe(0)
    expect(surrogateUrls([null, 1, { name: 'noop.js' }]).size).toBe(0)
    const url = surrogateUrls([
      {
        name: 'x.js',
        aliases: ['googletagmanager_gtm.js'],
        kind: { mime: 'text/javascript' },
        content: 'AA=='
      },
      { name: 'google-ima.js', kind: 'template', content: 'AA==' }
    ])
    expect(url.get('googletagmanager_gtm.js')).toBe('data:text/javascript;base64,AA==')
    expect(url.has('google-ima.js')).toBe(false)
  })
})
