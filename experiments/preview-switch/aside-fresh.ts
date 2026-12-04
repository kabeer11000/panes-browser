/**
 * A popover over the preview's live page (the strip's notifications): the picture standing in for the page is the
 * page as it is now, not as it was at the last picture. A red "toast" covers the page long enough to be pictured, is
 * taken away, then the bell is opened: the picture in the slot must not be red.
 *
 *   PANES_OFFSCREEN=pages PANES_USERDATA=<scratch> REMOTE_DEBUGGING_PORT=9471 bun run dev
 *   bun experiments/preview-switch/aside-fresh.ts [--port 9471]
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
  fetch: () =>
    new Response('<!doctype html><title>Toasty</title><body style="margin:0;background:#fff">a page', {
      headers: { 'content-type': 'text/html' }
    })
})
const ui = await connect(
  (await list()).find((t) => t.type === 'page' && /^http:\/\/localhost:\d+\/$/.test(t.url))!.webSocketDebuggerUrl
)
await ui.ev(`window.api.createTab('http://127.0.0.1:${srv.port}/')`)
await sleep(2500)
const pg = await connect((await list()).find((t) => t.url === `http://127.0.0.1:${srv.port}/`)!.webSocketDebuggerUrl)
if (!(await ui.ev(`!!document.querySelector('.cv')`))) {
  for (const type of ['rawKeyDown', 'keyUp'])
    await pg.send('Input.dispatchKeyEvent', { type, key: 'K', code: 'KeyK', windowsVirtualKeyCode: 75, modifiers: 2 | 8 })
  await sleep(2000)
}
// the strip's tab picks on the pointer (not click()): pressed where it is
const at = await ui.ev(`(() => { const b = [...document.querySelectorAll('.cv-recent [data-rid]')].find((e) => (e.getAttribute('aria-label') || '').startsWith('Toasty')); const r = b.getBoundingClientRect(); return { x: r.x + r.width / 2, y: r.y + r.height / 2 } })()`)
for (const type of ['mouseMoved', 'mousePressed', 'mouseReleased'])
  await ui.send('Input.dispatchMouseEvent', { type, x: at.x, y: at.y, button: 'left', buttons: type === 'mousePressed' ? 1 : 0, clickCount: 1 })
await sleep(2000)
console.log('preview live:', await ui.ev(`!!document.querySelector('.cv-expand .cv-live-slot')`))
// the toast, pictured (the preview keeps a picture every 4 s), then gone
await pg.ev(`document.body.insertAdjacentHTML('beforeend', '<div id="toast" style="position:fixed;inset:0;background:#f00"></div>')`)
await sleep(5000)
await pg.ev(`document.getElementById('toast').remove()`)
await sleep(800)
const red = (): Promise<number> =>
  ui.ev(`(async () => {
    const img = document.querySelector('.cv-expand .cv-live-slot > img')
    if (!img) return -1
    await img.decode().catch(() => {})
    const c = document.createElement('canvas'); c.width = 8; c.height = 8
    const g = c.getContext('2d'); g.drawImage(img, 0, 0, 8, 8)
    const d = g.getImageData(0, 0, 8, 8).data; let n = 0
    for (let i = 0; i < d.length; i += 4) if (d[i] > 200 && d[i + 1] < 60 && d[i + 2] < 60) n++
    return n / 64
  })()`)
console.log('red in the kept picture before the bell:', await red())
await ui.ev(`document.querySelector('.cv-expand .cv-strip-bell').click()`)
await sleep(400)
const after = await red()
console.log('red in the picture under the notifications:', after)
await ui.ev(`document.querySelector('.cv-expand .cv-strip-bell').click()`)
const ok = after === 0
console.log(ok ? 'PASS' : 'FAIL')
srv.stop(true)
process.exit(ok ? 0 : 1)
