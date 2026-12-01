import { torWait } from '@shared/newTabKind'
import { useTorNow } from '@renderer/torNow'
import { TorIcon } from './icons'
import './torProgress.css'

/**
 * How far Tor has got, where a Tor tab waits on it: over the preview's page area ('page'), on the Tor card on the board
 * ('card': a loading line and a small label, nothing to press inside a card), and under the search popover's field
 * in its Tor mode ('bar', where Tor merely being off is not news: it starts when the page is opened). Nothing once
 * Tor is up. The top bar's chip says the same away from the board (StatusChips).
 */
export function TorProgress({
  variant
}: {
  variant: 'page' | 'card' | 'bar'
}): React.JSX.Element | null {
  const tor = useTorNow()
  const wait = torWait(tor, variant === 'bar')
  if (!wait) return null
  // a known percentage fills the line; before Tor says one (or when it stopped) the line runs on its own or rests
  const known = !wait.failed && wait.progress > 0
  return (
    <div
      className={`tor-wait ${variant}` + (wait.failed ? ' failed' : '')}
      role="status"
      aria-hidden={variant === 'card' ? true : undefined}
    >
      <span className={'tor-wait-line' + (known || wait.failed ? '' : ' running')}>
        {known && <i style={{ width: `${wait.progress}%` }} />}
      </span>
      <span className="tor-wait-text">
        <TorIcon />
        <span className="num">{wait.text}</span>
        {wait.failed && variant !== 'card' && (
          <button
            type="button"
            onMouseDown={(e) => e.preventDefault()} // the popover's field keeps the keyboard
            onClick={() => window.api.torReconnect()}
          >
            Retry
          </button>
        )}
      </span>
    </div>
  )
}
