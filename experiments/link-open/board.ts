/**
 * The same on the canvas board (run after probe.ts, on the same Panes): switches to the board, middle-clicks two links
 * on the links page, and counts the arrows (`.cv-link`) and which card the preview shows before and after.
 *   bun experiments/link-open/board.ts [--port 9471]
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
const ui = await connect(
  (await list()).find((t) => t.type === 'page' && /^http:\/\/localhost:\d+\/$/.test(t.url))!
    .webSocketDebuggerUrl
)
for (let i = 0; i < 40 && !(await ui.ev(`!!document.querySelector('.cv-board')`)); i++) {
  if (i % 8 === 0)
    await ui.ev(
      `[...document.querySelectorAll('button[aria-label="Canvas"]')].find((b) => b.offsetParent)?.click()`
    )
  await sleep(250)
}
await sleep(1500)
const state = (): Promise<{ arrows: number; preview: boolean }> =>
  ui.ev(
    `({ arrows: document.querySelectorAll('.cv-link').length, preview: !!document.querySelector('.cv-expand') })`
  )
console.log('board before:', JSON.stringify(await state()))
const links = (await list()).find((t) => /\/links$/.test(t.url))!
const pg = await connect(links.webSocketDebuggerUrl)
for (const y of [20, 60]) {
  for (const type of ['mousePressed', 'mouseReleased'])
    await pg.send('Input.dispatchMouseEvent', { type, x: 30, y, button: 'middle', clickCount: 1 })
  await sleep(800)
}
await sleep(1500)
console.log('board after two middle-clicks:', JSON.stringify(await state()))
process.exit(0)
