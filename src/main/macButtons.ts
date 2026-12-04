import { ipcMain, type BrowserWindow } from 'electron'
import { MAC_BUTTONS_X } from '@shared/macButtons'

/**
 * macOS: the window's own buttons (the traffic lights). macOS draws them over every view in the window: they follow
 * the bar that hosts them (the interface says where, win:buttons), and go while nothing does, as the window controls
 * do on the other platforms.
 *
 * Full screen keeps them out of this: there they live in the bar macOS slides down from the top, which must always
 * have them (hidden there, the window could not be taken out of full screen with the mouse), and moving them would
 * shift that bar's own. What the interface asked for meanwhile is applied on the way out. The interface is told, so
 * its bars stop leaving room for them (win:fullscreen).
 */
export function registerMacButtons(win: BrowserWindow): void {
  if (process.platform !== 'darwin') return
  // what the interface last asked for: the buttons' y, or null for hidden; undefined until it has asked (the window's
  // own trafficLightPosition holds till then)
  let wanted: number | null | undefined
  const apply = (): void => {
    if (wanted === undefined || win.isDestroyed() || win.isFullScreen()) return
    // shown or hidden first: macOS 26 lays its title bar out again when the buttons are, back where it keeps them (high
    // up at the window's corner), and Electron does not put them back. The position, set after, does.
    win.setWindowButtonVisibility(wanted !== null)
    if (wanted !== null) win.setWindowButtonPosition({ x: MAC_BUTTONS_X, y: wanted })
  }
  ipcMain.on('win:buttons', (e, y: unknown) => {
    if (e.sender !== win.webContents) return
    wanted = typeof y === 'number' && Number.isFinite(y) ? Math.min(Math.max(y, 0), 100) : null
    apply()
  })
  // macOS 26 can lay the title bar out again as the window becomes key or stops being: put them back each time
  // (the same place again changes nothing on screen)
  win.on('focus', apply)
  win.on('blur', apply)
  win.on('show', apply)
  const tell = (on: boolean): void => {
    if (!win.isDestroyed()) win.webContents.send('win:fullscreen', on)
  }
  win.on('enter-full-screen', () => {
    // hidden before (a hidden top bar, the board's preview) would leave the slide-down bar without them
    win.setWindowButtonVisibility(true)
    tell(true)
  })
  // Electron puts them back at the last position on its own once out; a hide asked for meanwhile is applied here,
  // in the same turn, so they do not show for a frame first
  win.on('leave-full-screen', () => {
    apply()
    tell(false)
  })
  // a reload starts the interface with no idea it is in full screen
  win.webContents.on('did-finish-load', () => tell(win.isFullScreen()))
}
