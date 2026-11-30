/**
 * The screen's pixel ratio as the CSS variable `--dpr` on the root, kept up to date when the window moves to a screen
 * with another ratio. CSS uses it to show a page picture at the page's own size (a capture is in device pixels):
 * see `.panes.any-drag .pane-frozen`.
 */
export function installPixelRatio(): void {
  const set = (): void => {
    const r = window.devicePixelRatio || 1
    document.documentElement.style.setProperty('--dpr', String(r))
    // a media query for this exact ratio fires once when it stops matching: watch the new ratio from then on
    matchMedia(`(resolution: ${r}dppx)`).addEventListener('change', set, { once: true })
  }
  set()
}
