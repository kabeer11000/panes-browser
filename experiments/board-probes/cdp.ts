// usage: bun cdp.ts <expr>   (evaluates in the Panes interface page on 9471)
const port = Number(process.env.PORT ?? 9471)
const list = (await (await fetch(`http://127.0.0.1:${port}/json`)).json()) as any[]
const ui = list.find(
  (t) =>
    t.type === 'page' && (/^http:\/\/localhost:\d+\/$/.test(t.url) || /\/index\.html$/.test(t.url))
)
if (!ui) {
  console.log(list.map((t) => t.type + ' ' + t.url).join('\n'))
  process.exit(1)
}
const ws = new WebSocket(ui.webSocketDebuggerUrl)
await new Promise((r) => (ws.onopen = r))
ws.onmessage = (e) => {
  const m = JSON.parse(String(e.data))
  console.log(JSON.stringify(m.result?.result?.value ?? m, null, 1))
  process.exit(0)
}
ws.send(
  JSON.stringify({
    id: 1,
    method: 'Runtime.evaluate',
    params: { expression: process.argv[2], awaitPromise: true, returnByValue: true }
  })
)
