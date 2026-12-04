import { describe, expect, test } from 'bun:test'
import { closePage, pageStays } from './closingPage'

/** A page's debugger as Electron has it: its methods on the object itself, not on the prototype. */
class FakeDebugger {
  sent: string[] = []
  attached = false
  attach = (): void => {
    this.attached = true
  }
  sendCommand = (method: string): Promise<unknown> => {
    this.sent.push(method)
    return Promise.resolve({})
  }
}
const page = (): {
  debugger: FakeDebugger
  closed: unknown[]
  close: (opts?: unknown) => void
} => {
  const p = {
    debugger: new FakeDebugger(),
    closed: [] as unknown[],
    close: (opts?: unknown) => void p.closed.push(opts ?? null)
  }
  return p
}

describe('closePage', () => {
  test('closes the page, passing the options on', () => {
    const p = page()
    closePage(p as never, { waitForBeforeUnload: true })
    expect(p.closed).toEqual([{ waitForBeforeUnload: true }])
  })

  test('commands sent afterwards are refused, not sent', async () => {
    const p = page()
    closePage(p as never)
    await expect(p.debugger.sendCommand('Page.enable')).rejects.toThrow('closing')
    expect(() => p.debugger.attach()).toThrow('closing')
    expect(p.debugger.sent).toEqual([])
    expect(p.debugger.attached).toBe(false)
  })

  test('a page that stays takes commands again', async () => {
    const p = page()
    closePage(p as never, { waitForBeforeUnload: true })
    pageStays(p as never)
    await p.debugger.sendCommand('Page.enable')
    p.debugger.attach()
    expect(p.debugger.sent).toEqual(['Page.enable'])
    expect(p.debugger.attached).toBe(true)
  })

  test('pageStays leaves a page never closed alone', async () => {
    const p = page()
    pageStays(p as never)
    await p.debugger.sendCommand('Runtime.evaluate')
    expect(p.debugger.sent).toEqual(['Runtime.evaluate'])
  })
})
