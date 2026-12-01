import { MotionGlobalConfig } from 'motion/react'

/**
 * The Motion library follows the animations setting: off (data-motion, set by main/uiFx.ts and, before the first
 * paint, public/boot.js), its animations jump to their end. Watched, so turning the setting on or off applies at once
 * in pages already open.
 */
export function followMotionSetting(): void {
  const root = document.documentElement
  const apply = (): void => {
    MotionGlobalConfig.skipAnimations = root.dataset['motion'] === 'off'
  }
  apply()
  new MutationObserver(apply).observe(root, { attributes: true, attributeFilter: ['data-motion'] })
}
