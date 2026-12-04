/** The shared spaces' link preview picture (share/web/static/og.png, 1200x630): bun scripts/share-og.ts */
import { createCanvas } from '@napi-rs/canvas'
import { writeFileSync } from 'fs'
const W = 1200,
  H = 630
const c = createCanvas(W, H)
const g = c.getContext('2d')
g.fillStyle = '#121218'
g.fillRect(0, 0, W, H)
// soft colour light, as the board's glow
for (const [x, y, r, col] of [
  [180, 120, 520, 'rgba(122,162,255,0.38)'],
  [1040, 160, 480, 'rgba(199,125,255,0.32)'],
  [900, 620, 520, 'rgba(255,126,182,0.26)'],
  [260, 640, 420, 'rgba(255,179,107,0.18)']
] as const) {
  const gr = g.createRadialGradient(x, y, 0, x, y, r)
  gr.addColorStop(0, col)
  gr.addColorStop(1, 'rgba(0,0,0,0)')
  g.fillStyle = gr
  g.fillRect(0, 0, W, H)
}
// a few cards, as on a shared board
const card = (x: number, y: number, w: number, h: number, a: number): void => {
  g.save()
  g.translate(x + w / 2, y + h / 2)
  g.rotate(a)
  g.translate(-w / 2, -h / 2)
  g.shadowColor = 'rgba(0,0,0,0.45)'
  g.shadowBlur = 40
  g.shadowOffsetY = 14
  g.fillStyle = 'rgba(32,32,42,0.92)'
  g.beginPath()
  g.roundRect(0, 0, w, h, 22)
  g.fill()
  g.shadowColor = 'transparent'
  g.strokeStyle = 'rgba(255,255,255,0.12)'
  g.lineWidth = 1.5
  g.stroke()
  g.fillStyle = 'rgba(255,255,255,0.10)'
  g.beginPath()
  g.roundRect(20, 20, w - 40, h * 0.5, 12)
  g.fill()
  g.fillStyle = 'rgba(255,255,255,0.22)'
  g.beginPath()
  g.roundRect(20, h * 0.5 + 36, (w - 40) * 0.7, 12, 6)
  g.fill()
  g.fillStyle = 'rgba(255,255,255,0.12)'
  g.beginPath()
  g.roundRect(20, h * 0.5 + 60, (w - 40) * 0.45, 12, 6)
  g.fill()
  g.restore()
}
card(800, 60, 320, 240, 0.06)
card(730, 320, 280, 220, -0.05)
card(1000, 360, 220, 190, 0.04)
g.fillStyle = '#ffffff'
g.font = '600 68px "Segoe UI Variable Display", "Segoe UI", sans-serif'
g.fillText('A shared space', 80, 270)
g.fillText('in Panes', 80, 350)
g.fillStyle = 'rgba(255,255,255,0.68)'
g.font = '400 30px "Segoe UI Variable Text", "Segoe UI", sans-serif'
g.fillText('Open the link to join. End-to-end encrypted.', 80, 420)
const pill = g.createLinearGradient(80, 0, 300, 0)
pill.addColorStop(0, '#7aa2ff')
pill.addColorStop(0.55, '#c77dff')
pill.addColorStop(1, '#ff7eb6')
g.fillStyle = pill
g.beginPath()
g.roundRect(80, 470, 196, 56, 28)
g.fill()
g.fillStyle = '#ffffff'
g.font = '600 26px "Segoe UI", sans-serif'
g.fillText('Join space', 112, 507)
writeFileSync('E:/Software/panes/share/web/static/og.png', c.toBuffer('image/png'))
console.log('ok')
