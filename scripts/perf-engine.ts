/**
 * The engine's numbers on a Panes held up by the board stress script: idle CPU of hidden tabs, memory per process
 * kind, and the main process under a burst of tabs opened and closed.
 *
 *   bun scripts/perf-board-stress.ts --build --hold --tabs 0 --start 0 --max-loaded 0 --chromium "--inspect=9229"
 *   bun scripts/perf-engine.ts [--port 9471] [--inspect 9229] <command> [args]
 *
 *   idle <seconds>      CPU % and private MB per process kind over that long, nothing done
 *   busy <n>            open n tabs of a page that keeps working (a timer, a CSS animation, requestAnimationFrame,
 *                       a little layout): what most real sites do in the background. Served by this script, so it
 *                       keeps running (Ctrl+C ends it) and the tabs can reload
 *   churn <n>           [--settle ms] [--no-profile] open n tabs, then close them all, with a main process CPU profile: wall time, the main
 *                       process's worst event loop stall, and its functions by self time (needs --inspect)
 *   vis                 each tab page's visibility, and how many are hidden but still drawing frames
 *   bench               main process costs at the present tab count: a visibility pass, a refresh, the state
 *                       built for a push, the process list, one native view call (needs --inspect)
 *   main <js>           evaluate in the main process (`panesTest` holds { win, tabs, settings, ... }), print the result
 */
import { spawnSync } from 'node:child_process'

const argv = process.argv.slice(2)
const opt = (name: string, fallback: number): number => {
  const i = argv.indexOf(`--${name}`)
  if (i < 0) return fallback
  const v = Number(argv[i + 1])
  argv.splice(i, 2)
  return v
}
const PORT = opt('port', 9471)
/** churn: ms to wait after opening before closing (0: close at once, while they load) */
const SETTLE = opt('settle', 0)
const PROFILE = !argv.includes('--no-profile')
if (!PROFILE) argv.splice(argv.indexOf('--no-profile'), 1)
const INSPECT = opt('inspect', 9229)
const [cmd, arg] = argv
const sleep = (ms: number): Promise<void> => new Promise((r) => setTimeout(r, ms))
const r1 = (n: number): number => Math.round(n * 10) / 10

interface Conn {
  send: (method: string, params?: Record<string, unknown>) => Promise<Record<string, unknown>>
  close: () => void
}
async function connect(url: string): Promise<Conn> {
  const ws = new WebSocket(url)
  await new Promise((r, j) => {
    ws.onopen = r
    ws.onerror = j
  })
  let seq = 0
  const waiting = new Map<number, (v: Record<string, unknown>) => void>()
  ws.onmessage = (e) => {
    const m = JSON.parse(String(e.data)) as {
      id?: number
      result?: Record<string, unknown>
      error?: unknown
    }
    if (m.id !== undefined) waiting.get(m.id)?.(m.result ?? { error: m.error })
  }
  return {
    send: (method, params = {}) =>
      new Promise((res) => {
        const id = ++seq
        waiting.set(id, res)
        ws.send(JSON.stringify({ id, method, params }))
      }),
    close: () => ws.close()
  }
}
interface Target {
  type: string
  url: string
  webSocketDebuggerUrl: string
}
const pageTargets = async (): Promise<Target[]> =>
  ((await (await fetch(`http://127.0.0.1:${PORT}/json/list`)).json()) as Target[]).filter(
    (t) => t.type === 'page'
  )
const isUi = (url: string): boolean => /^file:.*\/index\.html$/.test(url.split('#')[0])
async function evalIn(c: Conn, expression: string): Promise<unknown> {
  const r = (await c.send('Runtime.evaluate', {
    expression,
    awaitPromise: true,
    returnByValue: true
  })) as {
    result?: { value?: unknown }
    exceptionDetails?: unknown
  }
  if (r.exceptionDetails) throw new Error(JSON.stringify(r.exceptionDetails).slice(0, 400))
  return r.result?.value
}
async function ui(): Promise<Conn> {
  const t = (await pageTargets()).find((x) => isUi(x.url))
  if (!t) throw new Error(`no Panes interface on port ${PORT}`)
  return connect(t.webSocketDebuggerUrl)
}
async function mainProcess(): Promise<Conn> {
  const list = (await (await fetch(`http://127.0.0.1:${INSPECT}/json/list`)).json()) as Target[]
  return connect(list[0].webSocketDebuggerUrl)
}

/** CPU ms and private bytes of this Panes' processes, by kind (as perf-board-stress.ts counts them). */
function processes(): {
  cpuMs: Record<string, number>
  memMb: Record<string, number>
  count: Record<string, number>
} {
  const ps = `$m = Get-CimInstance Win32_Process -Filter "name='electron.exe'" | Where-Object { $_.CommandLine -match 'remote-debugging-port=${PORT}' -and $_.CommandLine -notmatch '--type=' } | Select-Object -First 1
if ($m) { Get-CimInstance Win32_Process | Where-Object { $_.ProcessId -eq $m.ProcessId -or $_.ParentProcessId -eq $m.ProcessId } | ForEach-Object { $t = if ($_.Name -ne 'electron.exe') { $_.Name -replace '\\.exe$','' } elseif ($_.CommandLine -match '--type=([a-z-]+)') { $Matches[1] } else { 'browser' }; if ($_.CommandLine -match '--utility-sub-type=([A-Za-z.]+)') { $t = $t + ':' + ($Matches[1] -split '\\.')[-1] }; "$t|$([long]$_.PrivatePageCount)|$([long]$_.UserModeTime + [long]$_.KernelModeTime)" } }`
  const r = spawnSync('powershell', ['-NoProfile', '-Command', ps], { encoding: 'utf8' })
  const cpuMs: Record<string, number> = {}
  const memMb: Record<string, number> = {}
  const count: Record<string, number> = {}
  for (const line of (r.stdout ?? '').split(/\r?\n/)) {
    const [kind, priv, cpu] = line.trim().split('|')
    if (!kind || priv === undefined) continue
    memMb[kind] = (memMb[kind] ?? 0) + Number(priv) / 1048576
    cpuMs[kind] = (cpuMs[kind] ?? 0) + Number(cpu) / 10_000
    count[kind] = (count[kind] ?? 0) + 1
  }
  return { cpuMs, memMb, count }
}

async function idle(seconds: number): Promise<void> {
  const p0 = processes()
  const t0 = performance.now()
  await sleep(seconds * 1000)
  const wall = performance.now() - t0
  const p1 = processes()
  let cpuAll = 0
  let memAll = 0
  for (const k of Object.keys(p1.cpuMs).sort()) {
    const cpu = (((p1.cpuMs[k] ?? 0) - (p0.cpuMs[k] ?? 0)) / wall) * 100
    cpuAll += cpu
    memAll += p1.memMb[k]
    console.log(
      `${k.padEnd(28)} x${String(p1.count[k]).padStart(3)}  cpu ${String(r1(cpu)).padStart(5)}%  ${Math.round(p1.memMb[k])} MB`
    )
  }
  console.log(
    `${'all'.padEnd(33)}  cpu ${String(r1(cpuAll)).padStart(5)}%  ${Math.round(memAll)} MB`
  )
}

/** A page that keeps working while hidden, as a news site, a dashboard or a web app does. */
const BUSY_PAGE = (
  n: number
): string => `<!doctype html><meta charset="utf-8"><title>Busy ${n}</title>
<style>@keyframes s{to{transform:rotate(360deg)}}.s{width:40px;height:40px;background:#48c;animation:s 1s linear infinite}</style>
<div class="s"></div><p id="t"></p><ul id="l"></ul>
<script>
let k = 0
setInterval(() => { document.getElementById('t').textContent = 'tick ' + (++k) }, 100)
setInterval(() => { const l = document.getElementById('l'); l.innerHTML = ''; for (let i = 0; i < 50; i++) { const li = document.createElement('li'); li.textContent = Math.random(); l.append(li) } }, 1000)
const f = () => { document.body.style.setProperty('--x', String(performance.now() % 1000)); requestAnimationFrame(f) }
requestAnimationFrame(f)
</script>`

async function busy(n: number): Promise<void> {
  const server = Bun.serve({
    port: 0,
    hostname: '127.0.0.1',
    fetch: (req) =>
      new Response(BUSY_PAGE(Number(new URL(req.url).pathname.split('/').pop()) || 0), {
        headers: { 'content-type': 'text/html' }
      })
  })
  const c = await ui()
  for (let i = 0; i < n; i += 10) {
    const urls = Array.from(
      { length: Math.min(10, n - i) },
      (_, j) => `http://127.0.0.1:${server.port}/b/${i + j}`
    )
    await evalIn(c, `(${JSON.stringify(urls)}).forEach((u) => window.api.createTab(u))`)
    await sleep(1000)
  }
  console.log(`${n} busy tabs open; serving them until Ctrl+C`)
  await new Promise(() => undefined)
}

/** Average ms of a main process expression, run `n` times there. */
const BENCH = `(() => {
  const t = panesTest.tabs
  const time = (n, f) => { f(); const t0 = performance.now(); for (let i = 0; i < n; i++) f(); return +((performance.now() - t0) / n).toFixed(3) }
  const { app } = process.mainModule.require('electron')
  const hidden = [...t.tabs.values()].find((x) => !x.unloaded && !x.view.getVisible())
  let loaded = 0
  for (const x of t.tabs.values()) if (!x.unloaded) loaded++
  return {
    tabs: t.tabs.size,
    loaded,
    children: t.win.contentView.children.length,
    applyVisibilityMs: time(20, () => t.applyVisibility()),
    refreshMs: time(20, () => t.refresh()),
    stateMs: time(20, () => t.state()),
    pushNowMs: time(20, () => { t.pushSoon(); t.flushState() }),
    appMetricsMs: time(20, () => app.getAppMetrics()),
    memoryFactsMs: time(5, () => t.memoryFacts()),
    setVisibleFalseUs: hidden ? time(500, () => hidden.view.setVisible(false)) * 1000 : null,
    getVisibleUs: hidden ? time(500, () => hidden.view.getVisible()) * 1000 : null,
    readdChildMs: hidden ? time(10, () => t.win.contentView.addChildView(hidden.view)) : null
  }
})()`

async function vis(): Promise<void> {
  const ts = (await pageTargets()).filter((t) => /^https?:/.test(t.url))
  const states: Record<string, number> = {}
  let drawing = 0
  for (const t of ts) {
    const c = await connect(t.webSocketDebuggerUrl)
    const v = (await evalIn(
      c,
      `new Promise((r) => { let n = 0; const f = () => { n++; requestAnimationFrame(f) }; requestAnimationFrame(f); setTimeout(() => r(document.visibilityState + '|' + n), 1000) })`
    ).catch(() => 'frozen|0')) as string
    c.close()
    const [state, frames] = v.split('|')
    states[state] = (states[state] ?? 0) + 1
    if (state === 'hidden' && Number(frames) > 0) drawing++
  }
  console.log(`${ts.length} pages:`, states, `hidden but drawing: ${drawing}`)
}

interface ProfileNode {
  id: number
  callFrame: { functionName: string; url: string; lineNumber: number }
  children?: number[]
}
async function churn(n: number): Promise<void> {
  const m = await mainProcess()
  const c = await ui()
  // the main process's own event loop: the worst gap between 10 ms ticks while it runs
  await evalIn(
    m,
    `(() => { globalThis.__lag = 0; let last = Date.now(); globalThis.__lagTimer = setInterval(() => { const now = Date.now(); globalThis.__lag = Math.max(globalThis.__lag, now - last - 10); last = now }, 10) })()`
  )
  if (PROFILE) {
    await m.send('Profiler.enable')
    await m.send('Profiler.setSamplingInterval', { interval: 200 })
    await m.send('Profiler.start')
  }
  const server = Bun.serve({
    port: 0,
    hostname: '127.0.0.1',
    fetch: (req) =>
      new Response(
        `<!doctype html><title>Churn ${new URL(req.url).pathname}</title><h1>Churn</h1><p>Lorem ipsum.</p>`,
        {
          headers: { 'content-type': 'text/html' }
        }
      )
  })
  const before = (await evalIn(m, 'panesTest.tabs.tabs.size')) as number
  const firstId = (await evalIn(m, 'panesTest.tabs.nextId')) as number
  const t0 = performance.now()
  const urls = Array.from({ length: n }, (_, i) => `http://127.0.0.1:${server.port}/c/${i}`)
  await evalIn(c, `(${JSON.stringify(urls)}).forEach((u) => window.api.createTab(u))`)
  const ids = (await evalIn(
    m,
    `new Promise((r) => { const tick = () => { const ids = [...panesTest.tabs.tabs.keys()].filter((id) => id >= ${firstId}); if (ids.length >= ${n}) r(ids); else setTimeout(tick, 20) }; tick() })`
  )) as number[]
  const opened = performance.now() - t0
  if (SETTLE) await sleep(SETTLE)
  const lagOpen = (await evalIn(m, 'globalThis.__lag')) as number
  await evalIn(m, 'globalThis.__lag = 0')
  const t1 = performance.now()
  await evalIn(c, `window.api.closeTabs(${JSON.stringify(ids)})`)
  await evalIn(
    m,
    `new Promise((r) => { const ids = ${JSON.stringify(ids)}; const tick = () => ids.some((id) => panesTest.tabs.tabs.has(id)) ? setTimeout(tick, 20) : r(0); tick() })`
  )
  const closed = performance.now() - t1
  const lagClose = (await evalIn(m, 'globalThis.__lag')) as number
  const { profile } = (
    PROFILE
      ? await m.send('Profiler.stop')
      : { profile: { nodes: [], samples: [], timeDeltas: [] } }
  ) as {
    profile: { nodes: ProfileNode[]; samples: number[]; timeDeltas: number[] }
  }
  await evalIn(m, 'clearInterval(globalThis.__lagTimer)')
  const self = new Map<number, number>()
  profile.samples.forEach((id, i) =>
    self.set(id, (self.get(id) ?? 0) + (profile.timeDeltas[i] ?? 0))
  )
  const byFn = new Map<string, number>()
  for (const node of profile.nodes) {
    const f = node.callFrame
    const key = `${f.functionName || '(anon)'} ${f.url.split('/').slice(-2).join('/')}:${f.lineNumber + 1}`
    byFn.set(key, (byFn.get(key) ?? 0) + (self.get(node.id) ?? 0))
  }
  console.log(
    `${n} tabs (${before} before): opened in ${Math.round(opened)} ms (worst main stall ${lagOpen} ms), closed in ${Math.round(closed)} ms (worst stall ${lagClose} ms)`
  )
  const top = [...byFn].filter(([k]) => !/^\((idle|program|garbage collector)\)/.test(k))
  top.sort((a, b) => b[1] - a[1])
  for (const [k, us] of top.slice(0, 25))
    console.log(`${String(Math.round(us / 1000)).padStart(6)} ms  ${k}`)
  for (const k of ['(program)', '(garbage collector)'])
    for (const [key, us] of byFn)
      if (key.startsWith(k)) console.log(`${String(Math.round(us / 1000)).padStart(6)} ms  ${k}`)
  server.stop(true)
  m.close()
  c.close()
}

if (cmd === 'idle') await idle(Number(arg) || 30)
else if (cmd === 'busy') await busy(Number(arg) || 50)
else if (cmd === 'vis') await vis()
else if (cmd === 'bench') {
  const m = await mainProcess()
  console.log(await evalIn(m, BENCH))
  m.close()
} else if (cmd === 'main') {
  const m = await mainProcess()
  console.log(JSON.stringify(await evalIn(m, arg), null, 1))
  m.close()
} else if (cmd === 'churn') await churn(Number(arg) || 500)
else {
  console.log('commands: idle <s> | busy <n> | vis | churn <n>')
  process.exit(1)
}
process.exit(0)
