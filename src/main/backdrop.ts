import {
  app,
  type BrowserWindow,
  ipcMain,
  type View,
  webContents as allContents,
  WebContentsView,
  type WebContents
} from 'electron'
import type { BackdropLayer, Rect } from '@shared/types'
import { visibleLayers, type UnderLayer } from '@shared/backdropLayers'

/**
 * Frosted glass for Panes' floating views (site settings, menus over pages, permission cards, the downloads fan...).
 * Each is a view of its own above the pages, and a view cannot blur what is under it: it would only be see-through.
 * So a floating view asks here for what is under its cards, and gets a still picture of the window's own interface
 * and of every view shown beneath it (the pages, mostly), only the part under the card, at a quarter of its size,
 * placed relative to itself. It shows them, blurred, behind its cards (renderer components/Backdrop.tsx).
 *
 * Still, not live: each card used to start a capture of the page (getUserMedia, 30 frames a second) and play it as a
 * video blurred again every frame. Starting it held every menu back up to 120 ms, and the capture and the blur ran
 * through the menu's opening and closing: menus over pages stuttered, most of all with the glass on. Under a blur of
 * 26 px a page that changes meanwhile is hardly seen, except a video: under a page playing one the picture says so
 * (`live`), and the card takes it again about once a second while it is open (Backdrop.tsx), one small capture each.
 */
const windows = new Set<BrowserWindow>()
let registered = false

/** Pages playing a video or sound now (muted video too, which isCurrentlyAudible misses). */
const playing = new WeakSet<WebContents>()
function watchMedia(wc: WebContents): void {
  wc.on('media-started-playing', () => playing.add(wc))
  wc.on('media-paused', () => playing.delete(wc))
}

/** Panes' own pages only (the floating views), never a web page. */
function ours(wc: WebContents): boolean {
  const url = wc.getURL()
  const dev = process.env['ELECTRON_RENDERER_URL']
  return (!!dev && url.startsWith(dev)) || url.startsWith('file:')
}

const meets = (a: Rect, b: Rect): boolean =>
  a.x < b.x + b.width && b.x < a.x + a.width && a.y < b.y + b.height && b.y < a.y + a.height

/** The pictures are this much of the size on screen (they are blurred by 26 px). */
const SCALE = 0.25

/** What is under `area` (in the asking view's own coordinates), bottom first. */
async function layersUnder(
  win: BrowserWindow,
  asker: WebContents,
  area: Rect
): Promise<BackdropLayer[] | null> {
  const kids: View[] = win.contentView.children
  const at = kids.findIndex((v) => v instanceof WebContentsView && v.webContents === asker)
  if (at < 0) return null
  const me = kids[at].getBounds()
  // the area in the window's coordinates
  const want = { x: area.x + me.x, y: area.y + me.y, width: area.width, height: area.height }
  const [width, height] = win.getContentSize()
  // the part of a layer under the area, in the window's coordinates, as a small picture
  const still = async (wc: WebContents, r: Rect): Promise<BackdropLayer | null> => {
    const x = Math.max(r.x, want.x)
    const y = Math.max(r.y, want.y)
    const w = Math.min(r.x + r.width, want.x + want.width) - x
    const h = Math.min(r.y + r.height, want.y + want.height) - y
    if (w < 1 || h < 1 || wc.isDestroyed()) return null
    try {
      const shot = await wc.capturePage({
        x: Math.round(x - r.x),
        y: Math.round(y - r.y),
        width: Math.round(w),
        height: Math.round(h)
      })
      if (shot.isEmpty()) return null
      const small = shot.resize({ width: Math.max(1, Math.round(w * SCALE)), quality: 'good' })
      const image = `data:image/jpeg;base64,${small.toJPEG(85).toString('base64')}`
      const live = playing.has(wc) || wc.isCurrentlyAudible()
      return { image, x: x - me.x, y: y - me.y, width: w, height: h, ...(live ? { live } : {}) }
    } catch {
      return null
    }
  }
  // everything under the area, bottom first; only what can be seen through it is captured (see visibleLayers)
  const under: UnderLayer<{ wc: WebContents; r: Rect }>[] = []
  const add = (wc: WebContents, r: Rect, opaque: boolean): void => {
    if (meets(r, want)) under.push({ rect: r, opaque, value: { wc, r } })
  }
  add(win.webContents, { x: 0, y: 0, width, height }, true)
  for (const v of kids.slice(0, at)) {
    if (!(v instanceof WebContentsView) || !v.getVisible() || v.webContents.isDestroyed()) continue
    const r = v.getBounds()
    if (r.width > 0 && r.height > 0) add(v.webContents, r, !ours(v.webContents))
  }
  const shots = await Promise.all(visibleLayers(under, want).map(({ wc, r }) => still(wc, r)))
  return shots.filter((l): l is BackdropLayer => l !== null)
}

export function registerBackdrop(win: BrowserWindow): void {
  if (!registered) {
    registered = true
    for (const wc of allContents.getAllWebContents()) watchMedia(wc)
    app.on('web-contents-created', (_e, wc) => watchMedia(wc))
    ipcMain.handle('float:backdrop', (e, area: unknown) => {
      const a = area as Rect | null
      if (!a || ![a.x, a.y, a.width, a.height].every(Number.isFinite) || !ours(e.sender))
        return null
      return (async () => {
        for (const w of windows) {
          if (w.isDestroyed()) continue
          const layers = await layersUnder(w, e.sender, a)
          if (layers) return layers
        }
        return null
      })()
    })
  }
  windows.add(win)
  win.on('closed', () => windows.delete(win))
}
