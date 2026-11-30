/**
 * Where you land when the tab you are on closes: one rule for the board's preview and the tab view, so closing is
 * predictable wherever you are.
 *
 * 1. One pane of a split: the other pane (of several, the one used last). The split is what was on screen.
 * 2. A tab opened from another (a link, Ctrl+T on it) and closed before you left it: back to the tab it came from,
 *    as Chrome does. Once you have been elsewhere that link is gone (main forgets it, see TabInfo.opener).
 * 3. Otherwise the tab used just before it: the next one in the most-recently-used order (in the preview, the second
 *    tab of its strip).
 *
 * `recent`: the other tabs, most recently used first (it may hold the closing tab too; it is skipped). `can`: whether
 * a tab can be landed on (still open; in the preview, one with a card). Null when there is nowhere to go.
 */
export function landAfterClose(
  closing: number,
  o: {
    recent: readonly number[]
    opener?: number | null
    split?: readonly number[]
    can?: (id: number) => boolean
  }
): number | null {
  const can = (id: number): boolean => id !== closing && (o.can?.(id) ?? true)
  const split = o.split ?? []
  if (split.includes(closing)) {
    const rank = (id: number): number => {
      const i = o.recent.indexOf(id)
      return i < 0 ? Infinity : i
    }
    const others = split.filter(can)
    // used last first; never used ones keep the split's own order (sort is stable)
    if (others.length > 0) return [...others].sort((a, b) => rank(a) - rank(b))[0]
  }
  if (o.opener !== undefined && o.opener !== null && can(o.opener)) return o.opener
  return o.recent.find(can) ?? null
}
