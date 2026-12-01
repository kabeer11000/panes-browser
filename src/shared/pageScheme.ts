import type { SpaceMode } from './types'

/**
 * The colour scheme a web page is told it is in (prefers-color-scheme). The window itself goes dark while a private or
 * Tor tab is in front, but pages never follow that: a page shown, or kept behind, flipped from light to dark and back
 * at every switch, a moment after it was already on screen.
 * - A normal or private tab: the space's own mode (its light, its dark, or the system's).
 * - A Tor tab: always light, as Tor Browser says, whatever the space or the computer: one more thing that would tell
 *   its person apart from everyone else on Tor.
 */
export function pageScheme(mode: SpaceMode, systemDark: boolean, tor: boolean): 'light' | 'dark' {
  if (tor) return 'light'
  if (mode === 'system') return systemDark ? 'dark' : 'light'
  return mode
}

/** The media features a tab's page is given (Emulation.setEmulatedMedia), and their key, to send only a change. */
export function pageMedia(
  scheme: 'light' | 'dark',
  reduceMotion: boolean | null
): { key: string; features: Array<{ name: string; value: string }> } {
  const features: Array<{ name: string; value: string }> = [
    { name: 'prefers-color-scheme', value: scheme }
  ]
  // null: not ours to say (a Tor tab: a preference few have marks them out), left to the browser
  if (reduceMotion !== null)
    features.push({ name: 'prefers-reduced-motion', value: reduceMotion ? 'reduce' : '' })
  return { key: features.map((f) => `${f.name}=${f.value}`).join(';'), features }
}
