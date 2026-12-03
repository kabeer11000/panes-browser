// trace a fast pinch on the board; aggregate style recalc and what invalidated it
const port = 9471
const isUi = (u: string) =>
  /^http:\/\/localhost:\d+\/$/.test(u) || /^file:.*\/index\.html$/.test(u.split('#')[0])
const list = (await (await fetch(`http://127.0.0.1:${port}/json`)).json()) as any[]
const t = list.find((t) => t.type === 'page' && isUi(t.url))
const ver = (await (await fetch(`http://127.0.0.1:${port}/json/version`)).json()) as any
const mk = async (url: string) => {
  const ws = new WebSocket(url)
  await new Promise((r) => (ws.onopen = r))
  let seq = 0
  const wait = new Map<number, any>()
  const on: Record<string, (p: any) => void> = {}
  ws.onmessage = (e) => {
    const m = JSON.parse(String(e.data))
    if (m.id) wait.get(m.id)?.(m.result)
    else on[m.method]?.(m.params)
  }
  return {
    on,
    send: (method: string, params: any = {}) =>
      new Promise<any>((r) => {
        const id = ++seq
        wait.set(id, r)
        ws.send(JSON.stringify({ id, method, params }))
      })
  }
}
const ui = await mk(t.webSocketDebuggerUrl)
const br = await mk(ver.webSocketDebuggerUrl)
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms))
const pinch = (d: number) =>
  ui.send('Input.dispatchMouseEvent', {
    type: 'mouseWheel',
    x: 700,
    y: 400,
    deltaX: 0,
    deltaY: d,
    modifiers: 2
  })
const mode = process.argv[2] ?? 'pinch'
// settle at a start zoom
const events: any[] = []
br.on['Tracing.dataCollected'] = (p) => events.push(...p.value)
const done = new Promise((r) => (br.on['Tracing.tracingComplete'] = r))
await br.send('Tracing.start', {
  traceConfig: {
    includedCategories: [
      'devtools.timeline',
      'disabled-by-default-devtools.timeline',
      'disabled-by-default-devtools.timeline.invalidationTracking',
      'blink'
    ]
  },
  transferMode: 'ReportEvents'
})
if (mode === 'pinch')
  for (let i = 0; i < 120; i++) {
    void pinch(i < 60 ? -10 : 10)
    await sleep(16)
  }
else
  for (let i = 0; i < 60; i++) {
    void pinch(12)
    await sleep(16)
  } // zoom out fast
await sleep(500)
await br.send('Tracing.end')
await done
const names = new Map<string, string>()
for (const e of events)
  if (e.ph === 'M' && e.name === 'thread_name') names.set(`${e.pid}:${e.tid}`, e.args.name)
const main = events.filter((e) => names.get(`${e.pid}:${e.tid}`) === 'CrRendererMain')
const ult = main.filter((e) => e.name === 'UpdateLayoutTree' && e.ph === 'X')
const byPid = new Map<number, number>()
for (const e of ult) byPid.set(e.pid, (byPid.get(e.pid) ?? 0) + e.dur)
const uiPid = [...byPid].sort((a, b) => b[1] - a[1])[0]?.[0]
const mine = ult.filter((e) => e.pid === uiPid)
const tot = mine.reduce((a, e) => a + e.dur, 0) / 1000
const counts = mine.map((e) => e.args?.elementCount ?? e.args?.endData?.elementCount ?? 0)
console.log(
  `UpdateLayoutTree: ${mine.length} recalcs, ${tot.toFixed(0)} ms total, max ${(Math.max(...mine.map((e) => e.dur)) / 1000).toFixed(1)} ms, elements/recalc avg ${(counts.reduce((a, b) => a + b, 0) / Math.max(1, counts.length)).toFixed(0)} max ${Math.max(...counts)}`
)
// invalidations
const inv = events.filter((e) => e.pid === uiPid && /Invalidation/.test(e.name))
const reasons = new Map<string, number>()
for (const e of inv) {
  const d = e.args?.data ?? {}
  const key = `${e.name.replace('InvalidationTracking', '')} | ${d.reason ?? d.invalidationList?.[0]?.classes?.join(',') ?? d.invalidationList?.[0]?.id ?? ''} | ${(d.nodeName ?? '').slice(0, 60)} ${d.extraData ? JSON.stringify(d.extraData).slice(0, 60) : ''}`
  reasons.set(key, (reasons.get(key) ?? 0) + 1)
}
for (const [k, v] of [...reasons].sort((a, b) => b[1] - a[1]).slice(0, 30))
  console.log(String(v).padStart(6), k)
const top = [...mine].sort((a, b) => b.dur - a.dur).slice(0, 5)
for (const e of top) {
  const near = inv
    .filter(
      (x) =>
        x.ts <= e.ts &&
        x.ts > e.ts - 20000 &&
        /StyleInvalidator|ScheduleStyle|StyleRecalc/.test(x.name)
    )
    .map(
      (x) =>
        `${x.name.replace('InvalidationTracking', '')}:${(x.args?.data?.nodeName ?? '').slice(0, 50)}:${x.args?.data?.reason ?? ''}`
    )
  console.log(
    `recalc ${(e.dur / 1000).toFixed(1)} ms elements ${e.args?.elementCount ?? e.args?.endData?.elementCount}:`,
    [...new Set(near)].slice(0, 8).join(' || ')
  )
}
process.exit(0)
