const { app, BrowserWindow, session } = require('electron')
const http = require('http')
const hits = {}
const srv = http
  .createServer((req, res) => {
    hits[req.url] = (hits[req.url] || 0) + 1
    console.log('HIT', req.url, req.headers['sec-purpose'] || '')
    res.setHeader('content-type', 'text/html')
    res.setHeader('cache-control', process.env.CC || 'no-cache')
    setTimeout(
      () =>
        res.end(`<html><head></head><body><a id=l href="/b">b</a> page ${req.url}</body></html>`),
      300
    )
  })
  .listen(0, async () => {
    await app.whenReady()
    const port = srv.address().port
    const w = new BrowserWindow({ show: false, webPreferences: { partition: 'persist:pf' } })
    await w.loadURL(`http://127.0.0.1:${port}/a`)
    await w.webContents
      .executeJavaScript(
        `new Promise(r => { const l = document.createElement('link'); l.rel='prefetch'; l.href='/b'; l.onload=()=>r('loaded'); l.onerror=()=>r('err'); document.head.appendChild(l) })`
      )
      .then(console.log)
    const t = Date.now()
    await w.loadURL(`http://127.0.0.1:${port}/b`)
    console.log('nav ms', Date.now() - t, 'hits', JSON.stringify(hits))
    // click path too
    await w.loadURL(`http://127.0.0.1:${port}/a`)
    await w.webContents.executeJavaScript(
      `new Promise(r => { const l = document.createElement('link'); l.rel='prefetch'; l.href='/c'; l.onload=()=>r('loaded'); document.head.appendChild(l) })`
    )
    const t2 = Date.now()
    const done = new Promise((r) => w.webContents.once('did-finish-load', r))
    await w.webContents.executeJavaScript(`location.href='/c'`)
    await done
    console.log('click nav ms', Date.now() - t2, 'hits', JSON.stringify(hits))
    app.quit()
  })
