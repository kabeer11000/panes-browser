import type { WebContents } from 'electron'

/** Asked of the page's own heap: is any of these connections open (WebSocket and EventSource: readyState 1)? */
const PROTOS = ['WebSocket', 'EventSource']

/**
 * Whether a page holds a live connection to its server: an open WebSocket or EventSource in its main frame, found
 * through DevTools (Runtime.queryObjects lists every live object with a given prototype). False when the debugger is
 * not attached or the page cannot be asked. Run in the page's own process; once per freeze candidate per sweep.
 */
export async function hasOpenConnection(wc: WebContents): Promise<boolean> {
  if (wc.isDestroyed() || !wc.debugger.isAttached()) return false
  const send = <T>(method: string, params: object): Promise<T> =>
    wc.debugger.sendCommand(method, params) as Promise<T>
  const group = 'panes-open-connections'
  try {
    for (const name of PROTOS) {
      const proto = await send<{ result: { objectId?: string } }>('Runtime.evaluate', {
        expression: `typeof ${name} === 'function' ? ${name}.prototype : undefined`,
        objectGroup: group,
        silent: true
      })
      const protoId = proto.result.objectId
      if (!protoId) continue
      const all = await send<{ objects: { objectId?: string } }>('Runtime.queryObjects', {
        prototypeObjectId: protoId,
        objectGroup: group
      })
      if (!all.objects.objectId) continue
      const open = await send<{ result: { value?: unknown } }>('Runtime.callFunctionOn', {
        objectId: all.objects.objectId,
        functionDeclaration: 'function () { return this.some((s) => s.readyState === 1) }',
        returnByValue: true,
        silent: true
      })
      if (open.result.value === true) return true
    }
    return false
  } catch {
    return false
  } finally {
    void wc.debugger
      .sendCommand('Runtime.releaseObjectGroup', { objectGroup: group })
      .catch(() => undefined)
  }
}
