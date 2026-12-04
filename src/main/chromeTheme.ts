import type { BaseWindow, View, WebContents } from 'electron'

/** CSS variables and scheme that make a popover view wear the window's colours (see chromeVars). */
export interface ChromeTheme {
  scheme: 'dark' | 'light'
  vars: Record<string, string>
}

let source: (() => ChromeTheme) | null = null

/** Where the current theme comes from: the active space and the settings, set once at start-up. */
export function setChromeThemeSource(fn: () => ChromeTheme): void {
  source = fn
}

/** The current theme, for pages that read it over IPC (panes:// pages) instead of being painted into. */
export function currentChromeTheme(): ChromeTheme | null {
  return source ? source() : null
}

/** What each view's page was last painted with: shown again with the same colours, it is left as it is. */
const painted = new WeakMap<WebContents, string>()

/**
 * Paint the colours into a popover view: now if it has loaded, else as soon as it does. Only when they changed: each
 * paint restyles the whole view, and views are painted as they are shown, so that work landed on their first frames.
 */
export function paintView(wc: WebContents): void {
  const apply = (): void => {
    if (wc.isDestroyed() || !source) return
    const { scheme, vars } = source()
    const css = Object.entries(vars)
      .map(([k, v]) => `root.style.setProperty(${JSON.stringify(k)}, ${JSON.stringify(v)});`)
      .join('')
    const script = `(() => { const root = document.documentElement; root.dataset.scheme = ${JSON.stringify(scheme)}; ${css} })()`
    if (painted.get(wc) === script) return
    // a page loaded anew (a reload, a crashed view brought back) has none of it
    if (!painted.has(wc)) wc.on('did-navigate', () => painted.delete(wc))
    painted.set(wc, script)
    void wc.executeJavaScript(script).catch(() => painted.delete(wc))
  }
  if (wc.isLoading()) wc.once('did-finish-load', apply)
  else apply()
}

/**
 * Put a view above the window's others (the page views, added after it, would cover it). Only when it is not on top
 * already: re-adding a view detaches and reattaches it, a surface rebuilt just as it shows (a stutter). `views` go
 * bottom to top.
 */
export function raiseViews(win: BaseWindow, ...views: View[]): void {
  const kids = win.contentView.children
  const top = kids.slice(kids.length - views.length)
  if (top.length === views.length && top.every((v, i) => v === views[i])) return
  for (const v of views) win.contentView.addChildView(v)
}
