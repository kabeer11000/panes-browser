/**
 * The canvas board under load, reproducibly: tabs keep arriving while the board is zoomed fully in and out, panned
 * slowly and fast, hovered and opened. Every phase reports frames, the interface's main thread, CPU per process kind
 * and memory per process kind, so a change can be compared run against run.
 *
 *   bun scripts/perf-board-stress.ts [--tabs 5000] [--add 10] [--every 5000] [--start 200] [--max-loaded 8]
 *                                    [--minutes 0] [--port 9471] [--attach] [--keep] [--json out.json]
 *                                    [--vite-config <file>] [--hold]
 *
 * By default it starts its own Panes (`bun run dev`, PANES_OFFSCREEN=1: the window sits beyond every screen, never
 * takes focus and keeps painting) on a fresh profile in the temp folder, and deletes that profile at the end
 * (--keep leaves it). --attach drives a Panes already listening on --port instead.
 *
 * --tabs        stop adding at this many tabs
 * --start       tabs opened before the first measurement (in bursts, not measured)
 * --add/--every tabs added per tick while the gestures run, and the tick in ms
 * --max-loaded  the memory saver's "at most this many tabs loaded" (0: no limit; thousands of live pages measure the
 *               machine, not the board)
 * --minutes     stop after this long even if --tabs is not reached (0: no limit)
 * --dev-url     a dev server already running (e.g. http://localhost:5173): start only an Electron on its build, not
 *               a second `bun run dev` (a second build rewrites out/ and restarts the first copy's Electron)
 * --vite-config an electron-vite config to start with (when nothing else is running)
 * --build       build once (electron-vite build) and run that, minified and not watched: edits made to the sources
 *               during a run (another person working) do not restart it, as they restart `bun run dev`
 * --ai <dir>    local AI on, as a person with it set up has it: models from <dir>, the llama.cpp runtime copied from
 *               this computer's Panes (%APPDATA%/panes/ai/runtime); titles, grouping and meaning search run for the tabs
 * --chromium    extra Chromium switches for the run, space separated, e.g. "--use-angle=swiftshader" (a software GPU:
 *               the worst graphics a machine can have) or "--force-device-scale-factor=1.5"
 * --background  open the tabs as a person opening links behind the page does: one tab shows a page of links, and each
 *               is middle-clicked (real input over CDP), so every tab is opened in the background, not shown
 * --hold        set up the tabs, then leave Panes running for a look instead of measuring (Ctrl+C ends it)
 * --video       an mp4 file: one tab plays it (looped, with sound) through the run, as a card that keeps changing
 * --throttle    slow the interface's CPU by this factor (CDP Emulation.setCPUThrottlingRate; 4: an older laptop)
 *
 * A weak machine: run it under `cmd /c start /affinity 0xF /b /wait bun scripts/perf-board-stress.ts ...` (4 cores):
 * every Panes process inherits the affinity.
 *
 * The pages are served from a tiny local server (no network): each has its own title, colour and a little text, so
 * cards have distinct pictures.
 *
 * A frame counts as dropped when it took longer than 17.5 ms (a 60 Hz refresh missed).
 */
import { spawn, spawnSync, type ChildProcess } from 'node:child_process'
import { cpSync, mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'

const argv = process.argv.slice(2)
const num = (name: string, def: number): number => {
  const i = argv.indexOf(`--${name}`)
  return i >= 0 ? Number(argv[i + 1]) : def
}
const str = (name: string): string | null => {
  const i = argv.indexOf(`--${name}`)
  return i >= 0 ? (argv[i + 1] ?? null) : null
}
const flag = (name: string): boolean => argv.includes(`--${name}`)
const TABS = num('tabs', 5000)
const START = num('start', 200)
const ADD = num('add', 10)
const EVERY = num('every', 5000)
const MAX_LOADED = num('max-loaded', 8)
const MINUTES = num('minutes', 0)
const PORT = num('port', 9471)
const ATTACH = flag('attach')
const KEEP = flag('keep')
const JSON_OUT = str('json')
const VITE_CONFIG = str('vite-config')
const HOLD = flag('hold')
const DEV_URL = str('dev-url')
const BUILD = flag('build')
const AI_MODELS = str('ai')
const CHROMIUM = (str('chromium') ?? '').split(' ').filter(Boolean)
const BACKGROUND = flag('background')
/** The links page (--background): link i of LINK_COLS columns, LINK_W x LINK_H px each from the top left. */
const LINK_COLS = 40
const LINK_W = 32
const LINK_H = 24

/**
 * One run at a time on this machine: a run with --build rewrites out/, which another run (or a second person's agent)
 * may be running from. The lock holds this run's pid; one left by a run that died is taken over.
 */
const LOCK = join(tmpdir(), 'panes-perf-board.lock')
function takeLock(): void {
  for (;;) {
    try {
      writeFileSync(LOCK, String(process.pid), { flag: 'wx' })
      return
    } catch {
      let alive = false
      try {
        const pid = Number(readFileSync(LOCK, 'utf8'))
        process.kill(pid, 0)
        alive = pid !== process.pid
      } catch {
        alive = false
      }
      if (!alive) {
        rmSync(LOCK, { force: true })
        continue
      }
      console.log('another board stress run is going: waiting for it')
      Bun.sleepSync(5000)
    }
  }
}
if (!ATTACH) takeLock()
process.on('exit', () => {
  try {
    if (readFileSync(LOCK, 'utf8') === String(process.pid)) rmSync(LOCK, { force: true })
  } catch {
    // not ours, or gone
  }
})
/** The interface page: the dev server's root, or index.html in a build. */
const isUi = (url: string): boolean =>
  /^http:\/\/localhost:\d+\/$/.test(url) || /^file:.*\/index\.html$/.test(url.split('#')[0])
const VIDEO = str('video')
const THROTTLE = num('throttle', 1)
const sleep = (ms: number): Promise<void> => new Promise((r) => setTimeout(r, ms))
const repo = resolve(import.meta.dir, '..')

// ---- the pages the tabs show ----
const pages = Bun.serve({
  port: 0,
  hostname: '127.0.0.1',
  fetch(req) {
    const path = new URL(req.url).pathname
    if (VIDEO && path === '/clip.mp4') return new Response(Bun.file(VIDEO))
    if (path === '/links') {
      const from = Number(new URL(req.url).searchParams.get('from')) || 0
      const n = Number(new URL(req.url).searchParams.get('n')) || 0
      const links = Array.from({ length: n }, (_, i) => {
        const x = (i % LINK_COLS) * LINK_W
        const y = Math.floor(i / LINK_COLS) * LINK_H
        return `<a href="/p/${from + i}" style="position:absolute;left:${x}px;top:${y}px;width:${LINK_W - 2}px;height:${LINK_H - 2}px;background:#ddd">${from + i}</a>`
      }).join('')
      return new Response(`<!doctype html><title>Links</title><body style="margin:0">${links}`, {
        headers: { 'content-type': 'text/html' }
      })
    }
    if (path === '/video')
      return new Response(
        `<!doctype html><title>Video</title><body style="margin:0;background:#000"><video src="/clip.mp4" autoplay loop playsinline style="width:100%"></video>`,
        { headers: { 'content-type': 'text/html' } }
      )
    const n = Number(path.split('/').pop()) || 0
    const hue = (n * 47) % 360
    const html = `<!doctype html><meta charset="utf-8"><title>Stress page ${n}</title>
<style>body{margin:0;font:16px system-ui;background:hsl(${hue} 60% 92%);color:#222}
header{height:64px;background:hsl(${hue} 55% 45%)}main{padding:24px}h1{margin:0 0 12px}
.b{height:120px;margin:12px 0;border-radius:12px;background:hsl(${(hue + 120) % 360} 50% 70%)}</style>
<header></header><main><h1>Stress page ${n}</h1><p>Lorem ipsum dolor sit amet, page ${n}.</p>
<div class="b"></div><p>Consectetur adipiscing elit.</p><div class="b"></div></main>`
    return new Response(html, { headers: { 'content-type': 'text/html' } })
  }
})
const pageUrl = (n: number): string => `http://127.0.0.1:${pages.port}/p/${n}`

// ---- start Panes ----
let dev: ChildProcess | null = null
let profile: string | null = null
async function waitForPort(ms: number): Promise<void> {
  const until = Date.now() + ms
  while (Date.now() < until) {
    try {
      const r = await fetch(`http://127.0.0.1:${PORT}/json`)
      const t = (await r.json()) as Array<{ type: string; url: string }>
      if (t.some((x) => x.type === 'page' && isUi(x.url))) return
    } catch {
      /* not up yet */
    }
    await sleep(500)
  }
  throw new Error(`no Panes interface on port ${PORT}`)
}
function stopDev(): void {
  if (dev?.pid) spawnSync('taskkill', ['/PID', String(dev.pid), '/T', '/F'], { stdio: 'ignore' })
  dev = null
}
function cleanup(): void {
  stopDev()
  pages.stop(true)
  if (profile && !KEEP) {
    // the processes may hold files a moment after they exit
    for (let i = 0; i < 10; i++) {
      try {
        rmSync(profile, { recursive: true, force: true })
        break
      } catch {
        Bun.sleepSync(500)
      }
    }
  }
}
for (const sig of ['SIGINT', 'SIGTERM'] as const)
  process.on(sig, () => {
    cleanup()
    process.exit(130)
  })

if (!ATTACH) {
  profile = mkdtempSync(join(tmpdir(), 'panes-stress-'))
  mkdirSync(profile, { recursive: true })
  // no welcome page; the board as the way to browse; the memory saver's cap
  writeFileSync(
    join(profile, 'settings.json'),
    JSON.stringify({
      onboarded: true,
      browseWith: 'canvas',
      memorySaver: MAX_LOADED > 0,
      maxLoadedTabs: MAX_LOADED,
      ...(AI_MODELS
        ? {
            aiModelsDir: AI_MODELS,
            ai: {
              enabled: true,
              localProvider: 'local',
              titles: true,
              filenames: true,
              grouping: true,
              canvas: true,
              semanticHistory: true,
              selectionAsk: true
            }
          }
        : {})
    })
  )
  if (AI_MODELS)
    cpSync(
      join(process.env.APPDATA ?? '', 'panes', 'ai', 'runtime'),
      join(profile, 'ai', 'runtime'),
      {
        recursive: true
      }
    )
  const env = {
    ...process.env,
    PANES_OFFSCREEN: '1',
    PANES_USERDATA: profile,
    REMOTE_DEBUGGING_PORT: String(PORT)
  }
  if (BUILD) {
    const b = spawnSync('bun', ['run', 'build:app'], { cwd: repo, stdio: 'ignore', shell: true })
    if (b.status !== 0) throw new Error('the build failed')
  }
  dev = BUILD
    ? spawn(
        join(repo, 'node_modules', 'electron', 'dist', 'electron.exe'),
        ['.', `--remote-debugging-port=${PORT}`, ...CHROMIUM],
        {
          cwd: repo,
          env,
          stdio: 'ignore'
        }
      )
    : DEV_URL
      ? spawn(
          join(repo, 'node_modules', 'electron', 'dist', 'electron.exe'),
          ['.', `--remote-debugging-port=${PORT}`],
          {
            cwd: repo,
            env: { ...env, ELECTRON_RENDERER_URL: DEV_URL },
            stdio: 'ignore'
          }
        )
      : spawn('bun', ['run', 'dev', ...(VITE_CONFIG ? ['--', '-c', VITE_CONFIG] : [])], {
          cwd: repo,
          env,
          stdio: 'ignore',
          shell: true
        })
  await waitForPort(180_000)
}

// ---- DevTools connections: the interface page, and the browser (process info) ----
interface Conn {
  send: (method: string, params?: Record<string, unknown>) => Promise<Record<string, unknown>>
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
      })
  }
}
const targets = (await (await fetch(`http://127.0.0.1:${PORT}/json`)).json()) as Array<{
  type: string
  url: string
  webSocketDebuggerUrl: string
}>
const uiTarget = targets.find((t) => t.type === 'page' && isUi(t.url))
if (!uiTarget) throw new Error('no interface page')
const ui = await connect(uiTarget.webSocketDebuggerUrl)
const version = (await (await fetch(`http://127.0.0.1:${PORT}/json/version`)).json()) as {
  webSocketDebuggerUrl: string
}
const browser = await connect(version.webSocketDebuggerUrl)
const evaluate = async <T>(expression: string): Promise<T> => {
  const r = (await ui.send('Runtime.evaluate', {
    expression,
    awaitPromise: true,
    returnByValue: true
  })) as {
    result?: { value: T }
    exceptionDetails?: unknown
  }
  if (r.exceptionDetails)
    throw new Error(`evaluate failed: ${JSON.stringify(r.exceptionDetails).slice(0, 300)}`)
  return r.result?.value as T
}
await ui.send('Performance.enable')
if (THROTTLE > 1) await ui.send('Emulation.setCPUThrottlingRate', { rate: THROTTLE })

// ---- the board ----
const onBoard = (): Promise<boolean> => evaluate('!!document.querySelector(".cv-board")')
async function openBoard(): Promise<void> {
  for (let i = 0; i < 240 && !(await onBoard()); i++) {
    if (i % 8 === 0)
      await evaluate(
        `[...document.querySelectorAll('button[aria-label="Canvas"]')].find((b) => b.offsetParent)?.click()`
      )
    await sleep(250)
  }
  if (!(await onBoard())) throw new Error('the board did not open')
}
try {
  await openBoard()
} catch (err) {
  // its own Panes must not outlive it (an orphan keeps the port, and the next run attaches to the wrong one)
  if (!ATTACH) cleanup()
  throw err
}
const size = await evaluate<{ w: number; h: number }>('({ w: innerWidth, h: innerHeight })')
const cx = Math.round(size.w / 2)
const cy = Math.round(size.h / 2)
const zoomNow = (): Promise<number> =>
  evaluate(
    `+((document.querySelector('.cv-board')?.style.transform ?? '').match(/scale\\(([^)]+)/) ?? [0, 1])[1]`
  )
/** Input as the hardware sends it: on a clock, not waiting for the page to take the last one. */
const fire = (params: Record<string, unknown>): void => {
  void ui.send('Input.dispatchMouseEvent', params)
}
const wheel = (o: Record<string, unknown>): void =>
  fire({ type: 'mouseWheel', x: cx, y: cy, deltaX: 0, deltaY: 0, ...o })
const pinch = (d: number): void => wheel({ deltaY: d, modifiers: 2 })

let tabCount = 0
async function addTabs(n: number): Promise<void> {
  if (BACKGROUND) return addInBackground(n)
  const urls = Array.from({ length: n }, (_, i) => pageUrl(tabCount + i))
  tabCount += n
  await evaluate(`(${JSON.stringify(urls)}).forEach((u) => window.api.createTab(u))`)
}

/** --background: a links page in a tab of its own, each link middle-clicked (a background tab each). */
let linksPage: Conn | null = null
async function addInBackground(n: number): Promise<void> {
  const url = `http://127.0.0.1:${pages.port}/links?from=${tabCount}&n=${n}`
  if (!linksPage) {
    await evaluate(`window.api.createTab(${JSON.stringify(url)})`)
    for (let i = 0; i < 40 && !linksPage; i++) {
      await sleep(250)
      const t = (
        (await (await fetch(`http://127.0.0.1:${PORT}/json`)).json()) as typeof targets
      ).find((x) => x.type === 'page' && x.url.includes('/links?'))
      if (t) linksPage = await connect(t.webSocketDebuggerUrl)
    }
    if (!linksPage) throw new Error('the links page did not open')
  } else await linksPage.send('Page.navigate', { url })
  await sleep(500)
  for (let i = 0; i < n; i++) {
    const x = (i % LINK_COLS) * LINK_W + LINK_W / 2
    const y = Math.floor(i / LINK_COLS) * LINK_H + LINK_H / 2
    for (const type of ['mousePressed', 'mouseReleased'])
      await linksPage.send('Input.dispatchMouseEvent', {
        type,
        x,
        y,
        button: 'middle',
        clickCount: 1
      })
  }
  tabCount += n
}
/** Back to the board: a new tab may have opened its preview. */
async function closePreview(): Promise<void> {
  if (!(await evaluate<boolean>('!!document.querySelector(".cv-expand")'))) return
  for (const type of ['keyDown', 'keyUp'] as const)
    await ui.send('Input.dispatchKeyEvent', {
      type,
      key: 'Escape',
      code: 'Escape',
      windowsVirtualKeyCode: 27
    })
  await sleep(500)
}

// ---- measuring ----
interface ProcSample {
  cpuMs: Record<string, number>
  memMb: Record<string, number>
}
/** Processes of this Panes: the main one (its debugging port on the command line) and its children, by kind. */
function processes(): ProcSample {
  const ps = `$m = Get-CimInstance Win32_Process -Filter "name='electron.exe'" | Where-Object { $_.CommandLine -match 'remote-debugging-port=${PORT}' -and $_.CommandLine -notmatch '--type=' } | Select-Object -First 1
if ($m) { Get-CimInstance Win32_Process | Where-Object { $_.ProcessId -eq $m.ProcessId -or $_.ParentProcessId -eq $m.ProcessId } | ForEach-Object { $t = if ($_.Name -ne 'electron.exe') { $_.Name -replace '\.exe$','' } elseif ($_.CommandLine -match '--type=([a-z-]+)') { $Matches[1] } else { 'browser' }; if ($_.CommandLine -match '--utility-sub-type=([A-Za-z.]+)') { $t = $t + ':' + ($Matches[1] -split '\\.')[-1] }; "$t|$([long]$_.PrivatePageCount)|$([long]$_.UserModeTime + [long]$_.KernelModeTime)" } }`
  const r = spawnSync('powershell', ['-NoProfile', '-Command', ps], { encoding: 'utf8' })
  const cpuMs: Record<string, number> = {}
  const memMb: Record<string, number> = {}
  for (const line of (r.stdout ?? '').split(/\r?\n/)) {
    const [kind, priv, cpu] = line.trim().split('|')
    if (!kind || priv === undefined) continue
    memMb[kind] = (memMb[kind] ?? 0) + Number(priv) / 1048576
    cpuMs[kind] = (cpuMs[kind] ?? 0) + Number(cpu) / 10_000
  }
  return { cpuMs, memMb }
}
const metrics = async (): Promise<Record<string, number>> =>
  Object.fromEntries(
    (
      (await ui.send('Performance.getMetrics')) as {
        metrics: Array<{ name: string; value: number }>
      }
    ).metrics.map((m) => [m.name, m.value])
  )
const pct = (s: number[], p: number): number =>
  s.length ? s[Math.min(s.length - 1, Math.floor(p * s.length))] : 0
const r1 = (n: number): number => Math.round(n * 10) / 10

interface Phase {
  name: string
  tabs: number
  cards: number
  zoomPct: number
  fps: number
  p50: number
  p95: number
  p99: number
  max: number
  dropped: number
  frames: number
  over50: number
  uiBusyPct: number
  scriptMs: number
  styleMs: number
  layoutMs: number
  cpuPct: Record<string, number>
  memMb: Record<string, number>
  heapMb: number
  nodes: number
}
const phases: Phase[] = []

async function measure(name: string, run: () => Promise<void>): Promise<Phase> {
  const p0 = processes()
  const m0 = await metrics()
  await evaluate(
    `(() => { window.__sf = []; let last = performance.now(); const tick = (t) => { if (!window.__sf) return; window.__sf.push(t - last); last = t; requestAnimationFrame(tick) }; requestAnimationFrame(tick) })()`
  )
  const t0 = performance.now()
  await run()
  await sleep(300)
  const f = await evaluate<number[]>(
    `(() => { const f = window.__sf.slice(1); window.__sf = null; return f })()`
  )
  const wall = performance.now() - t0
  const m1 = await metrics()
  const p1 = processes()
  const s = [...f].sort((a, b) => a - b)
  const d = (k: string): number => Math.round(((m1[k] ?? 0) - (m0[k] ?? 0)) * 1000)
  const cpuPct: Record<string, number> = {}
  for (const k of Object.keys(p1.cpuMs))
    cpuPct[k] = r1((((p1.cpuMs[k] ?? 0) - (p0.cpuMs[k] ?? 0)) / wall) * 100)
  const memMb: Record<string, number> = {}
  for (const [k, v] of Object.entries(p1.memMb)) memMb[k] = Math.round(v)
  const ph: Phase = {
    name,
    tabs: tabCount,
    cards: await evaluate<number>('document.querySelectorAll(".cv-card").length'),
    zoomPct: r1((await zoomNow()) * 100),
    fps: r1(f.length / (wall / 1000)),
    p50: r1(pct(s, 0.5)),
    p95: r1(pct(s, 0.95)),
    p99: r1(pct(s, 0.99)),
    max: r1(s[s.length - 1] ?? 0),
    dropped: f.filter((x) => x > 17.5).length,
    frames: f.length,
    over50: f.filter((x) => x > 50).length,
    uiBusyPct: r1((d('TaskDuration') / wall) * 100),
    scriptMs: d('ScriptDuration'),
    styleMs: d('RecalcStyleDuration'),
    layoutMs: d('LayoutDuration'),
    cpuPct,
    memMb,
    heapMb: Math.round((m1['JSHeapUsedSize'] ?? 0) / 1048576),
    nodes: m1['Nodes'] ?? 0
  }
  phases.push(ph)
  const cpu = Object.entries(cpuPct)
    .filter(([, v]) => v >= 1)
    .sort((a, b) => b[1] - a[1])
    .map(([k, v]) => `${k} ${v}%`)
    .join(', ')
  const mem = Object.entries(memMb)
    .sort((a, b) => b[1] - a[1])
    .map(([k, v]) => `${k} ${v}`)
    .join(', ')
  console.log(
    `${name.padEnd(24)} tabs ${String(ph.tabs).padStart(4)} cards ${String(ph.cards).padStart(4)} zoom ${String(ph.zoomPct).padStart(5)}% | ` +
      `${String(ph.fps).padStart(4)} fps, dropped ${ph.dropped}/${ph.frames}, >50ms ${ph.over50}, p95 ${ph.p95} max ${ph.max} | ` +
      `ui busy ${ph.uiBusyPct}% (js ${ph.scriptMs} style ${ph.styleMs} layout ${ph.layoutMs}) | cpu ${cpu} | MB ${mem} | heap ${ph.heapMb} nodes ${ph.nodes}`
  )
  return ph
}

const steps =
  (n: number, ms: number, f: (i: number) => void): (() => Promise<void>) =>
  async () => {
    for (let i = 0; i < n; i++) {
      f(i)
      await sleep(ms)
    }
  }
/** Pinch until the zoom stops changing (at a limit). */
async function pinchToLimit(d: number): Promise<void> {
  let last = -1
  for (let i = 0; i < 400; i++) {
    pinch(d)
    await sleep(16)
    if (i % 15 === 14) {
      const k = await zoomNow()
      if (Math.abs(k - last) < 1e-4) return
      last = k
    }
  }
}
async function hover(): Promise<void> {
  for (let i = 0; i < 90; i++) {
    const x = Math.round(size.w * 0.15 + (size.w * 0.7 * i) / 90)
    const y = Math.round(size.h * 0.3 + Math.sin(i / 7) * size.h * 0.2)
    fire({ type: 'mouseMoved', x, y })
    await sleep(16)
  }
}
async function openOne(): Promise<void> {
  const at = await evaluate<{ x: number; y: number } | null>(
    `(() => { const c = [...document.querySelectorAll('.cv-card.k-page')].find((e) => { const r = e.getBoundingClientRect(); return r.width > 30 && r.top > 80 && r.left > 40 && r.bottom < innerHeight - 100 && r.right < innerWidth - 40 }); if (!c) return null; const r = c.getBoundingClientRect(); return { x: Math.round(r.left + r.width / 2), y: Math.round(r.top + r.height / 2) } })()`
  )
  if (!at) return
  fire({ type: 'mouseMoved', x: at.x, y: at.y })
  await sleep(100)
  for (const type of ['mousePressed', 'mouseReleased'])
    await ui.send('Input.dispatchMouseEvent', {
      type,
      x: at.x,
      y: at.y,
      button: 'left',
      clickCount: 1
    })
  await sleep(60)
  for (const type of ['mousePressed', 'mouseReleased'])
    await ui.send('Input.dispatchMouseEvent', {
      type,
      x: at.x,
      y: at.y,
      button: 'left',
      clickCount: 2
    })
  await sleep(1200)
  await closePreview()
  await sleep(600)
}

/** One round of everything, measured phase by phase. */
async function round(): Promise<void> {
  await closePreview()
  await measure('zoom in to max (slow)', () => pinchToLimit(-3))
  await measure(
    'pan slow @max',
    steps(90, 16, (i) => wheel({ deltaX: i < 45 ? 4 : -4, deltaY: 2 }))
  )
  await measure(
    'pan fast @max',
    steps(90, 16, (i) => wheel({ deltaX: i < 45 ? 45 : -45, deltaY: i % 20 < 10 ? 30 : -30 }))
  )
  await measure('zoom out to min (fast)', () => pinchToLimit(12))
  await measure(
    'pan slow @min',
    steps(90, 16, (i) => wheel({ deltaX: i < 45 ? 4 : -4, deltaY: 2 }))
  )
  await measure(
    'pan fast @min',
    steps(90, 16, (i) => wheel({ deltaX: i < 45 ? 60 : -60, deltaY: i % 20 < 10 ? 40 : -40 }))
  )
  await measure(
    'notches in',
    steps(8, 90, () => pinch(-100))
  )
  await measure('hover', hover)
  await measure('open and close', openOne)
  await measure(
    'notches out',
    steps(8, 90, () => pinch(100))
  )
  await measure(
    'pinch in/out (fast)',
    steps(120, 16, (i) => pinch(i < 60 ? -10 : 10))
  )
  await measure('idle', () => sleep(2000))
}

// ---- the run ----
const began = Date.now()
try {
  console.log(
    `board stress: up to ${TABS} tabs, +${ADD} every ${EVERY} ms, at most ${MAX_LOADED || 'unlimited'} loaded; ${size.w}x${size.h}` +
      `${VIDEO ? ', a video playing' : ''}${AI_MODELS ? ', local AI on' : ''}${THROTTLE > 1 ? `, interface CPU /${THROTTLE}` : ''}`
  )
  if (VIDEO) {
    await evaluate(
      `window.api.createTab(${JSON.stringify(`http://127.0.0.1:${pages.port}/video`)})`
    )
    // tabs need a gesture to play with sound: play it as a click would
    let playing = false
    for (let i = 0; i < 40 && !playing; i++) {
      await sleep(500)
      const t = (
        (await (await fetch(`http://127.0.0.1:${PORT}/json`)).json()) as typeof targets
      ).find((x) => x.type === 'page' && x.url.endsWith('/video'))
      if (!t) continue
      const v = await connect(t.webSocketDebuggerUrl)
      const r = (await v.send('Runtime.evaluate', {
        expression: `(async () => { const v = document.querySelector('video'); await v.play(); return !v.paused })()`,
        awaitPromise: true,
        returnByValue: true,
        userGesture: true
      })) as { result?: { value?: boolean } }
      playing = r.result?.value === true
    }
    console.log(playing ? 'video playing' : 'video did not start')
    await closePreview()
  }
  // in small bursts: each new tab loads before the memory saver lets it go
  for (let n = 0; n < START; n += 10) {
    await addTabs(Math.min(10, START - n))
    await sleep(1000)
  }
  await sleep(3000)
  await closePreview()
  if (HOLD) {
    console.log(
      `holding: ${tabCount} tabs, DevTools port ${PORT}${profile ? `, profile ${profile}` : ''}`
    )
    await new Promise(() => undefined)
  }
  // tabs arrive on a clock of their own while the gestures run
  let adding = true
  const adder = (async () => {
    while (adding && tabCount < TABS) {
      await sleep(EVERY)
      if (adding) await addTabs(Math.min(ADD, TABS - tabCount))
    }
  })()
  while (tabCount < TABS && (!MINUTES || Date.now() - began < MINUTES * 60_000)) await round()
  adding = false
  await adder
  await round() // at the full count
} finally {
  if (JSON_OUT) writeFileSync(JSON_OUT, JSON.stringify({ args: argv, phases }, null, 2))
  const all = phases.filter((p) => p.name !== 'idle')
  const worst = [...all].sort((a, b) => a.fps - b.fps).slice(0, 5)
  console.log('\nworst phases:')
  for (const p of worst)
    console.log(
      `  ${p.name} @ ${p.tabs} tabs: ${p.fps} fps, dropped ${p.dropped}/${p.frames}, max ${p.max} ms`
    )
  const dropped = all.reduce((a, p) => a + p.dropped, 0)
  const frames = all.reduce((a, p) => a + p.frames, 0)
  console.log(
    `dropped frames overall: ${dropped}/${frames} (${r1((dropped / Math.max(1, frames)) * 100)}%)`
  )
  if (!ATTACH) cleanup()
  else pages.stop(true)
}
process.exit(0)
