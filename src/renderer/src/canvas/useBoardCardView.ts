import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, type RefObject } from 'react'
import { isVirtual, type CanvasCard, type CanvasState } from '@shared/ai/canvas'
import { type ShareAct, type ShareFacts } from '@shared/ai/canvasMenu'
import {
  kindOf,
  pdfSource,
  posterFor,
  sharingPaused,
  siteOf,
  type CanvasItem,
  type CanvasPageContent
} from '@shared/ai/canvasItems'
import type { Space, TabInfo } from '@shared/types'
import { displayHost } from '@shared/url'
import { tabTitle } from '@renderer/tabTitle'
import { type FindItem } from '@shared/ai/quickFind'
import { type ShareMenu } from './shareMenu'
import type { CardModel } from './model'
import { canShareFile, isMirror, samePage } from '@shared/share/doc'
import { DepsCache } from '@shared/depsCache'
import { type Pos, benchThumbs, readerOf } from './boardShared'

/** The inputs of the model being asked for, filled anew for each card (copied only when a card's model is kept). */
const SCRATCH: unknown[] = []

/** What each card shows. */
export function useBoardCardView({
  st,
  byId,
  liveHosts,
  thisSpace,
  onScreen,
  spaceId,
  activeId,
  contents,
  locals,
  stills,
  thumbs,
  chips,
  stRef,
  liveTab,
  showLive,
  edit
}: {
  st: CanvasState | null
  byId: Map<number, TabInfo>
  liveHosts: Map<string, { readonly name: string; readonly rtc: number }>
  thisSpace: Space | undefined
  onScreen: Set<number>
  spaceId: number
  activeId: number | null
  contents: Record<number, CanvasPageContent>
  locals: Record<string, string>
  stills: Record<number, { url: string; src: string }>
  thumbs: Record<number, string>
  chips: Set<number>
  stRef: RefObject<CanvasState | null>
  liveTab: number | null
  showLive: (tabId: number | null) => void
  edit: (
    fn: (s: CanvasState) => CanvasState,
    o?: { flip?: boolean; stagger?: boolean; off?: Pos; undo?: string; merge?: boolean }
  ) => boolean
}): {
  findItems: (model: (card: { id: number }) => CardModel | null) => FindItem[]
  modelFor: (card: {
    id: number
    url?: string
    shared?: boolean
    sharedSite?: string
  }) => CardModel | null
  modelForRef: RefObject<(card: { id: number }) => CardModel | null>
  shareFactsOf: (id: number) => ShareFacts
  runShareAct: (id: number, act: ShareAct) => void
  shareMenu: ShareMenu
} {
  /** A card's model, made anew from its card, item, tab and live host and the board's state now. */
  function makeModel(
    st: CanvasState,
    card: { id: number; url?: string; shared?: boolean; sharedSite?: string },
    virtual: boolean,
    item: CanvasItem | undefined,
    tab: TabInfo | undefined,
    liveHost: { readonly name: string; readonly rtc: number } | undefined
  ): CardModel {
    const base = {
      id: card.id,
      tor: false,
      audible: !!tab?.audible,
      playing: !!(tab?.playing ?? tab?.audible),
      asleep: !!tab?.unloaded,
      muted: !!tab?.muted,
      pinned: !!tab?.pinned,
      ringing: tab?.attention.call === 'ringing',
      liveBy: liveHost?.name,
      ...(item?.owner ? { ownerName: item.owner.name, ownerColor: item.owner.color } : {}),
      sharedOut:
        (!virtual || canShareFile(item)) && !!card.shared && !!thisSpace?.shared
          ? sharingPaused(card, tab?.url ?? '')
            ? ('paused' as const)
            : ('on' as const)
          : undefined,
      // the card plays their picture while it is on screen (one line with the viewer, see liveLine.ts)
      liveRtc: liveHost && onScreen.has(card.id) ? liveHost.rtc : undefined,
      liveSpace: liveHost ? spaceId : undefined,
      camera: !!tab?.capture.camera,
      mic: !!tab?.capture.mic,
      micMuted: !!tab?.capture.micMuted,
      screen: !!tab?.capture.screen,
      attnCount: tab?.attention.count ?? 0,
      attnNew: !!tab && (tab.attention.unseen || tab.attention.count > 0),
      current: !!tab && tab.id === activeId,
      isTab: !virtual,
      streaming: false,
      reader: false,
      toggle: false,
      site: '',
      title: '',
      favicon: tab?.favicon ?? undefined,
      loading: !!tab?.loading,
      blank: !!tab && !tab.url
    }
    if (virtual && !item) return { ...base, kind: 'pending' }
    if (tab && (tab.private || tab.tor)) {
      // its own title and site, on this screen only: never saved, never given to a model, never in an export
      return {
        ...base,
        kind: 'private',
        tor: tab.tor,
        title: tab.title || (tab.tor ? 'Tor tab' : 'Private tab'),
        site: tab.url ? displayHost(tab.url) : ''
      }
    }
    const url = item?.url ?? tab?.url ?? ''
    const c = tab ? contents[tab.id] : undefined
    const kind = item ? item.kind : c?.pdf ? 'pdf' : kindOf(url)
    const local = item?.file ? locals[item.file] : undefined
    const text = c?.text || item?.text
    const image =
      kind === 'image'
        ? (local ?? (item?.file || item?.sealed ? undefined : url)) // a shared file: none until its copy is here
        : kind === 'video'
          ? ((tab && stills[tab.id]?.url === tab.url ? stills[tab.id].src : undefined) ??
            item?.image ??
            c?.image ??
            posterFor(url) ??
            undefined)
          : c?.image || item?.image || undefined
    return {
      ...base,
      kind,
      title: tab ? tabTitle(tab) : (item?.title ?? ''),
      site: c?.site || item?.site || (url ? displayHost(url) : ''),
      image,
      text,
      // someone else's tab on a shared board: its owner's picture of it (shared/share/doc.ts)
      snap: tab
        ? (thumbs[tab.id] ?? benchThumbs[tab.id])
        : item?.source === 'tab'
          ? item.image
          : undefined,
      pdf:
        kind === 'pdf' ? (item?.file ? { file: item.file } : { url: pdfSource(url) }) : undefined,
      pages: item?.pages,
      placement: item?.placement,
      chip: chips.has(card.id),
      streaming: kind === 'answer' && !item?.text,
      ...readerOf(
        kind === 'page',
        c ? !c.app && c.text.length >= 120 : !!item?.text && item.text.length >= 60,
        !!(c?.text || item?.text),
        !!(tab && (thumbs[tab.id] ?? benchThumbs[tab.id])),
        st.views?.[url]
      )
    }
  }
  /**
   * Each card's model, kept until something it is made from changes (what modelFor lists for it): a render of the
   * board, a hover or a tab push asks for thousands of them, and only the few whose tab, item or picture changed are
   * made again. Cards asked for by id alone (menus, the preview) are kept apart from the board's, whose cards carry
   * more of what a model is made from.
   */
  const cacheRef = useRef<{
    board: DepsCache<number, CardModel | null>
    bare: DepsCache<number, CardModel | null>
  } | null>(null)
  const modelFor = useCallback(
    (card: {
      id: number
      url?: string
      shared?: boolean
      sharedSite?: string
    }): CardModel | null => {
      if (!st) return null
      const virtual = isVirtual(card.id)
      const item: CanvasItem | undefined = virtual ? st.items[String(card.id)] : undefined
      const tab = virtual
        ? item?.tab !== undefined
          ? byId.get(item.tab)
          : undefined
        : byId.get(card.id)
      if (!virtual && !tab) return null
      // someone else's tab they are showing live now
      const liveHost = isMirror(card.id)
        ? liveHosts.get(samePage(card.url ?? item?.url ?? ''))
        : undefined
      const cache = (cacheRef.current ??= { board: new DepsCache(), bare: new DepsCache() })
      // everything makeModel reads, beyond the card's id, item, tab and live host
      const url = item?.url ?? tab?.url ?? ''
      const d = SCRATCH
      d.length = 0
      d.push(
        card.url,
        card.shared,
        card.sharedSite,
        item,
        tab,
        liveHost,
        liveHost ? onScreen.has(card.id) : false,
        liveHost ? spaceId : 0,
        !!thisSpace?.shared,
        !!tab && tab.id === activeId,
        tab ? contents[tab.id] : undefined,
        item?.file ? locals[item.file] : undefined,
        tab ? stills[tab.id] : undefined,
        tab ? thumbs[tab.id] : undefined,
        tab ? benchThumbs[tab.id] : undefined,
        chips.has(card.id),
        st.views?.[url]
      )
      return (card.url === undefined ? cache.bare : cache.board).get(card.id, d, () =>
        makeModel(st, card, virtual, item, tab, liveHost)
      )
    },
    // what makeModel reads of the board's state (benchThumbs, a module's, is checked card by card above)
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [
      st,
      byId,
      liveHosts,
      thisSpace,
      onScreen,
      spaceId,
      activeId,
      contents,
      locals,
      stills,
      thumbs,
      chips
    ]
  )
  // cards gone from the board: their models go too (checked only once there are clearly more than cards)
  useEffect(() => {
    const cache = cacheRef.current
    const n = st?.cards.length ?? 0
    if (!cache || cache.board.size + cache.bare.size <= n * 2 + 64) return
    const ids = new Set(st?.cards.map((c) => c.id))
    cache.board.prune((id) => ids.has(id))
    cache.bare.prune((id) => ids.has(id))
  }, [st])
  const modelForRef = useRef<(card: { id: number }) => CardModel | null>(() => null)
  /** A card's sharing in this space (its tab presented live, it shared with everyone), for every menu that offers it. */
  const shareOf = (
    id: number
  ): { facts: ShareFacts; url: string; card: CanvasCard | undefined } | null => {
    const s0 = stRef.current
    if (!s0 || !thisSpace?.shared) return null
    const card = s0.cards.find((c) => c.id === id)
    const item = isVirtual(id) ? s0.items[String(id)] : undefined
    const tab = isVirtual(id)
      ? item?.tab !== undefined
        ? byId.get(item.tab)
        : undefined
      : byId.get(id)
    const url = item?.url ?? tab?.url ?? ''
    const priv = !!(tab && (tab.private || tab.tor))
    const isTab = !!modelForRef.current({ id })?.isTab
    // a tab or a file of this computer's can go to a shared space too: live, or as its file (shared/share/doc.ts)
    const sharable = isTab && !priv && /^(https?|file):/i.test(url)
    return {
      url,
      card,
      facts: {
        ...(sharable ? { live: liveTab === id ? ('stop' as const) : ('start' as const) } : {}),
        ...(sharable || canShareFile(item)
          ? {
              share: card?.shared
                ? sharingPaused(card, url)
                  ? ('paused' as const)
                  : ('stop' as const)
                : ('start' as const)
            }
          : {})
      }
    }
  }
  const shareFactsOf = (id: number): ShareFacts => shareOf(id)?.facts ?? {}
  /** A sharing pick from any menu: the card's, the preview's More, a tab's in the strip. */
  const runShareAct = (id: number, act: ShareAct): void => {
    const got = shareOf(id)
    if (!got) return
    const { url, card } = got
    if (act === 'share-live') showLive(liveTab === id ? null : id)
    else if (act === 'share-tab')
      edit(
        (s) => ({
          ...s,
          cards: s.cards.map((c) =>
            c.id !== id
              ? c
              : c.shared
                ? { ...c, shared: false, sharedSite: undefined }
                : { ...c, shared: true, sharedSite: siteOf(url) }
          )
        }),
        { undo: card?.shared ? 'Stop sharing' : 'Share' }
      )
    else if (act === 'share-here')
      edit(
        (s) => ({
          ...s,
          cards: s.cards.map((c) => (c.id === id ? { ...c, sharedSite: siteOf(url) } : c))
        }),
        { undo: 'Share this page' }
      )
  }
  // the latest of them for the other menus (the preview's, the strip's), through context: one value, never stale
  const shareFns = useRef({ shareFactsOf, runShareAct })
  useLayoutEffect(() => {
    shareFns.current = { shareFactsOf, runShareAct }
  })
  const shareMenu = useMemo<ShareMenu>(
    () => ({
      factsOf: (id) => {
        const f = shareFns.current.shareFactsOf(id)
        return f.live || f.share ? f : null
      },
      run: (id, act) => shareFns.current.runShareAct(id, act)
    }),
    []
  )
  /** Every card as words to find it by (title, site, address, its section's name, the page's text when read). */
  const findItems = (model: (card: { id: number }) => CardModel | null): FindItem[] => {
    const sections = new Map((st?.frames ?? []).map((f) => [f.id, f.name]))
    return (st?.cards ?? []).flatMap((c) => {
      const m = model(c)
      if (!m || m.kind === 'pending') return []
      const tab = byId.get(c.id)
      return [
        {
          id: c.id,
          title: m.title ?? '',
          site: m.site ?? '',
          url: tab?.url ?? c.url,
          text: tab ? contents[tab.id]?.text?.slice(0, 4000) : undefined,
          section: c.frame ? sections.get(c.frame) : undefined
        }
      ]
    })
  }
  return { findItems, modelFor, modelForRef, shareFactsOf, runShareAct, shareMenu }
}
