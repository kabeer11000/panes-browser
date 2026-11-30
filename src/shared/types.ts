/**
 * Types shared by main, preloads and renderers (IPC payloads, the window APIs, settings), split by concern into
 * ./types/. Type-only: nothing here exists at run time.
 */
export type * from './types/spaces'
export type * from './types/panesApi'
export type * from './types/settings'
export type * from './types/pages'
export type * from './types/windows'
