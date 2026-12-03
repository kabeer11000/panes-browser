const { app, BrowserWindow } = require('electron')
app.commandLine.appendSwitch('enable-features', 'BackForwardCache')
app.commandLine.appendSwitch('disable-features', 'BackForwardCacheMemoryControls')
const http = require('http')
const hits = {}
const srv = http
  .createServer((req, res) => {
    hits[req.url] = (hits[req.url] || 0) + 1
    res.setHeader('content-type', 'text/html')
    res.setHeader('cache-control', 'no-cache')
    setTimeout(
      () =>
        res.end(
          `<html><body><script>window.addEventListener('pageshow', e => { window.__persisted = e.persisted })</script>page ${req.url}</body></html>`
        ),
      300
    )
  })
  .listen(0, async () => {
    await app.whenReady()
    const port = srv.address().port
    const w = new BrowserWindow({ show: false })
    await w.loadURL(`http://127.0.0.1:${port}/a`)
    await w.webContents.executeJavaScript(`window.__mark = 42`)
    await w.loadURL(`http://127.0.0.1:${port}/b`)
    const t = Date.now()
    const done = new Promise((r) => w.webContents.once('did-navigate', r))
    w.webContents.navigationHistory.goBack()
    await done
    for (let i = 0; i < 50; i++) {
      if (
        (await w.webContents.executeJavaScript('document.readyState')) === 'complete' &&
        (await w.webContents.executeJavaScript('location.pathname')) === '/a'
      )
        break
      await new Promise((r) => setTimeout(r, 20))
    }
    const r = await w.webContents.executeJavaScript(
      `({ mark: String(window.__mark), persisted: window.__persisted, path: location.pathname })`
    )
    console.log(
      process.env.LABEL,
      'back ms',
      Date.now() - t,
      JSON.stringify(r),
      'hits',
      JSON.stringify(hits)
    )
    app.quit()
  })
