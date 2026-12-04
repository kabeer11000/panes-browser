/**
 * How long a switch in the board's preview takes, from a click on a recent tab to the new page on screen, and what the
 * window shows meanwhile (the old page, the kind's colours). Logs main's live-page calls with times.
 *
 *   PANES_OFFSCREEN=1 PANES_USERDATA=E:/tmp/panes-sw REMOTE_DEBUGGING_PORT=9350 bun run dev -- --inspect=9351
 *   (tabs open, board shown, a preview open with a private tab in its recent strip)
 *   bun experiments/preview-switch/probe.ts [rounds]
 */
const rounds = Number(process.argv[2]) || 4
const PRIV = Number(process.argv[3]) || 5
const OTHER = Number(process.argv[4]) || 0
const sleep = (ms: number): Promise<void> => new Promise((r) => setTimeout(r, ms))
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
  const ev = async (expression: string): Promise<any> => {
    const r = await send('Runtime.evaluate', {
      expression,
      returnByValue: true,
      awaitPromise: true
    })
    if (r.exceptionDetails) throw new Error(JSON.stringify(r.exceptionDetails).slice(0, 400))
    return r.result?.value
  }
  return { send, ev }
}
const list = (await (await fetch('http://127.0.0.1:9350/json')).json()) as any[]
const ui = await connect(
  list.find((t) => t.type === 'page' && /^http:\/\/localhost:5173\/$/.test(t.url))
    .webSocketDebuggerUrl
)
const mainT = (await (await fetch('http://127.0.0.1:9351/json')).json()) as any[]
const main = await connect(mainT[0].webSocketDebuggerUrl)
await main.send('Runtime.enable')
// main: each live-page step, with its time
await main.ev(`(() => {
  const t = panesTest.tabs
  globalThis.__log = []
  if (t.__wrapped) return
  t.__wrapped = true
  for (const k of ['setLive', 'prepareLive']) {
    const o = t[k].bind(t)
    t[k] = (...a) => { globalThis.__log.push([Math.round(performance.now()), k, a[0]]); return o(...a) }
  }
})()`)
const strip = (): Promise<Array<{ id: number; on: boolean }>> =>
  ui.ev(
    `[...document.querySelectorAll('.cv-expand .cv-recent [data-rid]')].map((e) => ({ id: +e.dataset.rid, on: e.getAttribute('aria-selected') === 'true' }))`
  )
console.log('strip', JSON.stringify(await strip()))
const kindNow = (): Promise<string> =>
  ui.ev(
    `getComputedStyle(document.documentElement).getPropertyValue('--bg') + ' ' + document.documentElement.className`
  )
for (let i = 0; i < rounds; i++) {
  const s = await strip()
  // back and forth between the first two: the open page and the one before it, then a private one
  const to = s.find(
    (x) => !x.on && (i % 2 === 0 ? x.id === PRIV : OTHER ? x.id === OTHER : x.id !== PRIV)
  )
  if (!to) break
  await main.ev(`globalThis.__log = []; globalThis.__t0 = Math.round(performance.now())`)
  const at = await ui.ev(
    `(() => { const r = document.querySelector('.cv-expand .cv-recent [data-rid="${to.id}"]').getBoundingClientRect(); return { x: r.left + r.width / 2, y: r.top + r.height / 2 } })()`
  )
  await ui.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: at.x, y: at.y })
  for (const type of ['mousePressed', 'mouseReleased'])
    await ui.send('Input.dispatchMouseEvent', {
      type,
      x: at.x,
      y: at.y,
      button: 'left',
      clickCount: 1
    })
  // sample the window's background colour while the switch runs
  const samples: string[] = []
  for (let k = 0; k < 20; k++) {
    samples.push(await kindNow())
    await sleep(100)
  }
  const log = await main.ev(
    `globalThis.__log.map(([t, k, a]) => (t - globalThis.__t0) + 'ms ' + k + ' ' + a)`
  )
  console.log(`-> ${to.id}`, log.join(' | '))
  console.log('   bg', [...new Set(samples)].join(' / '))
  await sleep(800)
}
process.exit(0)
