/**
 * Where a tab opened from another goes in the tab list: straight after the tab it came from, after the ones already
 * opened from that tab (a run of links middle-clicked stays together, in the order clicked), as Chrome does. Opened at
 * the end, a background tab was somewhere far away, with no sign of where. `order` holds `id` or not; the rest keep
 * their order. When `from` is not in the list, `id` goes last.
 */
export function placeAfterOpener(
  order: readonly number[],
  id: number,
  from: number,
  openerOf: (tab: number) => number | null | undefined
): number[] {
  const rest = order.filter((t) => t !== id)
  let at = rest.indexOf(from)
  if (at < 0) return [...rest, id]
  while (at + 1 < rest.length && openerOf(rest[at + 1]) === from) at++
  return [...rest.slice(0, at + 1), id, ...rest.slice(at + 1)]
}
