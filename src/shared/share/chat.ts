import * as Y from 'yjs'
import { MAX_SEND, safeFileName } from './transfer'

/**
 * A shared space's chat (tasks/shared-spaces.md, phase 8): messages in the room's document, so sealed end to end like
 * the board, kept by everyone in it and by the relay's log. Panes and the web board read and write it the same way.
 */
export interface ChatMessage {
  id: string
  name: string
  color: string
  text: string
  /** When it was written (ms, the writer's clock). */
  at: number
  /** The writer's document id (their session): finds them in the room (a file they offer). */
  by: number
  /** The writer's lasting id, the same across their restarts (`by` is new each time): whose messages are whose. */
  from?: string
  /**
   * A file they offer (renderer/fileSend.ts): fetched straight from their Panes while it is open (`by` finds them in
   * the room), never kept in the room. `text` says the same in words, for where files are not taken (the web board).
   */
  file?: ChatFile
  /** When its writer last changed it (ms, their clock); absent when never (see applyChatOps). */
  edited?: number
  /** Taken back by its writer or the room's owner: drawn as a quiet stub, its words and file gone. */
  deleted?: true
}

export interface ChatFile {
  /** The offer's id, as its sender knows it. */
  id: string
  name: string
  size: number
}

/** A file offered in a message, checked; null for anything else. */
function cleanFile(v: unknown): ChatFile | null {
  const f = v as Record<string, unknown> | null
  if (!f || typeof f !== 'object') return null
  if (typeof f.id !== 'string' || !/^[0-9a-f-]{8,40}$/.test(f.id)) return null
  if (typeof f.name !== 'string' || !Number.isSafeInteger(f.size)) return null
  const size = f.size as number
  if (size < 0 || size > MAX_SEND) return null
  return { id: f.id, name: safeFileName(f.name), size }
}

/** How many a room keeps (older ones go as new ones come), and how long one may be. */
export const CHAT_KEEP = 500
export const CHAT_TEXT_MAX = 2000
/** How many are read out at a time (the latest). */
export const CHAT_SHOWN = 200
/** How long after writing a message its writer may still change its words. Taking it back has no limit. */
export const CHAT_EDIT_MS = 15 * 60_000
/** What a message taken back reads as (also where it is not drawn apart: the web board, older Panes' notices). */
export const DELETED_TEXT = 'Message deleted'

const chatArray = (doc: Y.Doc): Y.Array<unknown> => doc.getArray('chat')
/** A lasting id, and a message's id: the same shape. */
const LASTING_ID = /^[A-Za-z0-9_-]{6,40}$/

/** One message from the document, checked (anyone in the room may write anything there); null for anything else. */
export function cleanMessage(v: unknown): ChatMessage | null {
  const o = v as Record<string, unknown> | null
  if (!o || typeof o !== 'object') return null
  if (typeof o.id !== 'string' || !LASTING_ID.test(o.id)) return null
  if (typeof o.text !== 'string' || !o.text.trim()) return null
  if (typeof o.at !== 'number' || !Number.isFinite(o.at)) return null
  const file = o.file === undefined ? null : cleanFile(o.file)
  return {
    ...(file ? { file } : {}),
    id: o.id,
    name: typeof o.name === 'string' && o.name.trim() ? o.name.slice(0, 40) : 'Someone',
    color: typeof o.color === 'string' && /^#[0-9a-f]{6}$/i.test(o.color) ? o.color : '#888888',
    text: o.text.slice(0, CHAT_TEXT_MAX),
    at: o.at,
    by: typeof o.by === 'number' && Number.isSafeInteger(o.by) ? o.by : 0,
    ...(typeof o.from === 'string' && LASTING_ID.test(o.from) ? { from: o.from } : {})
  }
}

/** This person, as the chat tells their messages from others'. */
export interface ChatMe {
  /** Their document id now (this session). */
  client: number
  /** Their lasting id (see ChatMessage.from). */
  from?: string
  /** Their name and colour now: how a message written before messages carried `from` is known as theirs. */
  name?: string
  color?: string
  /** They own the room (they shared the space): they may take back anyone's message and clear the chat. */
  owner?: boolean
}

/** Whether this person wrote the message, in this session or an earlier one. */
export function isMine(m: ChatMessage, me: ChatMe): boolean {
  if (m.by === me.client) return true
  if (m.from) return m.from === me.from
  // ponytail: older messages carry no lasting id, so they go by name and colour; someone else with the same name and
  // colour reads as this person, and a renamed person's older messages as someone else
  return !!me.name && m.name === me.name && m.color === me.color
}

/** Whether two messages are from one person (across their restarts when both carry a lasting id). */
function sameWriter(a: ChatMessage, b: ChatMessage): boolean {
  return a.from && b.from ? a.from === b.from : a.by === b.by
}

/** The latest messages, oldest first, with the changes made to them since (applyChatOps). */
export function chatOf(doc: Y.Doc, shown = CHAT_SHOWN): ChatMessage[] {
  const all = chatArray(doc).toArray()
  const out: ChatMessage[] = []
  for (let i = Math.max(0, all.length - shown); i < all.length; i++) {
    const m = cleanMessage(all[i])
    if (m) out.push(m)
  }
  // a clear whose last message is older than these leaves them all (they came after it)
  return applyChatOps(out, readOps(doc), chatOwner(doc))
}

/*
 * Changes after the fact: a writer's edit, a message taken back, the owner's clear. They live in their own map
 * ('chatOps'; older Panes never read it, and show the messages as written) under `kind:target:from`: one per person,
 * kind and message, the latest winning, so no one's change can overwrite another person's. Every reader applies only
 * the changes the rules allow (opAllowed), whoever wrote them into the room: a change in someone's name to a message
 * that is not theirs is left out everywhere, not only in the sender's window. A change that came before its message
 * (or whose message has not reached this reader yet) waits in the map until the message is here.
 *
 * ponytail: everyone in a room holds one key and `from` is what the writer says it is, so a modified client that
 * copies someone's `from` can still speak for them (and Yjs lets it delete array items outright). Per-person signing
 * keys, with the owner's pinned in the invite link, would close that; until then the rules hold for every Panes and
 * web board, not against a hostile one.
 */
export type ChatOpKind = 'edit' | 'del' | 'clear'
export interface ChatOp {
  kind: ChatOpKind
  /** The message changed; for a clear, the last one cleared (everything up to it in the room's order goes). */
  target: string
  /** Who made the change (their lasting id). */
  from: string
  /** When (ms, their clock). */
  at: number
  /** An edit's new words. */
  text?: string
}

const KINDS: readonly string[] = ['edit', 'del', 'clear'] satisfies ChatOpKind[]
const chatOps = (doc: Y.Doc): Y.Map<unknown> => doc.getMap('chatOps')
const opKey = (op: Pick<ChatOp, 'kind' | 'target' | 'from'>): string =>
  `${op.kind}:${op.target}:${op.from}`

/** The room's owner (the lasting id of whoever shared the space), or null in a room made before owners were kept. */
export function chatOwner(doc: Y.Doc): string | null {
  const o = doc.getMap('meta').get('owner')
  return typeof o === 'string' && LASTING_ID.test(o) ? o : null
}

/** One change from the map, checked (anyone in the room may write anything there); null for anything else. */
export function cleanOp(key: string, v: unknown): ChatOp | null {
  const [kind, target, from, extra] = key.split(':')
  if (extra !== undefined || !kind || !KINDS.includes(kind)) return null
  if (!target || !from || !LASTING_ID.test(target) || !LASTING_ID.test(from)) return null
  const o = v as Record<string, unknown> | null
  if (!o || typeof o !== 'object' || typeof o.at !== 'number' || !Number.isFinite(o.at)) return null
  const op: ChatOp = { kind: kind as ChatOpKind, target, from, at: o.at }
  if (kind !== 'edit') return op
  const text = typeof o.text === 'string' ? o.text.trim().slice(0, CHAT_TEXT_MAX) : ''
  return text ? { ...op, text } : null
}

function readOps(doc: Y.Doc): ChatOp[] {
  const out: ChatOp[] = []
  chatOps(doc).forEach((v, k) => {
    const op = cleanOp(k, v)
    if (op) out.push(op)
  })
  return out
}

/**
 * Whether a change may be made to a message: its words by its writer, within CHAT_EDIT_MS and not a file's; taking
 * it back by its writer or the owner; clearing by the owner. A message from before lasting ids (no `from`) is no
 * one's to change, only the owner's to take back. The same rule for the window's buttons and for every reader.
 */
export function opAllowed(
  op: Pick<ChatOp, 'kind' | 'from' | 'at'>,
  m: ChatMessage,
  owner: string | null
): boolean {
  const writer = !!m.from && op.from === m.from
  const isOwner = !!owner && op.from === owner
  if (op.kind === 'edit') return writer && !m.file && op.at >= m.at && op.at - m.at <= CHAT_EDIT_MS
  if (op.kind === 'del') return writer || isOwner
  return isOwner
}

/** Whether this person may make that change to a message now (the window's Edit and Delete). */
export function canChange(
  kind: 'edit' | 'del',
  m: ChatMessage,
  me: ChatMe,
  now = Date.now()
): boolean {
  if (m.deleted || !me.from) return false
  return opAllowed({ kind, from: me.from, at: now }, m, me.owner ? me.from : null)
}

/**
 * Messages (oldest first, in the room's order) with the changes the rules allow: everything up to the owner's latest
 * clear goes, a message taken back is a stub (whatever edits it had, and without its file), an edit puts its words in
 * place. Pure.
 */
export function applyChatOps(
  messages: ChatMessage[],
  ops: ChatOp[],
  owner: string | null
): ChatMessage[] {
  if (!ops.length) return messages
  const index = new Map(messages.map((m, i) => [m.id, i]))
  let cut = -1
  const gone = new Set<string>()
  const edits = new Map<string, ChatOp>()
  for (const op of ops) {
    const i = index.get(op.target)
    if (i === undefined || !opAllowed(op, messages[i]!, owner)) continue
    if (op.kind === 'clear') cut = Math.max(cut, i)
    else if (op.kind === 'del') gone.add(op.target)
    else if (op.at > (edits.get(op.target)?.at ?? -Infinity)) edits.set(op.target, op)
  }
  return messages.slice(cut + 1).map((m) => {
    if (gone.has(m.id)) {
      const { id, name, color, at, by, from } = m
      return {
        id,
        name,
        color,
        at,
        by,
        ...(from ? { from } : {}),
        text: DELETED_TEXT,
        deleted: true
      }
    }
    const e = edits.get(m.id)
    return e?.text ? { ...m, text: e.text, edited: e.at } : m
  })
}

/** Write a change, when the rules allow it on this side too; false when they do not, or there is nothing to do. */
function writeOp(doc: Y.Doc, op: ChatOp, origin: unknown): boolean {
  const m = chatOf(doc, CHAT_KEEP).find((x) => x.id === op.target)
  if (!m || (op.kind !== 'clear' && m.deleted) || !opAllowed(op, m, chatOwner(doc))) return false
  if (op.kind === 'edit' && op.text === m.text) return false
  const value = op.text === undefined ? { at: op.at } : { text: op.text, at: op.at }
  doc.transact(() => chatOps(doc).set(opKey(op), value), origin)
  return true
}

/** Change the words of one's own message (within CHAT_EDIT_MS). */
export function editIn(
  doc: Y.Doc,
  from: string,
  id: string,
  text: string,
  origin?: unknown,
  now = Date.now()
): boolean {
  const t = text.trim().slice(0, CHAT_TEXT_MAX)
  return !!t && writeOp(doc, { kind: 'edit', target: id, from, at: now, text: t }, origin)
}

/** Take back a message: one's own, or anyone's for the owner. Its file offer goes with it. */
export function deleteIn(
  doc: Y.Doc,
  from: string,
  id: string,
  origin?: unknown,
  now = Date.now()
): boolean {
  return writeOp(doc, { kind: 'del', target: id, from, at: now }, origin)
}

/** Clear the chat for everyone (the owner): everything said so far goes. */
export function clearIn(doc: Y.Doc, from: string, origin?: unknown, now = Date.now()): boolean {
  const last = chatOf(doc, 1).at(-1)
  return !!last && writeOp(doc, { kind: 'clear', target: last.id, from, at: now }, origin)
}

/**
 * Old messages out of the document for good, as a message is said: past CHAT_KEEP, and those the owner cleared (by
 * the rules, as read here), with the changes to them. Changes waiting for a message not here yet are kept.
 */
function dropOld(doc: Y.Doc): void {
  const arr = chatArray(doc)
  const all = arr.toArray()
  const idAt = (i: number): unknown => (all[i] as { id?: unknown } | null)?.id
  let n = Math.max(0, all.length - CHAT_KEEP)
  const ops = readOps(doc)
  const owner = chatOwner(doc)
  for (const op of ops) {
    if (op.kind !== 'clear') continue
    const i = all.findIndex((_, j) => idAt(j) === op.target)
    const m = i >= 0 ? cleanMessage(all[i]) : null
    if (m && opAllowed(op, m, owner)) n = Math.max(n, i + 1)
  }
  if (!n) return
  const gone = new Set<unknown>()
  for (let i = 0; i < n; i++) gone.add(idAt(i))
  arr.delete(0, n)
  const map = chatOps(doc)
  for (const op of ops) if (gone.has(op.target)) map.delete(opKey(op))
}

const newId = (): string => {
  const b = crypto.getRandomValues(new Uint8Array(9))
  return btoa(String.fromCharCode(...b))
    .replace(/\+/g, '-')
    .replace(/\//g, '_')
}

/** Say something in the room: added in one transaction, the oldest dropped past CHAT_KEEP. Null when it was empty. */
export function sayIn(
  doc: Y.Doc,
  who: { name: string; color: string; id?: string },
  text: string,
  origin?: unknown,
  now = Date.now(),
  file?: ChatFile
): ChatMessage | null {
  const t = text.trim().slice(0, CHAT_TEXT_MAX)
  if (!t) return null
  const f = file ? cleanFile(file) : null
  if (file && !f) return null
  const msg: ChatMessage = {
    ...(f ? { file: f } : {}),
    id: newId(),
    name: who.name.slice(0, 40) || 'Someone',
    color: who.color,
    text: t,
    at: now,
    by: doc.clientID,
    ...(who.id && LASTING_ID.test(who.id) ? { from: who.id } : {})
  }
  const arr = chatArray(doc)
  doc.transact(() => {
    arr.push([msg])
    dropOld(doc)
  }, origin)
  return msg
}

/** How many messages came after `seen` (a message id) from others; all of theirs when `seen` is not among them. */
export function unreadAfter(messages: ChatMessage[], seen: string | null, me: ChatMe): number {
  const i = seen ? messages.findIndex((m) => m.id === seen) : -1
  return messages.slice(i + 1).filter((m) => !m.deleted && !isMine(m, me)).length
}

/**
 * The message to notify of after a change to the chat, or null. `heard`: the latest message id at the last change
 * (undefined before the first). `live`: the room is caught up with the relay. Only someone else's new message that
 * came while live is told: the history there when the room opens, and the backlog a join, a reconnect or a restart
 * catches up on (the relay's log, applied while syncing), is past and is absorbed silently.
 */
export function chatToTell(
  messages: ChatMessage[],
  heard: string | null | undefined,
  me: ChatMe,
  live: boolean
): ChatMessage | null {
  const latest = messages.at(-1)
  if (!live || heard === undefined || !latest || latest.id === heard) return null
  return latest.deleted || isMine(latest, me) ? null : latest
}

/** Watch a room's chat: called with the latest messages now and after every change (to them or their edits). */
export function watchChat(doc: Y.Doc, cb: (messages: ChatMessage[]) => void): () => void {
  const arr = chatArray(doc)
  const ops = chatOps(doc)
  const on = (): void => cb(chatOf(doc))
  arr.observe(on)
  ops.observe(on)
  on()
  return () => {
    arr.unobserve(on)
    ops.unobserve(on)
  }
}

/** A row of the chat as drawn: a day's heading, or a message with its place in a run from one person. */
export type ChatRow =
  | { kind: 'day'; key: string; label: string }
  | {
      kind: 'msg'
      m: ChatMessage
      mine: boolean
      /** The first of a run from one person (their face and name go here). */
      first: boolean
      /** The last of a run (the bubble's tail, and room under it). */
      last: boolean
    }

/** How close together two messages from one person are drawn as one run. */
const RUN_MS = 5 * 60_000

/** "Today", "Yesterday", "Monday" in the week, else the date. */
export function dayLabel(at: number, now = Date.now()): string {
  const d = new Date(at)
  const today = new Date(now)
  today.setHours(0, 0, 0, 0)
  const day = new Date(d)
  day.setHours(0, 0, 0, 0)
  const days = Math.round((today.getTime() - day.getTime()) / 86_400_000)
  if (days === 0) return 'Today'
  if (days === 1) return 'Yesterday'
  if (days > 1 && days < 7) return d.toLocaleDateString([], { weekday: 'long' })
  return d.toLocaleDateString([], {
    month: 'short',
    day: 'numeric',
    ...(d.getFullYear() !== today.getFullYear() ? { year: 'numeric' } : {})
  })
}

/** The chat's rows: a heading where the day changes, and each message's place in its run. */
export function chatRows(messages: ChatMessage[], me: ChatMe, now = Date.now()): ChatRow[] {
  const rows: ChatRow[] = []
  let day = ''
  messages.forEach((m, i) => {
    const label = dayLabel(m.at, now)
    const newDay = label !== day
    if (newDay) {
      day = label
      rows.push({ kind: 'day', key: `day:${m.id}`, label })
    }
    const prev = messages[i - 1]
    const next = messages[i + 1]
    const together = (a: ChatMessage | undefined, b: ChatMessage | undefined): boolean =>
      !!a && !!b && sameWriter(a, b) && Math.abs(b.at - a.at) <= RUN_MS
    rows.push({
      kind: 'msg',
      m,
      mine: isMine(m, me),
      first: newDay || !together(prev, m),
      last: !together(m, next) || (!!next && dayLabel(next.at, now) !== label)
    })
  })
  return rows
}

/** The people who wrote last (not this person), newest first, each once: the faces on the tucked-away chat. */
export function recentWriters(
  messages: ChatMessage[],
  me: ChatMe,
  n = 3
): Array<{ name: string; color: string }> {
  const out: Array<{ name: string; color: string }> = []
  // by name and colour: someone back after a restart writes with a new session id, and is still one face
  const seen = new Set<string>()
  for (let i = messages.length - 1; i >= 0 && out.length < n; i--) {
    const m = messages[i]!
    const key = `${m.name}${m.color}`
    if (isMine(m, me) || seen.has(key)) continue
    seen.add(key)
    out.push({ name: m.name, color: m.color })
  }
  return out
}
