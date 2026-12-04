import { contextBridge, ipcRenderer } from 'electron'
import type { MenuApi, MenuShow } from '@shared/types'

const api: MenuApi = {
  onShow: (cb) => {
    const listener = (_e: unknown, m: MenuShow | null): void => cb(m)
    ipcRenderer.on('menu:show', listener)
    return () => ipcRenderer.removeListener('menu:show', listener)
  },
  pick: (seq, id) => ipcRenderer.send('menu:pick', seq, id),
  close: (seq) => ipcRenderer.send('menu:close', seq)
}

contextBridge.exposeInMainWorld('menuHost', api)
// No frosted glass (window.backdrop) for menus: it captured what was under each menu live, held the menu back for
// its first frame and swapped the picture as it settled, a flash on every open. A menu is a solid card, at once.
