/** Hue 0-360, saturation and lightness 0-1. */
export interface Hsl {
  h: number
  s: number
  l: number
}

export function hexToHsl(hex: string): Hsl {
  const n = parseInt(hex.slice(1), 16)
  const r = ((n >> 16) & 255) / 255
  const g = ((n >> 8) & 255) / 255
  const b = (n & 255) / 255
  const max = Math.max(r, g, b)
  const min = Math.min(r, g, b)
  const l = (max + min) / 2
  const d = max - min
  if (d === 0) return { h: 0, s: 0, l }
  const s = d / (1 - Math.abs(2 * l - 1))
  const h =
    max === r
      ? ((g - b) / d + (g < b ? 6 : 0)) * 60
      : max === g
        ? ((b - r) / d + 2) * 60
        : ((r - g) / d + 4) * 60
  return { h, s, l }
}

export function hslToHex({ h, s, l }: Hsl): string {
  const c = (1 - Math.abs(2 * l - 1)) * s
  const x = c * (1 - Math.abs(((h / 60) % 2) - 1))
  const m = l - c / 2
  const [r, g, b] =
    h < 60
      ? [c, x, 0]
      : h < 120
        ? [x, c, 0]
        : h < 180
          ? [0, c, x]
          : h < 240
            ? [0, x, c]
            : h < 300
              ? [x, 0, c]
              : [c, 0, x]
  const hex = (v: number): string =>
    Math.round((v + m) * 255)
      .toString(16)
      .padStart(2, '0')
  return `#${hex(r)}${hex(g)}${hex(b)}`
}

/** Blend two #rrggbb colours; `t` is how much of `a` (0 to 1). */
export function mixHex(a: string, b: string, t: number): string {
  const k = Math.min(1, Math.max(0, t))
  const ch = (hex: string, shift: number): number => (parseInt(hex.slice(1), 16) >> shift) & 255
  const part = (shift: number): string =>
    Math.round(ch(a, shift) * k + ch(b, shift) * (1 - k))
      .toString(16)
      .padStart(2, '0')
  return `#${part(16)}${part(8)}${part(0)}`
}

/** How much of a space's colour reaches the page background, per unit of its intensity. Mirrors --stage-bg in styles.css. */
export const STAGE_SHARE = 0.28
export const STAGE_BASE = { dark: '#121216', light: '#ffffff' } as const

/** The page area's background (new tab, panes:// pages, error pages) in a space: its colour, softly. */
export function stageBackground(color: string, tint: number, dark: boolean): string {
  return mixHex(color, dark ? STAGE_BASE.dark : STAGE_BASE.light, tint * STAGE_SHARE)
}

// ---- legibility ----

/** Light as the eye counts it (WCAG relative luminance), 0 black to 1 white. */
export function luminance(hex: string): number {
  const n = parseInt(hex.slice(1), 16)
  const lin = (v: number): number => (v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4)
  return (
    0.2126 * lin(((n >> 16) & 255) / 255) +
    0.7152 * lin(((n >> 8) & 255) / 255) +
    0.0722 * lin((n & 255) / 255)
  )
}

/** WCAG contrast ratio, 1 (none) to 21 (black on white). Body text should have at least 4.5. */
export function contrastRatio(a: string, b: string): number {
  const [hi, lo] = [luminance(a), luminance(b)].sort((x, y) => y - x)
  return (hi + 0.05) / (lo + 0.05)
}

/** The interface's text and plain window colour in each scheme, as the CSS tokens set them. */
export const UI_TEXT = {
  dark: { fg: '#f4f4f8', dim: 0.74, base: '#15151b' },
  light: { fg: '#101015', dim: 0.72, base: '#eeeef4' }
} as const

/**
 * How readable the dimmest interface text is on the window when it is tinted: the worst contrast over the
 * theme's one or two colours. The window is its base colour with each theme colour washed over it by `tint`.
 */
export function legibility(
  color: string,
  color2: string | null,
  tint: number,
  dark: boolean
): number {
  const { fg, dim, base } = dark ? UI_TEXT.dark : UI_TEXT.light
  let worst = Infinity
  for (const c of color2 ? [color, color2] : [color]) {
    const bg = mixHex(c, base, tint)
    worst = Math.min(worst, contrastRatio(mixHex(fg, bg, dim), bg))
  }
  return worst
}

/**
 * The strongest tint at which the interface text is still comfortably readable (4.5 to 1, the usual bar
 * for small text). A bright yellow or a deep navy cannot be pushed as far as a mid blue: that is what
 * keeps any colour a person picks from producing a window they cannot read.
 */
export function maxSafeTint(
  color: string,
  color2: string | null,
  dark: boolean,
  limit = 0.7
): number {
  const ok = (t: number): boolean => legibility(color, color2, t, dark) >= 4.5
  if (ok(limit)) return limit
  let lo = 0
  let hi = limit
  for (let i = 0; i < 18; i++) {
    const mid = (lo + hi) / 2
    if (ok(mid)) lo = mid
    else hi = mid
  }
  return lo
}

export type Scheme = 'single' | 'analogous' | 'complementary' | 'triad' | 'split' | 'free'

/** Hue offset of the second colour for each harmony. */
export const SCHEME_OFFSETS: Record<Exclude<Scheme, 'single' | 'free'>, number> = {
  analogous: 35,
  complementary: 180,
  triad: 120,
  split: 150
}

// Saturation range the picker allows: no greys, no neon.
export const S_MIN = 0.4
export const S_MAX = 0.84

/** Perceived brightness differs by hue, so blues are lifted a little and yellows deepened. */
function lightnessFor(h: number): number {
  const blue = Math.cos(((h - 250) * Math.PI) / 180) // 1 at blue, -1 at yellow
  return 0.56 + 0.06 * blue
}

/** A pleasant colour for a wheel position: hue in degrees, t = distance from centre (0 to 1). */
export function tasteful(h: number, t: number): string {
  const hue = ((h % 360) + 360) % 360
  const k = Math.min(1, Math.max(0, t))
  return hslToHex({ h: hue, s: S_MIN + (S_MAX - S_MIN) * k, l: lightnessFor(hue) })
}

/** Inverse of `tasteful` for placing a puck: how far from the centre a colour sits, 0 to 1. */
export function wheelDistance(hex: string): number {
  const { s } = hexToHsl(hex)
  return Math.min(1, Math.max(0, (s - S_MIN) / (S_MAX - S_MIN)))
}

/** The partner colour for a harmony, kept inside the tasteful band. */
export function harmonize(hex: string, scheme: Exclude<Scheme, 'single' | 'free'>): string {
  const { h, s } = hexToHsl(hex)
  const t = Math.min(1, Math.max(0, (s - S_MIN) / (S_MAX - S_MIN)))
  return tasteful(h + SCHEME_OFFSETS[scheme], Math.min(1, t + 0.1))
}

const ACCENT_MIN_CONTRAST = 3 // loaders, switches and focus rings need to be seen, not read

const ACCENT_CHROMA = 0.6 // how much of the space colour's saturation the accent keeps: calm, not neon

/** An accent is never this close to black or white: it would read as ink or as the page, not as a highlight. */
const ACCENT_MIN_L = 0.28
const ACCENT_MAX_L = 0.82

/**
 * A colour made fit to be the accent in this theme: kept as it is when it already shows, else only its lightness moves
 * (hue and saturation stay), first out of the near-black and near-white ends, then just far enough to reach
 * ACCENT_MIN_CONTRAST against the window. Pure white, pure black, greys and very light or very dark picks all land on
 * a usable colour, and the result is the nearest one to what was asked for.
 */
export function safeAccent(color: string, dark: boolean): string {
  const base = dark ? UI_TEXT.dark.base : UI_TEXT.light.base
  const { h, s } = hexToHsl(color)
  const l0 = Math.min(ACCENT_MAX_L, Math.max(ACCENT_MIN_L, hexToHsl(color).l))
  const at = (l: number): string => hslToHex({ h, s, l })
  const shows = (l: number): boolean => contrastRatio(at(l), base) >= ACCENT_MIN_CONTRAST
  const start = l0 === hexToHsl(color).l ? color : at(l0)
  if (contrastRatio(start, base) >= ACCENT_MIN_CONTRAST) return start
  // the window is dark: lighter until it shows; light: darker. The nearest lightness that shows, found by halving.
  let near = l0
  let far = dark ? 1 : 0
  if (!shows(far)) return at(far)
  for (let i = 0; i < 24; i++) {
    const mid = (near + far) / 2
    if (shows(mid)) far = mid
    else near = mid
  }
  return at(far)
}

/**
 * The interface highlight. A colour the user picked in Settings wins, made safe for the theme (safeAccent). Otherwise
 * the accent is the space's own hue, muted, made safe the same way: only its lightness moves, so it stays a colour
 * (mixing it toward black, as before, turned a purple space's accent near-black). It does not depend on how strongly
 * the background is tinted, so every space has an accent that belongs to it.
 */
export function accentFor(
  setting: string,
  defaultAccent: string,
  color: string,
  dark: boolean
): string {
  if (setting.toLowerCase() !== defaultAccent.toLowerCase()) return safeAccent(setting, dark)
  return spaceAccent(color, dark)
}

/** The accent a space lends when none is picked: its hue, muted (ACCENT_CHROMA), made safe for the theme. */
export function spaceAccent(color: string, dark: boolean): string {
  const { h, s, l } = hexToHsl(color)
  return safeAccent(hslToHex({ h, s: s * ACCENT_CHROMA, l }), dark)
}

/** The CSS variables that make a view wear the window's colours: shared by the window and its popover views. */
export function chromeVars(
  theme: { color: string; color2: string | null; tint: number },
  dark: boolean,
  accentSetting: string,
  defaultAccent: string
): Record<string, string> {
  const safe = Math.min(theme.tint, maxSafeTint(theme.color, theme.color2, dark))
  const accent = accentFor(accentSetting, defaultAccent, theme.color, dark)
  return {
    '--space': theme.color,
    '--space2': theme.color2 ?? theme.color,
    '--tint': `${Math.round(safe * 100)}%`,
    '--accent': accent,
    // the accent the space itself would lend (Settings shows it on the "Space colour" swatch)
    '--space-accent': spaceAccent(theme.color, dark),
    // what reads on a solid accent surface (a chosen tool, a primary button): white or near-black, whichever is clearer
    '--accent-fg':
      contrastRatio(accent, '#ffffff') >= contrastRatio(accent, '#16161a') ? '#ffffff' : '#16161a'
  }
}
