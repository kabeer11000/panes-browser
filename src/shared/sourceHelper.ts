import type { ScreenSource } from './types'

/**
 * Listing screens and windows (desktopCapturer.getSources) out of Panes' main process.
 *
 * On Windows a listing holds the main process of the app that asks for half a second or more, and Electron only offers
 * it in an app's main process. So Panes starts its own executable once more as a short-lived helper: the loader sees
 * SOURCES_FLAG before anything else (no single-instance lock, no window, a throwaway data folder), lists what it is
 * asked for, prints one line and exits. Everything here is pure: what is asked, what comes back, and fixing up the ids
 * of Panes' own windows.
 */

/** The switch that starts Panes as the helper, with the request after `=`. */
export const SOURCES_FLAG = '--panes-list-sources'
/** The line the helper prints its answer on (Chromium may write its own lines to the same stream). */
export const SOURCES_MARK = 'PANES-SOURCES '
/**
 * What the loader tells the app it can do: `sources` is the helper protocol version it runs. A loader only changes with
 * an installer, so an app layer running under an older loader (none) lists in-process instead of starting a copy of
 * Panes that would hand its arguments to the running one.
 */
export const SOURCES_PROTOCOL = 1
/** Longest a helper may take before Panes lists in-process instead (a cold start plus a listing is about 1.2 s). */
export const HELPER_TIMEOUT_MS = 5000
/** The helper gives up on its own after this, whatever happens (a listing that never comes back). */
export const HELPER_SELF_EXIT_MS = 15_000

const MAX_THUMB = 1920
const MAX_SOURCES = 500
const MAX_ID = 200
const MAX_NAME = 500
/** A JPEG data URL of a 320x180 picture is ~10 KB; anything far beyond that is not one of ours. */
const MAX_THUMB_URL = 2_000_000

export type SourceKind = ScreenSource['kind']

export interface SourceRequest {
  types: SourceKind[]
  /** Picture size; 0x0 lists names only, which takes no pictures at all. */
  thumb: { width: number; height: number }
}

const isObject = (v: unknown): v is Record<string, unknown> =>
  typeof v === 'object' && v !== null && !Array.isArray(v)
const isSize = (v: unknown): v is number => Number.isSafeInteger(v) && (v as number) >= 0
const KINDS: readonly SourceKind[] = ['screen', 'window']

/** A request checked field by field, or null. Kinds are de-duplicated and kept in a fixed order. */
export function checkRequest(raw: unknown): SourceRequest | null {
  if (!isObject(raw) || !Array.isArray(raw['types']) || !isObject(raw['thumb'])) return null
  const asked = raw['types']
  if (asked.some((t) => !KINDS.includes(t as SourceKind))) return null
  const types = KINDS.filter((k) => asked.includes(k))
  const { width, height } = raw['thumb']
  if (types.length === 0 || !isSize(width) || !isSize(height)) return null
  if (width > MAX_THUMB || height > MAX_THUMB) return null
  return { types, thumb: { width, height } }
}

/** The switch, with the request, for the helper's command line. */
export function requestArg(req: SourceRequest): string {
  return `${SOURCES_FLAG}=${Buffer.from(JSON.stringify(req)).toString('base64url')}`
}

/**
 * The request on a command line: undefined when the switch is not there (a normal start), null when it is there but
 * unreadable (a helper start all the same: it must not go on to start Panes). Only switches count: nothing after `--`,
 * where the links and files handed to Panes go.
 */
export function requestFromArgv(argv: readonly string[]): SourceRequest | null | undefined {
  const prefix = `${SOURCES_FLAG}=`
  const end = argv.indexOf('--')
  const switches = end === -1 ? argv : argv.slice(0, end)
  const arg = switches.find((a) => a === SOURCES_FLAG || a.startsWith(prefix))
  if (arg === undefined) return undefined
  try {
    return checkRequest(JSON.parse(Buffer.from(arg.slice(prefix.length), 'base64url').toString()))
  } catch {
    return null
  }
}

/**
 * The helper's arguments. A packaged Panes starts its own app whatever it is given; a development Electron needs the
 * app's folder first.
 */
export function helperArgs(req: SourceRequest, packaged: boolean, appPath: string): string[] {
  return packaged ? [requestArg(req)] : [appPath, requestArg(req)]
}

/** What desktopCapturer gives, as far as a listing reads it (structural, so this stays free of Electron). */
export interface RawSource {
  id: string
  name: string
  thumbnail: { isEmpty(): boolean; toJPEG(quality: number): Uint8Array }
}

/** One source for the picker. Pictures are small JPEGs: a PNG of each, made on the main thread, was what made it slow. */
export function toScreenSource(s: RawSource, withThumb: boolean): ScreenSource {
  const thumb =
    withThumb && !s.thumbnail.isEmpty()
      ? `data:image/jpeg;base64,${Buffer.from(s.thumbnail.toJPEG(60)).toString('base64')}`
      : ''
  return { id: s.id, name: s.name, kind: sourceKind(s.id), thumb, icon: '' }
}

export const sourceKind = (id: string): SourceKind =>
  id.startsWith('screen:') ? 'screen' : 'window'

/** The helper's answer, as the one line it prints. */
export function formatAnswer(sources: readonly ScreenSource[]): string {
  return `${SOURCES_MARK}${JSON.stringify(sources)}\n`
}

const ID = /^(screen|window):-?\d+:-?\d+$/

function checkSource(v: unknown): ScreenSource | null {
  if (!isObject(v)) return null
  const { id, name, thumb } = v
  if (typeof id !== 'string' || id.length > MAX_ID || !ID.test(id)) return null
  if (typeof name !== 'string' || typeof thumb !== 'string') return null
  if (
    thumb !== '' &&
    (!thumb.startsWith('data:image/jpeg;base64,') || thumb.length > MAX_THUMB_URL)
  )
    return null
  return { id, name: name.slice(0, MAX_NAME), kind: sourceKind(id), thumb, icon: '' }
}

/**
 * The sources in what the helper printed, or null when there is no answer line or it is damaged (Panes then lists
 * in-process). Only the last answer line counts; a source that does not read right is dropped on its own.
 */
export function parseAnswer(output: string): ScreenSource[] | null {
  const line = output
    .split(/\r?\n/)
    .reverse()
    .find((l) => l.startsWith(SOURCES_MARK))
  if (line === undefined) return null
  try {
    const raw: unknown = JSON.parse(line.slice(SOURCES_MARK.length))
    if (!Array.isArray(raw)) return null
    return raw
      .slice(0, MAX_SOURCES)
      .map(checkSource)
      .filter((s): s is ScreenSource => s !== null)
  } catch {
    return null
  }
}

/** The native window handle in a window id (`window:<handle>:<n>`), or null for a screen or anything else. */
export function windowHandle(id: string): string | null {
  const m = /^window:(-?\d+):-?\d+$/.exec(id)
  return m ? m[1] : null
}

/**
 * Panes' own windows as Panes itself names them. Listed from another process, a window's id ends in `:0`; Panes'
 * own listing ends its own windows' ids in the number Chromium knows the window by (`:1`...), which lets it capture
 * them from inside. `own` are those ids (BrowserWindow.getMediaSourceId); a listed window with the same handle takes
 * its id, so a pick shares the window the way an in-process listing would have.
 */
export function withOwnIds(
  sources: readonly ScreenSource[],
  own: readonly string[]
): ScreenSource[] {
  const byHandle = new Map<string, string>()
  for (const id of own) {
    const h = windowHandle(id)
    if (h !== null) byHandle.set(h, id)
  }
  if (byHandle.size === 0) return [...sources]
  return sources.map((s) => {
    const h = s.kind === 'window' ? windowHandle(s.id) : null
    const id = h === null ? undefined : byHandle.get(h)
    return id && id !== s.id ? { ...s, id } : s
  })
}
