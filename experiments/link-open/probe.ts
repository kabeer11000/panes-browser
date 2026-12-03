/**
 * Where tabs opened from a page's links land (main/tabs/events.ts openLink, nearOpener): middle-clicks two links on a
 * page and opens a third from the right-click menu, then reads the tab order from the sidebar. Expected: the three
 * right after the page, in the order opened, before a tab that was already after it.
 *
 *   PANES_OFFSCREEN=pages REMOTE_DEBUGGING_PORT=9471 bun run dev    (a scratch PANES_USERDATA, browseWith "tabs")
 *   bun experiments/link-open/probe.ts [--port 9471]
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
  fetch(req) {
    const p = new URL(req.url).pathname
    if (p === '/links')
      return new Response(
        `<!doctype html><title>Links</title><body style="margin:0">` +
          [1, 2, 3]
            .map((n) => `<a href="/l${n}" style="display:block;height:40px">link ${n}</a>`)
            .join(''),
        { headers: { 'content-type': 'text/html' } }
      )
    return new Response(`<!doctype html><title>${p.slice(1)}</title>${p}`, {
      headers: { 'content-type': 'text/html' }
    })
  }
})
const base = `http://127.0.0.1:${srv.port}`
const ui = await connect(
  (await list()).find((t) => t.type === 'page' && /^http:\/\/localhost:\d+\/$/.test(t.url))!
    .webSocketDebuggerUrl
)
const titleOf = `(id) => document.querySelector('[data-tab-id="' + id + '"]')?.textContent?.trim().slice(0, 20)`
const order = (): Promise<string[]> =>
  ui.ev(
    `(() => { const seen = new Set(); return [...document.querySelectorAll('[data-tab-id]')].map((e) => e.getAttribute('data-tab-id')).filter((id) => !seen.has(id) && seen.add(id)).map((id) => (${titleOf})(id) || id) })()`
  )
await ui.ev(`window.api.createTab('${base}/links')`)
await sleep(1500)
await ui.ev(`window.api.createTab('${base}/other')`)
await sleep(1500)
const links = (await list()).find((t) => t.url === `${base}/links`)
if (!links) throw new Error('no links page')
const pg = await connect(links.webSocketDebuggerUrl)
console.log('before:', (await order()).join(' | '))
for (const y of [20, 60]) {
  for (const type of ['mousePressed', 'mouseReleased'])
    await pg.send('Input.dispatchMouseEvent', { type, x: 30, y, button: 'middle', clickCount: 1 })
  await sleep(600)
}
// the third from the right-click menu: Panes' own menu view, its "Open link in new tab" item
for (const type of ['mousePressed', 'mouseReleased'])
  await pg.send('Input.dispatchMouseEvent', { type, x: 30, y: 100, button: 'right', clickCount: 1 })
await sleep(800)
const menuT = (await list()).find((t) => /menu\.html/.test(t.url))
const menu = await connect(menuT!.webSocketDebuggerUrl)
const picked = await menu.ev(
  `(() => { const b = [...document.querySelectorAll('.cv-ctx button, .cv-ctx [role=menuitem]')].find((x) => /new tab|new card/i.test(x.textContent)); if (!b) return [...document.querySelectorAll('.cv-ctx button, .cv-ctx [role=menuitem]')].map(x => x.textContent).join(' / '); b.click(); return 'clicked ' + b.textContent })()`
)
console.log('menu:', picked)
await sleep(1500)
console.log('after: ', (await order()).join(' | '))
srv.stop(true)
process.exit(0)
