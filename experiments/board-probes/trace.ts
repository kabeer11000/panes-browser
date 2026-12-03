// trace an open/close of a card on the board; prints the longest events on the interface's main thread
const port = 9471
const list = (await (await fetch(`http://127.0.0.1:${port}/json`)).json()) as any[]
const t = list.find((t) => t.type === 'page' && /^http:\/\/localhost:\d+\/$/.test(t.url))
const ver = (await (await fetch(`http://127.0.0.1:${port}/json/version`)).json()) as any
const mk = async (url: string) => {
  const ws = new WebSocket(url)
  await new Promise((r) => (ws.onopen = r))
  let seq = 0
  const wait = new Map<number, any>()
  const on: Record<string, (p: any) => void> = {}
  ws.onmessage = (e) => {
    const m = JSON.parse(String(e.data))
    if (m.id) wait.get(m.id)?.(m.result)
    else on[m.method]?.(m.params)
  }
  return {
    on,
    send: (method: string, params: any = {}) =>
      new Promise<any>((r) => {
        const id = ++seq
        wait.set(id, r)
        ws.send(JSON.stringify({ id, method, params }))
      })
  }
}
const ui = await mk(t.webSocketDebuggerUrl)
const br = await mk(ver.webSocketDebuggerUrl)
const ev = async (e: string) =>
  (await ui.send('Runtime.evaluate', { expression: e, returnByValue: true, awaitPromise: true }))
    .result?.value
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms))
const events: any[] = []
br.on['Tracing.dataCollected'] = (p) => events.push(...p.value)
const done = new Promise((r) => (br.on['Tracing.tracingComplete'] = r))
await br.send('Tracing.start', {
  traceConfig: {
    includedCategories: [
      'devtools.timeline',
      'toplevel',
      'disabled-by-default-devtools.timeline',
      'v8.execute',
      'blink',
      'ipc',
      'mojom',
      'gpu',
      'cc',
      'viz'
    ]
  },
  transferMode: 'ReportEvents'
})
let at: { x: number; y: number } | null = null
const skip = Number(process.env.CARD ?? 0)
let seen = 0
for (let y = 200; y < 650 && !at; y += 37)
  for (let x = 200; x < 1250 && !at; x += 41) {
    await ui.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x, y })
    await sleep(30)
    const hit = await ev(`!!document.elementFromPoint(${x}, ${y})?.closest('.cv-card.k-page')`)
    if (hit && seen++ >= skip) at = { x, y }
  }
console.log('card at', JSON.stringify(at))
if (!at) process.exit(1)
const click = async (n: number) => {
  for (const type of ['mousePressed', 'mouseReleased'])
    await ui.send('Input.dispatchMouseEvent', {
      type,
      x: at.x,
      y: at.y,
      button: 'left',
      clickCount: n
    })
}
await ui.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: at.x, y: at.y })
await sleep(100)
await click(1)
await sleep(60)
await click(2)
await sleep(process.argv[2] === 'close' ? 1500 : 1500)
if (process.argv[2] === 'close') {
  for (const type of ['keyDown', 'keyUp'])
    await ui.send('Input.dispatchKeyEvent', {
      type,
      key: 'Escape',
      code: 'Escape',
      windowsVirtualKeyCode: 27
    })
  await sleep(1500)
}
await br.send('Tracing.end')
await done
// renderer main thread of the UI: find pid via the process that has 'CrRendererMain' with the UI url frame
const names = new Map<string, string>()
for (const e of events)
  if (e.ph === 'M' && e.name === 'thread_name') names.set(`${e.pid}:${e.tid}`, e.args.name)
const pnames = new Map<number, string>()
for (const e of events)
  if (e.ph === 'M' && e.name === 'process_name') pnames.set(e.pid, e.args.name)
const long = events
  .filter((e) => e.ph === 'X' && e.dur > (process.env.MIN ? +process.env.MIN : 30000))
  .map((e) => ({
    thread: `${pnames.get(e.pid) ?? e.pid}/${names.get(`${e.pid}:${e.tid}`) ?? e.tid}`,
    name: e.name,
    ms: Math.round(e.dur / 1000),
    ts: e.ts,
    args: e.args?.data?.url
      ? `${e.args.data.url.replace(/^.*5173/, '')}:${e.args.data.lineNumber}:${e.args.data.columnNumber} ${e.args.data.functionName ?? ''}`
      : JSON.stringify(e.args).slice(0, 120)
  }))
long.sort((a, b) => a.ts - b.ts)
const t0 = long[0]?.ts ?? 0
for (const l of long)
  console.log(
    `${String(Math.round((l.ts - t0) / 1000)).padStart(6)}ms ${String(l.ms).padStart(5)}ms ${l.thread.padEnd(40)} ${l.name} ${l.args}`
  )
process.exit(0)
