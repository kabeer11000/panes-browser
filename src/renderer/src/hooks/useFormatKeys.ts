import { useCallback, useLayoutEffect, useRef, type KeyboardEvent, type RefObject } from 'react'
import { CHAT_KEYS, markFor, toggleMark } from '@shared/noteMarks'

/**
 * Ctrl+B bold, Ctrl+I italic, Ctrl+U underline, Ctrl+E code and Ctrl+Shift+X strikethrough in a chat box (a
 * controlled textarea): the selection is wrapped in the Markdown marker, or unwrapped when it already has it, and
 * stays selected. Returns a key handler that says whether it took the key. The box needs `data-format-keys` so main
 * lets these keys through instead of running its own shortcuts (see main/index.ts, ui:text-focus).
 */
export function useFormatKeys(
  ref: RefObject<HTMLTextAreaElement | null>,
  setValue: (value: string) => void,
  maxLength?: number
): (e: KeyboardEvent<HTMLTextAreaElement>) => boolean {
  // the selection to put back once React has drawn the new value (a controlled box resets the caret)
  const pending = useRef<{ start: number; end: number } | null>(null)
  useLayoutEffect(() => {
    const sel = pending.current
    const el = ref.current
    if (!sel || !el) return
    pending.current = null
    el.setSelectionRange(sel.start, sel.end)
  })
  return useCallback(
    (e: KeyboardEvent<HTMLTextAreaElement>): boolean => {
      const marker = markFor(e, CHAT_KEYS)
      const el = ref.current
      if (!marker || !el || e.nativeEvent.isComposing) return false
      e.preventDefault()
      const r = toggleMark(el.value, el.selectionStart, el.selectionEnd, marker)
      if (maxLength !== undefined && r.value.length > maxLength) return true
      pending.current = { start: r.start, end: r.end }
      setValue(r.value)
      return true
    },
    [ref, setValue, maxLength]
  )
}
