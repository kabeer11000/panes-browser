import { useEffect, useMemo, useRef, useState } from 'react'
import { matchCommands } from '@shared/ai/canvasCommands'
import { quickFind, type FindItem } from '@shared/ai/quickFind'
import { useFocusReturn } from '@renderer/hooks/useFocusReturn'
import { iconSrc } from '@renderer/components/iconSrc'
import { CloseIcon } from '@renderer/components/icons'

export interface Command {
  id: string
  label: string
  /** Other words it answers to. */
  also?: string
  /** A key that does the same, shown on the right. */
  keys?: string
  /** Takes what was typed after the command's words (a preset's topic). */
  run: (rest: string) => void
}

interface Props {
  /** Called once as the menu opens, so the commands see the board as it is then. */
  commands: () => Command[]
  /** Free text with no command for it: ask, or find, as the prompt would. */
  onAsk: (q: string) => void
  onFind: (q: string) => void
  /** The assistant can answer (else the free text only finds). */
  canAsk: boolean
  onClose: () => void
  /** The board's cards to find by what is typed (called once as the menu opens), each with its site's icon. */
  cards?: () => Array<FindItem & { icon?: string }>
  /** A found card was picked: the board opens it. */
  onCard?: (id: number) => void
}

/** The most cards listed above the commands: the rest are a Find away. */
const CARDS_MAX = 6

/**
 * The board's search and command menu (/, Ctrl+K, or the search in the bottom bar): what is typed finds cards (tabs,
 * by title, site, section; a slip forgiven) and commands together, cards first; arrows and Enter to go, Esc to close.
 * Text that is neither can be asked or found from the same box.
 */
export function CommandMenu({
  commands: make,
  onAsk,
  onFind,
  canAsk,
  onClose,
  cards: makeCards,
  onCard
}: Props): React.JSX.Element {
  const [commands] = useState(make)
  const [items] = useState(() => makeCards?.() ?? [])
  const [q, setQ] = useState('')
  const [at, setAt] = useState(0)
  const box = useRef<HTMLDivElement>(null)
  useFocusReturn(box)
  const list = useMemo(() => {
    const found = matchCommands(q, commands)
    // a preset can take a topic after its name ("trip lisbon in may"): match on the first word too
    const first = q.trim().split(/\s+/)[0] ?? ''
    const takers = q.includes(' ')
      ? matchCommands(first, commands).filter(
          (c) => c.id.startsWith('preset:') && !found.includes(c)
        )
      : []
    return [...found, ...takers]
  }, [q, commands])
  const free = q.trim()
  const found = useMemo(() => {
    if (!free || !onCard) return []
    const byId = new Map(items.map((it) => [it.id, it]))
    return quickFind(items, free)
      .slice(0, CARDS_MAX)
      .flatMap((id) => byId.get(id) ?? [])
  }, [free, items, onCard])
  const rows: Array<{
    key: string
    label: string
    keys?: string
    site?: string
    icon?: string
    run: () => void
  }> = [
    ...found.map((it) => ({
      key: `card-${it.id}`,
      label: it.title || it.site || it.url,
      site: it.site,
      icon: it.icon,
      run: () => onCard?.(it.id)
    })),
    ...list.map((c) => ({
      key: c.id,
      label: c.label,
      keys: c.keys,
      run: () => c.run(c.id.startsWith('preset:') ? free.split(/\s+/).slice(1).join(' ') : '')
    })),
    ...(free
      ? [
          ...(canAsk ? [{ key: 'ask', label: `Ask: ${free}`, run: () => onAsk(free) }] : []),
          { key: 'find', label: `Find: ${free}`, run: () => onFind(free) }
        ]
      : [])
  ]
  const pick = Math.min(at, Math.max(0, rows.length - 1))
  useEffect(() => {
    const away = (e: PointerEvent): void => {
      if (!box.current?.contains(e.target as Node)) onClose()
    }
    window.addEventListener('pointerdown', away, true)
    return () => window.removeEventListener('pointerdown', away, true)
  }, [onClose])
  useEffect(() => {
    box.current?.querySelector('.cv-cmd-row.on')?.scrollIntoView({ block: 'nearest' })
  }, [pick])
  const run = (i: number): void => {
    const r = rows[i]
    if (!r) return
    onClose()
    r.run()
  }
  return (
    <div className="cv-cmd" ref={box} role="dialog" aria-label="Commands">
      <div className="cv-cmd-top">
        <input
          autoFocus
          value={q}
          placeholder="Search tabs, sections and actions"
          aria-label="Command"
          aria-controls="cv-cmd-list"
          aria-activedescendant={rows[pick] ? `cv-cmd-${rows[pick].key}` : undefined}
          spellCheck={false}
          onChange={(e) => {
            setQ(e.currentTarget.value)
            setAt(0)
          }}
          onKeyDown={(e) => {
            e.stopPropagation()
            if (e.key === 'Escape') onClose()
            else if (e.key === 'ArrowDown') {
              e.preventDefault()
              setAt((pick + 1) % Math.max(1, rows.length))
            } else if (e.key === 'ArrowUp') {
              e.preventDefault()
              setAt((pick - 1 + rows.length) % Math.max(1, rows.length))
            } else if (e.key === 'Enter') {
              e.preventDefault()
              run(pick)
            }
          }}
          onBlur={(e) => {
            // focus gone to another window or out of the menu: it is put away, as any menu is
            if (!box.current?.contains(e.relatedTarget as Node | null)) onClose()
          }}
        />
        <button
          type="button"
          className="cv-cmd-x"
          aria-label="Close (Esc)"
          title="Close (Esc)"
          onClick={onClose}
        >
          <CloseIcon />
        </button>
      </div>
      <div className="cv-cmd-list" id="cv-cmd-list" role="listbox">
        {rows.map((r, i) => (
          <button
            key={r.key}
            id={`cv-cmd-${r.key}`}
            type="button"
            role="option"
            aria-selected={i === pick}
            className={'cv-cmd-row' + (i === pick ? ' on' : '')}
            onPointerMove={() => i !== pick && setAt(i)}
            onClick={() => run(i)}
          >
            {r.icon !== undefined && (
              <img className="cv-cmd-icon" src={iconSrc(r.icon)} alt="" draggable={false} />
            )}
            <span>{r.label}</span>
            {r.site && <small>{r.site}</small>}
            {r.keys && <kbd>{r.keys}</kbd>}
          </button>
        ))}
        {rows.length === 0 && <p className="cv-cmd-empty">Nothing like that</p>}
      </div>
    </div>
  )
}
