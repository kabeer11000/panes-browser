/**
 * A page that dies out of sight (its renderer killed while the person is away) sleeps instead of showing the crash
 * page, and loads again when shown. Two tabs: the first, in the background, has its renderer crashed; it must come
 * back unloaded (no crash page), then load its own address when picked.
 *
 *   PANES_OFFSCREEN=pages PANES_USERDATA=<scratch> REMOTE_DEBUGGING_PORT=9471 bun run dev
 *   bun experiments/crash-away/probe.ts [--port 9471]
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
    (await send('Runtime.evaluate', { expression, returnByValue: true, awaitPromise: true })).result?.value
  return { send, ev }
}
const srv = Bun.serve({
  port: 0,
  fetch: (r) =>
    new Response(`<!doctype html><title>${new URL(r.url).pathname.slice(1)}</title>page`, {
      headers: { 'content-type': 'text/html' }
    })
})
const base = `http://127.0.0.1:${srv.port}`
const ui = await connect(
  (await list()).find((t) => t.type === 'page' && /^http:\/\/localhost:\d+\/$/.test(t.url))!.webSocketDebuggerUrl
)
await ui.ev(`window.__st = null; window.api.onState((s) => (window.__st = s)); 0`)
await ui.ev(`window.api.createTab('${base}/away')`)
await sleep(2000)
await ui.ev(`window.api.createTab('${base}/here')`)
await sleep(2000)
const tabOf = (title: string): Promise<any> =>
  ui.ev(`(() => { const t = (window.__st?.tabs ?? []).find((t) => t.title === '${title}' || (t.url || '').endsWith('/${title}')); return t && { id: t.id, unloaded: t.unloaded, url: t.url, active: t.id === window.__st.activeId } })()`)
console.log('before:', await tabOf('away'))
const away = await connect((await list()).find((t) => t.url === `${base}/away`)!.webSocketDebuggerUrl)
void away.send('Page.crash')
await sleep(1500)
const after = await tabOf('away')
const crashPage = (await list()).some((t) => /error/i.test(t.url) && t.url.includes('away'))
console.log('after the crash:', after, 'crash page:', crashPage)
await ui.ev(`window.api.activateTab(${after.id})`)
await sleep(2000)
const back = await tabOf('away')
const live = (await list()).some((t) => t.url === `${base}/away`)
console.log('picked:', back, 'page live again:', live)
const ok = after.unloaded === true && !crashPage && live && back.unloaded === false
console.log(ok ? 'PASS' : 'FAIL')
srv.stop(true)
process.exit(ok ? 0 : 1)
