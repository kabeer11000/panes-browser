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
const n = Number(process.argv[2])
const d = Number(process.argv[3] ?? -100)
for (let i = 0; i < n; i++) {
  await send('Input.dispatchMouseEvent', {
    type: 'mouseWheel',
    x: 700,
    y: 400,
    deltaX: 0,
    deltaY: d,
    modifiers: 2
  })
  await new Promise((r) => setTimeout(r, 120))
}
await new Promise((r) => setTimeout(r, 1500))
process.exit(0)
