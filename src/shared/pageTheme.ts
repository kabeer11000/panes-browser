import type { SpaceMode } from './types/spaces'

/**
 * The colours a panes:// page wears: the active space's light or dark mode and the window's chrome variables (accent,
 * space colour, readable tint). The preload fetches it synchronously and puts it on <html> before the first paint, so
 * moving between pages (each a separate load) never shows the default colours first.
 */
export interface PageTheme {
  mode: SpaceMode
  vars: Record<string, string>
}

const MODES: readonly SpaceMode[] = ['system', 'dark', 'light']

/** A theme from IPC, or null when it is not one. Only `--` custom properties with string values are kept. */
export function parsePageTheme(v: unknown): PageTheme | null {
  if (!v || typeof v !== 'object') return null
  const { mode, vars } = v as { mode?: unknown; vars?: unknown }
  if (!MODES.includes(mode as SpaceMode)) return null
  const out: Record<string, string> = {}
  if (vars && typeof vars === 'object') {
    for (const [k, val] of Object.entries(vars as Record<string, unknown>)) {
      if (k.startsWith('--') && typeof val === 'string') out[k] = val
    }
  }
  return { mode: mode as SpaceMode, vars: out }
}

/** The scheme a mode resolves to; 'system' follows prefers-color-scheme. */
export function schemeOf(mode: SpaceMode, systemDark: boolean): 'dark' | 'light' {
  if (mode === 'dark' || mode === 'light') return mode
  return systemDark ? 'dark' : 'light'
}

/** The parts of <html> the theme is written to (an interface so it can be tested without a DOM). */
export interface ThemeRoot {
  style: { setProperty(name: string, value: string): void }
  dataset: { scheme?: string }
}

export function applyPageTheme(root: ThemeRoot, theme: PageTheme, systemDark: boolean): void {
  for (const [k, v] of Object.entries(theme.vars)) root.style.setProperty(k, v)
  root.dataset.scheme = schemeOf(theme.mode, systemDark)
}
