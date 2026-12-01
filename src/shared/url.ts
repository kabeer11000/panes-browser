const DEFAULT_SEARCH = 'https://duckduckgo.com/?q='
const ALLOWED_SCHEMES = new Set(['http', 'https', 'file', 'panes', 'panes-shared'])
const LOCAL = /^(localhost|\d{1,3}(\.\d{1,3}){3})(:\d+)?([/?#]|$)/i
const DOMAIN = /^[^\s/?#:@]+\.[a-z]{2,}(:\d+)?([/?#]|$)/i

const WIN_DRIVE = /^[a-z]:[\\/]/i // C:\ or C:/
const UNC = /^\\\\[^\\/\s]+[\\/][^\\/]/ // \\server\share
const POSIX = /^\/[^/]/ // /home/me (one slash: // is a protocol-relative address)
const HOME = /^~[\\/]/ // ~/notes.txt

/**
 * A path on this computer as a file: address, or null when the input is not one. Windows (C:\a\b, C:/a/b, \\server\share),
 * macOS and Linux (/a/b, and ~/a/b given the home folder). Spaces are kept (paths have them), quotes from Windows' "Copy
 * as path" are dropped, and each part is encoded so #, % and ? in a file name stay part of it.
 */
export function filePathUrl(raw: string, home?: string): string | null {
  let s = raw.trim()
  if (s.length > 1 && s.startsWith('"') && s.endsWith('"')) s = s.slice(1, -1).trim()
  if (home && HOME.test(s)) s = home.replace(/[\\/]+$/, '') + s.slice(1)
  const parts = (p: string): string => p.split('/').map(encodeURIComponent).join('/')
  if (WIN_DRIVE.test(s)) {
    const p = s.replace(/\\/g, '/')
    return `file:///${p.slice(0, 2).toUpperCase()}${parts(p.slice(2))}`
  }
  if (UNC.test(s)) return `file:${parts(s.replace(/\\/g, '/'))}`
  if (POSIX.test(s)) return `file://${parts(s)}`
  return null
}

/**
 * Turn address bar input into a loadable URL, or a search URL. Empty stays empty. A path on this computer opens as a
 * file: address (filePathUrl); `home` lets ~/ paths do so too.
 */
export function resolveInput(raw: string, search = DEFAULT_SEARCH, home?: string): string {
  const s = raw.trim()
  if (!s) return ''
  const file = filePathUrl(s, home)
  if (file) return file
  // an empty page is an address, not a search: typing it, or a page opening one to write into, must not go to the engine
  if (/^about:blank$/i.test(s)) return 'about:blank'
  const scheme = /^([a-z][a-z0-9+.-]*):\/\//i.exec(s)
  if (scheme) {
    return ALLOWED_SCHEMES.has(scheme[1].toLowerCase()) ? s : search + encodeURIComponent(s)
  }
  if (/\s/.test(s)) return search + encodeURIComponent(s)
  if (LOCAL.test(s)) return 'http://' + s
  if (DOMAIN.test(s)) return 'https://' + s
  return search + encodeURIComponent(s)
}

/** Short label for a URL: host without www, falling back to the raw string. */
export function displayHost(url: string): string {
  try {
    const u = new URL(url)
    return u.host.replace(/^www\./, '') || url
  } catch {
    return url
  }
}

/** Host plus the rest of the address, for showing a full URL with the site name emphasised. */
export function splitUrl(url: string): { host: string; rest: string } {
  try {
    const u = new URL(url)
    if (u.protocol !== 'http:' && u.protocol !== 'https:') return { host: url, rest: '' }
    const path = u.pathname === '/' ? '' : u.pathname
    return { host: u.host.replace(/^www\./, ''), rest: path + u.search + u.hash }
  } catch {
    return { host: url, rest: '' }
  }
}
