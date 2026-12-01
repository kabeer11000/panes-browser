import { installTooltips } from '@renderer/tooltip'
import '@renderer/styles.css'
import './controls.css'
import './internal.css'

import { StrictMode } from 'react'
import { createRoot } from 'react-dom/client'
import { Shell } from './Shell'
import { Reader } from './pages/Reader'
import { Recover } from '@renderer/Recover'
import { installSpringTokens } from '@renderer/motion'
import { applyPageTheme } from '@shared/pageTheme'
import { hideBrokenImages } from '@renderer/brokenImages'
import { followMotionSetting } from '@renderer/motionSetting'

followMotionSetting()

hideBrokenImages()

// Before the first paint. The preload normally put the page's colours on <html> already; this repeats it in case <html>
// did not exist yet then. Without a theme (main did not answer) the page stays see-through until Shell has fetched one,
// so the view's own, already tinted, background shows instead of a flash of the default colours.
const systemDark = matchMedia('(prefers-color-scheme: dark)').matches
const theme = window.panesInternal?.theme
if (theme) applyPageTheme(document.documentElement, theme, systemDark)
else {
  document.documentElement.dataset.scheme = systemDark ? 'dark' : 'light'
  document.documentElement.style.setProperty('--stage-bg', 'transparent')
}

installSpringTokens() // the shared spring as CSS tokens, as in the main window
createRoot(document.getElementById('root')!).render(
  <StrictMode>
    {/* panes://reader shares this entry (and its preload API) but not the settings shell around it */}
    <Recover what="this page">{location.hostname === 'reader' ? <Reader /> : <Shell />}</Recover>
  </StrictMode>
)

installTooltips()
