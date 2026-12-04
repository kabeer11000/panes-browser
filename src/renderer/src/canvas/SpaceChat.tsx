import { memo, useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react'
import { AnimatePresence, motion, useReducedMotion } from 'motion/react'
import type { SpaceChat as Chat, SharePerson } from '@shared/types'
import type { UiMenuItem } from '@shared/types/panesApi'
import {
  canChange,
  chatRows,
  DELETED_TEXT,
  isMine,
  recentWriters,
  unreadAfter,
  type ChatMe,
  type ChatMessage
} from '@shared/share/chat'
import { formatBytes } from '@shared/downloads'
import { reuse } from '@shared/reuse'
import { useShareState } from '@renderer/components/useShare'
import { InlineMarkdown } from '@renderer/components/chat/Markdown'
import { useFormatKeys } from '@renderer/hooks/useFormatKeys'
import { Face } from '@renderer/components/ShareSection'
import { cancelFetch, fetchFile, holds, postFiles, useFetching } from '@renderer/fileSend'
import { filesIn } from '@shared/dropFiles'
import { useFileTarget } from '@renderer/hooks/useFileTarget'

/**
 * A shared space's chat on the board (tasks/shared-spaces.md, phase 8): a side panel like Ask's, tucked away into a
 * lip on the board's right edge (with what is unread, and a new message peeking out of it). The messages are in the
 * room's document (sealed end to end); people on the web board see and write the same ones.
 */

const NOBODY: SharePerson[] = []
const seenKey = (spaceId: number): string => `panes:chat-seen:${spaceId}`
const readSeen = (spaceId: number): string | null => {
  try {
    return localStorage.getItem(seenKey(spaceId))
  } catch {
    return null
  }
}
const time = (at: number): string =>
  new Date(at).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' })

/** How long a new message peeks out of the lip before it tucks back in. */
const PEEK_MS = 4500
const CLEAR_ARM_MS = 3000
/** The panel's motion, Ask's (AskDock.tsx). */
const SPRING = { type: 'spring', stiffness: 420, damping: 36, mass: 0.9 } as const

function useChat(spaceId: number, shared: boolean): Chat | null {
  const [got, setGot] = useState<{ id: number; chat: Chat } | null>(null)
  useEffect(() => {
    const share = window.api.share
    if (!shared || !share?.chat) return
    let alive = true
    void share.chat(spaceId).then((c) => alive && c && setGot({ id: spaceId, chat: c }))
    // unchanged messages keep their objects (shared/reuse.ts): the memoised rows skip them
    const off = share.onChat(
      (id, c) =>
        id === spaceId && setGot((g) => ({ id, chat: g?.id === id ? reuse(g.chat, c) : c }))
    )
    return () => {
      alive = false
      off()
    }
  }, [spaceId, shared])
  return shared && got?.id === spaceId ? got.chat : null
}

const extOf = (name: string): string =>
  (/\.([a-z0-9]{1,5})$/i.exec(name)?.[1] ?? 'file').toUpperCase().slice(0, 4)

/**
 * A file offered in the chat: fetched straight from the Panes of whoever offered it (renderer/fileSend.ts), while it
 * is open. Their own: whether this Panes still holds it.
 */
function FileMsg({
  m,
  mine,
  spaceId,
  people
}: {
  m: ChatMessage
  mine: boolean
  spaceId: number
  people: SharePerson[]
}): React.JSX.Element {
  const f = m.file!
  const got = useFetching()[f.id]
  const from = people.find((p) => p.id === m.by && p.files && p.rtc)
  const pct = got && f.size ? Math.min(100, Math.round((got.got / f.size) * 100)) : 0
  let status: string
  let action: React.JSX.Element | null = null
  if (mine)
    status = holds(f.id) ? 'Others can download it while Panes is open' : 'No longer available'
  else if (got?.state === 'getting') {
    status = `${formatBytes(got.got)} of ${formatBytes(f.size)}`
    action = (
      <button type="button" className="cv-file-act quiet" onClick={() => cancelFetch(f.id)}>
        Cancel
      </button>
    )
  } else if (got?.state === 'saved') status = 'Saved to your downloads'
  else if (!from) status = `${m.name.split(' ')[0]} has left: ask them to send it again`
  else {
    status =
      got?.state === 'gone'
        ? 'No longer available: ask them to send it again'
        : got?.state === 'failed'
          ? 'Could not connect directly. Try again'
          : got?.state === 'cancelled'
            ? 'Cancelled'
            : formatBytes(f.size)
    if (got?.state !== 'gone')
      action = (
        <button
          type="button"
          className="cv-file-act"
          onClick={() => void fetchFile(spaceId, from.rtc, f)}
        >
          {got ? 'Try again' : 'Download'}
        </button>
      )
  }
  return (
    <div className={'cv-file' + (got?.state === 'saved' ? ' saved' : '')}>
      <span className="cv-file-ext" aria-hidden="true">
        {extOf(f.name)}
      </span>
      <span className="cv-file-text">
        <b title={f.name}>{f.name}</b>
        <small>{status}</small>
        {got?.state === 'getting' && (
          <span className="cv-file-bar" aria-hidden="true">
            <i style={{ width: `${pct}%` }} />
          </span>
        )}
      </span>
      {action}
    </div>
  )
}

// Memoised, and each message a memoised row: typing in the box, a share push (people, presence) or a new message
// re-rendered every message (its markdown parsed again) for each keystroke and each push.
const Messages = memo(function Messages({
  messages,
  me,
  spaceId,
  people,
  onReply
}: {
  messages: ChatMessage[]
  me: ChatMe
  spaceId: number
  people: SharePerson[]
  /** Reply to a message (its writer named in the box). */
  onReply: (m: ChatMessage) => void
}): React.JSX.Element {
  const list = useRef<HTMLDivElement>(null)
  const atEnd = useRef(true)
  // stays at the newest unless the person scrolled up to read
  useLayoutEffect(() => {
    const el = list.current
    if (el && atEnd.current) el.scrollTop = el.scrollHeight
  }, [messages])
  const rows = chatRows(messages, me)
  /** The clock the Edit buttons go by (the edit window), read as the pointer or focus comes into the list. */
  const [now, setNow] = useState(() => Date.now())
  const tick = (): void => setNow(Date.now())
  /** The message being edited here, and its words so far. */
  const [editing, setEditing] = useState<{ id: string; text: string } | null>(null)
  const save = (): void => {
    if (editing?.text.trim()) window.api.share?.editChat(spaceId, editing.id, editing.text)
    setEditing(null)
  }
  return (
    <div
      ref={list}
      className="cv-chat-list"
      onPointerEnter={tick}
      onFocus={tick}
      onScroll={(e) => {
        const el = e.currentTarget
        atEnd.current = el.scrollHeight - el.scrollTop - el.clientHeight < 24
      }}
    >
      {messages.length === 0 && (
        <div className="cv-chat-empty">
          <ChatGlyph size={22} />
          <b>No messages yet</b>
          <span>Say hello to everyone in this space, or drop a file to share it.</span>
        </div>
      )}
      {rows.map((r) => {
        if (r.kind === 'day')
          return (
            <div key={r.key} className="cv-chat-day">
              <span>{r.label}</span>
            </div>
          )
        const edit = editing?.id === r.m.id && !r.m.deleted ? editing : null
        return (
          <MessageRow
            key={r.m.id}
            m={r.m}
            mine={r.mine}
            first={r.first}
            last={r.last}
            canEdit={!edit && canChange('edit', r.m, me, now)}
            canDel={!edit && canChange('del', r.m, me, now)}
            edit={edit}
            spaceId={spaceId}
            // only a file's row shows who has it
            people={r.m.file ? people : NOBODY}
            setEditing={setEditing}
            onSave={edit ? save : undefined}
            onReply={onReply}
          />
        )
      })}
    </div>
  )
})

const MessageRow = memo(function MessageRow({
  m,
  mine,
  first,
  last,
  canEdit,
  canDel,
  edit,
  spaceId,
  people,
  setEditing,
  onSave,
  onReply
}: {
  m: ChatMessage
  mine: boolean
  first: boolean
  last: boolean
  canEdit: boolean
  canDel: boolean
  /** Being edited here: its words so far. */
  edit: { id: string; text: string } | null
  spaceId: number
  people: SharePerson[]
  setEditing: (e: { id: string; text: string } | null) => void
  /** Given while it is being edited. */
  onSave?: () => void
  onReply: (m: ChatMessage) => void
}): React.JSX.Element {
  // right-click: what the hover buttons do, and copy and reply
  const menu = (e: React.MouseEvent): void => {
    if (edit || m.deleted) return
    e.preventDefault()
    const sel = window.getSelection()?.toString().trim() ?? ''
    const items: UiMenuItem[] = [
      { id: 'copy', label: sel ? 'Copy' : m.file ? 'Copy file name' : 'Copy message' },
      ...(mine ? [] : [{ id: 'reply', label: 'Reply' }]),
      ...(canEdit || canDel ? [{ separator: true as const }] : []),
      ...(canEdit ? [{ id: 'edit', label: 'Edit' }] : []),
      ...(canDel ? [{ id: 'del', label: mine ? 'Delete' : 'Delete for everyone' }] : [])
    ]
    void window.api.menu(items).then((id) => {
      if (id === 'copy') void navigator.clipboard.writeText(sel || (m.file ? m.file.name : m.text))
      else if (id === 'reply') onReply(m)
      else if (id === 'edit') setEditing({ id: m.id, text: m.text })
      else if (id === 'del') window.api.share?.deleteChat(spaceId, m.id)
    })
  }
  return (
    <div
      className={
        'cv-chat-msg' + (mine ? ' mine' : '') + (first ? ' first' : '') + (last ? ' last' : '')
      }
      onContextMenu={menu}
    >
      {!mine && (
        <span className="cv-chat-avatar" aria-hidden="true">
          {first && <Face name={m.name} color={m.color} size={26} />}
        </span>
      )}
      <div className="cv-chat-body">
        {first && (
          <div className="cv-chat-who">
            {!mine && <b style={{ color: m.color }}>{m.name}</b>}
            <time>{time(m.at)}</time>
          </div>
        )}
        {m.deleted ? (
          <p className="cv-chat-gone">{DELETED_TEXT}</p>
        ) : edit ? (
          <div className="cv-chat-editing">
            <textarea
              autoFocus
              rows={2}
              value={edit.text}
              maxLength={2000}
              aria-label="Edit message"
              onFocus={(e) => e.currentTarget.select()}
              onChange={(e) => setEditing({ id: m.id, text: e.target.value })}
              onKeyDown={(e) => {
                e.stopPropagation()
                if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing) {
                  e.preventDefault()
                  onSave?.()
                } else if (e.key === 'Escape') setEditing(null)
              }}
            />
            <small>Enter to save, Esc to cancel</small>
          </div>
        ) : m.file ? (
          <FileMsg m={m} mine={mine} spaceId={spaceId} people={people} />
        ) : (
          <p title={first ? undefined : time(m.at)}>
            <InlineMarkdown text={m.text} />
            {m.edited !== undefined && (
              <span className="cv-chat-edited" title={`Edited ${time(m.edited)}`}>
                edited
              </span>
            )}
          </p>
        )}
      </div>
      {(canEdit || canDel) && (
        <span className="cv-chat-acts">
          {canEdit && (
            <button
              type="button"
              title="Edit"
              aria-label="Edit message"
              onClick={() => setEditing({ id: m.id, text: m.text })}
            >
              <svg viewBox="0 0 24 24" width="13" height="13" aria-hidden="true">
                <path
                  d="M4 20h4L19 9l-4-4L4 16v4zM14 6l4 4"
                  stroke="currentColor"
                  strokeWidth="1.9"
                  fill="none"
                  strokeLinecap="round"
                  strokeLinejoin="round"
                />
              </svg>
            </button>
          )}
          {canDel && (
            <button
              type="button"
              title={mine ? 'Delete' : 'Delete for everyone'}
              aria-label={mine ? 'Delete message' : `Delete ${m.name}'s message`}
              onClick={() => window.api.share?.deleteChat(spaceId, m.id)}
            >
              <TrashGlyph />
            </button>
          )}
        </span>
      )}
    </div>
  )
})

function TrashGlyph({ size = 13 }: { size?: number }): React.JSX.Element {
  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.9"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
    >
      <path d="M4 7h16M10 11v6M14 11v6M6 7l1 13h10l1-13M9 7V4h6v3" />
    </svg>
  )
}

function ChatGlyph({ size = 15 }: { size?: number }): React.JSX.Element {
  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.9"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
    >
      <path d="M21 12a8 8 0 0 1-11.6 7.1L4 20l1-4.6A8 8 0 1 1 21 12z" />
    </svg>
  )
}

export function SpaceChat({
  spaceId,
  shared,
  open,
  onOpen,
  onClose,
  onResize
}: {
  spaceId: number
  shared: boolean
  /** The panel is out (the board keeps one side panel at a time: this or Ask, see Canvas.tsx). */
  open: boolean
  onOpen: () => void
  onClose: () => void
  /** Its width, shared with Ask's (dragged from its left edge). */
  onResize: (w: number) => void
}): React.JSX.Element | null {
  const chat = useChat(spaceId, shared)
  const share = useShareState(spaceId, shared)
  const people = share?.people ?? NOBODY
  const pick = useRef<HTMLInputElement>(null)
  const [seen, setSeen] = useState(() => readSeen(spaceId))
  const [draft, setDraft] = useState('')
  const box = useRef<HTMLTextAreaElement>(null)
  const formatKey = useFormatKeys(box, setDraft, 2000)
  const reduced = useReducedMotion()
  /** Files into the chat: offered to everyone here, fetched from this Panes by whoever wants them. */
  const offer = (files: Iterable<File>): void => postFiles(spaceId, files)
  const drop = useFileTarget(offer)
  const last = chat?.messages.at(-1) ?? null
  const lastId = last?.id ?? null
  const lastMine = !!last && !!chat && isMine(last, chat.me)
  // what is on screen while open is read (kept for the next time Panes opens)
  useEffect(() => {
    if (!open || !lastId) return
    try {
      localStorage.setItem(seenKey(spaceId), lastId)
    } catch {
      // storage off: unread counts again next time
    }
  }, [open, lastId, spaceId])
  useEffect(() => {
    if (open) box.current?.focus()
  }, [open])
  // new messages from someone else, while tucked away: the newest peeks out of the lip for a moment, with how many
  // came with it
  const [peek, setPeek] = useState<{ m: ChatMessage; more: number } | null>(null)
  const peeked = useRef(lastId)
  useEffect(() => {
    if (!last || last.id === peeked.current) return
    peeked.current = last.id
    if (open || lastMine) return
    // eslint-disable-next-line react-hooks/set-state-in-effect -- a message arrived from elsewhere: show it now
    setPeek((p) => ({ m: last, more: p ? p.more + 1 : 0 }))
  }, [last, open, lastMine])
  // its own timer: the chat changing meanwhile (an edit, a message taken back) must not keep it out
  useEffect(() => {
    if (!peek) return
    const t = window.setTimeout(() => setPeek(null), PEEK_MS)
    return () => window.clearTimeout(t)
  }, [peek])
  /** The owner's Clear: armed by a first click, done by a second within CLEAR_ARM_MS. */
  const [clearArmed, setClearArmed] = useState(false)
  useEffect(() => {
    if (!clearArmed) return
    const t = window.setTimeout(() => setClearArmed(false), CLEAR_ARM_MS)
    return () => window.clearTimeout(t)
  }, [clearArmed])
  // a message's Reply: its writer named at the start of the box, the box ready to type in
  const replyTo = useCallback((m: ChatMessage): void => {
    const at = `@${m.name} `
    setDraft((d) => (d.startsWith(at) ? d : at + d))
    requestAnimationFrame(() => {
      const el = box.current
      if (!el) return
      el.focus()
      el.setSelectionRange(el.value.length, el.value.length)
    })
  }, [])
  if (!shared || !chat) return null
  const unread = open ? 0 : unreadAfter(chat.messages, seen, chat.me)
  const writers = recentWriters(chat.messages, chat.me)
  const close = (): void => {
    setSeen(lastId) // what was shown counts as read
    onClose()
  }
  const reply = (): void => {
    setPeek(null)
    onOpen()
  }
  const send = (): void => {
    const t = draft.trim()
    if (!t) return
    window.api.share?.say(spaceId, t)
    setDraft('')
  }
  const here = people.length + 1
  return (
    <>
      <AnimatePresence>
        {!open && (
          <motion.button
            key="lip"
            type="button"
            className={'cv-dock-handle cv-chat-lip' + (unread ? ' unread' : '')}
            aria-label={unread ? `Chat, ${unread} unread` : 'Chat'}
            title="Chat with everyone in this space"
            initial={{ opacity: 0, x: 12 }}
            animate={{ opacity: 1, x: 0 }}
            exit={{ opacity: 0, x: 12 }}
            onClick={onOpen}
          >
            <ChatGlyph />
            {writers.length > 0 && (
              <span className="cv-chat-lip-faces" aria-hidden="true">
                {writers.map((p) => (
                  <Face key={p.name + p.color} name={p.name} color={p.color} size={18} />
                ))}
              </span>
            )}
            {unread > 0 && <span className="cv-chat-count">{unread > 99 ? '99+' : unread}</span>}
          </motion.button>
        )}
      </AnimatePresence>
      <AnimatePresence>
        {!open && peek && (
          <motion.div
            key="peek"
            className="cv-chat-peek"
            role="status"
            initial={reduced ? { opacity: 0 } : { opacity: 0, x: 18, scale: 0.97 }}
            animate={{ opacity: 1, x: 0, scale: 1 }}
            exit={reduced ? { opacity: 0 } : { opacity: 0, x: 18, scale: 0.97 }}
            transition={reduced ? { duration: 0.12 } : SPRING}
          >
            <Face name={peek.m.name} color={peek.m.color} size={30} />
            <div className="cv-chat-peek-body">
              <div className="cv-chat-peek-who">
                <b>{peek.m.name.split(' ')[0]}</b>
                {peek.more > 0 && <span>+{peek.more} more</span>}
                <time>{time(peek.m.at)}</time>
              </div>
              <p>{peek.m.file ? `Shared ${peek.m.file.name}` : peek.m.text}</p>
              <button type="button" className="cv-chat-peek-reply" onClick={reply}>
                Reply
              </button>
            </div>
            <button
              type="button"
              className="cv-chat-peek-x"
              aria-label="Dismiss"
              onClick={() => setPeek(null)}
            >
              <svg width="10" height="10" viewBox="0 0 10 10" aria-hidden="true">
                <path
                  d="M2 2l6 6M8 2l-6 6"
                  stroke="currentColor"
                  strokeWidth="1.5"
                  strokeLinecap="round"
                />
              </svg>
            </button>
          </motion.div>
        )}
      </AnimatePresence>
      <AnimatePresence>
        {open && (
          <motion.aside
            key="dock"
            className="cv-dock cv-chat-dock"
            aria-label="Chat"
            initial={reduced ? { opacity: 0 } : { opacity: 0, x: 40 }}
            animate={{ opacity: 1, x: 0 }}
            exit={reduced ? { opacity: 0 } : { opacity: 0, x: 40, transition: { duration: 0.18 } }}
            transition={reduced ? { duration: 0.12 } : SPRING}
            {...drop.props}
          >
            {drop.over && (
              <div className="cv-chat-drop" aria-hidden="true">
                <b>Drop to share with everyone here</b>
                <span>Sent straight from your computer, never stored online</span>
              </div>
            )}
            <div
              className="cv-dock-rz"
              role="separator"
              aria-orientation="vertical"
              aria-label="Resize the chat"
              onPointerDown={(e) => {
                if (e.button !== 0) return
                e.preventDefault()
                e.stopPropagation()
                const el = e.currentTarget
                const right = el.parentElement!.getBoundingClientRect().right
                el.setPointerCapture(e.pointerId)
                el.classList.add('on')
                const move = (ev: PointerEvent): void => onResize(Math.round(right - ev.clientX))
                const up = (): void => {
                  el.classList.remove('on')
                  el.removeEventListener('pointermove', move)
                  el.removeEventListener('pointerup', up)
                  el.removeEventListener('pointercancel', up)
                }
                el.addEventListener('pointermove', move)
                el.addEventListener('pointerup', up)
                el.addEventListener('pointercancel', up)
              }}
            />
            <header className="cv-dock-head cv-chat-head">
              <div className="cv-chat-title">
                <strong>Chat</strong>
                <span>{here === 1 ? 'Just you here' : `${here} here`} · end-to-end encrypted</span>
              </div>
              {people.length > 0 && (
                <span className="cv-chat-faces" aria-hidden="true">
                  {people.slice(0, 4).map((p) => (
                    <Face key={p.id} name={p.name} color={p.color} size={22} />
                  ))}
                </span>
              )}
              {chat.me.owner && chat.messages.length > 0 && (
                <button
                  type="button"
                  className={'cv-chat-clear' + (clearArmed ? ' armed' : '')}
                  title={
                    clearArmed ? 'Click again to clear the chat for everyone' : 'Clear the chat'
                  }
                  aria-label={
                    clearArmed ? 'Confirm: clear the chat for everyone' : 'Clear the chat'
                  }
                  onClick={() => {
                    if (!clearArmed) return setClearArmed(true)
                    setClearArmed(false)
                    window.api.share?.clearChat(spaceId)
                  }}
                >
                  {clearArmed ? 'Clear for everyone' : <TrashGlyph />}
                </button>
              )}
              <button type="button" title="Hide (Esc)" aria-label="Hide the chat" onClick={close}>
                <svg viewBox="0 0 16 16" width="12" height="12" aria-hidden="true">
                  <path
                    d="M6 3l5 5-5 5"
                    stroke="currentColor"
                    strokeWidth="1.6"
                    fill="none"
                    strokeLinecap="round"
                    strokeLinejoin="round"
                  />
                </svg>
              </button>
            </header>
            <Messages
              messages={chat.messages}
              me={chat.me}
              spaceId={spaceId}
              people={people}
              onReply={replyTo}
            />
            <form
              className="cv-chat-say"
              onSubmit={(e) => {
                e.preventDefault()
                send()
              }}
            >
              <div className="cv-chat-field">
                <input
                  ref={pick}
                  type="file"
                  multiple
                  hidden
                  onChange={(e) => {
                    offer(e.target.files ?? [])
                    e.target.value = ''
                  }}
                />
                <button
                  type="button"
                  className="cv-chat-attach"
                  title="Share a file with everyone here"
                  aria-label="Share a file"
                  onClick={() => pick.current?.click()}
                >
                  <svg
                    width="16"
                    height="16"
                    viewBox="0 0 24 24"
                    fill="none"
                    stroke="currentColor"
                    strokeWidth="1.9"
                    strokeLinecap="round"
                    strokeLinejoin="round"
                    aria-hidden="true"
                  >
                    <path d="M21.4 11.1l-9.2 9.2a6 6 0 0 1-8.5-8.5l9.2-9.2a4 4 0 0 1 5.7 5.7l-9.2 9.2a2 2 0 0 1-2.8-2.8l8.5-8.5" />
                  </svg>
                </button>
                <textarea
                  ref={box}
                  rows={1}
                  value={draft}
                  maxLength={2000}
                  data-format-keys
                  placeholder="Message everyone"
                  aria-label="Message"
                  onPaste={(e) => {
                    const files = filesIn(e.clipboardData)
                    if (!files.length) return
                    e.preventDefault()
                    offer(files)
                  }}
                  onChange={(e) => setDraft(e.target.value)}
                  onKeyDown={(e) => {
                    e.stopPropagation()
                    if (formatKey(e)) return
                    if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing) {
                      e.preventDefault()
                      send()
                    } else if (e.key === 'Escape') close()
                  }}
                />
                <button
                  type="submit"
                  className="cv-chat-send"
                  disabled={!draft.trim()}
                  aria-label="Send"
                >
                  <svg
                    width="15"
                    height="15"
                    viewBox="0 0 24 24"
                    fill="none"
                    stroke="currentColor"
                    strokeWidth="2.2"
                    strokeLinecap="round"
                    strokeLinejoin="round"
                    aria-hidden="true"
                  >
                    <path d="M12 19V5M5 12l7-7 7 7" />
                  </svg>
                </button>
              </div>
            </form>
          </motion.aside>
        )}
      </AnimatePresence>
    </>
  )
}
