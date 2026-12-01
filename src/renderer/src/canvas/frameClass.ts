import { FRAME_COLORS, type CanvasFrame } from '@shared/ai/canvas'

/**
 * A section's classes, as its element (FrameView) wears them. The GPU layer reads a section's look from these, also
 * for a section far off screen that has no element.
 */
export const frameClass = (frame: CanvasFrame, selected: boolean): string =>
  'cv-frame ' +
  frame.kind +
  (frame.color !== undefined ? ` fc${frame.color % FRAME_COLORS}` : '') +
  (frame.stack ? ' stack' : '') +
  (selected ? ' sel' : '')
