/**
 * The GPU layer's slots drawn off the interface's thread (farCellDraw.ts): the page hands over the picture's bytes (or a
 * bitmap already cut, when it has no bytes) and the site's icon, and gets every level back as bitmaps to put into
 * textures. Decoding, drawing, the words' contrast pass and the levels' downscales were the long frames of a board
 * loading or resting after a zoom.
 */
import { cutPic, drawCell, type DrawJob } from './farCellDraw'

/** `bytes`: the picture to decode and cut here (`sx`, `sy`: slot px per board unit); `undecoded` back when it is not one. */
type Ask = { id: number; job: DrawJob; bytes?: Blob; sx?: number; sy?: number }

self.onmessage = async (e: MessageEvent<Ask>): Promise<void> => {
  const { id, job, bytes, sx, sy } = e.data
  const post = (self as unknown as Worker).postMessage.bind(self)
  try {
    if (bytes) {
      const cut = await cutPic(bytes, job, sx ?? 1, sy ?? 1)
      if (!cut) {
        post({ id, mips: null, undecoded: true })
        return
      }
      job.pic = cut.pic
      job.strip = cut.strip
    }
    const mips = drawCell(job)
    post(
      { id, mips: mips.map((m) => ({ w: m.width, h: m.height, data: m.data })) },
      mips.map((m) => m.data.buffer)
    )
  } catch {
    post({ id, mips: null })
  } finally {
    job.pic?.close()
    job.strip?.close()
    job.icon?.close()
  }
}
