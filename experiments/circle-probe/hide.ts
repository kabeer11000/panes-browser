/**
 * Circle to interact, Hide (shared/circleHide.ts): loops round two cards of a test page with the right button, picks
 * Hide in the bar, and checks both cards (and nothing else) are gone with an Undo pill up; then Ctrl+Z in the page
 * brings them back. Also: a tap-free loop inside one paragraph hides that paragraph only.
 *
 *   PANES_OFFSCREEN=pages PANES_USERDATA=<scratch> REMOTE_DEBUGGING_PORT=9471 bun run dev
 *   bun experiments/circle-probe/hide.ts [--port 9471]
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
const card = (id: string, left: number, top: number, text: string): string =>
  `<div id="${id}" style="position:absolute;left:${left}px;top:${top}px;width:140px;height:80px;border:1px solid #888">${text}</div>`
const page = Bun.serve({
  port: 0,
  fetch: () =>
    new Response(
      '<!doctype html><title>Hide probe</title><body style="margin:0;font:18px system-ui">' +
        card('a', 100, 100, 'Ad one') +
        card('b', 260, 100, 'Ad two') +
        card('c', 100, 400, 'Keep me') +
        '<p id="p" style="position:absolute;left:500px;top:300px;width:400px">A long paragraph that holds a few words to loop round.</p>',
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
await sleep(6500) // the overlay is made ahead, after a few seconds
const pg = await connect(pageT.webSocketDebuggerUrl)
const overlay = async () => {
  const t = (await list()).find((t) => t.url.startsWith('data:text/html'))
  return t ? connect(t.webSocketDebuggerUrl) : null
}
const mouse = (type: string, x: number, y: number, buttons: number, button = 'none') =>
  pg.send('Input.dispatchMouseEvent', { type, x, y, button, buttons, clickCount: type === 'mouseMoved' ? 0 : 1 })
const loop = async (cx: number, cy: number, rx: number, ry: number): Promise<void> => {
  await mouse('mouseMoved', cx + rx, cy, 0)
  await mouse('mousePressed', cx + rx, cy, 2, 'right')
  for (let i = 1; i <= 40; i++) {
    const a = (i / 36) * 2 * Math.PI
    await mouse('mouseMoved', cx + rx * Math.cos(a), cy + ry * Math.sin(a), 2)
    await sleep(8)
  }
  await mouse('mouseReleased', cx + rx, cy, 0, 'right')
  await sleep(900)
}
const hide = async (): Promise<boolean> => {
  const o = await overlay()
  const shown = await o?.ev(`(() => { const b = document.querySelector('[data-a=hide]'); if (!b || b.hidden) return false; b.click(); return true })()`)
  await sleep(500)
  return !!shown
}
const gone = (id: string): Promise<boolean> => pg.ev(`getComputedStyle(document.getElementById('${id}')).display === 'none'`)
const state = async () => ({
  a: await gone('a'),
  b: await gone('b'),
  c: await gone('c'),
  p: await gone('p'),
  pill: await pg.ev(`!!document.querySelector('panes-undo')`)
})

// ---- a loop round both ads ----
await loop(270, 140, 200, 75)
const offered = await hide()
const after = await state()
console.log('hide offered:', offered, '| after hide:', JSON.stringify(after))
const ok1 = offered && after.a && after.b && !after.c && !after.p && after.pill
// ---- Ctrl+Z in the page, the pill up: both back ----
await pg.send('Input.dispatchKeyEvent', { type: 'rawKeyDown', key: 'z', code: 'KeyZ', windowsVirtualKeyCode: 90, modifiers: 2 })
await pg.send('Input.dispatchKeyEvent', { type: 'keyUp', key: 'z', code: 'KeyZ', windowsVirtualKeyCode: 90, modifiers: 2 })
await sleep(400)
const undone = await state()
console.log('after Ctrl+Z:', JSON.stringify(undone))
const ok2 = !undone.a && !undone.b && !undone.c
// ---- a small loop inside the paragraph: the paragraph only ----
await loop(640, 330, 70, 20)
console.log("second offered:", await hide())
const para = await state()
console.log('loop inside the paragraph:', JSON.stringify(para))
const ok3 = para.p && !para.a && !para.b && !para.c
// left as found: the paragraph back
await pg.ev(`document.querySelector('panes-undo') && document.dispatchEvent(new KeyboardEvent('keydown', { key: 'z', ctrlKey: true }))`)
const ok = ok1 && ok2 && ok3
console.log(ok ? 'PASS' : 'FAIL')
page.stop(true)
process.exit(ok ? 0 : 1)
