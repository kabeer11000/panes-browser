# Performance log

Every optimization, newest first: what was slow, how it was measured, what changed, the numbers after. Measured over
the DevTools port with scratch scripts (E:\tmp); "4x" means the interface's CPU slowed 4x (CDP
Emulation.setCPUThrottlingRate), standing in for a weak laptop. Commits are on main.

## 2026-12-10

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
