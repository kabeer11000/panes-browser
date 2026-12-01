import { installTooltips } from '@renderer/tooltip'
import '@renderer/styles.css'
import './permission.css'
import './share.css'

import { StrictMode } from 'react'
import { createRoot } from 'react-dom/client'
import { Permission } from './Permission'
import { installSpringTokens } from '@renderer/motion'
import { followMotionSetting } from '@renderer/motionSetting'

followMotionSetting()

// prefers-color-scheme already matches the active space (see SpaceStore), so the card wears the window's scheme.
document.documentElement.dataset.scheme = matchMedia('(prefers-color-scheme: dark)').matches
  ? 'dark'
  : 'light'

installSpringTokens() // the shared spring as CSS tokens, as in the main window
createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <Permission />
  </StrictMode>
)

installTooltips()
