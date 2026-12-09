import type { Grouped } from '@shared/attention'
import type { PlayingTab, PreviewSwipe, Space, TabInfo } from '@shared/types'
import type { LayoutNode } from '@shared/layout'
import type { CardModel } from './model'
import type { TabKind } from '@shared/tabkind'

export interface ExpandSource {
  m: CardModel
  /** Where the card is on screen (relative to the board's root), for the morph. */
  from: { x: number; y: number; w: number; h: number }
  tab?: number
  url?: string
  file?: string
}

/** The preview's props (see Expanded). */
export interface ExpandedProps extends ExpandSource {
  stage: { w: number; h: number }
  reduced: boolean
  answerLinks: (text: string) => void
  /** Where the card is on screen now (it may have moved since: the board glided to it), for the morph back. */
  cardBox?: () => { x: number; y: number; w: number; h: number } | null
  onClose: () => void
  /** Ctrl+W closed this page: show the page it came from instead; false when there is none (the preview closes). */
  onBack?: () => boolean
  /** Where the toolbar sits (Settings): above the page, or below it. */
  bar?: 'top' | 'bottom'
  /** Focus style (Settings): the page lifted in a margin of the board, a minimal toolbar. */
  focus?: boolean
  /** A tab was made for the live page: the card should remember it. */
  onTab: (tab: number) => void
  /** The text of a note was edited. */
  onText?: (text: string) => void
  /** The previous or next card of the same section (arrow keys). */
  onStep?: (dir: -1 | 1) => void
  /** Open straight onto the live page (something the assistant just opened, or a page last looked at live). */
  startLive?: boolean
  /** The person switched between the live page and its words (remembered for the next time it opens). */
  onLive?: (url: string, live: boolean) => void
  /** Open the conversation about this page (the board's Ask handle is under the preview). */
  onAsk?: () => void
  /**
   * The card is in a split view: every tab of the split in order (this card's among them), with its picture. Live,
   * they show side by side; the bar acts on this card's page.
   */
  split?: Array<{ tab: number; snap?: string }>
  /**
   * For a split: the tabs' layout and the tabs themselves, so the split in the preview is the tab view's own (its
   * panes, their heads, the divider, rearranging by dragging), placed over the preview's page area.
   */
  layout?: LayoutNode | null
  allTabs?: TabInfo[]
  thumbs?: Record<number, string>
  /** The card's tab as the browser knows it (address, loading, history, bookmark, sound), when it has one. */
  page?: TabInfo
  /** The preview's recent tabs, this one among them, in an order kept while the preview is open. */
  recent?: CardModel[]
  /** Put another card in this preview, in place (one of `recent`). */
  onSwitch?: (id: number) => void
  /** It replaced another card's preview in place: no opening flight, the page fades in where the last one was. */
  swapped?: boolean
  /**
   * The swap is to a new tab (Ctrl+T over the preview): the page it replaced goes at once instead of staying up until
   * this one paints (a new tab is a new page, never the old one shown a moment longer).
   */
  fresh?: boolean
  /** The card it replaced, where the recent tabs' highlight slides from. */
  swapFrom?: number
  /** Now playing in every space (the island, first in the header's tab strip). */
  island?: { items: readonly PlayingTab[]; spaces: readonly Space[]; activeSpaceId: number }
  /** Go to something playing (its card in this preview, or its own space). */
  onPlaying?: (t: PlayingTab) => void
  /** A notification's words on its tab in the strip, while they show (see usePeeks). */
  peeks?: ReadonlyMap<number, string>
  /** What waits in the tabs (messages, calls), one entry per site or account, for the strip's notifications. */
  waiting?: Grouped<TabInfo>[]
  /** Open another tab in the preview (picked from the notifications). */
  onOpenTab?: (tab: number) => void
  /** The touchpad swipe that closes it (Settings): off, from the very edge, or easier. */
  swipe?: PreviewSwipe
  /**
   * Open `text` in a new tab of `kind` from the page in front (`from`), and put it in this preview in place, its card
   * beside that page's on the board (Ctrl+T over the preview, Shift or Alt+Enter in its address popover).
   */
  onNewTab?: (text: string, kind: TabKind, from?: number) => void
}
