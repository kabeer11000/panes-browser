// Is the camera really mirrored? shared/cameraMirror.ts's shim, run in a page, over a stand-in camera whose left half
// is red and right half blue: mirrored, the page must see blue on its left; with the setting off, red. Also checks the
// mirrored track answers getSettings as the camera and stops the camera when stopped.
// Build the shim first:  bun build src/shared/cameraMirror.ts --format=esm --outfile=<dir>/cameraMirror.js
// then:                  node_modules/.bin/electron experiments/camera-mirror/check.js <dir>/cameraMirror.js
const { app, BrowserWindow } = require('electron')
const { readFileSync } = require('fs')
const http = require('http')
const shimSrc = readFileSync(process.argv[process.argv.length - 1], 'utf8').replace(
  /^export\s*\{[^}]*\};?\s*$/m,
  ''
)
setTimeout(() => {
  console.log('{"timeout":true}')
  app.quit()
}, 30000)
app.whenReady().then(async () => {
  const w = new BrowserWindow({
    show: true,
    x: -3000,
    y: 0,
    width: 400,
    height: 300,
    webPreferences: { backgroundThrottling: false }
  })
  const srv = http.createServer((_q, res) => res.end('<body>')).listen(0)
  await new Promise((r) => srv.once('listening', r))
  await w.loadURL(`http://127.0.0.1:${srv.address().port}/`)
  const run = (mirrorOn) =>
    w.webContents.executeJavaScript(`(async () => {
      // the stand-in camera: red on the left, blue on the right
      const src = document.createElement('canvas'); src.width = 320; src.height = 240
      const sg = src.getContext('2d'); sg.fillStyle = 'red'; sg.fillRect(0, 0, 160, 240); sg.fillStyle = 'blue'; sg.fillRect(160, 0, 160, 240)
      setInterval(() => { sg.fillStyle = 'red'; sg.fillRect(0, 0, 1, 1) }, 30) // keeps frames coming
      let cameraTrack = null
      MediaDevices.prototype.getUserMedia = async () => { const s = src.captureStream(30); cameraTrack = s.getVideoTracks()[0]; return s }
      ${shimSrc}
      mirrorShim({ mirror: async () => ${mirrorOn} })
      const stream = await navigator.mediaDevices.getUserMedia({ video: true })
      const track = stream.getVideoTracks()[0]
      const v = document.createElement('video'); v.muted = true; v.srcObject = stream
      await Promise.race([v.play(), new Promise((r) => setTimeout(r, 3000))])
      await new Promise((r) => setTimeout(r, 500))
      const c = document.createElement('canvas'); c.width = 320; c.height = 240
      const g = c.getContext('2d'); g.drawImage(v, 0, 0, 320, 240)
      const at = (x) => { const d = g.getImageData(x, 120, 1, 1).data; return d[0] > 150 && d[2] < 100 ? 'red' : d[2] > 150 && d[0] < 100 ? 'blue' : 'rgb(' + d[0] + ',' + d[1] + ',' + d[2] + ')' }
      const out = { left: at(40), right: at(280), sameTrack: track === cameraTrack, width: track.getSettings().width ?? null }
      track.stop()
      out.cameraAfterStop = cameraTrack.readyState
      return out
    })()`)
  console.log('mirror on: ', JSON.stringify(await run(true)))
  await w.loadURL(`http://127.0.0.1:${srv.address().port}/`)
  console.log('mirror off:', JSON.stringify(await run(false)))
  app.quit()
})
