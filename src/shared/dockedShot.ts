/**
 * A tab's picture with DevTools docked in its view: the page's own capture leaves DevTools out, and stretched over the
 * whole view (under the command bar, the address list) it no longer lined up with what was on screen. Docked DevTools
 * draw over the whole view with the page set into them, so the page's picture goes over theirs where it sits. Raw
 * 4-byte pixels, either channel order (copied, never read).
 */

export interface Bitmap {
  width: number
  height: number
  data: Uint8Array
}

// ponytail: the page is set at the top left (DevTools docked right or bottom); docked left would need its x, which
// Electron does not give
export function joinDocked(page: Bitmap, tools: Bitmap): Bitmap {
  const { width, height } = tools
  const data = new Uint8Array(tools.data)
  const w = Math.min(page.width, width)
  for (let y = 0; y < Math.min(page.height, height); y++)
    data.set(page.data.subarray(y * page.width * 4, (y * page.width + w) * 4), y * width * 4)
  return { width, height, data }
}
