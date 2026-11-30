/**
 * A page's picture for its card, taken by the page's own renderer (CDP Page.captureScreenshot with a clip scale): it
 * draws the page that small and encodes the JPEG away from the main process. The picture main took itself
 * (capturePage) came at the full size of the page on screen, 2880 px wide in a 1920 px window at 150 %, and making it
 * card-sized there (NativeImage.resize) cost the main thread about 30 ms a picture: with a board of pages loading,
 * most of main's busy time, and the board stuttered while it moved.
 */

/** What Page.getLayoutMetrics says of the page's visual viewport (cssVisualViewport). */
export interface CssViewport {
  pageX: number
  pageY: number
  clientWidth: number
  clientHeight: number
  /** The page's zoom (Ctrl+plus), 1 when not zoomed; absent in older Chromium. */
  zoom?: number
}

export interface PictureShot {
  /** Page.captureScreenshot's clip: in the page's device-independent pixels (CSS px times its zoom). */
  clip: { x: number; y: number; width: number; height: number; scale: number }
  /** The picture's width at full size (device pixels), what capturePage would give. */
  full: number
  /** The width it is taken at. */
  width: number
}

/**
 * What to ask for to picture what the page shows now, `want` px wide (never wider than the page itself is drawn).
 * `deviceWidth`: the viewport's width in device pixels (getLayoutMetrics' visualViewport.clientWidth) where known,
 * else `scaleFactor` (the display's) gives it. Null for a page with no size yet.
 */
export function pictureShot(
  vp: CssViewport,
  want: number,
  deviceWidth: number | undefined,
  scaleFactor: number
): PictureShot | null {
  const z = vp.zoom && vp.zoom > 0 ? vp.zoom : 1
  const w = vp.clientWidth * z
  const h = vp.clientHeight * z
  if (!(w >= 1 && h >= 1)) return null
  const device =
    deviceWidth && deviceWidth > 0 ? deviceWidth : w * (scaleFactor > 0 ? scaleFactor : 1)
  const full = Math.max(1, Math.round(device))
  const width = Math.max(1, Math.min(full, Math.round(want)))
  return {
    clip: { x: vp.pageX * z, y: vp.pageY * z, width: w, height: h, scale: width / device },
    full,
    width
  }
}
