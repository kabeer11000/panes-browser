/**
 * Whether two lists hold the same ids in the same order. What the tab lists key their glider and page colour on:
 * joining every id into a string on each render cost a 30 kB string per render with 5000 tabs; this runs only when
 * the list itself changes (hooks/useOrderKey.ts), and stops at the first difference.
 */
export function sameOrder(
  a: readonly { readonly id: number }[],
  b: readonly { readonly id: number }[]
): boolean {
  if (a === b) return true
  if (a.length !== b.length) return false
  for (let i = 0; i < a.length; i++) if (a[i].id !== b[i].id) return false
  return true
}
