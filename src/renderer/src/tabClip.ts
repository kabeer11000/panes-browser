import { useEffect, useLayoutEffect, useRef, useSyncExternalStore } from 'react'
import {
  BOARD_FORMAT,
  boardPayload,
  clipText,
  nextClip,
  payloadFromHtml,
  payloadHtml,
  readPayload,
  resolvePaste,
  type Clip,
  type ClipAction,
  type ClipEntry,
  type PasteWhat
} from '@shared/tabClip'
import type { TabInfo } from '@shared/types'

/**
 * The one held cut or copy of tabs, shared by the sidebar and the board (they live in the same window). What is cut
 * shows dimmed wherever it is drawn: sidebar rows (`data-tab-id`), board cards (`data-cid`) and notes (`data-nid`, on
 * the board of the space it was cut in, which the board marks with `data-board-space`).
 */
let clip: Clip | null = null
const subs = new Set<() => void>()

export const getClip = (): Clip | null => clip

export function dispatchClip(a: ClipAction): void {
  const next = nextClip(clip, a)
  if (next === clip) return
  clip = next
  paintCut()
  subs.forEach((f) => f())
}

const subscribe = (f: () => void): (() => void) => {
  subs.add(f)
  return () => subs.delete(f)
}
export const useClip = (): Clip | null => useSyncExternalStore(subscribe, getClip)

function paintCut(): void {
  let el = document.getElementById('tab-clip-cut')
  if (!el) {
    el = document.createElement('style')
    el.id = 'tab-clip-cut'
    document.head.append(el)
  }
  const c = clip?.mode === 'cut' ? clip : null
  const on = (attr: string): string => `[data-board-space="${c!.space}"] [${attr}]`
  const sel = (c?.entries ?? []).flatMap(
    (e) =>
      e.kind === 'tab'
        ? [`[data-tab-id="${e.id}"],[data-cid="${e.id}"]`]
        : e.kind === 'item'
          ? [on(`data-cid="${e.id}"`)]
          : e.kind === 'note'
            ? [on(`data-nid="${e.note.id}"`)]
            : e.kind === 'frame'
              ? [on(`data-fid="${e.frame.id}"`)]
              : e.kind === 'connector'
                ? [on(`data-kid="${e.connector.id}"`)]
                : [] // drawings carry no id in the page
  )
  // filter, not opacity: cards and rows animate their own opacity
  el.textContent = sel.length ? `${sel.join(',')}{filter:opacity(0.45)}` : ''
}

const newId = (): string => `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`

/**
 * Hold these and put them on the system clipboard: the board payload (a custom format, and inside the HTML so a paste
 * event can read it at once; see shared/tabClip.ts), plus plain lines and links for other apps.
 */
export function copyEntries(mode: 'copy' | 'cut', space: number, entries: ClipEntry[]): void {
  if (entries.length === 0) return
  dispatchClip({ type: mode, space, entries, id: newId() })
  const held = getClip()
  if (!held) return
  const { text, html } = clipText(entries)
  const payload = boardPayload(held)
  const blob = (s: string, type: string): Blob => new Blob([s], { type })
  void navigator.clipboard
    .write([
      new ClipboardItem({
        'text/plain': blob(text, 'text/plain'),
        'text/html': blob(payloadHtml(html, payload), 'text/html'),
        [BOARD_FORMAT]: blob(payload, BOARD_FORMAT)
      })
    ])
    .catch(() =>
      // no custom formats here: the payload still rides in the HTML
      navigator.clipboard
        .write([
          new ClipboardItem({
            'text/plain': blob(text, 'text/plain'),
            'text/html': blob(payloadHtml(html, payload), 'text/html')
          })
        ])
        .catch(() => navigator.clipboard.writeText(text).catch(() => undefined))
    )
}

/** A board payload in a paste event's HTML, as the clip it stands for (see readPayload). */
export const boardInHtml = (html: string | null | undefined): Clip | null =>
  readPayload(payloadFromHtml(html), getClip())

/**
 * The system clipboard for a paste with no paste event (a menu's Paste): its text (null when it cannot be read, then
 * what is held is pasted) and the board payload on it, if any.
 */
export async function readClipboard(): Promise<{ text: string | null; board: Clip | null }> {
  try {
    const items = await navigator.clipboard.read()
    let text: string | null = ''
    let board: Clip | null = null
    for (const item of items) {
      if (!board && item.types.includes(BOARD_FORMAT))
        board = readPayload(await (await item.getType(BOARD_FORMAT)).text(), getClip())
      if (!board && item.types.includes('text/html'))
        board = boardInHtml(await (await item.getType('text/html')).text())
      if (item.types.includes('text/plain')) text = await (await item.getType('text/plain')).text()
    }
    return { text, board }
  } catch {
    const text = await navigator.clipboard.readText().catch(() => null)
    return { text, board: null }
  }
}

export const isEditable = (t: EventTarget | null): boolean =>
  t instanceof HTMLElement && (t.isContentEditable || /^(INPUT|TEXTAREA|SELECT)$/.test(t.tagName))

/** Cut, copy and paste keys belong to text: a field has focus or some text is selected. */
export const textOwnsKeys = (t: EventTarget | null): boolean =>
  isEditable(t) || isEditable(document.activeElement) || !!window.getSelection()?.toString()

const tabEntry = (t: TabInfo): ClipEntry => ({ kind: 'tab', id: t.id, url: t.url, title: t.title })

/**
 * Sidebar Ctrl+C / Ctrl+X / Ctrl+V: the picked tabs (else the active one) are held; a paste puts copies, or the cut
 * tabs themselves (from any space), after the active tab and in its group. Addresses copied elsewhere open as tabs
 * there. Keys only reach here when the window's own UI has focus, never a page.
 */
export function useSidebarClip(o: {
  tabs: TabInfo[]
  activeId: number | null
  picked: ReadonlySet<number>
  spaceId: number
  /** Another view is up (the board has its own keys, the stack and grid none). */
  off: boolean
}): void {
  const ref = useRef(o)
  useLayoutEffect(() => {
    ref.current = o
  })
  useEffect(() => {
    const down = (e: KeyboardEvent): void => {
      const { tabs, activeId, picked, spaceId, off } = ref.current
      if (off) return
      if (e.key === 'Escape') {
        if (getClip()?.mode === 'cut') dispatchClip({ type: 'escape' })
        return
      }
      if (!(e.ctrlKey || e.metaKey) || e.shiftKey || e.altKey || textOwnsKeys(e.target)) return
      const k = e.key.toLowerCase()
      if (k !== 'c' && k !== 'x') return
      const chosen =
        picked.size > 0
          ? tabs.filter((t) => picked.has(t.id))
          : tabs.filter((t) => t.id === activeId)
      if (chosen.length === 0) return
      e.preventDefault()
      copyEntries(k === 'x' ? 'cut' : 'copy', spaceId, chosen.map(tabEntry))
    }
    const paste = (e: ClipboardEvent): void => {
      if (ref.current.off || isEditable(e.target)) return
      const what = resolvePaste(
        getClip(),
        e.clipboardData?.getData('text/plain') ?? '',
        boardInHtml(e.clipboardData?.getData('text/html'))
      )
      if (what.kind === 'none') return
      e.preventDefault()
      void pasteInSidebar(what, ref.current)
    }
    window.addEventListener('keydown', down)
    window.addEventListener('paste', paste)
    return () => {
      window.removeEventListener('keydown', down)
      window.removeEventListener('paste', paste)
    }
  }, [])
}

async function pasteInSidebar(
  what: Exclude<PasteWhat, { kind: 'none' }>,
  o: { tabs: TabInfo[]; activeId: number | null; spaceId: number }
): Promise<void> {
  const { tabs, activeId, spaceId } = o
  const active = tabs.find((t) => t.id === activeId)
  const index = active ? tabs.indexOf(active) + 1 : tabs.length
  let ids: number[]
  if (what.kind === 'urls') ids = await window.api.openTabs(what.urls, spaceId)
  else {
    const c = what.clip
    const tabIds = c.entries.flatMap((e) => (e.kind === 'tab' ? [e.id] : []))
    // board cards that are not tabs open as tabs; notes have no tab
    const urls = c.entries.flatMap((e) =>
      e.kind === 'item' && /^https?:/i.test(e.item.url) ? [e.item.url] : []
    )
    if (c.mode === 'cut') {
      if (c.space !== spaceId) for (const id of tabIds) window.api.moveTabToSpace(id, spaceId)
      ids = tabIds
    } else {
      ids = (await window.api.duplicateTabs(tabIds, spaceId)).filter((i): i is number => i !== null)
    }
    if (urls.length) ids = [...ids, ...(await window.api.openTabs(urls, spaceId))]
    dispatchClip({ type: 'pasted' })
  }
  if (ids.length) window.api.moveTabs(ids, index, active?.groupId ?? null)
}
