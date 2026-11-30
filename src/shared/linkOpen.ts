/**
 * Whether a link opened in a new tab goes behind the page you are on. Chromium's disposition says what was asked:
 * Ctrl+click and a middle click ask for a background tab ('background-tab'), as in every browser; a link that opens
 * a new tab by itself (target=_blank) and Ctrl+Shift+click ask for a foreground one. The `linksInBackground`
 * setting sends those behind too (Chromium reports Ctrl+Shift+click the same way, so it goes behind with it).
 */
export function linkOpensBehind(disposition: string, linksInBackground: boolean): boolean {
  return disposition === 'background-tab' || linksInBackground
}

/**
 * The link items of the right-click menu: "Open link in new tab" does what the setting says, and the other item
 * offers the other way, so both are always one click away.
 */
export function linkMenuLabels(linksInBackground: boolean): { usual: string; other: string } {
  return linksInBackground
    ? { usual: 'Open link in new tab', other: 'Open link in new tab and switch to it' }
    : { usual: 'Open link in new tab', other: 'Open link in background tab' }
}
