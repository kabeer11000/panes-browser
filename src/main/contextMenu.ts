import {
  clipboard,
  type BrowserWindow,
  type ContextMenuParams,
  type MenuItemConstructorOptions,
  type WebContents
} from 'electron'
import { highlightLink } from '@shared/textFragment'
import { linkMenuLabels } from '@shared/linkOpen'
import { mediaActionScript, type MediaAction } from '@shared/mediaAction'
import { popupMenu } from './menuFloat'

interface Actions {
  /** `other`: the opposite of the linksInBackground setting (the menu's second link item). */
  openTab: (url: string, other?: boolean) => void
  linksInBackground: boolean
  /** "Open link in private tab", or in a Tor page "Open link in new Tor tab" (shared/privacy.ts otherKindLinkItem). */
  otherKind: { label: string; open: (url: string) => void }
  openSplit: (url: string) => void
  pip: () => void
  print: () => void
  /** Null in a private or Tor tab: chat does not read those. */
  askAi: ((text: string | null) => void) | null
  /** The Explain / Translate / Summarise chip beside the selection; null where it is off (AI off, private, Tor). */
  explain: (() => void) | null
  /** Circle to search on this page. */
  circle: () => void
  searchUrl: (text: string) => string
  /** The page's source, in a new tab (Ctrl+U). */
  viewSource: () => void
  /** A QR code of the page's address. */
  qr: () => void
  /** The page is on the canvas board (its preview): what opens becomes a card, so the words say so. */
  onBoard?: boolean
}

/** Cut, copy, paste and spelling fixes for a text field. */
function editItems(wc: WebContents, p: ContextMenuParams): MenuItemConstructorOptions[] {
  const sep: MenuItemConstructorOptions = { type: 'separator' }
  const items: MenuItemConstructorOptions[] = []
  if (p.misspelledWord) {
    // Corrections first, as in every browser; the menu pops up exactly where the squiggle was clicked.
    const fixes = p.dictionarySuggestions.slice(0, 5)
    items.push(
      ...(fixes.length > 0
        ? fixes.map((w) => ({ label: w, click: () => wc.replaceMisspelling(w) }))
        : [{ label: 'No suggestions', enabled: false }]),
      sep,
      {
        label: `Add "${p.misspelledWord}" to dictionary`,
        click: () => wc.session.addWordToSpellCheckerDictionary(p.misspelledWord)
      },
      sep
    )
  }
  // spelled out, not roles: a role acts on whatever has the keyboard, which is the menu's own view while it is up
  items.push(
    {
      label: 'Undo',
      accelerator: 'CmdOrCtrl+Z',
      enabled: p.editFlags.canUndo,
      click: () => wc.undo()
    },
    {
      label: 'Redo',
      accelerator: 'CmdOrCtrl+Y',
      enabled: p.editFlags.canRedo,
      click: () => wc.redo()
    },
    sep,
    {
      label: 'Cut',
      accelerator: 'CmdOrCtrl+X',
      enabled: p.editFlags.canCut,
      click: () => wc.cut()
    },
    {
      label: 'Copy',
      accelerator: 'CmdOrCtrl+C',
      enabled: p.editFlags.canCopy,
      click: () => wc.copy()
    },
    {
      label: 'Paste',
      accelerator: 'CmdOrCtrl+V',
      enabled: p.editFlags.canPaste,
      click: () => wc.paste()
    },
    { label: 'Select all', accelerator: 'CmdOrCtrl+A', click: () => wc.selectAll() }
  )
  return items
}

/** Right-click in a text field of Panes' own window (the search box, the find bar, ...). */
/** The window's own interface (the chat, the sidebar...): a text field's menu, else what is selected or a link. */
export function showEditMenu(win: BrowserWindow, wc: WebContents, p: ContextMenuParams): void {
  if (p.isEditable) return popupMenu(win, editItems(wc, p))
  const items: MenuItemConstructorOptions[] = []
  if (p.selectionText.trim()) items.push({ label: 'Copy', click: () => wc.copy() })
  if (/^https?:/i.test(p.linkURL))
    items.push({ label: 'Copy link address', click: () => clipboard.writeText(p.linkURL) })
  if (items.length) popupMenu(win, items)
}

/** A menu the interface asked for (window.api.menu): one of its ids comes back, or null. */
export function askMenu(
  win: BrowserWindow,
  entries: unknown,
  x: unknown,
  y: unknown
): Promise<string | null> {
  return new Promise((resolve) => {
    const items: MenuItemConstructorOptions[] = []
    for (const e of Array.isArray(entries) ? entries.slice(0, 40) : []) {
      const o = e as { id?: unknown; label?: unknown; enabled?: unknown; separator?: unknown }
      if (o?.separator === true) items.push({ type: 'separator' })
      else if (typeof o?.id === 'string' && typeof o.label === 'string')
        items.push({
          label: o.label.slice(0, 120),
          enabled: o.enabled !== false,
          click: () => resolve(o.id as string)
        })
    }
    if (items.length === 0) return resolve(null)
    popupMenu(win, items, {
      ...(typeof x === 'number' && typeof y === 'number' ? { x, y } : {}),
      // closed with nothing picked. A pick's click can run after the menu has closed (it waits, at most
      // FOCUS_WAIT_MS, for the keyboard to be back where it was): no answer is given before then
      callback: () => setTimeout(() => resolve(null), 200)
    })
  })
}

export function showContextMenu(
  win: BrowserWindow,
  wc: WebContents,
  p: ContextMenuParams,
  a: Actions
): void {
  const sep: MenuItemConstructorOptions = { type: 'separator' }
  const items: MenuItemConstructorOptions[] = []

  if (p.linkURL) {
    items.push(
      {
        label: a.onBoard ? 'Open link as a new card' : linkMenuLabels(a.linksInBackground).usual,
        click: () => a.openTab(p.linkURL)
      },
      // on the board a link always opens behind, as a card: no second way to offer there
      ...(a.onBoard
        ? []
        : [
            {
              label: linkMenuLabels(a.linksInBackground).other,
              click: () => a.openTab(p.linkURL, true)
            }
          ]),
      { label: a.otherKind.label, click: () => a.otherKind.open(p.linkURL) },
      {
        label: a.onBoard ? 'Open link side by side' : 'Open link in split view',
        click: () => a.openSplit(p.linkURL)
      },
      ...(/^https?:/i.test(p.linkURL)
        ? [{ label: 'Save link as...', click: () => wc.downloadURL(p.linkURL) }]
        : []),
      { label: 'Copy link address', click: () => clipboard.writeText(p.linkURL) },
      sep
    )
  }
  // done to the element itself, as Chrome does (Electron reports the point and the address, not the element)
  const media = (action: MediaAction) => (): void => {
    const k = wc.getZoomFactor() || 1
    void p.frame
      ?.executeJavaScript(mediaActionScript(action, p.srcURL, p.x / k, p.y / k))
      .catch(() => undefined)
  }
  if (p.mediaType === 'image' && p.srcURL) {
    items.push(
      // a picture that failed to load (or was blocked): asked for again
      ...(p.hasImageContents ? [] : [{ label: 'Load image', click: media('load-image') }]),
      {
        label: a.onBoard ? 'Open image as a new card' : 'Open image in new tab',
        click: () => a.openTab(p.srcURL)
      },
      { label: 'Save image as...', click: () => wc.downloadURL(p.srcURL) },
      {
        label: 'Copy image',
        enabled: p.hasImageContents,
        click: () => wc.copyImageAt(p.x, p.y)
      },
      { label: 'Copy image address', click: () => clipboard.writeText(p.srcURL) },
      sep
    )
  }
  if (p.mediaType === 'video' || p.mediaType === 'audio') {
    const f = p.mediaFlags
    const video = p.mediaType === 'video'
    const what = video ? 'video' : 'audio'
    // A plain file address can be saved and opened as it is. A stream (a blob: or data: address, as most big sites
    // use) has no file behind it to fetch, so those entries are shown but off rather than missing.
    const plain = /^(https?|file):/i.test(p.srcURL)
    items.push(
      // one that failed to load: asked for again
      ...(f.inError ? [{ label: `Reload ${what}`, click: media('reload') }] : []),
      ...(f.canLoop
        ? [{ label: 'Loop', type: 'checkbox' as const, checked: f.isLooping, click: media('loop') }]
        : []),
      ...(f.canToggleControls
        ? [
            {
              label: 'Show controls',
              type: 'checkbox' as const,
              checked: f.isControlsVisible,
              click: media('controls')
            }
          ]
        : []),
      ...(video ? [{ label: 'Picture in Picture', click: a.pip }] : []),
      sep,
      {
        label: a.onBoard ? `Open ${what} as a new card` : `Open ${what} in new tab`,
        enabled: plain,
        click: () => a.openTab(p.srcURL)
      },
      {
        label: `Save ${what} as...`,
        enabled: plain && f.canSave,
        click: () => wc.downloadURL(p.srcURL)
      },
      ...(plain
        ? [{ label: `Copy ${what} address`, click: () => clipboard.writeText(p.srcURL) }]
        : []),
      sep
    )
  }
  if (p.isEditable) {
    items.push(...editItems(wc, p), sep)
  } else if (p.selectionText) {
    const text = p.selectionText.trim()
    const short = text.length > 28 ? text.slice(0, 28) + '...' : text
    items.push(
      { label: 'Copy', accelerator: 'CmdOrCtrl+C', click: () => wc.copy() },
      ...(() => {
        const link = highlightLink(p.pageURL, text)
        return link
          ? [{ label: 'Copy link to highlight', click: () => clipboard.writeText(link) }]
          : []
      })(),
      { label: `Search for "${short}"`, click: () => a.openTab(a.searchUrl(text)) },
      ...(a.explain ? [{ label: 'Explain, translate or summarise', click: a.explain }] : []),
      ...(a.askAi
        ? [{ label: 'Ask AI about selection', click: () => a.askAi?.(text.slice(0, 2000)) }]
        : []),
      sep
    )
  } else if (!p.linkURL && p.mediaType !== 'image') {
    items.push(
      {
        label: 'Back',
        enabled: wc.navigationHistory.canGoBack(),
        click: () => wc.navigationHistory.goBack()
      },
      {
        label: 'Forward',
        enabled: wc.navigationHistory.canGoForward(),
        click: () => wc.navigationHistory.goForward()
      },
      { label: 'Reload', click: () => wc.reload() },
      sep,
      { label: 'Print...', accelerator: 'CmdOrCtrl+P', click: a.print },
      ...(/^https?:/i.test(p.pageURL) ? [{ label: 'QR code for this page', click: a.qr }] : []),
      { label: 'View page source', accelerator: 'CmdOrCtrl+U', click: a.viewSource },
      { label: 'Circle to search', accelerator: 'CmdOrCtrl+Shift+S', click: a.circle },
      ...(a.askAi ? [{ label: 'Ask AI about this page', click: () => a.askAi?.(null) }] : []),
      sep
    )
  }
  items.push({ label: 'Inspect', click: () => wc.inspectElement(p.x, p.y) })
  popupMenu(win, items)
}
