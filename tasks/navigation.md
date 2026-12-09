# Navigation rethink (2026-12-09)

User: with a 500-card space, navigating is exhausting. Duplicate pages, hard to find things, cards open in
unpredictable spots, the recent strip reshuffles (an Instagram call pops in "to the right as a recent tab"), arrows
everywhere, Ctrl+W too easy.

## What makes Chrome's tabs (and Park's cards) calm

- Spatial stability: a tab sits where it was put until *you* move it. Switching never reorders. Muscle memory works.
- Adjacency: a page opened from another lands right after it (Chrome: right of opener; Park: card beside its page,
  joined by a trail). A fresh Ctrl+T goes to the end.
- MRU lives only in transient switchers (Ctrl+Tab stack, Alt+Tab), never in the visible row.
- One page, one place: the omnibox offers "Switch to tab" for what is already open.
- Quiet relations: Park draws trails, dashed when cross-site; Arc auto-archives. Relations are there when you look.

## Diagnosis in Panes

1. Preview strip was strictly MRU (`mruRow`): open tab first, the one you came from second. Bouncing A<->B swaps their
   positions every time; a popup (Instagram call) became "open" and jumped to the front.
2. Board row (`keptBoardRow`) held still but was a different row from the preview's: two rows to learn.
3. Search: typing a site's name made its *home* the Enter target even with that site open deeper (a DM, a video):
   Enter opened a second tab of it (search.ts `homeFirst`).
4. Every link opened drew a permanent arrow (`withLink` -> `addConnector`): hundreds on a big board.

## The design

- [x] One stable row, board and preview alike (`stableRow`): a tab keeps its seat; one opened from a tab in the row
      sits right after it (after its earlier siblings); a card picked from elsewhere takes the end; when full, the
      tab used longest ago (never the open one or one just placed) leaves. No reordering on switch.
- [x] Search: an open tab on the completed site wins Enter ("switch"); the site's home is the second row.
- [x] Link arrows become trails: marked `trail`, drawn only while one of their cards is selected (the card you were
      on when you come back to the board). Arrows drawn by hand are untouched. Old auto arrows can't be told apart
      from drawn ones, so they stay.
- [x] Ctrl+W: kept (Chrome muscle memory); Ctrl+Shift+T brings the card back in place.

## Later

- New cards with no opener still land in Other and may be moved by the AI sorter 4 s later.
- 500 tabs memory/slowness (~180 tab processes) is the separate perf item.
- YouTube adblock, frost setting reliability: next.
