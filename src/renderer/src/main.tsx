import { DEBUG_UI } from './debugHook' // first: before react-dom
import './styles.css'

import { StrictMode } from 'react'
import { createRoot } from 'react-dom/client'
import { installTypeAhead } from './typeAhead'
import App from './App'
import { Recover } from './Recover'
import { installSpringTokens } from './motion'
import { installTooltips } from './tooltip'
import { installNoHiddenScroll } from './noHiddenScroll'
import { installFormatFocus } from './formatFocus'
import { hideBrokenImages } from '@renderer/brokenImages'
import { followMotionSetting } from '@renderer/motionSetting'

followMotionSetting()

hideBrokenImages()

document.documentElement.dataset.platform = window.api.platform
// macOS: the bars leave room for the window's buttons on their side, and none in full screen (shell.css)
if (window.api.platform === 'darwin') {
  if (window.api.macButtonsRight) document.documentElement.dataset.macButtons = 'right'
  if (window.api.macButtonsWide) document.documentElement.toggleAttribute('data-mac-wide', true)
  window.api.onFullScreen((on) => document.documentElement.toggleAttribute('data-fullscreen', on))
}
installSpringTokens()
installTooltips()
installNoHiddenScroll() // focus near the board's edge never scrolls the interface away
installFormatFocus() // Ctrl+B / Ctrl+U format in a chat box instead of running their shortcuts

// before anything else listens: Ctrl+T then typing at once keeps every key (typeAhead.ts)
installTypeAhead()
createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <Recover what="Panes">
      <App />
    </Recover>
  </StrictMode>
)

if (DEBUG_UI)
  void import('react-scan').then(({ scan }) =>
    scan({ enabled: true, dangerouslyForceRunInProduction: true })
  )
