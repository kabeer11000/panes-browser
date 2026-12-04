/**
 * Circle to interact by a right-button loop (preload/circleGesture.ts, main/circle.ts): right-drags a loop round a
 * paragraph of a test page over CDP and checks the overlay comes up while drawing, the right-click menu does not open,
 * and the bar offers the circled text; then that a plain right-click still opens the menu.
 * --trap: the page takes the right button for itself. --iframe: its content is in a frame covering it.
 *
 *   PANES_OFFSCREEN=pages PANES_USERDATA=<scratch> REMOTE_DEBUGGING_PORT=9471 bun run dev
 *   bun experiments/circle-probe/gesture.ts [--port 9471]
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
// --trap: a page that takes the right button for itself, as web apps with their own menus do (every listener at the
// window, first, stopping everything); --iframe: the page's content in a frame covering it
const trap =
  '<script>for (const t of ["pointerdown","mousedown","pointermove","mousemove","pointerup","mouseup","contextmenu"])' +
  ' addEventListener(t, (e) => { if (e.button === 2 || e.buttons & 2 || t === "contextmenu") { e.preventDefault(); e.stopImmediatePropagation() } }, true)</script>'
const content =
  '<!doctype html><title>Circle probe</title><body style="margin:0;font:20px system-ui">' +
  (args.includes('--trap') ? trap : '') +
  '<p style="position:absolute;left:100px;top:100px;width:300px">Panes circles this sentence.</p>' +
  '<p style="position:absolute;left:100px;top:400px">Not this one.</p>'
const page = Bun.serve({
  port: 0,
  fetch: (req) =>
    new Response(
      args.includes('--iframe') && !new URL(req.url).pathname.startsWith('/inner')
        ? '<!doctype html><title>Circle probe</title><body style="margin:0"><iframe src="http://localhost:' + page.port + '/inner" style="border:0;position:fixed;inset:0;width:100%;height:100%"></iframe>'
        : content,
      { headers: { 'content-type': 'text/html' } }
    )
})
const ui = (await list()).find((t) => t.type === 'page' && /^http:\/\/localhost:\d+\/$/.test(t.url))!
await (await connect(ui.webSocketDebuggerUrl)).ev(`window.api.createTab('http://127.0.0.1:${page.port}/')`)
let pageT: Target | undefined
for (let i = 0; i < 40 && !pageT; i++) {
  await sleep(250)
  pageT = (await list()).find((t) => t.url.startsWith(`http://127.0.0.1:${page.port}`))
}
if (!pageT) throw new Error('no page')
await sleep(6500) // the overlay and the menu views are made ahead, after a few seconds
const pg = await connect(pageT.webSocketDebuggerUrl)
const overlay = async () => {
  const t = (await list()).find((t) => t.url.startsWith('data:text/html'))
  return t ? connect(t.webSocketDebuggerUrl) : null
}
const menuOpen = async (): Promise<boolean> => {
  const t = (await list()).find((t) => /menu\.html/.test(t.url))
  return t ? !!(await (await connect(t.webSocketDebuggerUrl)).ev(`!!document.querySelector('.cv-ctx')`)) : false
}
const mouse = (type: string, x: number, y: number, buttons: number, button = 'none') =>
  pg.send('Input.dispatchMouseEvent', { type, x, y, button, buttons, clickCount: type === 'mouseMoved' ? 0 : 1 })

// ---- a loop round the first sentence ----
const cx = 230, cy = 112, rx = 170, ry = 40
await mouse('mouseMoved', cx + rx, cy, 0)
await mouse('mousePressed', cx + rx, cy, 2, 'right')
let midway: { shown: boolean; inking: boolean } | null = null
const t0 = performance.now()
for (let i = 1; i <= 40; i++) {
  const a = (i / 36) * 2 * Math.PI
  await mouse('mouseMoved', cx + rx * Math.cos(a), cy + ry * Math.sin(a), 2)
  await sleep(8)
  if (i === 3) {
    // frames in the overlay from here (it is up once the stroke has begun) to after the pick has settled
    const o = await overlay()
    await o?.ev(`(() => { window.__f = []; window.__m = []; let last = performance.now(); const tick = (t) => { if (!window.__f) return; window.__f.push(t - last); if (t - last > 17.5) window.__m.push('LONG ' + Math.round(t - last) + ' ending ' + Math.round(t)); last = t; requestAnimationFrame(tick) }; requestAnimationFrame(tick)
      for (const k of ['ink', 'inkClose', 'setShot', 'scan', 'outline', 'offer']) { const o = window[k]; window[k] = (...a) => { const t = performance.now(); const r = o(...a); window.__m.push(k + ' ' + Math.round(t) + ' took ' + (performance.now() - t).toFixed(1)); return r } } })()`)
  }
  if (i === 20) {
    const o = await overlay()
    midway = o ? await o.ev(`({ shown: document.body.classList.contains('on'), inking: document.body.classList.contains('inking') })`) : null
  }
}
await mouse('mouseReleased', cx + rx * Math.cos(40 / 36 * 2 * Math.PI), cy + ry * Math.sin(40 / 36 * 2 * Math.PI), 0, 'right')
const drawMs = performance.now() - t0
await sleep(900)
const o = await overlay()
const bar = o ? await o.ev(`({ bar: document.getElementById('bar').style.display, text: document.getElementById('text').textContent, lifted: document.body.classList.contains('lifted'), ring: document.getElementById('ring').style.display })`) : null
const frames: number[] = o ? await o.ev(`(() => { const f = (window.__f || []).slice(1); window.__f = null; return f })()`) : []
const long = frames.filter((x) => x > 17.5)
if (args.includes('--timeline')) console.log((await o?.ev('window.__m'))?.join(String.fromCharCode(10)))
console.log(`overlay frames while drawing and picking: ${frames.length}, worst ${Math.round(Math.max(0, ...frames))} ms, over 17 ms: ${long.map(Math.round).join(',') || 'none'}`)
console.log('midway overlay:', JSON.stringify(midway), `(stroke took ${drawMs.toFixed(0)} ms)`)
console.log('after the loop: bar', JSON.stringify(bar), '| menu open:', await menuOpen())
const ok1 = !!midway?.inking && bar?.lifted && bar?.ring === 'block' && bar?.bar === 'block' && /circles this sentence/.test(bar.text) && !/Not this one/.test(bar.text) && !(await menuOpen())
for (const type of ['keyDown', 'keyUp'])
  await o?.send('Input.dispatchKeyEvent', { type, key: 'Escape', code: 'Escape', windowsVirtualKeyCode: 27 })
await sleep(500)

// ---- a plain right-click: the menu as ever ----
await mouse('mouseMoved', 300, 300, 0)
await mouse('mousePressed', 300, 300, 2, 'right')
await mouse('mouseReleased', 300, 300, 0, 'right')
await sleep(700)
const menu = await menuOpen()
console.log('plain right-click: menu open:', menu)
// left as found: the menu put away
const mt = (await list()).find((t) => /menu\.html/.test(t.url))
if (mt)
  for (const type of ['keyDown', 'keyUp'])
    await (await connect(mt.webSocketDebuggerUrl)).send('Input.dispatchKeyEvent', { type, key: 'Escape', code: 'Escape', windowsVirtualKeyCode: 27 })
console.log(ok1 && menu ? 'PASS' : 'FAIL')
page.stop(true)
process.exit(ok1 && menu ? 0 : 1)
