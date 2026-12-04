/**
 * A link opened in the background from the board's preview: its tab is announced in the preview's recent row (the
 * `arrived` pop and ping, Expanded.tsx) and the announcement goes again after a moment. Middle-clicks a link over CDP.
 *
 *   PANES_OFFSCREEN=pages PANES_USERDATA=<scratch> REMOTE_DEBUGGING_PORT=9471 bun run dev
 *   bun experiments/preview-switch/arrive.ts [--port 9471]
 */
const args = process.argv.slice(2)
const port = Number(args[args.indexOf('--port') + 1]) || 9471
const sleep = (ms: number): Promise<void> => new Promise((r) => setTimeout(r, ms))
type Target = { type: string; url: string; webSocketDebuggerUrl: string }
const list = async (): Promise<Target[]> =>
  (await (await fetch(`http://127.0.0.1:${port}/json`)).json()) as Target[]
async function connect(url: string) {
  const ws = new WebSocket(url)
  await new Promise((r) => (ws.onopen = r))
  let seq = 0
  const wait = new Map<number, (v: any) => void>()
  ws.onmessage = (e) => {
    const m = JSON.parse(String(e.data))
    if (m.id) wait.get(m.id)?.(m.result)
  }
  const send = (method: string, params: object = {}): Promise<any> =>
    new Promise((r) => {
      const id = ++seq
      wait.set(id, r)
      ws.send(JSON.stringify({ id, method, params }))
    })
  const ev = async (expression: string): Promise<any> =>
    (await send('Runtime.evaluate', { expression, returnByValue: true, awaitPromise: true })).result
      ?.value
  return { send, ev }
}
const srv = Bun.serve({
  port: 0,
  fetch: (req) =>
    new Response(
      new URL(req.url).pathname === '/'
        ? '<!doctype html><title>Links</title><body style="margin:0"><a href="/next" style="display:block;font:30px system-ui;padding:40px">a link</a>'
        : '<!doctype html><title>Next</title>next',
      { headers: { 'content-type': 'text/html' } }
    )
})
const ui = await connect(
  (await list()).find((t) => t.type === 'page' && /^http:\/\/localhost:\d+\/$/.test(t.url))!.webSocketDebuggerUrl
)
await ui.ev(`window.api.createTab('http://127.0.0.1:${srv.port}/')`)
await sleep(2500)
const pageT = (await list()).find((t) => t.url === `http://127.0.0.1:${srv.port}/`)!
const pg = await connect(pageT.webSocketDebuggerUrl)
// the board (Ctrl+Shift+K), and the page in its preview
if (!(await ui.ev(`!!document.querySelector('.cv')`))) {
  for (const type of ['rawKeyDown', 'keyUp'])
    await pg.send('Input.dispatchKeyEvent', { type, key: 'K', code: 'KeyK', windowsVirtualKeyCode: 75, modifiers: 2 | 8 })
  await sleep(2000)
}
const id = await ui.ev(`(() => { const b = [...document.querySelectorAll('.cv-recent [data-rid]')].find((e) => (e.getAttribute('aria-label') || '').startsWith('Links - 127.0.0.1:${srv.port}')); if (!b) return null; b.click(); return +b.dataset.rid })()`)
await sleep(1500)
console.log('preview open on', id, await ui.ev(`!!document.querySelector('.cv-expand')`))
for (const type of ['mousePressed', 'mouseReleased'])
  await pg.send('Input.dispatchMouseEvent', { type, x: 80, y: 60, button: 'middle', buttons: type === 'mousePressed' ? 4 : 0, clickCount: 1 })
const seen: string[] = []
for (let t = 0; t < 2800; t += 200) {
  await sleep(200)
  seen.push(`${t + 200}ms:${await ui.ev(`[...document.querySelectorAll('.cv-expand .cv-recent button.arrived')].map((b) => b.dataset.rid).join(',') || '-'`)}`)
}
console.log(seen.join(' '))
const announced = seen.some((s) => !s.endsWith('-'))
const cleared = seen[seen.length - 1].endsWith('-')
console.log(announced && cleared ? 'PASS' : 'FAIL')
srv.stop(true)
process.exit(announced && cleared ? 0 : 1)
