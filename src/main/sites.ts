import { webContents, type Session } from 'electron'
import type { CaptureState } from '@shared/capture'
import { isPermKind, originOf, PERM_KINDS, type PermDecision } from '@shared/permissions'
import { normalizeSites, siteListed, ZOOM_LEVEL_MAX, ZOOM_LEVEL_MIN } from '@shared/memory'
import { DEFAULT_THEME, sanitizeSiteTheme, siteKey } from '@shared/sitetheme'
import type { TabKind } from '@shared/tabkind'
import type { SiteCert, SiteInfo, SitePatch, SiteTheme } from '@shared/types'
import type { PermissionManager } from './permissions'
import type { SettingsStore } from './settings'
import type { SpaceStore } from './spaces'
import { boostKey } from '@shared/privacy'
import { kindSites, siteListsFor, writeSiteLists } from './privateSessions'

/** The page the site settings are about: the active tab. */
export interface ActiveSite {
  url: string
  title: string
  favicon: string | null
  loading: boolean
  spaceId: number
  contentsId: number
  /** The tab's own session: the normal profile's, or a private or Tor one. */
  session: Session
  kind: TabKind
  capture: CaptureState
}

interface Deps {
  settings: SettingsStore
  spaces: SpaceStore
  permissions: PermissionManager
  active: () => ActiveSite | null
  /** How many requests the ad blocker has stopped on the page shown in the given WebContents. */
  blocked: (contentsId: number) => number
  /** How large pages start out in a space (a zoom level). */
  defaultZoom: (spaceId: number) => number
  /** Mute or unmute a whole site, for the tabs of one kind. */
  muteSite: (key: string, muted: boolean, kind: TabKind) => void
  /** Reload the active tab. */
  reload: () => void
  /** Re-apply boosts and zoom after a change. */
  changed: () => void
}

const ZOOM_LIMITS = { min: ZOOM_LEVEL_MIN, max: ZOOM_LEVEL_MAX }

const CERTS_KEPT = 400
/** The certificate each host last presented this run, as Chromium judged it: per session, so a host visited in a Tor
 *  or private tab leaves nothing in the normal profile's site panel. */
const certsBySession = new WeakMap<Session, Map<string, SiteCert>>()
const certsOf = (s: Session): Map<string, SiteCert> => {
  let m = certsBySession.get(s)
  if (!m) {
    m = new Map()
    certsBySession.set(s, m)
  }
  return m
}

/** A private or Tor session's certificates seen are forgotten with its last tab. */
export function forgetCertificates(session: Session): void {
  certsBySession.delete(session)
}

/**
 * Note the certificates sites in `session` present, for the site settings to show. The verdict stays Chromium's
 * (-3 means "use Chromium's own result"); this only looks.
 */
export function watchCertificates(session: Session): void {
  session.setCertificateVerifyProc((req, callback) => {
    const certs = certsOf(session)
    const c = req.certificate
    certs.delete(req.hostname) // re-inserted last, so the oldest host is the one dropped
    certs.set(req.hostname, {
      subject: c.subject?.commonName || c.subjectName,
      issuer: c.issuer?.organizations?.[0] || c.issuerName,
      validFrom: c.validStart * 1000,
      validTo: c.validExpiry * 1000,
      ok: req.errorCode === 0
    })
    if (certs.size > CERTS_KEPT) certs.delete(certs.keys().next().value as string)
    callback(-3)
  })
}

/**
 * Everything you can set for one site from the address bar: its permissions, its ad blocker exception, its boost
 * in this space, its zoom, sound and data. A thin layer over the stores that already hold each of those; every
 * write goes through them, so a change shows up wherever else they are shown.
 */
export class SiteSettings {
  constructor(private d: Deps) {}

  async info(): Promise<SiteInfo | null> {
    const page = this.d.active()
    const key = page && siteKey(page.url)
    const origin = page && originOf(page.url)
    if (!page || !key || !origin) return null
    // Everything else is read after this wait, so the state sent includes any change made during it.
    const cookies = await page.session.cookies.get({ url: origin }).catch(() => [])
    const settings = this.d.settings.get()
    // a private or Tor tab reads and writes its kind's own lists (in memory), never the normal profile's
    const lists = siteListsFor(page.kind, settings)
    const space = this.d.spaces.get(page.spaceId)
    const url = new URL(origin)
    const wc = webContents.fromId(page.contentsId) ?? null
    const { perms, reload } = this.d.permissions.siteState(page.session, origin, wc)
    const secure = url.protocol === 'https:'
    return {
      key,
      origin,
      host: url.host,
      title: page.title,
      favicon: page.favicon,
      loading: page.loading,
      secure,
      cert: secure ? (certsOf(page.session).get(url.hostname) ?? null) : null,
      tabKind: page.kind,
      cookies: cookies.length,
      spaceName: space?.name ?? '',
      adblock: {
        global: settings.adblock,
        off: siteListed(key, lists.adblockOffSites),
        cosmetic: !siteListed(key, lists.adblockCosmeticOffSites),
        blocked: this.d.blocked(page.contentsId),
        aggressiveGlobal: settings.adblockAggressive,
        aggressive: settings.adblockAggressive || siteListed(key, lists.adblockAggressiveSites)
      },
      boost: this.boostOf(page, key),
      theme: { color: space?.color ?? '#6e7bff', tint: space?.tint ?? 0 },
      keepLoaded: siteListed(key, lists.neverUnloadSites),
      muted: siteListed(key, lists.mutedSites),
      zoom: lists.siteZoom[key] ?? this.d.defaultZoom(page.spaceId),
      defaultZoom: this.d.defaultZoom(page.spaceId),
      perms,
      reload,
      capture: page.capture
    }
  }

  async update(raw: unknown): Promise<SiteInfo | null> {
    const page = this.d.active()
    const key = page && siteKey(page.url)
    const origin = page && originOf(page.url)
    if (!page || !key || !origin || !raw || typeof raw !== 'object') return this.info()
    const patch = raw as SitePatch
    const kind = page.kind
    // A private or Tor tab's answers are its own session's: they never reach the normal profile's. Its other choices
    // (zoom, sound, ad blocking, boosts) stay with its kind, in memory (main/privateSessions.ts), never in settings.
    const perms = this.d.permissions.storeFor(page.session)
    const lists = (): ReturnType<typeof siteListsFor> => siteListsFor(kind, this.d.settings.get())
    const write = (p: Parameters<typeof writeSiteLists>[2]): void =>
      writeSiteLists(kind, this.d.settings, p)

    if (patch.reset === true) {
      const l = lists()
      const zoom = { ...l.siteZoom }
      delete zoom[key]
      write({
        adblockOffSites: l.adblockOffSites.filter((s) => s !== key),
        adblockCosmeticOffSites: l.adblockCosmeticOffSites.filter((s) => s !== key),
        adblockAggressiveSites: l.adblockAggressiveSites.filter((s) => s !== key),
        neverUnloadSites: l.neverUnloadSites.filter((s) => s !== key),
        siteZoom: zoom
      })
      if (siteListed(key, l.mutedSites)) this.d.muteSite(key, false, kind)
      this.setBoost(page, key, null)
      perms?.set(origin, PERM_KINDS, null)
    }
    if (typeof patch.adblockOff === 'boolean') {
      const rest = lists().adblockOffSites.filter((s) => s !== key)
      write({ adblockOffSites: patch.adblockOff ? [...rest, key] : rest })
    }
    if (typeof patch.adblockCosmetic === 'boolean') {
      const rest = lists().adblockCosmeticOffSites.filter((s) => s !== key)
      write({ adblockCosmeticOffSites: patch.adblockCosmetic ? rest : [...rest, key] })
    }
    if (typeof patch.adblockAggressive === 'boolean') {
      const rest = lists().adblockAggressiveSites.filter((s) => s !== key)
      write({ adblockAggressiveSites: patch.adblockAggressive ? [...rest, key] : rest })
    }
    if (typeof patch.zoom === 'number' && Number.isFinite(patch.zoom)) {
      const rest = { ...lists().siteZoom }
      delete rest[key]
      // the settings store keeps a normal tab's within range; a private kind's is kept in range here
      const level = Math.min(ZOOM_LIMITS.max, Math.max(ZOOM_LIMITS.min, patch.zoom))
      if (level !== this.d.defaultZoom(page.spaceId)) rest[key] = level
      write({ siteZoom: rest })
    }
    if (typeof patch.muted === 'boolean') this.d.muteSite(key, patch.muted, kind)
    if (typeof patch.keepLoaded === 'boolean') {
      const rest = lists().neverUnloadSites.filter((s) => s !== key)
      write({ neverUnloadSites: normalizeSites(patch.keepLoaded ? [...rest, key] : rest) })
    }
    if (patch.clearData === true) await this.clearData(page.session, origin)
    if (patch.boost !== undefined) this.setBoost(page, key, sanitizeSiteTheme(patch.boost))
    // Hiding or restoring one element edits the boost's list without the panel having to send all of it.
    const edit = typeof patch.zapAdd === 'string' || typeof patch.zapRemove === 'string'
    if (edit) {
      const current = this.boostOf(page, key) ?? DEFAULT_THEME
      const zap = current.zap.filter((z) => z !== patch.zapRemove)
      if (typeof patch.zapAdd === 'string') zap.push(patch.zapAdd)
      this.setBoost(page, key, sanitizeSiteTheme({ ...current, zap }))
    }
    if (patch.perm && isPermKind(patch.perm.kind)) {
      const { kind, decision } = patch.perm
      const valid = decision === 'allow' || decision === 'block' ? decision : null
      perms?.set(origin, [kind], valid as PermDecision | null)
    }
    this.d.changed()
    if (patch.reload === true) this.d.reload()
    return this.info()
  }

  /** A site's boost as the page's tab sees it: the space's for a normal tab, its kind's own for a private or Tor one. */
  private boostOf(page: ActiveSite, key: string): SiteTheme | null {
    if (page.kind === 'normal') return this.d.spaces.get(page.spaceId)?.sites[key] ?? null
    return kindSites.of(page.kind).boosts[boostKey(page.spaceId, key)] ?? null
  }

  private setBoost(page: ActiveSite, key: string, theme: SiteTheme | null): void {
    if (page.kind === 'normal') return this.d.spaces.setSite(page.spaceId, key, theme)
    const boosts = kindSites.of(page.kind).boosts
    const k = boostKey(page.spaceId, key)
    if (theme) boosts[k] = theme
    else delete boosts[k]
  }

  /**
   * Forget what the site keeps: its storage, and every cookie it would be sent. Clearing by origin covers the
   * site's own host; cookies set for a parent domain (.example.com) are removed one by one.
   */
  private async clearData(session: Session, origin: string): Promise<void> {
    await session.clearStorageData({ origin }).catch(() => {})
    const left = await session.cookies.get({ url: origin }).catch(() => [])
    await Promise.all(
      left.map((c) => {
        const host = (c.domain ?? '').replace(/^\./, '')
        const url = `${c.secure ? 'https' : 'http'}://${host || new URL(origin).hostname}${c.path ?? '/'}`
        return session.cookies.remove(url, c.name).catch(() => {})
      })
    )
  }
}
