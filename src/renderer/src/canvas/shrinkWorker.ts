/**
 * Card pictures' small copies and bottom-edge colours (pics.ts) made off the interface's thread. Given the picture's
 * bytes, it is decoded, shrunk and encoded here, and its bottom rows read for the page's colour: done on the interface's
 * thread, decoding a board's worth of new pictures held its frames (about 1.4 s of decoding while a board loaded and
 * was zoomed). Given a bitmap (a picture with no bytes to read), only the encoding is done here. The canvases are the
 * CPU's (willReadFrequently): a GPU canvas read back here waited on the GPU while the board was drawing.
 */
import { edgeFill } from '@shared/cardPic'

type Ask =
  | { id: number; bmp: ImageBitmap }
  | {
      id: number
      bytes: Blob
      w: number
      h: number
      sw: number
      sh: number
      small: boolean
      edge: boolean
    }

/** Device rows read along the bottom edge, and the samples taken across it (pics.ts EDGE_ROWS, EDGE_SAMPLES). */
const EDGE_ROWS = 3
const EDGE_SAMPLES = 64

async function jpeg(bmp: ImageBitmap): Promise<Blob> {
  const c = new OffscreenCanvas(bmp.width, bmp.height)
  c.getContext('2d', { willReadFrequently: true })?.drawImage(bmp, 0, 0)
  return c.convertToBlob({ type: 'image/jpeg', quality: 0.8 })
}

async function edgeOf(bytes: Blob, w: number, h: number): Promise<string | null> {
  const rows = Math.min(h, EDGE_ROWS)
  const bmp = await createImageBitmap(bytes, 0, h - rows, w, rows, {
    resizeWidth: EDGE_SAMPLES,
    resizeHeight: rows,
    resizeQuality: 'pixelated'
  })
  try {
    const c = new OffscreenCanvas(EDGE_SAMPLES, rows)
    const g = c.getContext('2d', { willReadFrequently: true })
    if (!g) return null
    g.drawImage(bmp, 0, 0)
    return edgeFill(g.getImageData(0, 0, EDGE_SAMPLES, rows).data)
  } finally {
    bmp.close()
  }
}

self.onmessage = async (e: MessageEvent<Ask>): Promise<void> => {
  const ask = e.data
  const post = (self as unknown as Worker).postMessage.bind(self)
  if ('bmp' in ask) {
    try {
      post({ id: ask.id, blob: await jpeg(ask.bmp) })
    } catch {
      post({ id: ask.id, blob: null })
    } finally {
      ask.bmp.close()
    }
    return
  }
  let blob: Blob | null = null
  let edge: string | null = null
  if (ask.small)
    try {
      const bmp = await createImageBitmap(ask.bytes, {
        resizeWidth: ask.sw,
        resizeHeight: ask.sh,
        resizeQuality: 'medium'
      })
      try {
        blob = await jpeg(bmp)
      } finally {
        bmp.close()
      }
    } catch {
      blob = null
    }
  if (ask.edge)
    try {
      edge = await edgeOf(ask.bytes, ask.w, ask.h)
    } catch {
      edge = null // a picture from another site cannot be read back: the card's own colour fills under it
    }
  post({ id: ask.id, blob, edge })
}
