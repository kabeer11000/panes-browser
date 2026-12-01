/**
 * The GPU layer's slots drawn off the interface's thread (farCellDraw.ts): the page hands over the picture already
 * decoded and shrunk, and the site's icon, and gets every level back as bitmaps to put into textures. Drawing,
 * the words' contrast pass and the levels' downscales were the long frames of a board resting after a zoom.
 */
import { drawCell, type DrawJob } from './farCellDraw'

type Ask = { id: number; job: DrawJob }

self.onmessage = (e: MessageEvent<Ask>): void => {
  const { id, job } = e.data
  const post = (self as unknown as Worker).postMessage.bind(self)
  try {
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
