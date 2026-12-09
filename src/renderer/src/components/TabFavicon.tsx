import { useState } from 'react'
import { attentionLabel, badgeText } from '@shared/attention'
import type { TabInfo } from '@shared/types'
import { GlobeIcon, IncognitoIcon, TorIcon } from './icons'
import { iconSrc } from './iconSrc'

// One observer for every spinner: one out of sight (a row mounted beyond the part of its list in view, a card off the
// edge) stops turning, as an endless animation there was work every frame for nothing. It turns on from where it
// stopped when it is back in view.
let sight: IntersectionObserver | null = null
const spinnerSight = (): IntersectionObserver =>
  (sight ??= new IntersectionObserver((entries) => {
    for (const e of entries)
      (e.target as HTMLElement).style.animationPlayState = e.isIntersecting ? '' : 'paused'
  }))

function watchSpinner(el: HTMLSpanElement | null): (() => void) | undefined {
  if (!el) return undefined
  spinnerSight().observe(el)
  return () => spinnerSight().unobserve(el)
}

function Plain({ tab, noSpinner }: { tab: TabInfo; noSpinner?: boolean }): React.JSX.Element {
  const [failed, setFailed] = useState<string | null>(null)
  if (tab.loading && !noSpinner) return <span className="favicon spinner" ref={watchSpinner} />
  if (!tab.favicon || failed === tab.favicon) {
    // a private tab with no icon of its own wears the private mark in its place, so it is plain at a glance
    return (
      <span className={'favicon' + (tab.private ? ' mark' : '')}>
        {tab.tor ? <TorIcon /> : tab.private ? <IncognitoIcon /> : <GlobeIcon />}
      </span>
    )
  }
  return (
    <img
      className="favicon"
      // a private or Tor tab's icon is never kept on disk (main asks the site each time)
      src={tab.private || tab.tor ? tab.favicon : iconSrc(tab.favicon)}
      alt=""
      draggable={false}
      onError={() => setFailed(tab.favicon)}
    />
  )
}

/**
 * A tab's icon, wherever it is shown (sidebar, top row, overview). Something new waiting in the tab is a small dot on
 * its top corner, with the site's unread count in it when the site shows one.
 */
export function TabFavicon(props: { tab: TabInfo; noSpinner?: boolean }): React.JSX.Element {
  const a = props.tab.attention
  if (!a.unseen && a.count === 0) return <KindIcon {...props} />
  const said = attentionLabel(a)
  return (
    <span className="fav-attn" title={said}>
      <KindIcon {...props} />
      <b role="img" aria-label={said} className={a.count > 0 ? 'count' : ''}>
        {badgeText(a.count, 9)}
      </b>
    </span>
  )
}

/**
 * A private tab carries the incognito mark and a Tor tab Tor's onion: as its icon when the page has none, else as a
 * small badge on the page's.
 */
function KindIcon(props: { tab: TabInfo; noSpinner?: boolean }): React.JSX.Element {
  const { tab } = props
  if (!tab.private) return <Plain {...props} />
  const bare = !tab.favicon || tab.loading
  return (
    <span
      className={'fav-priv' + (tab.tor ? ' tor' : '')}
      title={tab.tor ? 'Tor tab' : 'Private tab'}
    >
      <Plain {...props} />
      {!bare && <i aria-hidden="true">{tab.tor ? <TorIcon /> : <IncognitoIcon />}</i>}
    </span>
  )
}
