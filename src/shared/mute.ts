/**
 * Whether a tab is silent: the person's own choice for that tab wins ('on' muted, 'off' heard even on a muted site),
 * and without one it follows its site (Mute site). Kept apart from the page itself, so it holds when the tab goes to
 * another site, is unloaded and brought back, or its site is unmuted while the tab was muted on its own.
 */
export type TabMute = 'on' | 'off' | undefined

export const isMuted = (tab: TabMute, siteMuted: boolean): boolean =>
  tab === 'on' || (tab !== 'off' && siteMuted)

/** Mute tab / Unmute tab: the opposite of what is heard now, as the tab's own choice. */
export const toggledTabMute = (tab: TabMute, siteMuted: boolean): TabMute =>
  isMuted(tab, siteMuted) ? 'off' : 'on'

/**
 * The tab's choice after it goes to another site: muting stays (as Chrome's tab mute), but "heard anyway" was an
 * exception for the site it was on, so it ends and the new site's own setting applies.
 */
export const muteAfterSiteChange = (tab: TabMute): TabMute => (tab === 'on' ? 'on' : undefined)

/** What the island needs to tell whether the page silences itself (main tabs/navigation silenced, toggleMute). */
export interface QuietFacts {
  /** The page's own media plays, and every element of it is muted or at no volume. */
  mediaQuiet: boolean
  /** Chromium hears the tab now (WebAudio, a call's sound: things the media check does not see). */
  audible: boolean
  /** The page uses the camera, microphone or screen. */
  capturing: boolean
}

/**
 * The page silences what it plays itself (Instagram's own mute button): the island shows it muted, and its speaker
 * unmutes the page's media. Not while the tab is heard (its sound comes from elsewhere, WebAudio or a call), nor in a
 * call or capture: a call's own picture of the camera is always muted, and "unmuting" it played the person's own
 * microphone back to them, while the island showed a call that could be heard as muted.
 */
export const pageSilenced = (f: QuietFacts): boolean => f.mediaQuiet && !f.audible && !f.capturing
