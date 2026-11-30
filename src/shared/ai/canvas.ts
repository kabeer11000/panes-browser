/**
 * Canvas mode layout, split by concern into ./canvas/: the model and its constants, geometry, arranging a section's
 * contents, editing, tidying, saving and loading, and the cards that are not tabs. Every function is pure (no
 * Electron, no DOM) and deterministic.
 */
export * from './canvas/model'
export * from './canvas/geometry'
export * from './canvas/arrange'
export * from './canvas/edit'
export * from './canvas/tidy'
export * from './canvas/persist'
export * from './canvas/results'
