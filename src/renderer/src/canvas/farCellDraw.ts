/**
 * Drawing a card's slot for the GPU layer (farCells.ts asks, farCellWorker.ts draws): what the card's element shows in
 * its picture box, and near enough to read, its words. Nothing here touches the page, so it runs in a worker: the
 * interface's thread only hands over bitmaps and puts the result into textures.
 */
import { placeholderTile, type Rgba } from '@shared/farView'
import { cardPicFit, edgeFill } from '@shared/cardPic'

export interface CellLook {
  cardBg: Rgba
  tileBg: Rgba
  tileRim: Rgba
  fgDim: Rgba
  /** The words' colour and font family (canvas.css `.cv-under b`, `.cv-snap-ph h3`). */
  fg: Rgba
  /** The site's colour beside a title (`.cv-under span`). */
  site: Rgba
  font: string
}

/** One slot to draw, everything decoded and measured already. */
export interface DrawJob {
  /** The picture box in board units. */
  w: number
  h: number
  /** The slot's side, and the part of it the card fills (device px; the whole slot without it). */
  size: number
  area?: { w: number; h: number }
  /** The page's picture, already cut and shrunk to the slot, from the top left; null: a placeholder (or `src`). */
  pic: ImageBitmap | null
  /** A 64-sample strip of the picture's bottom rows, for the page's own colour under a flatter picture. */
  strip?: ImageBitmap | null
  /** Under a picture flatter than the box, the page's own colour (CSS colour); null: the card's ground. */
  edge: string | null
  /** The site's icon for a placeholder (null: the globe). */
  icon: ImageBitmap | null
  /** The card's words near enough to read them; under: the title row's height (board px). */
  words?: { title: string; site: string; under: number }
  look: CellLook
  /** The words' coverage curve: Chromium's text contrast, which canvas text on a transparent ground lacks. */
  boost: number
}

/**
 * The page's picture decoded from its bytes and cut to the card as the card places it (its full width from the top, or a
 * page flatter than the card at the card's width), shrunk to the slot (`sx`, `sy`: slot px per board unit), with a strip
 * of its bottom rows for a flatter page. Off the interface's thread: decoding there held its frames while a board loaded.
 * Null when the bytes are not a picture.
 */
export async function cutPic(
  bytes: Blob,
  box: { w: number; h: number },
  sx: number,
  sy: number
): Promise<{ pic: ImageBitmap; strip: ImageBitmap | null } | null> {
  const whole = await createImageBitmap(bytes).catch(() => null)
  if (!whole) return null
  try {
    const f = cardPicFit(whole.width / whole.height, box.w / box.h)
    const crop =
      f.fit === 'contain'
        ? { w: whole.width, h: whole.height }
        : { w: whole.width, h: Math.max(1, Math.round(whole.height * f.shows)) }
    const dest = { w: box.w, h: f.fit === 'contain' ? box.h * f.covers : box.h }
    const pic = await createImageBitmap(whole, 0, 0, crop.w, crop.h, {
      resizeWidth: Math.max(1, Math.round(dest.w * sx)),
      resizeHeight: Math.max(1, Math.round(dest.h * sy)),
      resizeQuality: 'high'
    })
    let strip: ImageBitmap | null = null
    if (f.fit === 'contain') {
      const rows = Math.min(whole.height, 3)
      strip = await createImageBitmap(whole, 0, whole.height - rows, whole.width, rows, {
        resizeWidth: 64,
        resizeHeight: rows,
        resizeQuality: 'pixelated'
      })
    }
    return { pic, strip }
  } finally {
    whole.close()
  }
}

const css = (c: Rgba): string =>
  `rgba(${Math.round(c[0] * 255)}, ${Math.round(c[1] * 255)}, ${Math.round(c[2] * 255)}, ${c[3]})`

const GLOBE = new Path2D('M2.5 8h11M8 2.5c2 1.8 2 9.2 0 11M8 2.5c-2 1.8-2 9.2 0 11')

type G = OffscreenCanvasRenderingContext2D

function roundRect(g: G, x: number, y: number, w: number, h: number, r: number): void {
  g.beginPath()
  g.roundRect(x, y, w, h, r)
}

/** `text` cut with an ellipsis to fit `max` px in the context's current font. */
function fit(g: G, text: string, max: number): string {
  if (max <= 0) return ''
  if (g.measureText(text).width <= max) return text
  let lo = 0
  let hi = text.length
  while (lo < hi) {
    const mid = (lo + hi + 1) >> 1
    if (g.measureText(text.slice(0, mid) + '…').width <= max) lo = mid
    else hi = mid - 1
  }
  return lo ? text.slice(0, lo).trimEnd() + '…' : '…'
}

/** Words wrapped into lines no wider than `max`, at most `limit`, the last cut with an ellipsis (-webkit-line-clamp). */
function wrap(g: G, text: string, max: number, limit: number): string[] {
  const words = text.split(/\s+/).filter(Boolean)
  const lines: string[] = []
  let cur = ''
  for (let i = 0; i < words.length; i++) {
    const w = words[i]
    const next = cur ? `${cur} ${w}` : w
    if (g.measureText(next).width <= max || !cur) {
      cur = next
      continue
    }
    lines.push(cur)
    cur = w
    if (lines.length === limit - 1) {
      cur = words.slice(i).join(' ')
      break
    }
  }
  if (cur) lines.push(cur)
  const out = lines.slice(0, limit)
  if (!out.length) return out
  out[out.length - 1] = fit(g, out[out.length - 1], max)
  return out.map((l) => (g.measureText(l).width > max ? fit(g, l, max) : l))
}

/** The baseline of a line of `size` px text, `lineHeight` high, whose box ends at `bottom` (board px). */
function baseline(g: G, size: number, lineHeight: number, bottom: number): number {
  const m = g.measureText('Hg')
  const asc = m.fontBoundingBoxAscent ?? size * 0.8
  const desc = m.fontBoundingBoxDescent ?? size * 0.2
  return bottom - (lineHeight - (asc + desc)) / 2 - desc
}

/** The page's own colour from the strip of its bottom rows (pics.ts edgeOf: the same samples and the same rule). */
function edgeOf(strip: ImageBitmap): string | null {
  const c = new OffscreenCanvas(strip.width, strip.height)
  const g = c.getContext('2d', { willReadFrequently: true })
  if (!g) return null
  g.drawImage(strip, 0, 0)
  return edgeFill(g.getImageData(0, 0, strip.width, strip.height).data)
}

/**
 * The slot's levels as pixels, the largest first, each half the one before and a good downscale of it. Pixels, not
 * bitmaps: a bitmap made in a worker lives on the graphics card in another context, and putting one into a texture
 * read it back first (3 s of uploads for a board's worth of slots); pixels go in as a copy.
 */
export function drawCell(job: DrawJob): ImageData[] {
  const { size, look } = job
  const top = new OffscreenCanvas(size, size)
  const g = top.getContext('2d', { willReadFrequently: true })!
  g.imageSmoothingEnabled = true
  g.imageSmoothingQuality = 'high'
  const under = job.words?.under ?? 0
  const sx = (job.area?.w ?? size) / job.w
  const sy = (job.area?.h ?? size) / (job.h + under)
  const boxH = Math.round(job.h * sy)
  // the picture box; the row under it is the board's (transparent), its words drawn on it below
  const edge = job.edge ?? (job.strip ? edgeOf(job.strip) : null)
  g.fillStyle = edge ?? css(look.cardBg)
  g.fillRect(0, 0, size, boxH)
  if (job.pic) g.drawImage(job.pic, 0, 0)
  else {
    // a page with no picture yet: the site's icon on its tile, where the stylesheet centres it, and (near enough to
    // read) its title and site under it
    g.save()
    g.scale(sx, sy)
    const w = job.words
    const head = w ? w.title || w.site : ''
    g.font = `600 13.5px ${look.font}`
    const lines = w && head ? wrap(g, head, job.w - 36, 4) : []
    const t = placeholderTile(job.w, job.h, Math.max(1, lines.length))
    if (w) {
      const lh = 13.5 * 1.3
      g.textAlign = 'center'
      g.fillStyle = css(look.fg)
      let y = t.y + t.h + 4 + 6
      for (const l of lines) {
        g.fillText(l, job.w / 2, baseline(g, 13.5, lh, y + lh))
        y += lh
      }
      if (w.site) {
        g.font = `400 11.5px ${look.font}`
        g.fillStyle = css(look.fgDim)
        g.fillText(fit(g, w.site, job.w - 36), job.w / 2, baseline(g, 11.5, 15, y + 6 + 15))
      }
      g.textAlign = 'start'
    }
    roundRect(g, t.x, t.y, t.w, t.h, 11)
    g.fillStyle = css(look.tileBg)
    g.fill()
    g.lineWidth = 1
    g.strokeStyle = css(look.tileRim)
    roundRect(g, t.x + 0.25, t.y + 0.25, t.w - 0.5, t.h - 0.5, 10.75)
    g.stroke()
    const s = 22
    const ix = t.x + (t.w - s) / 2
    const iy = t.y + (t.h - s) / 2
    if (job.icon) g.drawImage(job.icon, ix, iy, s, s)
    else {
      g.translate(ix, iy)
      g.scale(s / 16, s / 16)
      g.strokeStyle = css(look.fgDim)
      g.lineWidth = 1.5
      g.lineCap = 'round'
      g.beginPath()
      g.arc(8, 8, 5.5, 0, Math.PI * 2)
      g.stroke()
      g.stroke(GLOBE)
    }
    g.restore()
  }
  // the title row under the picture: the title (bold, cut to fit) and the site (at most 45%), centred, on the row's
  // last line (canvas.css `.cv-under`)
  const w = job.words
  if (w && under > 0 && (w.title || w.site)) {
    g.save()
    g.scale(sx, sy)
    const inner = job.w - 12
    const title = w.title || w.site
    const site = w.title && w.site ? w.site : ''
    g.font = `400 12.5px ${look.font}`
    const siteText = site ? fit(g, site, inner * 0.45) : ''
    const siteW = siteText ? g.measureText(siteText).width : 0
    g.font = `600 12.5px ${look.font}`
    const titleText = fit(g, title, inner - (siteText ? siteW + 6 : 0))
    const titleW = g.measureText(titleText).width
    const total = titleW + (siteText ? 6 + siteW : 0)
    let x = 6 + Math.max(0, (inner - total) / 2)
    const y = baseline(g, 12.5, 12.5 * 1.25, job.h + under - 1)
    g.fillStyle = css(look.fg)
    g.fillText(titleText, x, y)
    if (siteText) {
      x += titleW + 6
      g.font = `400 12.5px ${look.font}`
      g.fillStyle = css(look.site)
      g.fillText(siteText, x, y)
    }
    g.restore()
    // the words' coverage on the same curve as Chromium's own text, so they are as dark and as heavy
    const y0 = Math.min(size - 1, boxH)
    const rows = Math.min(size, Math.ceil((job.h + under) * sy)) - y0
    const cols = Math.min(size, Math.ceil(job.w * sx))
    if (rows > 0 && cols > 0 && job.boost !== 1) {
      const img = g.getImageData(0, y0, cols, rows)
      const d = img.data
      for (let i = 3; i < d.length; i += 4) {
        const a = d[i] / 255
        if (a > 0 && a < 1) d[i] = Math.round(255 * (1 - Math.pow(1 - a, job.boost)))
      }
      g.putImageData(img, 0, y0)
    }
  }
  // the levels below, each a good downscale of the one above
  const out = [g.getImageData(0, 0, size, size)]
  let prev: OffscreenCanvas = top
  for (let s = size >> 1; s >= 1; s >>= 1) {
    const c = new OffscreenCanvas(s, s)
    const cg = c.getContext('2d', { willReadFrequently: true })!
    cg.imageSmoothingEnabled = true
    cg.imageSmoothingQuality = 'high'
    cg.drawImage(prev, 0, 0, s, s)
    out.push(cg.getImageData(0, 0, s, s))
    prev = c
  }
  return out
}
