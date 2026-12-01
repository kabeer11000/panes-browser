import type { TabInfo, TabsState } from './types'
import { reuse } from './reuse'
import { LOAD_FIELDS } from './tabPush'

/**
 * The tabs' state goes to the window as patches: only the tabs that came, went, moved or changed, and the other
 * fields that changed. With thousands of tabs the whole state was most of every push: built, copied through IPC,
 * and walked again by the window (reuse) to find the one tab whose title changed.
 *
 * Each patch is numbered and says which number it follows. A receiver that is not at that number (it missed one, or
 * has nothing yet) asks for the whole state again (tabs:get) and carries on from there.
 */
export interface TabsPatch {
  /** This patch's number. */
  v: number
  /** The number it follows: the receiver applies it only when that is the state it has. */
  base: number
  /** The whole state (the first push): what the receiver had is replaced. */
  full?: TabsState
  /** Every tab's id in order, when a tab came, went or moved. Tabs left out of it are gone. */
  order?: number[]
  /** Tabs that are new or changed, whole. */
  tabs?: TabInfo[]
  /** The other fields of the state that changed. */
  globals?: Partial<TabsGlobals>
}

/** Everything in the state but the tabs. */
export type TabsGlobals = Omit<TabsState, 'tabs'>

/**
 * Deep equality for what IPC carries (plain objects, arrays, primitives); anything else by identity. It runs for every
 * tab on every push, so it is written for speed: primitives are compared in the loop, without a call, and no key
 * arrays are made.
 */
export function deepEqual(a: unknown, b: unknown): boolean {
  if (a === b) return true
  if (typeof a !== 'object' || typeof b !== 'object' || a === null || b === null) {
    return a !== a && b !== b // NaN
  }
  if (Array.isArray(a)) {
    if (!Array.isArray(b) || a.length !== b.length) return false
    for (let i = 0; i < a.length; i++) if (!deepEqual(a[i], b[i])) return false
    return true
  }
  if (Array.isArray(b) || !isPlain(a) || !isPlain(b)) return false
  let n = 0
  for (const k in a) {
    const x = a[k]
    const y = b[k]
    if (x !== y) {
      if (typeof x === 'object' && typeof y === 'object' && x !== null && y !== null) {
        if (!deepEqual(x, y)) return false
      } else if (!(x !== x && y !== y)) return false
    } else if (x === undefined && !(k in b)) return false
    n++
  }
  for (const k in b) if (k) n--
  return n === 0
}

/**
 * Every field of TabInfo, to keep sameTabInfo complete: a field added to TabInfo and not here fails to compile, and
 * the tests check sameTabInfo tells each one apart.
 */
export const TAB_INFO_FIELDS = {
  id: 1,
  url: 1,
  title: 1,
  favicon: 1,
  loading: 1,
  private: 1,
  tor: 1,
  pinned: 1,
  capture: 1,
  groupId: 1,
  pip: 1,
  unloaded: 1,
  usedAt: 1,
  openedAt: 1,
  opener: 1,
  audible: 1,
  playing: 1,
  muted: 1,
  attention: 1,
  aiTitle: 1,
  bookmarked: 1,
  canGoBack: 1,
  canGoForward: 1
} as const satisfies Record<keyof TabInfo, 1>

/** Every field of TabAttention, for the same reason (sameTabInfo compares them one by one). */
export const ATTENTION_FIELDS = {
  count: 1,
  unseen: 1,
  call: 1,
  messages: 1
} as const satisfies Record<keyof TabInfo['attention'], 1>

/**
 * Whether two tabs are the same, field by field (deepEqual says the same, slower). Each push compares every tab of
 * the space with what was sent: with thousands of tabs the generic comparison was milliseconds a push, this is a
 * small part of that.
 */
export function sameTabInfo(a: TabInfo, b: TabInfo): boolean {
  if (a === b) return true
  return (
    a.id === b.id &&
    a.url === b.url &&
    a.title === b.title &&
    a.favicon === b.favicon &&
    a.loading === b.loading &&
    a.private === b.private &&
    a.tor === b.tor &&
    a.pinned === b.pinned &&
    a.groupId === b.groupId &&
    a.pip === b.pip &&
    a.unloaded === b.unloaded &&
    a.usedAt === b.usedAt &&
    a.openedAt === b.openedAt &&
    a.opener === b.opener &&
    'opener' in a === 'opener' in b &&
    a.audible === b.audible &&
    a.playing === b.playing &&
    'playing' in a === 'playing' in b &&
    a.muted === b.muted &&
    a.aiTitle === b.aiTitle &&
    a.bookmarked === b.bookmarked &&
    a.canGoBack === b.canGoBack &&
    a.canGoForward === b.canGoForward &&
    (a.capture === b.capture || deepEqual(a.capture, b.capture)) &&
    (a.attention === b.attention ||
      (a.attention.count === b.attention.count &&
        a.attention.unseen === b.attention.unseen &&
        a.attention.call === b.attention.call &&
        deepEqual(a.attention.messages, b.attention.messages)))
  )
}

function isPlain(v: object): v is Record<string, unknown> {
  const p = Object.getPrototypeOf(v)
  return p === Object.prototype || p === null
}

/** Whether a patch carries no change at all (sent anyway: a push is also a signal, see useTabDrag). */
export function emptyPatch(p: TabsPatch): boolean {
  return !p.full && !p.order && !p.tabs?.length && !(p.globals && Object.keys(p.globals).length)
}

/**
 * The sending side (main): keeps what it sent last and makes the patch from there to a new state. What it keeps of
 * the fields other than tabs is a copy: some are main's own objects, changed in place (a space renamed), and a kept
 * reference would always look the same as the new state.
 */
export class TabsPatcher {
  private sent: TabsState | null = null
  private byId = new Map<number, TabInfo>()
  private v = 0

  /** Whether a tab of that id went to the window in the last patch (it knows that tab). */
  knows(id: number): boolean {
    return this.byId.has(id)
  }

  /**
   * The patch from what was sent last to `next`, which is taken as sent. Null when nothing changed, unless `always`
   * (then an empty patch, numbered like any other).
   */
  diff(next: TabsState, always = false): TabsPatch | null {
    const prev = this.sent
    if (!prev) {
      this.take(next, keepGlobals(next))
      return { v: ++this.v, base: 0, full: this.snapshot()!.state }
    }
    const patch: TabsPatch = { v: this.v + 1, base: this.v }
    // tabs: the same ids in the same order, and which of them differ
    let moved = prev.tabs.length !== next.tabs.length
    const changed: TabInfo[] = []
    const tabs: TabInfo[] = new Array(next.tabs.length)
    for (let i = 0; i < next.tabs.length; i++) {
      const t = next.tabs[i]
      if (!moved && prev.tabs[i].id !== t.id) moved = true
      // in place so far: the tab sent at this place is this one (no lookup)
      const old = moved ? this.byId.get(t.id) : prev.tabs[i]
      if (old && sameTabInfo(old, t)) tabs[i] = old
      else {
        changed.push(t)
        tabs[i] = t
      }
    }
    if (moved) patch.order = next.tabs.map((t) => t.id)
    if (changed.length) patch.tabs = changed
    const globals: Record<string, unknown> = {}
    const kept: Record<string, unknown> = {}
    let anyGlobal = false
    for (const k of Object.keys(next) as Array<keyof TabsState>) {
      if (k === 'tabs') continue
      if (Object.prototype.hasOwnProperty.call(prev, k) && deepEqual(prev[k], next[k])) {
        kept[k] = prev[k]
      } else {
        globals[k] = next[k]
        kept[k] = copy(next[k])
        anyGlobal = true
      }
    }
    if (anyGlobal) patch.globals = globals as Partial<TabsGlobals>
    if (!always && emptyPatch(patch)) return null
    this.v = patch.v
    this.sent = { ...(kept as TabsGlobals), tabs }
    if (moved) {
      this.byId.clear()
      for (const t of tabs) this.byId.set(t.id, t)
    } else for (const t of changed) this.byId.set(t.id, t)
    return patch
  }

  /** What was sent last, whole, and its number (tabs:get: the window starts or catches up from it). */
  snapshot(): { state: TabsState; v: number } | null {
    return this.sent ? { state: this.sent, v: this.v } : null
  }

  private take(next: TabsState, globals: TabsGlobals): void {
    this.sent = { ...globals, tabs: next.tabs.slice() }
    this.byId.clear()
    for (const t of next.tabs) this.byId.set(t.id, t)
  }
}

function keepGlobals(s: TabsState): TabsGlobals {
  const out: Record<string, unknown> = {}
  for (const k of Object.keys(s)) if (k !== 'tabs') out[k] = copy(s[k as keyof TabsState])
  return out as TabsGlobals
}

/** A deep copy of plain data (the kept side of a field that may change in place). */
function copy<T>(v: T): T {
  return v !== null && typeof v === 'object' ? structuredClone(v) : v
}

/** Raised by applyPatch for a patch that does not fit the state it is given (a tab it names is not there). */
export class PatchGap extends Error {}

/**
 * `prev` with `p` applied (p.base must be prev's number; the caller checks). Unchanged tabs and fields keep their
 * objects, a changed tab keeps the parts of it that did not change (reuse), and a patch that changes nothing gives
 * back `prev` itself, so the window does not render. Throws PatchGap when the patch does not fit.
 */
export function applyPatch(
  prev: TabsState,
  p: TabsPatch,
  /** Where a tab of prev.tabs is, if the caller keeps that: a patch that moved nothing then costs only its tabs. */
  at?: (id: number) => number | undefined
): TabsState {
  if (p.full) return reuseState(prev, p.full)
  let tabs = prev.tabs
  if (p.order || p.tabs?.length) {
    const changed = new Map<number, TabInfo>()
    for (const t of p.tabs ?? []) changed.set(t.id, t)
    if (p.order) {
      const before = new Map<number, TabInfo>()
      for (const t of prev.tabs) before.set(t.id, t)
      tabs = p.order.map((id) => {
        const old = before.get(id)
        const now = changed.get(id)
        if (now) return old ? reuse(old, now) : now
        if (!old) throw new PatchGap(`tab ${id} is not known`)
        return old
      })
      if (changed.size > 0 && changed.size > countIn(p.order, changed)) {
        throw new PatchGap('a changed tab is not in the order')
      }
    } else if (at) {
      tabs = prev.tabs.slice()
      for (const now of changed.values()) {
        const i = at(now.id)
        if (i === undefined || tabs[i]?.id !== now.id)
          throw new PatchGap('a changed tab is not known')
        tabs[i] = reuse(tabs[i], now)
      }
    } else {
      let found = 0
      tabs = prev.tabs.map((t) => {
        const now = changed.get(t.id)
        if (!now) return t
        found++
        return reuse(t, now)
      })
      if (found !== changed.size) throw new PatchGap('a changed tab is not known')
    }
    if (sameItems(tabs, prev.tabs)) tabs = prev.tabs
  }
  let out: TabsState | null = tabs === prev.tabs ? null : { ...prev, tabs }
  for (const [k, v] of Object.entries(p.globals ?? {})) {
    const key = k as keyof TabsGlobals
    const next = reuse(prev[key], v as never)
    if (next === prev[key]) continue
    out ??= { ...prev }
    ;(out as unknown as Record<string, unknown>)[key] = next
  }
  return out ?? prev
}

/**
 * reuse() for a whole state taken in place of another (a full patch, tabs:get): tabs are matched by id, not by place,
 * so a tab that moved still keeps its object.
 */
export function reuseState(prev: TabsState, next: TabsState): TabsState {
  const before = new Map<number, TabInfo>()
  for (const t of prev.tabs) before.set(t.id, t)
  const tabs = next.tabs.map((t) => {
    const old = before.get(t.id)
    return old ? reuse(old, t) : t
  })
  const out: Record<string, unknown> = {}
  let same = sameItems(tabs, prev.tabs) && Object.keys(prev).length === Object.keys(next).length
  for (const k of Object.keys(next) as Array<keyof TabsState>) {
    if (k === 'tabs') continue
    out[k] = k in prev ? reuse(prev[k], next[k]) : next[k]
    if (out[k] !== prev[k] || !(k in prev)) same = false
  }
  if (same) return prev
  return { ...(out as TabsGlobals), tabs: sameItems(tabs, prev.tabs) ? prev.tabs : tabs }
}

function countIn(order: number[], m: Map<number, unknown>): number {
  let n = 0
  for (const id of order) if (m.has(id)) n++
  return n
}

function sameItems<T>(a: readonly T[], b: readonly T[]): boolean {
  if (a.length !== b.length) return false
  for (let i = 0; i < a.length; i++) if (a[i] !== b[i]) return false
  return true
}

const loadField = new Set<string>(LOAD_FIELDS)

/**
 * The patch only moves tabs' load fields (see shared/tabPush.ts loadOnly): no tab came, went or moved, nothing else
 * changed, and every changed tab differs from its old self in those fields alone. Such a push can be drawn when the
 * window has a moment. `before` looks up a tab as it was.
 */
export function patchLoadOnly(before: (id: number) => TabInfo | undefined, p: TabsPatch): boolean {
  if (p.full || p.order || !p.tabs?.length) return false
  if (p.globals && Object.keys(p.globals).length) return false
  let moved = false
  for (const t of p.tabs) {
    const old = before(t.id) as unknown as Record<string, unknown> | undefined
    if (!old) return false
    const now = t as unknown as Record<string, unknown>
    for (const k of new Set([...Object.keys(old), ...Object.keys(now)])) {
      if (deepEqual(old[k], now[k])) continue
      if (!loadField.has(k)) return false
      moved = true
    }
  }
  return moved
}

/**
 * The receiving side (the window, its preload): the state as patched so far and its number. A patch that does not
 * follow on (missed, or nothing to patch yet) is a gap: the caller fetches the whole state and hands it to take().
 */
export class TabsMirror {
  state: TabsState | null = null
  v = -1
  /** The last applied patch only moved tabs' load fields (patchLoadOnly). */
  loadOnly = false
  private byId = new Map<number, TabInfo>()
  /** Each tab's place in state.tabs. */
  private index = new Map<number, number>()

  /** 'applied' (state may be the same object if nothing changed), 'stale' (already past it), or 'gap'. */
  apply(p: TabsPatch): 'applied' | 'stale' | 'gap' {
    this.loadOnly = false
    if (p.full) {
      if (p.v <= this.v) return 'stale'
      this.set(this.state ? reuseState(this.state, p.full) : p.full, p.v)
      return 'applied'
    }
    if (this.state && p.v <= this.v) return 'stale'
    if (!this.state || p.base !== this.v) return 'gap'
    let next: TabsState
    try {
      next = applyPatch(this.state, p, (id) => this.index.get(id))
    } catch (e) {
      if (e instanceof PatchGap) return 'gap'
      throw e
    }
    this.loadOnly = next !== this.state && patchLoadOnly((id) => this.byId.get(id), p)
    if (!p.order && next.tabs !== this.state.tabs) {
      // the same tabs in the same places: only the changed ones to note
      for (const t of p.tabs ?? []) this.byId.set(t.id, next.tabs[this.index.get(t.id)!])
      this.state = next
      this.v = p.v
    } else this.set(next, p.v)
    return 'applied'
  }

  /** The whole state, numbered (from tabs:get). Taken only when newer than what is here; true when taken. */
  take(state: TabsState, v: number): boolean {
    if (this.state && v <= this.v) return false
    this.loadOnly = false
    this.set(this.state ? reuseState(this.state, state) : state, v)
    return true
  }

  private set(state: TabsState, v: number): void {
    if (state.tabs !== this.state?.tabs) {
      this.byId.clear()
      this.index.clear()
      state.tabs.forEach((t, i) => {
        this.byId.set(t.id, t)
        this.index.set(t.id, i)
      })
    }
    this.state = state
    this.v = v
  }
}
