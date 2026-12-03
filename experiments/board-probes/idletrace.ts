const port = 9471
const isUi = (u: string) =>
  /\/index\.html$/.test(u.split('#')[0]) || /^http:\/\/localhost:\d+\/$/.test(u)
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
if (process.argv[2])
  await ui.send('Runtime.evaluate', {
    expression: `(() => { const s = document.createElement('style'); s.textContent = ${JSON.stringify(process.argv[2])}; document.head.append(s) })()`
  })
await new Promise((r) => setTimeout(r, 500))
const events: any[] = []
br.on['Tracing.dataCollected'] = (p) => events.push(...p.value)
const done = new Promise((r) => (br.on['Tracing.tracingComplete'] = r))
await br.send('Tracing.start', {
  traceConfig: {
    includedCategories: ['devtools.timeline', 'disabled-by-default-devtools.timeline']
  },
  transferMode: 'ReportEvents'
})
await new Promise((r) => setTimeout(r, 2000))
await br.send('Tracing.end')
await done
const names = new Map<string, string>()
for (const e of events)
  if (e.ph === 'M' && e.name === 'thread_name') names.set(`${e.pid}:${e.tid}`, e.args.name)
const by = new Map<number, { n: number; ms: number; frames: number }>()
for (const e of events) {
  if (names.get(`${e.pid}:${e.tid}`) !== 'CrRendererMain') continue
  const b = by.get(e.pid) ?? { n: 0, ms: 0, frames: 0 }
  if (e.name === 'UpdateLayoutTree' && e.ph === 'X') {
    b.n++
    b.ms += e.dur / 1000
  }
  if (e.name === 'ProxyMain::BeginMainFrame' || e.name === 'BeginMainThreadFrame') b.frames++
  by.set(e.pid, b)
}
const top = [...by].sort((a, b) => b[1].n - a[1].n)[0]
console.log(
  `idle 2s, busiest renderer: ${top[1].n} style recalcs (${top[1].ms.toFixed(1)} ms), ${top[1].frames} main frames`
)
process.exit(0)
