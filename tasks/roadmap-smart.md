# A browser that knows what you are doing (roadmap, 2026-12-04)

The shift: from showing documents to understanding intent. Everything runs locally first (Panes already has local
embeddings and a local model); private and Tor tabs stay dumb on purpose; everything it learns is visible, editable
and per space; everything it does can be undone.

## Ranked for Panes

1. Circle to interact and site rules: see tasks/circle-interact.md.
2. History by meaning and by picture: "the recipe with the yellow bowl", "the GitHub issue with my Electron crash",
   over local embeddings of what was actually read; history as a story of tasks, not a list of addresses.
3. Tasks as a unit: boards and smart tidy already group tabs; add detecting a finished task ("you booked the flight,
   archive these 14 tabs as Lisbon trip?"), and resuming one (tabs, scroll, half-filled forms, a note of where you were).
4. Tabs that wait for something: "bring this back when the price drops / the PR is merged / this thread gets an
   answer". The tab is unloaded (no memory) and a tiny check wakes it. Builds on the unload/freeze machinery.
5. Habit-aware preloading: learn when you open what (morning dashboards, Friday timesheet) and warm those pages a
   moment before, so instant is predicted, not faked. Builds on the MRU preload.
6. Merged pages: three product pages become one comparison table; search results become one answer with citations.
7. Reading lens: the same article at your level, or only what changed since you last read it.
8. Attention guard: notice a loop (the sixth Twitter open in 20 minutes while a deadline tab waits) and nudge once.
   Builds on wellbeing / screen time.
9. Errand agents: "cancel this trial", "fill this visa form from my passport", in a visible tab you can stop, asking
   before anything that pays or sends data.
10. Shared memory for a space: "what has the team already looked at about vendor X?" on shared spaces.

## Speed pass (asked 2026-12-04: "optimise the whole browser and hot paths")

Measure first, change only what measures better, hold 60 fps. Order: tab switching (tab view), tab state pushes,
address bar typing, page load, board pan/zoom, launch. Done so far: preview switch between kinds (5674e92), menus
and popovers raised without rebuilding their surface (44165dd).
