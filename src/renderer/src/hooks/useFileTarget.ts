import { useState } from 'react'
import { filesIn, hasFiles } from '@shared/dropFiles'

/**
 * A place that takes files dropped on it (a person, the chat, Everyone): whether files are over it, and the handlers
 * to spread on it. The drop is its own, not the board's (which would make a card of it).
 */
export function useFileTarget(onFiles: (files: File[]) => void): {
  over: boolean
  props: Pick<React.HTMLAttributes<HTMLElement>, 'onDragOver' | 'onDragLeave' | 'onDrop'>
} {
  const [over, setOver] = useState(false)
  return {
    over,
    props: {
      onDragOver: (e) => {
        if (!hasFiles(e.dataTransfer)) return
        e.preventDefault()
        e.stopPropagation()
        e.dataTransfer.dropEffect = 'copy'
        setOver(true)
      },
      onDragLeave: (e) => {
        // into one of its own children is still over it
        if (!e.currentTarget.contains(e.relatedTarget as Node | null)) setOver(false)
      },
      onDrop: (e) => {
        if (!hasFiles(e.dataTransfer)) return
        e.preventDefault()
        e.stopPropagation()
        setOver(false)
        const files = filesIn(e.dataTransfer)
        if (files.length) onFiles(files)
      }
    }
  }
}
