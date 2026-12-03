const list = (await (await fetch(`http://127.0.0.1:9471/json`)).json()) as any[]
const t = list.find((t) => t.type === 'page' && /^http:\/\/localhost:\d+\/$/.test(t.url))
const ws = new WebSocket(t.webSocketDebuggerUrl)
await new Promise((r) => (ws.onopen = r))
let id = 0
for (const type of ['keyDown', 'keyUp'])
  ws.send(
    JSON.stringify({
      id: ++id,
      method: 'Input.dispatchKeyEvent',
      params: { type, key: 'Escape', code: 'Escape', windowsVirtualKeyCode: 27 }
    })
  )
await new Promise((r) => setTimeout(r, 1000))
process.exit(0)
