/**
 * Where a page's view goes among the window's views: over the window's own interface and the other pages, under
 * everything floating over the pages (menus, cards, the circle overlay, the dock). Added on top as it used to be, each
 * page shown pushed the floating views under it, and each then had to be raised again as it opened, which drew it
 * anew: a menu came up unfinished and settled a moment later.
 *
 * The index is the view's final place among `kids` (with it taken out first, as Electron reorders a child it has).
 */
export function pageSlot<T>(
  kids: readonly T[],
  view: T,
  isPage: (v: T) => boolean,
  isInterface: (v: T) => boolean
): number {
  const rest = kids.filter((v) => v !== view)
  let at = 0
  rest.forEach((v, i) => {
    if (isPage(v) || isInterface(v)) at = i + 1
  })
  return at
}
