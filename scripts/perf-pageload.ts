/**
 * How soon a page shows after you ask for it, with and without "Preload pages" (Settings, Performance): the time from
 * a click on a link (after the pointer has rested on it, as a person's does) and from Enter in the address bar to the
 * new page's first contentful paint, on real sites. Each trial uses a site not connected to before in the run, and
 * the two settings alternate, so warm connections and the order do not decide the result.
 *
 * Usage (bun), against a Panes started with a debugging port (see scripts/perf-report.ts), ideally a test copy on its
 * own data folder rather than the one you browse with (it opens and closes tabs and flips the setting):
 *
 *   PANES_USERDATA=<temp dir> PANES_OFFSCREEN=1 REMOTE_DEBUGGING_PORT=9333 bun run dev
 *   bun scripts/perf-pageload.ts 9333 [--rounds 3] [--hover 300] [--link cross|same] [--json]
 *
 * `port`     the remote debugging port (default 9222)
 * --rounds   trials per setting for each kind of test (default 3); each needs a site of its own, so at most 6
 * --hover    how long the pointer rests on a link before the click, in ms (default 300)
 * --link     cross: links to another site (what connecting early helps); same: links within the site (already
 *            connected: a control, it should show no difference). Default cross.
 *
 * The setting is put back as it was at the end. The address bar test does what the address bar does: it sends the
 * pick (window.api.preconnect, as the palette does once the pick settles), waits as long as typing the rest would
 * take, and opens it (window.api.navigate, as Enter does). The page's HTTP cache is off for the measured tab, so a
 * cached page does not hide the network.
 *
 * Caveats: real sites vary from run to run (use several rounds and look at the medians), and a site connected to
 * before the run (another tab, an earlier run within a few minutes) has a warm connection either way.
 */

const args = process.argv.slice(2)
const port = Number(args.find((a) => /^\d+$/.test(a)) ?? 9222)
const opt = (name: string, def: string): string => {
  const i = args.indexOf(`--${name}`)
  return i >= 0 && args[i + 1] ? args[i + 1] : def
}
const rounds = Math.min(6, Math.max(1, Number(opt('rounds', '3')) || 3))
const hoverMs = Number(opt('hover', '300')) || 300
const linkKind = opt('link', 'cross') === 'same' ? 'same' : 'cross'
const asJson = args.includes('--json')
const sleep = (ms: number): Promise<void> => new Promise((r) => setTimeout(r, ms))

/** Pages full of links: to other sites (news, link aggregators) and within themselves. */
const LINK_PAGES = [
  'https://news.ycombinator.com',
  'https://lobste.rs',
  'https://en.wikipedia.org/wiki/Web_browser',
  'https://github.com/trending',
  'https://developer.mozilla.org/en-US/',
  'https://www.bbc.com/news'
]

/** Sites typed into the address bar: one per trial, so none is warm from an earlier one. */
const TYPED_SITES = [
  'https://www.wikipedia.org',
  'https://www.rust-lang.org',
  'https://www.python.org',
  'https://go.dev',
  'https://www.debian.org',
  'https://www.mozilla.org',
  'https://www.w3.org',
  'https://www.apache.org',
  'https://nodejs.org',
  'https://www.gnu.org',
  'https://www.kernel.org',
  'https://www.postgresql.org'
]

interface Target {
  id: string
  type: string
  url: string
  webSocketDebuggerUrl: string
}
const targets = async (): Promise<Target[]> =>
  (await (await fetch(`http://127.0.0.1:${port}/json`)).json()) as Target[]

type Send = (method: string, params?: Record<string, unknown>) => Promise<unknown>
interface Conn {
  send: Send
  /** Evaluate an expression in the page (promises awaited), its value returned. */
  run: (expression: string) => Promise<unknown>
  close: () => void
}

function connect(url: string): Promise<Conn> {
  const ws = new WebSocket(url)
  let nextId = 1
  const waiting = new Map<number, (v: unknown) => void>()
  ws.onmessage = (ev) => {
    const msg = JSON.parse(String(ev.data))
    if (msg.id) waiting.get(msg.id)?.(msg.error ? null : msg.result)
  }
  const send: Send = (method, params = {}) =>
    new Promise((res) => {
      const id = nextId++
      waiting.set(id, res)
      ws.send(JSON.stringify({ id, method, params }))
      setTimeout(() => res(null), 15_000) // a page torn down mid-call
    })
  const run = async (expression: string): Promise<unknown> => {
    const r = (await send('Runtime.evaluate', {
      expression,
      awaitPromise: true,
      returnByValue: true
    })) as { result?: { value?: unknown } } | null
    return r?.result?.value
  }
  return new Promise((resolve, reject) => {
    ws.onerror = () => reject(new Error(`cannot reach ${url}`))
    ws.onopen = () => resolve({ send, run, close: () => ws.close() })
  })
}

/** The interface: the dev server's root, or index.html in a built copy. */
async function ui(): Promise<Conn> {
  const t = (await targets()).find(
    (x) =>
      x.type === 'page' &&
      /^(https?:\/\/localhost:\d+\/?|file:.*\/index\.html)$/.test(x.url.split('#')[0])
  )
  if (!t) throw new Error(`no interface page on port ${port}`)
  return connect(t.webSocketDebuggerUrl)
}

/** Wait for a page target not seen before whose address passes `match`. */
async function newTarget(seen: Set<string>, match: (url: string) => boolean): Promise<Target> {
  for (let i = 0; i < 100; i++) {
    const t = (await targets()).find((x) => x.type === 'page' && !seen.has(x.id) && match(x.url))
    if (t) return t
    await sleep(200)
  }
  throw new Error('the new tab never showed up over the debugging port')
}

const FCP_SINCE = (from: string): string => `(() => {
  if (location.href === ${JSON.stringify(from)}) return null
  const p = performance.getEntriesByName('first-contentful-paint')[0]
  return p ? performance.timeOrigin + p.startTime : null
})()`

/** Poll the tab until its new page has painted; the paint's wall-clock time (ms since epoch), or null. */
async function paintedAt(page: Conn, from: string): Promise<number | null> {
  for (let i = 0; i < 200; i++) {
    const at = await page.run(FCP_SINCE(from))
    if (typeof at === 'number') return at
    await sleep(100)
  }
  return null
}

const panes = await ui()
const closeActive = (): Promise<unknown> =>
  panes.run(
    `window.api.getState().then((d) => d.state.activeId != null && window.api.closeTab(d.state.activeId))`
  )

// the setting, through Panes' own settings page (the interface has no setter)
const seen = new Set((await targets()).map((t) => t.id))
await panes.run(`window.api.createTab('panes://settings')`)
const settingsTarget = await newTarget(seen, (u) => u.startsWith('panes://settings'))
seen.add(settingsTarget.id)
const settingsPage = await connect(settingsTarget.webSocketDebuggerUrl)
await sleep(1000)
const before = (await settingsPage.run(
  `window.panesInternal.getSettings().then((s) => s.preloadPages)`
)) as boolean | undefined
const setPreload = (on: boolean): Promise<unknown> =>
  settingsPage.run(`window.panesInternal.setSettings({ preloadPages: ${on} })`)

const used = new Set<string>()
const results: Record<'click' | 'enter', Record<'on' | 'off', number[]>> = {
  click: { on: [], off: [] },
  enter: { on: [], off: [] }
}

/** One click trial: open a page, rest the pointer on a link to a site not used yet, click, time to first paint. */
async function clickTrial(page: string, on: boolean): Promise<number | null> {
  await setPreload(on)
  await panes.run(`window.api.createTab(${JSON.stringify(page)})`)
  const host = new URL(page).hostname
  const t = await newTarget(seen, (u) => {
    try {
      return new URL(u).hostname === host
    } catch {
      return false
    }
  })
  seen.add(t.id)
  const tab = await connect(t.webSocketDebuggerUrl)
  try {
    await tab.send('Network.enable')
    await tab.send('Network.setCacheDisabled', { cacheDisabled: true })
    for (let i = 0; i < 100 && (await tab.run('document.readyState')) !== 'complete'; i++)
      await sleep(200)
    await sleep(1000)
    const link = (await tab.run(`(() => {
      const used = new Set(${JSON.stringify([...used])})
      for (const a of document.querySelectorAll('a[href]')) {
        if (a.target && a.target !== '_self') continue
        let u; try { u = new URL(a.href) } catch { continue }
        if (!/^https?:$/.test(u.protocol) || u.hash && u.pathname === location.pathname) continue
        const same = u.origin === location.origin
        if (${linkKind === 'same'} !== same || used.has(same ? u.href : u.origin)) continue
        const r = a.getBoundingClientRect()
        if (r.width < 4 || r.height < 4 || r.top < 0 || r.left < 0 || r.bottom > innerHeight || r.right > innerWidth) continue
        return { x: r.left + r.width / 2, y: r.top + r.height / 2, href: u.href, key: same ? u.href : u.origin }
      }
      return null
    })()`)) as { x: number; y: number; href: string; key: string } | null
    if (!link) return null
    used.add(link.key)
    const from = (await tab.run('location.href')) as string
    await tab.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: link.x, y: link.y })
    await sleep(hoverMs)
    const t0 = Date.now()
    for (const type of ['mousePressed', 'mouseReleased'])
      await tab.send('Input.dispatchMouseEvent', {
        type,
        x: link.x,
        y: link.y,
        button: 'left',
        clickCount: 1
      })
    const at = await paintedAt(tab, from)
    return at === null ? null : Math.round(at - t0)
  } finally {
    tab.close()
    await closeActive()
  }
}

/** One address bar trial: the pick sent as it settles, a moment of typing, then Enter. */
async function enterTrial(site: string, on: boolean): Promise<number | null> {
  await setPreload(on)
  const start = 'about:blank#panes-perf-pageload'
  await panes.run(`window.api.createTab(${JSON.stringify(start)})`)
  const t = await newTarget(seen, (u) => u === start || u === 'about:blank')
  seen.add(t.id)
  const tab = await connect(t.webSocketDebuggerUrl)
  try {
    await tab.send('Network.enable')
    await tab.send('Network.setCacheDisabled', { cacheDisabled: true })
    await sleep(500)
    const from = (await tab.run('location.href')) as string
    await panes.run(`window.api.preconnect(${JSON.stringify(site)})`)
    await sleep(600) // the rest of the typing, after the pick settled on the site
    const t0 = Date.now()
    await panes.run(`window.api.navigate(${JSON.stringify(site)})`)
    const at = await paintedAt(tab, from)
    return at === null ? null : Math.round(at - t0)
  } finally {
    tab.close()
    await closeActive()
  }
}

try {
  let p = 0
  for (let r = 0; r < rounds; r++) {
    // on, off in turn, starting with the other one each round
    for (const on of r % 2 === 0 ? [true, false] : [false, true]) {
      const ms = await clickTrial(LINK_PAGES[p++ % LINK_PAGES.length], on)
      if (ms !== null) results.click[on ? 'on' : 'off'].push(ms)
      if (!asJson) console.error(`click, preload ${on ? 'on ' : 'off'}: ${ms ?? 'no link or paint'} ms`)
    }
  }
  let s = 0
  for (let r = 0; r < rounds; r++) {
    for (const on of r % 2 === 0 ? [true, false] : [false, true]) {
      const ms = await enterTrial(TYPED_SITES[s++ % TYPED_SITES.length], on)
      if (ms !== null) results.enter[on ? 'on' : 'off'].push(ms)
      if (!asJson) console.error(`enter, preload ${on ? 'on ' : 'off'}: ${ms ?? 'no paint'} ms`)
    }
  }
} finally {
  if (typeof before === 'boolean') await setPreload(before)
  settingsPage.close()
  await panes.run(
    `window.api.getState().then((d) => { const t = d.state.tabs.find((x) => x.url.startsWith('panes://settings')); if (t) window.api.closeTab(t.id) })`
  )
  panes.close()
}

const median = (v: number[]): number | null => {
  if (v.length === 0) return null
  const s = [...v].sort((a, b) => a - b)
  return s[Math.floor(s.length / 2)]
}
if (asJson) console.log(JSON.stringify({ link: linkKind, hoverMs, rounds, results }))
else
  for (const kind of ['click', 'enter'] as const) {
    const on = median(results[kind].on)
    const off = median(results[kind].off)
    const label = kind === 'click' ? `click (${linkKind}-site link)` : 'enter (address bar)'
    console.log(
      `${label.padEnd(28)} to first paint, median: preload on ${on ?? '-'} ms, off ${off ?? '-'} ms` +
        (on !== null && off !== null ? `  (${off - on} ms sooner)` : '')
    )
  }
