const port = 9471
const list = (await (await fetch(`http://127.0.0.1:${port}/json`)).json()) as any[]
const t = list.find((t) => t.type === 'page' && /^http:\/\/localhost:\d+\/$/.test(t.url))
const ws = new WebSocket(t.webSocketDebuggerUrl)
await new Promise((r) => (ws.onopen = r))
let seq = 0
const wait = new Map<number, any>()
ws.onmessage = (e) => {
  const m = JSON.parse(String(e.data))
  if (m.id) wait.get(m.id)?.(m.result)
}
const send = (method: string, params: any = {}) =>
  new Promise<any>((r) => {
    const id = ++seq
    wait.set(id, r)
    ws.send(JSON.stringify({ id, method, params }))
  })
const ev = async (e: string) =>
  (await send('Runtime.evaluate', { expression: e, returnByValue: true, awaitPromise: true }))
    .result?.value
await send('Performance.enable')
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms))
const m = async () =>
  Object.fromEntries(
    (await send('Performance.getMetrics')).metrics.map((x: any) => [x.name, x.value])
  )
const zoom = () =>
  ev(
    `+((document.querySelector('.cv-board')?.style.transform ?? '').match(/scale\(([^)]+)/) ?? [0, 1])[1]`
  )
const dir = Number(process.argv[2] ?? 100)
for (let i = 0; i < 12; i++) {
  const a = await m()
  const k0 = await zoom()
  const cls0 = await ev(`document.querySelector('.cv')?.className`)
  await send('Input.dispatchMouseEvent', {
    type: 'mouseWheel',
    x: 700,
    y: 400,
    deltaX: 0,
    deltaY: dir,
    modifiers: 2
  })
  await sleep(700)
  const b = await m()
  const k1 = await zoom()
  const cls1 = await ev(`document.querySelector('.cv')?.className`)
  console.log(
    `${(k0 * 100).toFixed(1)}% -> ${(k1 * 100).toFixed(1)}%  style ${((b.RecalcStyleDuration - a.RecalcStyleDuration) * 1000).toFixed(0)}ms layout ${((b.LayoutDuration - a.LayoutDuration) * 1000).toFixed(0)}ms js ${((b.ScriptDuration - a.ScriptDuration) * 1000).toFixed(0)}ms nodes ${b.Nodes} ${cls0 !== cls1 ? `class: ${cls0} => ${cls1}` : ''}`
  )
}
process.exit(0)
