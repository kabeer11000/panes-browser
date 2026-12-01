import { describe, expect, test } from 'bun:test'
import {
  checkRequest,
  formatAnswer,
  helperArgs,
  parseAnswer,
  requestArg,
  requestFromArgv,
  SOURCES_FLAG,
  SOURCES_MARK,
  sourceKind,
  toScreenSource,
  windowHandle,
  withOwnIds,
  type RawSource,
  type SourceRequest
} from './sourceHelper'
import type { ScreenSource } from './types'

const names: SourceRequest = { types: ['screen', 'window'], thumb: { width: 0, height: 0 } }
const screens: SourceRequest = { types: ['screen'], thumb: { width: 320, height: 180 } }

const src = (id: string, name = id, thumb = ''): ScreenSource => ({
  id,
  name,
  kind: sourceKind(id),
  thumb,
  icon: ''
})

describe('checkRequest', () => {
  test('takes both passes the picker makes', () => {
    expect(checkRequest(names)).toEqual(names)
    expect(checkRequest(screens)).toEqual(screens)
  })

  test('keeps kinds once, in a fixed order', () => {
    expect(
      checkRequest({ types: ['window', 'screen', 'window'], thumb: { width: 0, height: 0 } })
    ).toEqual(names)
  })

  test('refuses unknown kinds, no kinds and bad sizes', () => {
    const thumb = { width: 0, height: 0 }
    expect(checkRequest({ types: ['tab'], thumb })).toBeNull()
    expect(checkRequest({ types: ['screen', 'tab'], thumb })).toBeNull()
    expect(checkRequest({ types: [], thumb })).toBeNull()
    expect(checkRequest({ types: ['screen'], thumb: { width: -1, height: 0 } })).toBeNull()
    expect(checkRequest({ types: ['screen'], thumb: { width: 1.5, height: 0 } })).toBeNull()
    expect(checkRequest({ types: ['screen'], thumb: { width: 99999, height: 10 } })).toBeNull()
    expect(checkRequest({ types: ['screen'], thumb: { width: '320', height: 180 } })).toBeNull()
    expect(checkRequest({ types: ['screen'] })).toBeNull()
    expect(checkRequest({ types: 'screen', thumb })).toBeNull()
    expect(checkRequest(null)).toBeNull()
    expect(checkRequest([names])).toBeNull()
  })
})

describe('requestFromArgv', () => {
  test('a normal start has no request', () => {
    expect(requestFromArgv(['Panes.exe'])).toBeUndefined()
    expect(requestFromArgv(['electron.exe', 'C:/app', '--inspect=9229'])).toBeUndefined()
  })

  test('reads back what requestArg wrote', () => {
    expect(requestFromArgv(['Panes.exe', requestArg(names)])).toEqual(names)
    expect(requestFromArgv(['electron.exe', 'C:/app', requestArg(screens)])).toEqual(screens)
  })

  test('a damaged request is still a helper start, so it never goes on to start Panes', () => {
    expect(requestFromArgv(['Panes.exe', `${SOURCES_FLAG}=not json`])).toBeNull()
    expect(requestFromArgv(['Panes.exe', `${SOURCES_FLAG}=`])).toBeNull()
    expect(requestFromArgv(['Panes.exe', SOURCES_FLAG])).toBeNull()
    const bad = Buffer.from(JSON.stringify({ types: ['tab'], thumb: {} })).toString('base64url')
    expect(requestFromArgv(['Panes.exe', `${SOURCES_FLAG}=${bad}`])).toBeNull()
  })

  test('only switches count: not a link or file handed over after --', () => {
    expect(requestFromArgv(['Panes.exe', '--', requestArg(names)])).toBeUndefined()
  })

  test('a switch that only starts the same is not it', () => {
    expect(requestFromArgv(['Panes.exe', `${SOURCES_FLAG}-other=1`])).toBeUndefined()
  })
})

describe('helperArgs', () => {
  test('a packaged Panes is given the request alone', () => {
    expect(helperArgs(names, true, 'C:/Panes/resources/app.asar')).toEqual([requestArg(names)])
  })

  test('a development Electron is given the app folder first', () => {
    expect(helperArgs(names, false, 'C:/src/panes')).toEqual(['C:/src/panes', requestArg(names)])
  })
})

describe('toScreenSource', () => {
  const raw = (id: string, empty: boolean): RawSource => ({
    id,
    name: 'Name',
    thumbnail: { isEmpty: () => empty, toJPEG: () => new Uint8Array([1, 2, 3]) }
  })

  test('a JPEG data URL when pictures were asked for', () => {
    expect(toScreenSource(raw('screen:0:0', false), true)).toEqual({
      id: 'screen:0:0',
      name: 'Name',
      kind: 'screen',
      thumb: 'data:image/jpeg;base64,AQID',
      icon: ''
    })
  })

  test('no picture for names only, or an empty one', () => {
    expect(toScreenSource(raw('window:5:0', false), false).thumb).toBe('')
    expect(toScreenSource(raw('window:5:0', true), true).thumb).toBe('')
    expect(toScreenSource(raw('window:5:0', true), true).kind).toBe('window')
  })
})

describe('parseAnswer', () => {
  const list = [src('screen:0:0', 'Entire screen'), src('window:66378:0', 'Notepad')]

  test('reads back what formatAnswer wrote', () => {
    expect(parseAnswer(formatAnswer(list))).toEqual(list)
  })

  test('finds the answer among other lines Chromium printed, CRLF too', () => {
    const out = `[1234:ERROR:foo.cc(1)] noise\r\n${formatAnswer(list).replace('\n', '\r\n')}more\r\n`
    expect(parseAnswer(out)).toEqual(list)
  })

  test('an empty listing is an answer', () => {
    expect(parseAnswer(formatAnswer([]))).toEqual([])
  })

  test('no answer line, a cut-off one or a non-list is no answer', () => {
    expect(parseAnswer('')).toBeNull()
    expect(parseAnswer('something else\n')).toBeNull()
    expect(parseAnswer(formatAnswer(list).slice(0, 30))).toBeNull()
    expect(parseAnswer(`${SOURCES_MARK}{"id":"screen:0:0"}\n`)).toBeNull()
  })

  test('drops sources that do not read right, keeps the rest', () => {
    const out = `${SOURCES_MARK}${JSON.stringify([
      list[0],
      { id: 'tab:1', name: 'x', thumb: '' },
      { id: 'window:1:0', name: 5, thumb: '' },
      { id: 'window:2:0', name: 'x', thumb: 'javascript:alert(1)' },
      { id: 'window:3:0', name: 'x' },
      null,
      list[1]
    ])}\n`
    expect(parseAnswer(out)).toEqual(list)
  })

  test('the kind comes from the id, not from what the line says', () => {
    const out = `${SOURCES_MARK}${JSON.stringify([{ ...list[1], kind: 'screen' }])}\n`
    expect(parseAnswer(out)?.[0].kind).toBe('window')
  })

  test('keeps a JPEG picture', () => {
    const pic = src('screen:1:0', 'Screen 2', 'data:image/jpeg;base64,AQID')
    expect(parseAnswer(formatAnswer([pic]))).toEqual([pic])
  })
})

describe('windowHandle', () => {
  test('the handle of a window id', () => {
    expect(windowHandle('window:3081404:0')).toBe('3081404')
    expect(windowHandle('window:3081404:1')).toBe('3081404')
  })

  test('nothing for screens or other ids', () => {
    expect(windowHandle('screen:0:0')).toBeNull()
    expect(windowHandle('window:abc:0')).toBeNull()
    expect(windowHandle('web-contents-media-stream://1:2')).toBeNull()
  })
})

describe('withOwnIds', () => {
  const listed = [
    src('screen:0:0', 'Entire screen'),
    src('window:3081404:0', 'Panes'),
    src('window:6161890:0', 'gifts.txt - Notepad'),
    src('window:395042:0', 'Panes')
  ]

  test("Panes' own windows take the id Panes captures them by", () => {
    const out = withOwnIds(listed, ['window:3081404:1', 'window:395042:3'])
    expect(out.map((s) => s.id)).toEqual([
      'screen:0:0',
      'window:3081404:1',
      'window:6161890:0',
      'window:395042:3'
    ])
    expect(out[1]).toEqual({ ...listed[1], id: 'window:3081404:1' })
  })

  test('other windows, screens and order stay as listed', () => {
    expect(withOwnIds(listed, [])).toEqual(listed)
    expect(withOwnIds(listed, ['window:999:1'])).toEqual(listed)
  })

  test('a screen is never taken for a window with the same number', () => {
    expect(withOwnIds([src('screen:0:0')], ['window:0:1'])).toEqual([src('screen:0:0')])
  })

  test('ids that are not window ids are ignored', () => {
    expect(withOwnIds(listed, ['', 'screen:0:0', 'garbage'])).toEqual(listed)
  })
})
