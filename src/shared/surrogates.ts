/**
 * Stand-ins for the ad and analytics scripts sites check for.
 *
 * A blocked script fails to load, and a page that listens for its `error` event, or looks for what it defines
 * (`adsbygoogle.loaded`, `googletag.apiReady`, `google_ad_status`), knows an ad blocker is there. A page waiting on
 * one can also break outright: a link whose click waits for Tag Manager's `eventCallback` never opens. uBlock Origin
 * answers the well-known ones with a neutered copy that defines the same things and loads nothing; these are its
 * redirect resources, from the same resources file as the scriptlets (RESOURCES_URL in src/shared/adblock.ts), so
 * they follow its updates.
 *
 * The same addresses fetched as data (a `fetch(url, { method: 'HEAD' })` probe, the other common check) are let
 * through instead: the file comes back as it really is, and nothing runs it.
 */

/** Each script address, and the resource (by name or alias) that stands in for it. */
export const SURROGATES: ReadonlyArray<{ match: RegExp; resource: string }> = [
  {
    match:
      /^https?:\/\/(?:[\w-]+\.)*googlesyndication\.com\/pagead\/js\/adsbygoogle\.js(?:[?#]|$)/i,
    resource: 'googlesyndication_adsbygoogle.js'
  },
  {
    match:
      /^https?:\/\/(?:[\w-]+\.)*(?:googletagservices\.com|doubleclick\.net|googlesyndication\.com)\/tag\/js\/gpt\.js(?:[?#]|$)/i,
    resource: 'googletagservices_gpt.js'
  },
  {
    match: /^https?:\/\/imasdk\.googleapis\.com\/js\/sdkloader\/ima3\.js(?:[?#]|$)/i,
    resource: 'google-ima.js'
  },
  {
    // YouTube's old check, still made by some players: the file only sets `google_ad_status = 1`
    match: /^https?:\/\/(?:[\w-]+\.)*doubleclick\.net\/instream\/ad_status\.js(?:[?#]|$)/i,
    resource: 'doubleclick_instream_ad_status.js'
  },
  {
    match: /^https?:\/\/(?:www\.)?googletagmanager\.com\/(?:gtm\.js|gtag\/js)(?:[?#]|$)/i,
    resource: 'googletagmanager_gtm.js'
  },
  {
    match: /^https?:\/\/(?:ssl|www)\.google-analytics\.com\/analytics\.js(?:[?#]|$)/i,
    resource: 'google-analytics_analytics.js'
  },
  {
    match: /^https?:\/\/(?:ssl|www)\.google-analytics\.com\/ga\.js(?:[?#]|$)/i,
    resource: 'google-analytics_ga.js'
  },
  {
    match: /^https?:\/\/c\.amazon-adsystem\.com\/aax2\/apstag\.js(?:[?#]|$)/i,
    resource: 'amazon_apstag.js'
  },
  {
    match: /^https?:\/\/(?:[\w-]+\.)*scorecardresearch\.com\/beacon\.js(?:[?#]|$)/i,
    resource: 'scorecardresearch_beacon.js'
  },
  {
    match: /^https?:\/\/widgets\.outbrain\.com\/outbrain\.js(?:[?#]|$)/i,
    resource: 'outbrain-widget.js'
  }
]

/** The stand-in for a script address, by resource name; null when there is none. */
export function surrogateFor(url: string): string | null {
  for (const s of SURROGATES) if (s.match.test(url)) return s.resource
  return null
}

/**
 * What a blocked request gets instead of failing: a stand-in script, `allow` for a probe of a stand-in's address
 * made as data (GET or HEAD only, so nothing is sent to the ad server but the request for the file), or null to
 * stay blocked. `type` is the engine's request type (see requestType in src/shared/adblock.ts).
 */
export function substitute(
  url: string,
  type: string,
  method: string
): { resource: string } | 'allow' | null {
  if (type !== 'script' && type !== 'xmlhttprequest') return null
  const resource = surrogateFor(url)
  if (!resource) return null
  if (type === 'script') return { resource }
  return /^(?:GET|HEAD)$/i.test(method) ? 'allow' : null
}

interface Resource {
  name?: unknown
  aliases?: unknown
  kind?: unknown
  content?: unknown
}

/**
 * The stand-ins as data: URLs (their own content type, base64 content as the resources file keeps it), keyed by
 * the names SURROGATES uses. A name the file does not have is left out, and its script stays blocked.
 */
export function surrogateUrls(resources: unknown): Map<string, string> {
  const out = new Map<string, string>()
  if (!Array.isArray(resources)) return out
  const wanted = new Set(SURROGATES.map((s) => s.resource))
  for (const r of resources as Resource[]) {
    if (!r || typeof r.content !== 'string' || typeof r.name !== 'string') continue
    const mime =
      r.kind &&
      typeof r.kind === 'object' &&
      typeof (r.kind as { mime?: unknown }).mime === 'string'
        ? (r.kind as { mime: string }).mime
        : null
    if (!mime) continue // a scriptlet template, not a file
    const names = [r.name, ...(Array.isArray(r.aliases) ? r.aliases : [])]
    for (const n of names) {
      if (typeof n === 'string' && wanted.has(n) && !out.has(n)) {
        out.set(n, `data:${mime};base64,${r.content}`)
      }
    }
  }
  return out
}
