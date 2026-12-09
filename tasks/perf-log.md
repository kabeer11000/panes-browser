# Performance log

Every optimization, newest first: what was slow, how it was measured, what changed, the numbers after. Measured over
the DevTools port with scratch scripts (E:\tmp); "4x" means the interface's CPU slowed 4x (CDP
Emulation.setCPUThrottlingRate), standing in for a weak laptop. Commits are on main.

## 2026-12-10

- **Split opened right after a cold start** (77a4e6f). Cached card pictures were read from disk only 700 ms after
  the board opened (the delay was meant for live captures), so a split opened at once showed each pane's name on a
  blank, then its picture, then the page. Pictures are now read at once, captures still wait; each pane keeps the
  picture it opened with until its page covers it (a page loading was pictured again half-drawn). 4x, cold: panes
  on their pictures at 1.5 s, pages at 2.0 s, one change each (was: blank at 5.4 s, picture at 6.0 s, page at 8.1 s).

Board pass (500 fake cards, 4x, dev build; suite: hover, click, find, menu, select all, open, pan, zoom):

- **A press on the board no longer captures the pointer** (732e997). `setPointerCapture` at the press made the
  browser bring the whole board's style and layout up to date in the click: ~100 ms at 4x of a ~160 ms click on
  the empty board. Now captured on the first move of a box. Same click after: ~12 ms of app work.
- **Card kinds cached by address** (732e997, canvasItems kindOf). Every edit fits video cards, which asked the kind
  of each of 500 addresses (a URL parse each): ~27 ms per edit at 4x. Now parsed once per address.
- **Find (Ctrl+F) types at once** (58221ce): the field keeps its own text; the board's finding and dimming render
  in a transition. Each letter rendered the 500-card board in the keystroke (~33 ms at 4x).
- **Ask hints read three titles** (58221ce): exampleAsks ran three regexes over every tab title on each board render
  (~39 ms at 4x per render while finding); the titles list is memoized on the tabs.
- Looked at, nothing to cut: opening the search popover (16 ms style, 49 elements); the board idle (0 frames over
  17.5 ms).

- **Frosted glass over pages: a still picture, not a live capture** (aa8321c). Floating views (find bar, site
  panel, downloads, Ask, permission cards) got their frost from a live tab capture (getUserMedia at 30 fps) played
  as a video and blurred again every frame; each card waited up to 120 ms for the first frame. Now main takes one
  `capturePage` of only the part under the card (plus a 32 px margin), at a quarter size, as a JPEG; the card blurs
  that once. A card that grows or moves within the margin reuses it. Find bar: frost in 22-59 ms, no long frames at
  4x.
- **Board right-click: the menu renders alone** (fd59145, 8451f2a). The menu's state lived in Canvas, so opening it
  rendered all 500 cards in the click. Now its own component holds it; clearing an already empty selection is a
  no-op; what was right-clicked is selected in a transition after the menu shows. 500 cards at 4x: long task on
  open 150-280 ms to none (empty board), 75-90 ms to none (a card).

## 2026-12-09

- **Zoomed-out clicks hit the card, not the section** (3449515): the GPU layer's own index (farBridge.cardAt) is asked
  on press and right-click. Box-select over 125 cards and dragging them hold 60 fps at 4x.
- **Settle after zoom/pan split into one task per listener** (5ad067a, boardMotion.ts): the settle held the window
  ~30 ms in one task, more on a slow laptop.
- **Camera mirror asked alongside the camera** (cf97b6f): getUserMedia no longer waits for main's answer after the
  camera opens.
- **Permission query asks main alongside the native look** (10fbda9): the first query while pages loaded took
  ~400 ms.
- **Kept on purpose: process-per-site.** Measured 6 Wikipedia tabs: 357 MB in one process vs 487 MB in a process
  each (27% less). The cost (one crash takes its site's tabs) is handled instead by reloading the tab on screen once
  (bfce358).

## Measured, not changed (yet)

- First second after the board opens on a weak CPU: 110-220 ms tasks while it mounts (the card look read through
  getComputedStyle, ~65 ms at 4x, and first renders). Zooming after that second: 0-2 dropped frames per round.
- Page right-click menus (their own view): shown within 5-25 ms on this desktop, no dropped frames. They are a solid
  card (no frost since fbb0147); with stills, frost could come back for ~20-50 ms of wait.
