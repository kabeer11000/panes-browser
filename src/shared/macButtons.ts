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
