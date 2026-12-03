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
const ev = async (e: string) =>
  (await send('Runtime.evaluate', { expression: e, returnByValue: true, awaitPromise: true }))
    .result?.value
await send('Performance.enable')
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms))
const m = async () =>
  Object.fromEntries(
    (await send('Performance.getMetrics')).metrics.map((x: any) => [x.name, x.value])
  )
const win = async (label: string, f: () => Promise<void>) => {
  await ev(
    `(() => { window.__sf = []; let last = performance.now(); const tick = (t) => { if (!window.__sf) return; window.__sf.push(t - last); last = t; requestAnimationFrame(tick) }; requestAnimationFrame(tick) })()`
  )
  const a = await m()
  await f()
  const b = await m()
  const fr: number[] = await ev(
    `(() => { const f = window.__sf.slice(1); window.__sf = null; return f })()`
  )
  const d = (k: string) => ((b[k] - a[k]) * 1000).toFixed(0)
  console.log(
    `${label.padEnd(14)} style ${d('RecalcStyleDuration')} layout ${d('LayoutDuration')} js ${d('ScriptDuration')} task ${d('TaskDuration')} | frames ${fr.length} max ${Math.max(...fr).toFixed(0)} >17: ${fr
      .filter((x) => x > 17.5)
      .map((x) => x.toFixed(0))
      .join(',')} | nodes ${b.Nodes}`
  )
}
const at = await ev(
  `(() => { const c = [...document.querySelectorAll('.cv-card.k-page')].find((e) => { const r = e.getBoundingClientRect(); return r.width > 30 && r.top > 80 && r.left > 40 && r.bottom < innerHeight - 100 && r.right < innerWidth - 40 }); if (!c) return null; const r = c.getBoundingClientRect(); return { x: Math.round(r.left + r.width / 2), y: Math.round(r.top + r.height / 2) } })()`
)
console.log('card at', JSON.stringify(at))
if (!at) process.exit(1)
const click = async (n: number) => {
  for (const type of ['mousePressed', 'mouseReleased'])
    await send('Input.dispatchMouseEvent', {
      type,
      x: at.x,
      y: at.y,
      button: 'left',
      clickCount: n
    })
}
await win('open', async () => {
  await send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: at.x, y: at.y })
  await sleep(100)
  await click(1)
  await sleep(60)
  await click(2)
  await sleep(1500)
})
await win('close', async () => {
  for (const type of ['keyDown', 'keyUp'])
    await send('Input.dispatchKeyEvent', {
      type,
      key: 'Escape',
      code: 'Escape',
      windowsVirtualKeyCode: 27
    })
  await sleep(1500)
})
await win('after', async () => {
  await sleep(2000)
})
process.exit(0)
