/**
 * How the floating menu (main/menuFloat.ts) opens, first time against later times: right-clicks a page over CDP, and in
 * the menu's own view measures the time until the menu element exists and the frames while it grows.
 *
 *   PANES_OFFSCREEN=pages REMOTE_DEBUGGING_PORT=9471 bun run dev      (a scratch PANES_USERDATA)
 *   bun experiments/menu-probe/first-open.ts [--port 9471] [--opens 4] [--idle seconds]
 */
const args = process.argv.slice(2)
const flag = (name: string, def: number): number => {
  const i = args.indexOf(`--${name}`)
  return i >= 0 ? Number(args[i + 1]) || def : def
}
const port = flag('port', 9471)
const opens = flag('opens', 4)
/** Seconds between opens: a menu opened after the view sat hidden a while (as menus are used). */
const idle = flag('idle', 0.8)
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
const page = Bun.serve({
  port: 0,
  fetch: () =>
    new Response(
      '<!doctype html><title>Menu probe</title><body style="font:16px system-ui"><p>Right-click me</p>',
      {
        headers: { 'content-type': 'text/html' }
      }
    )
})
const ui = (await list()).find(
  (t) => t.type === 'page' && /^http:\/\/localhost:\d+\/$/.test(t.url)
)!
const uiC = await connect(ui.webSocketDebuggerUrl)
await uiC.ev(`window.api.createTab('http://127.0.0.1:${page.port}/')`)
let pageT: Target | undefined
for (let i = 0; i < 40 && !pageT; i++) {
  await sleep(250)
  pageT = (await list()).find((t) => t.url.startsWith(`http://127.0.0.1:${page.port}`))
}
if (!pageT) throw new Error('no page')
await sleep(6000) // the menu view is made ahead, 4 s after the window
const menuT = (await list()).find((t) => /menu\.html/.test(t.url))
if (!menuT) throw new Error('no menu view')
const pg = await connect(pageT.webSocketDebuggerUrl)
const menu = await connect(menuT.webSocketDebuggerUrl)
for (let n = 1; n <= opens; n++) {
  await menu.ev(`(() => {
    window.__f = []; window.__shown = 0; let last = performance.now(); window.__t0 = last
    const tick = (t) => { if (!window.__f) return; window.__f.push(t - last); last = t; requestAnimationFrame(tick) }
    requestAnimationFrame(tick)
    const mo = new MutationObserver(() => { if (!window.__shown && document.querySelector('.cv-ctx')) { window.__shown = performance.now() - window.__t0; mo.disconnect() } })
    mo.observe(document.body, { childList: true, subtree: true })
  })()`)
  const t0 = performance.now()
  for (const type of ['mousePressed', 'mouseReleased'])
    await pg.send('Input.dispatchMouseEvent', {
      type,
      x: 120,
      y: 30,
      button: 'right',
      clickCount: 1
    })
  await sleep(700)
  const r = await menu.ev(
    `(() => { const f = window.__f.slice(1); window.__f = null; return { shown: Math.round(window.__shown), frames: f.length, max: Math.round(Math.max(0, ...f)), long: f.filter((x) => x > 17.5).map(Math.round) } })()`
  )
  console.log(
    `open ${n}: menu element after ${r.shown} ms (since sampler start), ${r.frames} frames in 700 ms, worst ${r.max} ms, frames over 17 ms: ${r.long.join(',') || 'none'}  (cdp ${Math.round(performance.now() - t0)} ms)`
  )
  for (const type of ['keyDown', 'keyUp'])
    await menu.send('Input.dispatchKeyEvent', {
      type,
      key: 'Escape',
      code: 'Escape',
      windowsVirtualKeyCode: 27
    })
  await sleep(idle * 1000)
}
page.stop(true)
process.exit(0)
