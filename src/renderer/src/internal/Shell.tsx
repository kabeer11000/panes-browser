import { useEffect, useState } from 'react'
import { INTERNAL_PAGES, type InternalPage } from '@shared/settings'
import type { SpaceMode } from '@shared/types'
import { useScheme } from '@renderer/useScheme'
import { scrollEdges } from '@shared/scrollEdges'
import {
  BookmarkIcon,
  DownloadIcon,
  HistoryIcon,
  HourglassIcon,
  KeyIcon,
  SettingsIcon,
  ShieldIcon,
  SoftwareIcon
} from '@renderer/components/icons'
import { Bookmarks } from './pages/Bookmarks'
import { Downloads } from './pages/Downloads'
import { History } from './pages/History'
import { Passwords } from './pages/Passwords'
import { Settings } from './pages/Settings'
import { Privacy } from './pages/Privacy'
import { Software } from './pages/Software'
import { ScreenTime } from './pages/ScreenTime'
import { isGate } from './pages/ScreenTimeGate'

const PAGES: Record<
  InternalPage,
  { title: string; icon: React.JSX.Element; view: () => React.JSX.Element }
> = {
  history: { title: 'History', icon: <HistoryIcon />, view: History },
  bookmarks: { title: 'Bookmarks', icon: <BookmarkIcon />, view: Bookmarks },
  downloads: { title: 'Downloads', icon: <DownloadIcon />, view: Downloads },
  passwords: { title: 'Passwords', icon: <KeyIcon />, view: Passwords },
  settings: { title: 'Settings', icon: <SettingsIcon />, view: Settings },
  privacy: { title: 'Private and Tor', icon: <ShieldIcon />, view: Privacy },
  software: { title: 'Software', icon: <SoftwareIcon />, view: Software },
  'screen-time': { title: 'Screen time', icon: <HourglassIcon />, view: ScreenTime }
}

const current = (INTERNAL_PAGES as readonly string[]).includes(location.hostname)
  ? (location.hostname as InternalPage)
  : 'history'

/** Whether the page has content above and below what is on screen, for the fades at those edges. */
function useScrollEdges(): { top: boolean; bottom: boolean } {
  const [edges, setEdges] = useState({ top: false, bottom: false })
  useEffect(() => {
    const el = document.scrollingElement ?? document.documentElement
    let frame = 0
    const measure = (): void => {
      frame = 0
      const next = scrollEdges(el.scrollTop, el.clientHeight, el.scrollHeight)
      setEdges((prev) => (prev.top === next.top && prev.bottom === next.bottom ? prev : next))
    }
    const schedule = (): void => {
      if (!frame) frame = requestAnimationFrame(measure)
    }
    measure()
    window.addEventListener('scroll', schedule, { passive: true })
    window.addEventListener('resize', schedule)
    // lists load and grow after the first frame, sections open and close
    const ro = new ResizeObserver(schedule)
    ro.observe(document.body)
    return () => {
      cancelAnimationFrame(frame)
      window.removeEventListener('scroll', schedule)
      window.removeEventListener('resize', schedule)
      ro.disconnect()
    }
  }, [])
  return edges
}

export function Shell(): React.JSX.Element {
  const page = PAGES[current]
  const View = page.view

  // The preload normally has the colours before the first paint (shared/pageTheme.ts), so the page renders at once.
  // Without them the content waits for the settings, so light mode never paints dark first.
  const theme = window.panesInternal.theme
  const [ready, setReady] = useState(theme !== null)
  const [mode, setMode] = useState<SpaceMode>(theme?.mode ?? 'system')
  const scheme = useScheme(mode)
  useEffect(() => {
    document.documentElement.dataset.scheme = scheme
  }, [scheme])

  useEffect(() => {
    document.title = page.title
  }, [page.title])

  // the window's colours changed (another kind of page came to the front): this page follows at once
  useEffect(() => window.panesInternal.onTheme((t) => setMode(t.mode)), [])

  useEffect(() => {
    if (theme) return
    void window.panesInternal.getSettings().then((s) => {
      const { scheme: m, chromeVars } = s as {
        scheme?: SpaceMode
        chromeVars?: Record<string, string>
      }
      // The page wears the window's colours (accent, space colour, readable tint), so recolouring a space recolours it too.
      for (const [k, v] of Object.entries(chromeVars ?? {}))
        document.documentElement.style.setProperty(k, v)
      setMode(m ?? 'system')
      document.documentElement.style.removeProperty('--stage-bg')
      setReady(true)
    })
  }, [theme])

  const edges = useScrollEdges()

  if (!ready) return <></>

  return (
    <>
      <main className="int-main" aria-label={page.title}>
        <View />
      </main>
      <div className={'int-edge top' + (edges.top ? ' on' : '')} aria-hidden="true" />
      <div className={'int-edge bottom' + (edges.bottom ? ' on' : '')} aria-hidden="true" />
      {/* a screen time gate stands in for a website: Panes' own pages are not a way on from it */}
      {!isGate && (
        <nav className="int-tabs" aria-label="Panes pages">
          <div className="int-tabs-pill">
            {INTERNAL_PAGES.map((p) => (
              <a
                key={p}
                href={`panes://${p}`}
                aria-current={p === current ? 'page' : undefined}
                aria-label={PAGES[p].title}
                // only the current page shows its name: the others say it on hover
                title={p === current ? undefined : PAGES[p].title}
              >
                {PAGES[p].icon}
                <span>{PAGES[p].title}</span>
              </a>
            ))}
          </div>
        </nav>
      )}
    </>
  )
}
