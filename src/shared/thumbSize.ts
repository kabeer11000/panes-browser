/**
 * A tab's picture asked for at the size it is shown: `panes-thumb://...?w=<px>` has main serve a small copy (see
 * smallWidth in tabPictures.ts), so a 48 px preview does not decode a whole page-sized JPEG. Any other address (a
 * data address, a private tab's picture) is returned as it is. An existing `w` is replaced; other query parts and a
 * fragment are kept.
 */
export function sizedThumb(src: string, width: number): string {
  if (!src.startsWith('panes-thumb:') || !(width > 0)) return src
  const w = String(Math.ceil(width))
  const hash = src.indexOf('#')
  const base = hash < 0 ? src : src.slice(0, hash)
  const tail = hash < 0 ? '' : src.slice(hash)
  const q = base.indexOf('?')
  if (q < 0) return `${base}?w=${w}${tail}`
  const parts = base
    .slice(q + 1)
    .split('&')
    .filter((p) => p !== '' && !p.startsWith('w='))
  return `${base.slice(0, q)}?${[...parts, `w=${w}`].join('&')}${tail}`
}
