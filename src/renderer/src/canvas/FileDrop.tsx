import { useEffect, useState } from 'react'
import { AnimatePresence, motion, useReducedMotion } from 'motion/react'
import type { SharePerson } from '@shared/types'
import { Face } from '@renderer/components/ShareSection'
import { useShareState } from '@renderer/components/useShare'
import {
  dismissSend,
  postFiles,
  sendFiles,
  sendingBusy,
  sendingStatus,
  useSending
} from '@renderer/fileSend'
import { hasFiles } from '@shared/dropFiles'
import { useFileTarget } from '@renderer/hooks/useFileTarget'
import { useSelfWidth } from './useSelfWidth'

const NOBODY: SharePerson[] = []

/** Files are being dragged over the window (from another app): counted in and out, as the drag crosses elements. */
function useDraggingFiles(): boolean {
  const [on, setOn] = useState(false)
  useEffect(() => {
    let depth = 0
    const enter = (e: DragEvent): void => {
      if (!hasFiles(e.dataTransfer)) return
      depth++
      setOn(true)
    }
    const end = (): void => {
      depth = 0
      setOn(false)
    }
    const leave = (e: DragEvent): void => {
      if (!hasFiles(e.dataTransfer)) return
      // out of the window (or Esc): the counts of enters and leaves need not match then, and the people stayed up
      const out =
        e.clientX <= 0 || e.clientY <= 0 || e.clientX >= innerWidth || e.clientY >= innerHeight
      depth = out ? 0 : Math.max(0, depth - 1)
      if (depth === 0) end()
    }
    window.addEventListener('dragenter', enter)
    window.addEventListener('dragleave', leave)
    // capture: a target that takes the drop stops it before it would bubble up here
    window.addEventListener('drop', end, true)
    window.addEventListener('dragend', end, true)
    return () => {
      window.removeEventListener('dragenter', enter)
      window.removeEventListener('dragleave', leave)
      window.removeEventListener('drop', end, true)
      window.removeEventListener('dragend', end, true)
    }
  }, [])
  return on
}

/** One place to drop on: a person (sent to them alone) or everyone (offered in the chat). */
function Target({
  label,
  sub,
  onFiles,
  children
}: {
  label: string
  sub: string
  onFiles: (files: File[]) => void
  children: React.ReactNode
}): React.JSX.Element {
  const { over, props } = useFileTarget(onFiles)
  return (
    <div className={'cv-drop-t' + (over ? ' over' : '')} {...props}>
      {children}
      <b>{label}</b>
      <small>{sub}</small>
    </div>
  )
}

/**
 * Sharing files on a shared board, Snapdrop's way: drag files over the board and the people here rise from its
 * bottom edge; drop on someone to send it to them alone, on Everyone to offer it in the chat. Anywhere else on the
 * board it becomes a card, as before. Straight between the computers (renderer/fileSend.ts): never stored online.
 * Clears the side panel when one is out (.cv.docked), as the bar does.
 */
export function FileDrop({
  spaceId,
  shared,
  onChat
}: {
  spaceId: number
  shared: boolean
  /** Open the chat (a file was offered there). */
  onChat: () => void
}): React.JSX.Element | null {
  const people = (useShareState(spaceId, shared)?.people ?? NOBODY).filter((p) => p.files && p.rtc)
  const dragging = useDraggingFiles()
  const reduced = useReducedMotion()
  const measure = useSelfWidth<HTMLDivElement>()
  if (!shared) return null
  return (
    <AnimatePresence>
      {dragging && people.length > 0 && (
        <motion.div
          ref={measure}
          className="cv-drop"
          initial={reduced ? { opacity: 0 } : { opacity: 0, y: 24, scale: 0.97 }}
          animate={{ opacity: 1, y: 0, scale: 1 }}
          exit={reduced ? { opacity: 0 } : { opacity: 0, y: 24, scale: 0.97 }}
          transition={{ type: 'spring', stiffness: 420, damping: 34 }}
        >
          <p className="cv-drop-head">Drop on someone to send it, or on the board to add it</p>
          <div className="cv-drop-row">
            {people.slice(0, 8).map((p) => (
              <Target
                key={p.id}
                label={p.name.split(' ')[0]}
                sub="Just them"
                onFiles={(files) => sendFiles(spaceId, p.rtc, p.name, files)}
              >
                <Face name={p.name} color={p.color} size={44} />
              </Target>
            ))}
            <Target
              label="Everyone"
              sub="In the chat"
              onFiles={(files) => {
                postFiles(spaceId, files)
                onChat()
              }}
            >
              <span className="cv-drop-all" aria-hidden="true">
                <svg
                  width="20"
                  height="20"
                  viewBox="0 0 24 24"
                  fill="none"
                  stroke="currentColor"
                  strokeWidth="1.9"
                  strokeLinecap="round"
                  strokeLinejoin="round"
                >
                  <path d="M21 12a8 8 0 0 1-11.6 7.1L4 20l1-4.6A8 8 0 1 1 21 12z" />
                </svg>
              </span>
            </Target>
          </div>
          <p className="cv-drop-foot">
            <svg
              width="11"
              height="11"
              viewBox="0 0 24 24"
              fill="none"
              stroke="currentColor"
              strokeWidth="2.2"
              strokeLinecap="round"
              strokeLinejoin="round"
              aria-hidden="true"
            >
              <rect x="5" y="11" width="14" height="10" rx="2" />
              <path d="M8 11V7a4 4 0 0 1 8 0v4" />
            </svg>
            Straight from your computer, never stored online
          </p>
        </motion.div>
      )}
    </AnimatePresence>
  )
}

/**
 * Files on their way from here to one person, as the board's toasts (in the same stack, the same surface): who it
 * goes to, how far, and Cancel; one that went goes by itself (fileSend.ts), one that did not waits for Dismiss.
 */
export function SendingToasts({
  spaceId,
  shared
}: {
  spaceId: number
  shared: boolean
}): React.JSX.Element[] | null {
  const sending = useSending(spaceId)
  if (!shared) return null
  return sending.map((s) => {
    const busy = sendingBusy(s)
    const pct = s.size ? Math.min(100, Math.round((s.sent / s.size) * 100)) : 0
    return (
      <div
        key={s.id}
        className={
          'cv-toast cv-send' + (s.state === 'declined' || s.state === 'failed' ? ' bad' : '')
        }
        role="status"
      >
        <span className="cv-send-text">
          <b title={s.name}>{s.name}</b>
          <small>
            To {s.toName.split(' ')[0]} · {sendingStatus(s)}
          </small>
          {s.state === 'sending' && (
            <span className="cv-file-bar" aria-hidden="true">
              <i style={{ width: `${pct}%` }} />
            </span>
          )}
        </span>
        <button type="button" onClick={() => dismissSend(s.id)}>
          {busy ? 'Cancel' : 'Dismiss'}
        </button>
      </div>
    )
  })
}
