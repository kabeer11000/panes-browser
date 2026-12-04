/**
 * Where macOS's own window buttons (the traffic lights) go: centred on the bar that hosts them, whatever the scale,
 * density and address size. Each centre mirrors the CSS of its bar; change them together.
 */
export type ButtonsHost = 'sidebar' | 'strip' | 'tabbar' | 'board'

export interface ChromeSize {
  /** --s, the ui scale (CSS zoom on the bars) */
  s: number
  /** --d, density */
  d: number
  /** --addr, address bar size */
  addr: number
}

/** Left edge of the buttons, in window points. The bars leave room for them (shell.css, top-tabs.css, the board). */
export const MAC_BUTTONS_X = 16

// ponytail: calibration knob, the height of one button's frame (12pt circle); Electron's y is the frame's top edge
const BUTTON_H = 14

/** The vertical centre of each bar's controls, in window px. */
export function barCentre(host: ButtonsHost, { s, d, addr }: ChromeSize): number {
  switch (host) {
    case 'sidebar':
      return 20 * d * s // .sidebar-top: --top-h (40px * d), under the sidebar's zoom
    case 'strip':
      return (6 + 13 * addr) * d * s // .strip: 6px * d on top, then the 26px * d * addr address bar
    case 'tabbar':
      return (4 + 15) * d * s // .tabbar: 34px * d, 4px * d of it padding on top
    case 'board':
      return 8 + 15 // .cv-top: 8px from the top, 30px capsules, not scaled
  }
}

/** The buttons' y for that bar. */
export function macButtonsY(host: ButtonsHost, size: ChromeSize): number {
  return Math.max(0, Math.round(barCentre(host, size) - BUTTON_H / 2))
}

/** What the window shows, as far as the buttons care. */
export interface ButtonsState {
  board: boolean
  /** the board's preview covers the window */
  preview: boolean
  /** the welcome tour, with no chrome at all */
  immersive: boolean
  /** tabs along the top */
  horizontal: boolean
  sidebar: boolean
  stripHidden: boolean
  /** the buttons are at the window's right (macOS in a right-to-left language, see macButtonsRight) */
  right: boolean
}

/** The bar that hosts the buttons, or null while nothing does and they go. */
export function buttonsHost(s: ButtonsState): ButtonsHost | null {
  if (s.board) return s.preview ? null : 'board'
  if (s.immersive) return null
  if (s.horizontal) return 'tabbar'
  // the sidebar is on the left: buttons at the right sit in the top bar beside it, which leaves room on both sides
  if (s.sidebar && !s.right) return 'sidebar'
  return s.stripHidden ? null : 'strip'
}

/**
 * Whether macOS draws the buttons at the window's right: Electron mirrors them when the app's own language (Chromium's
 * locale, app.getLocale()) is written right to left.
 */
export function macButtonsRight(locale: string): boolean {
  return /^(ar|fa|he|iw|ur|ps|sd|yi|ug|ckb|dv)([-_]|$)/i.test(locale)
}

/**
 * Whether macOS draws the bigger, wider-spaced buttons (macOS 26 and later: 14pt at a 23pt pitch, against 12pt at 20pt
 * before), from process.getSystemVersion(). The bars leave that much more room (--mac-room, shell.css).
 */
export function macButtonsWide(systemVersion: string): boolean {
  return Number.parseInt(systemVersion, 10) >= 26
}

/** The command-line switch that tells the interface's preload the buttons are at the right. */
export const MAC_BUTTONS_RIGHT_ARG = '--panes-mac-buttons-right'
