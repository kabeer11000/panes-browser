# Panes todo

## Board UX: Ctrl+T over the preview, private/Tor tabs, mixed splits; adblock (decided 2026-12-01)

Starts once the main-thread and SQLite agents land (same files: lifecycle, navigation, index, adblock).

- [ ] Ctrl+T with the preview open stays in the preview: the live page steps aside (its picture shown, as for its
      own address popover), the search popover opens over it; Enter opens the new page in that preview, its card
      beside the old one; Esc returns to the old page untouched. No close animation, no board pan.
      (layout.ts:455-466 sends 'close' today; Expanded.tsx liveAside/grabShot; useBoardConnectors openNew.)
- [ ] Private and Tor tabs from one popover: picking "New private/Tor tab" turns the popover into a private/Tor
      address field (a mode chip), Enter opens the page there; plus Shift+Enter = private, Alt+Enter = Tor from the
      normal popover. Ctrl+Shift+N opens it in private mode. Ctrl+T from a private or Tor page keeps that kind. No
      blank tab, no second popover, no blank private card opened in the preview (lifecycle.ts:709-728,
      tabs.ts:430-436 focus-address, useBoardOpen showNow without the m.blank check).
- [ ] Mixed splits allowed, smooth: each pane gets an edge tinted by its kind; the window theme follows the
      focused pane, changed at once (push in setPreview, layout.ts:392-398; one kind source for popover views,
      index.ts:473), never late mid-animation; the colour change itself eased. Card menu gains the private/Tor
      items it lacks; "open to the side" keeps working across kinds.
- [ ] Tor progress on the board: Tor's start-up progress is a chip in the top bar (StatusChips, App.tsx), which
      is not on screen in canvas view, so a Tor tab waits with no sign. Show it where the Tor page is: in the
      preview (over its picture or blank page: "Connecting to Tor, 45%", then the page) and on the Tor card on
      the board (its loading line and a small label), and in the popover's Tor mode while it connects; errors
      (Tor failed to start) shown there too with a retry.
- [ ] Bug: a Tor tab (and possibly a private one) opened after closing the preview shows in a reader-style card
      (and other odd states) instead of its page. Reproduce first for both kinds (offscreen copy, open preview,
      close it, open a Tor tab; same for a private tab), find why the card
      model picks the reader layout (readerOf/contents for a tab with no picture yet while Tor connects?), fix the
      cause, and add a test.
- [ ] Bug: the Tor theme leaks. Going from a Tor tab to Settings (panes://settings) leaves the chrome and the
      Settings page in Tor's purple and dark (screenshot 2026-12-01): the kind theme is not reset on every switch.
      Find every place the kind theme is set (nativeTheme.themeSource in spaces.ts/base.ts pushNow, screenKind /
      KIND_THEME / data-scheme in App.tsx, internal pages' theme-sync, popover views via activeKind/boardKind) and
      make one source of truth that is recomputed on every switch (tab, preview, split focus, internal page, tab
      closed), so a regular or internal page always gets the space's own theme. Test the switch matrix: Tor ->
      Settings, private -> regular, Tor tab closed, split focus change, preview open/close.
- [ ] Bug: on a normal board, the search popover gives Tor-mode suggestions (kind left over from a Tor tab).
      Same root as the theme leak: whatever kind the popover reads must be the kind of the page it acts for (the
      board: normal unless the new mode chip says otherwise), reset on every switch. Check suggestions, history and
      bookmark results, and the search engine used, for each kind.
- [ ] Adblock: still detectable, YouTube especially. Find what the page can observe (injected scripts, timing,
      blocked request patterns, element hiding, prototype changes) and harden it; check with YouTube and common
      detection scripts.


## Pages feel faster: connect early, preload, instant back/forward, offline copies (planned 2026-12-01)

Goal (user): opening a page should feel instant. Panes already shows a tab's page saved to disk while the live one
loads (SavedPages) and reloads the 5 most recent tabs after a restart (preloadTabs). Everything below uses
Chromium's own machinery, not custom loading code. Starts once the SQLite and main-thread agents are merged (it
touches the tab and navigation code).

Rules for all of it: never in private or Tor tabs; prefetch and prerender follow a new "Preload pages" setting (on
by default, as in Chrome); at most one page prerendered at a time; prerender paused in Efficient mode and on battery
saver; unused prefetches dropped after a few minutes.

- [ ] 1. Connect early (S): `session.preconnect` when intent shows, the pointer resting on a link (page preload)
      or the address bar's top suggestion settling. Saves DNS + TCP + TLS (100-300 ms). No side effects.
- [ ] 2. Prefetch and prerender on hover (M): inject Speculation Rules into pages: same-site links prefetched on
      hover (moderate eagerness), prerendered on pointer down (conservative). Chromium handles safety (no cross-site
      cookies, the page's own opt-out, cancelling unused ones). First check what Electron 45 has switched on
      (Prerender2, speculation rules); if disabled, find the switch or fall back to prefetch only.
- [ ] 3. Instant back/forward (S if the flag works): check whether the back/forward cache is on in Electron 45; if
      not, enable it and make sure the tab code handles a restored page (title, favicon, audio, history state).
- [ ] 4. Address bar prerender (M-L): when the top suggestion is a strong match (a site visited often, typed as a
      clear prefix), load it in one hidden view, swap it in on Enter, discard it when the typing changes.
- [ ] 5. Offline copies (S-M): a page that fails with no network shows its saved copy with a quiet "Offline, saved
      at <time>" banner instead of the error page, and reloads by itself when the connection is back.
- [ ] Measure: time from click (or Enter) to first paint, with and without each, in an offscreen copy, on a few
      real sites; memory and data cost of prefetch and prerender.

## Performance round 2: pending merges and checks (2026-12-01)

- [ ] Merge the agents' work (main pictures, tab-state patches, browser UI windowing, board render costs, video,
      main-thread offloading, SQLite session); typecheck, lint, tests on the merged tree
- [ ] Boards to SQLite (after the main-thread agent's per-space board files land: one migration, not two)
- [x] Session to SQLite (session.db). Decided 2026-12-01: no JSON backup kept after migration (the user accepts
      that an automatic rollback to an older app layer restores from a stale .bak)
- [ ] Wire the leftovers: `flagsFor(running, lowEndMode(chosen, totalmem()))` in src/main/performance.ts; the
      off-main JPEG encoder in tabs/base.ts and tabs.ts; delete the unused `thumbBytes`; `aiTitle` cache;
      `useSpaceAudio` off the full state; `pruneGroups` per refresh
- [ ] Before/after measurements: stress script at 300 and 1000 tabs (board), stack/sidebar/slide frame times,
      UI-thread time per tab update, main-thread blocking during captures and saves
- [ ] Check by hand in the app: long drag-and-drop with auto-scroll (sidebar, top row), glider in menus and
      palette, section drag with off-screen notes, a curved arrow near the view's edge, hover/selection/drag/quick
      find/double-click on the board, YouTube quality stepping down on a slow network, live card video at 60 fps
- [ ] Commit per area, then release

## Board at 5000 tabs: locked 60 fps, no aliasing, no LOD pop (2026-12-01)

Goal (user): a locked 60 fps in the dev build while tabs keep arriving (10 every 5-10 s up to 5000) and the board is
zoomed fully in and out, panned slow and fast, hovered and opened. No artifacting, no delayed updates, LOD changes
must not pop. RAM and CPU count too. Tests run offscreen (PANES_OFFSCREEN=1) and are reproducible scripts.

Measured (dev build, offscreen, `scripts/perf-board-stress.ts`):
- 260 tabs: zoom out to min 13.8 fps, pan slow at min 12.5 fps, notches out 14.6 fps (231 cards mounted, 10% of
  all frames dropped). Earlier, ~850 mounted cards: 1-5 fps for every gesture.
- Cost is native, not our JS: Chromium's layerization (PaintArtifactCompositor::Update) up to 283 ms a frame, with
  one composited layer per card (556 layers for ~400 cards); GPU process 100-250% CPU while zooming out.
- At rest, every tab update re-renders the whole board (BoardLayer, useBoardOpen, useBoardEdits, fitVideoCards).

Plan (each step measured before/after with the stress script):
- [x] `scripts/perf-board-stress.ts`: own offscreen copy, fresh temp profile (deleted after), local pages, phases
      with fps/drops, UI main-thread time, CPU and RAM per process kind
- [ ] `scripts/perf-board-features.ts`: search, sharing and the rest at 5000 tabs
- [x] The GPU layer (useFarView, farGl, farCells + worker): every tab card drawn by WebGL at every zoom, picture and
      words, from texture arrays baked at the card's size on screen (mipmapped, anisotropic); sections' fills; hover
      lift, asleep look, multi-selection outline, quick-find dimming, layout glides and drags. Elements only for
      cards in use (hovered, one selected, dragged, open) and kinds it cannot draw (answers, videos, badges, live)
- [x] Layers: 556 composited layers on a 300-card board -> 18
- [x] First load: pictures decoded straight to bitmaps (CSP connect-src now allows panes-thumb/panes-icon), shrunk
      on the browser's threads, composed in two workers: 300 cards pictured in ~4.5 s after the board shows (was 15)
- [ ] Re-run stress at 5000 tabs; worst phase >= 58 fps, no frame over 33 ms
- [ ] Open: the dragged card's DOM title sits ~2 px off the GL one; pinching with 300 selected ~43 fps; a single
      1.8 s DXGI Present stall once after reload in the offscreen copy (check in a visible window)

Review (300 tabs, dev build, offscreen copy): zoom in/out 60 fps with no dropped frames (was 13-24); pans 60; rests
after zooming 57-60 with at most one long frame; GL vs DOM pixel diff mean 0.3-0.7 of 255 at every zoom.

## panes:// pages: no header, responsive, no navigation flash, edge fades (2026-11-30)

Decided: drop both the fade-in bar and the big title; theme applied synchronously from the preload; fades at the top
and bottom page edges only when there is more content that way.

- [x] Remove `.int-bar`, the `<h1>` and the scroll listener; sticky offsets no longer assume a bar (`--sticky-top`)
- [x] `int:theme-sync` (sendSync) in the preload: scheme and chromeVars on `<html>` before first paint; Shell renders
      on its first frame, no slide-in
- [x] Edge fades top and bottom, shown only when there is content past that edge; short fades under the pinned
      search and settings nav; the settings category row scrolls sideways with masked edges
- [x] Responsive: fluid gutters, tab pill drops the current label under 480px and tightens under 360px
- [x] typecheck, lint, tests; checked every page in the running app, narrow and wide, light and dark

Review: `<html>` does not exist while a preload runs, so the preload applies the theme from a MutationObserver as
the parser inserts it (probe: theme present when `#root` is inserted, before any page script). Only the settings-shell
hosts get a theme; reader, error and welcome are unchanged. Not checked: a real space recolour while a page is open
(unchanged path), and the hover/press feel of the tab pill by hand.

Stack: Electron + electron-vite + React + TS, bun. One WebContentsView per tab, UI is plain CSS tokens + motion.

## Done (not yet verified by eye unless noted)

- [x] Scaffold, bun runtime, frameless window, Mica, slim top, mac-style window dots
- [x] Vertical tab sidebar, address bar, nav buttons, collapsed top strip
- [x] Tab stack (Ctrl+wheel) with timeline rail, task view grid
- [x] Built-in adblock (ghostery), toggle in settings
- [x] Split view: Ctrl+\, sidebar button, pane headers, draggable divider, swap, close pane
- [x] Drag and drop: reorder tabs in sidebar, drop on left/right of page area to split
- [x] History, bookmarks (Ctrl+D, star), downloads, settings as panes:// pages
- [x] Find in page (sidebar), zoom, print, devtools, context menu, fullscreen video
- [x] Session restore (setting), permissions allow-list, mailto/tel handoff

## Next

- [ ] Address bar suggestions from history/bookmarks (needs an overlay view above pages)
- [ ] Swipe gestures over page content (use webContents input-event)
- [ ] Canvas task view (free-form, pan/zoom)
- [ ] Permission prompts (camera/mic/location), per-site zoom, pinned tabs
- [ ] Tab suspending, spaces/profiles
- [ ] AI command bar + skills (reads tabs)
- [ ] Extension loading (session.loadExtension)
- [ ] Tests for stores (history dedupe, sanitize) and dropTab/moveTab logic

## panes:// native redesign (plan, awaiting go-ahead)

Direction: blend of iOS inset-grouped lists + Windows 11 type/Mica colors. Floating bottom tab bar. Settings stays one scrolling page.

Files: Shell.tsx, internal.css, pages/{History,Bookmarks,Downloads,Settings,SpacesSection}.tsx. No new deps (motion is already installed).

- [ ] Shell: drop left sidebar; floating pill tab bar (4 icon+label tabs, sliding active highlight via motion layoutId), blurred fade under it, bottom padding on content
- [ ] Large title that collapses into a small centered title bar on scroll (sticky, blurred)
- [ ] Shared primitives in internal.css: .group (inset rounded list, hairline separators), .row (icon tile, label, sub, trailing control), section footers
- [ ] Controls: Fluent/iOS toggle (bigger thumb, spring), segmented control for 2-3 option settings, custom Select (replaces native <select> popup), styled checkbox, slider with filled track, accent swatches
- [ ] Settings: convert every .int-field to grouped rows; icons per section; destructive Clear data as its own group
- [ ] History: day groups as inset lists, sticky day headers, search field with cancel, swipe-free hover delete, empty state
- [ ] Bookmarks/Downloads: same row/card language
- [ ] Respect light/dark scheme tokens, prefers-reduced-motion, keyboard focus rings, aria roles (tablist, switch, listbox)
- [ ] Verify: typecheck, lint, run dev build, screenshot all 4 pages in dark + light and at narrow width

Skipped: sub-page drill-in routing, new theming tokens beyond what internal.css needs.

# Updates: two layers, deltas, no install step (plan, awaiting go-ahead)

## Why

Measured 2026-11-04 on the real beta.1, beta.4 and beta.5 installers:
- Every update downloads 123 MB and rewrites the whole 388 MB install. Between releases, `Panes.exe` differs by 65 bytes (the version stamp) and `app.asar` changes in 48 of 1993 files (1 MB).
- zstd delta of `app.asar` against the previous one, using the old file as dictionary in Electron's own Node 24 zlib: 177 KB beta.4 to beta.5, 183 KB beta.1 to beta.5, decode 47 to 92 ms. Full `app.asar` zstd is 3.3 MB. No new dependency, no experimental warning.
- Today, Restart to new window is about 13 s (probes and sleeps 4.7 s, files 5 s, launch 2.4 s). Quitting with an update waiting never reopens Panes, while the progress window says it will and stays up to 120 s. A shortcut click mid-install can start a half-written copy or leave mixed old and new files.
- Releases go out several a day, so users pay the 123 MB repeatedly.

## Design

Split Panes into the shell (Electron: `Panes.exe`, Chromium files) and the app layer (`app.asar`, our code). The shell only changes when Electron does. The app layer is updated in the background as a delta, written beside the running one, and used from the next start. No installer runs for a normal release, so there is no install window to click into and nothing to wait for after Panes closes.

Prior art: Electron's own `default_app` (loads an app's entry from another path, the same idea), Chrome's component updater (parts updated on their own while browsing) and its binary deltas, Discord's host and modules split (closed source, behaviour only).
Copy from Chrome: download while browsing, small deltas, swap is a pointer flip, a restart brings every tab back, a waiting update applies on the next normal start.
Skip: always-on update services or scheduled tasks (Panes checks only while running), red buttons and nags, forced restart deadlines, full re-downloads, dropping private or Tor tabs without asking, and Discord's "Checking for updates" splash: startup never waits on the network, it boots whatever is already staged.

## Steps

Built 2026-11-04 (commits from `feat: rules for updating Panes' own code` on):
- [x] Loader (`src/main/loader.ts`, package.json `main`): applies the `PANES_USERDATA` override, reads `app-layers/state.json` and `require`s the chosen layer's `out/main/index.js` synchronously, else the installed app. No `app.setAppPath`/`app.setVersion` (internal, not in Electron's typings): the running code reads its own version from the package.json beside it (`appVersion()`), and knows it is a layer from where `__dirname` is.
- [x] Shell identity: Electron version plus `LOADER_VERSION`; a layer only runs on the shell it was built for.
- [x] Manifest checks (`parseManifest`): build number, shell, sha256 and size, plain file names only. No signature (owner's call 2026-11-04): anyone who can upload to the GitHub release can ship code that Panes runs.
- [x] Apply (`src/main/layers.ts`): zstd delta against a layer on hand (staged, running or installed, picked by sha256), else the whole layer gzipped (gzip because Node marks zstd experimental); sha256 and size checked, `.partial` then rename, state written atomically, all `.asar` work through `original-fs`.
- [x] electron-updater is asked only when the manifest's shell differs. A latest release with no `app-layer.json` means no update, not a 123 MB installer download.
- [x] Crash loops: a start is counted after the single-instance lock, cleared when the window's page loads; two failed starts, or a layer that throws while loading, mark the build bad and Panes runs the previous layer, else the installed app. Silent: the Software page does not say it happened.
- [x] Clean-up keeps the staged, previous and running layers. Layers live in the data folder (`%APPDATA%\Panes\app-layers`, roaming, like Electron's caches already are).
- [x] Release (`bun run release:win` = `scripts/release.ts`): preflights, stamps `panesBuild`, builds once, fills a draft release (installer, latest.yml, then `scripts/release-layer.ts --publish`: gzip layer, deltas from the last 3 published layers on this shell, manifest last), checks the assets, publishes as latest. `--dry-run` stops after the build. `asarUnpack` removed so the layer is one file.
- [x] Restart to update relaunches and always brings the tabs back (a one-shot flag, whatever the startup setting). Quitting with an update ready no longer shows the progress window.

Tested end to end on a scratch `electron-builder --dir` build (`PANES_USERDATA` and `PANES_LAYER_FEED` in scratch, installed Panes untouched): Panes fetched the 3 KB delta (not the 5.2 MB layer), Restart to update to the new window loaded in 1.04 s, the open tab came back, the Software page showed the new version, the start count cleared. A layer file that is not an archive, and a layer at 2 failed starts, were both marked bad and Panes came up on the previous layer. After the two fixes (relaunch keeps only switches; shell includes platform and processor): started from a link, the restart restored one copy of the tab (0.91 s); with no delta it fetched the 5.2 MB layer and updated; a damaged delta fell back to the whole layer and updated; the ad-block worker rebuilt its engine running from a layer. The test builds included another session's in-progress import refactor.

Still to do:
- [x] Private or Tor tabs open on Restart to update: asks first ("2 private tabs will close"), Restart or Later.
- [x] The Software page says when a new version failed to start and Panes went back.
- [ ] Left for later (owner, 2026-11-04; rare now that only Electron upgrades use it). Installer path (new Electron only): launch guard before the single-instance lock, progress window closes only once the new Panes is up, `customCheckAppRunning` without PowerShell probes and fixed sleeps.
- [ ] Signing the manifest (ed25519, key outside the repo) when wanted.
- [ ] First real release with layers: the release after it is the first one existing users get as a delta.

# Small cards

- [x] `website/` is packed into the app (`website\index.html` is inside `app.asar`); exclude it in `electron-builder.yml` `files`. (checked 2026-11-23: not in app.asar; the files list is an allow-list)

# Private windows, Tor and Snowflake (planned, not started)

Decisions taken: Snowflake sharing is OPT-IN (offered in onboarding and Settings, off until chosen), because
relaying strangers' traffic uses the user's bandwidth and IP.

Open questions for the owner (defaults in brackets):
- Ship the tor and snowflake binaries inside the installer, or download on first use? [download on first use, verified by hash: keeps the installer small and avoids bundling per-platform binaries]
- Private = separate in-memory session; Tor = a separate choice that routes that session through Tor. [yes]

## Part 1: Private browsing
- [ ] Session: `session.fromPartition('private-<n>')` (no `persist:` prefix = in memory), one per private window or tab group; destroyed on close.
- [ ] TabManager: tabs carry `private: boolean`; no history, bookmarks suggestions, session restore, password save or autofill, downloads list entry, thumbnails on disk.
- [ ] UI: private tabs marked (icon plus tinted sidebar), "New private tab" in the app menu and Ctrl+Shift+N.
- [ ] Tests: pure rules for what is recorded (shared/privacy.ts).

## Part 2: Tor
- [ ] `src/main/tor.ts`: start and stop the tor daemon (SocksPort on a random localhost port, own DataDirectory in userData), bootstrap progress parsing from stdout.
- [ ] Private-with-Tor session: `session.setProxy({ proxyRules: 'socks5://127.0.0.1:<port>' })`, DNS through the proxy, WebRTC IP handling policy, no ad blocker cosmetic calls leaking, user agent normalised.
- [ ] UI: bootstrap progress while connecting, circuit info optional, "New identity" button.
- [ ] Binary fetch with sha256 pin, stored under userData/tor.

## Part 3: Snowflake (opt-in)
- [ ] Snowflake client for censored users as a Tor pluggable transport (bridge line in torrc).
- [ ] Optional Snowflake proxy (helping others): off by default; onboarding card and a Settings section; start and stop; show clients served and bytes relayed if the proxy exposes them (it logs a summary every interval; parse it).
- [ ] Never run on battery or metered connections unless chosen.

# Digital wellbeing (planned, waiting on answers)

Principles: everything stays on this computer; only host names and time are stored (never full URLs or page
content); every nudge can be snoozed, and the user is never locked out unless they chose that.

## 1. Usage tracking
- [ ] `src/shared/wellbeing.ts` (pure, tested): fold focus ticks into per-day totals per host, per space, per category; idle and unfocused time never counts; sessions (gap > 5 min starts a new one); tab-switch rate.
- [ ] `src/main/wellbeing.ts`: a 5 s tick while the window is focused and the user was active (input in the last 60 s); stores `wellbeing.json` daily buckets, keeps 90 days.
- [ ] Categories: a small built-in host list (social, video, news, shopping, games, work, other) the user can override per site.

## 2. Insights page (panes://wellbeing)
- [ ] Today and week: total time, top sites, by category, by space, longest session, late-night minutes, tab switches per hour; a calm chart, no streak guilt.

## 3. Limits and friction
- [ ] Daily limit per site or category. At 80%: a quiet note in the address bar. At 100%: a full-page pause (breathing space, "I still want to" after 10 s, 5 more minutes, or stop). Optional hard block.
- [ ] Focus mode per space: a list of sites blocked while it is on, a timer or schedule, a calm banner instead of the page.

## 4. Habits
- [ ] Break reminder after a long continuous session (default 50 min), 20-20-20 eye rest option.
- [ ] Doomscroll nudge: long unbroken scrolling on a feed site, once, gently.
- [ ] Tab hoarding nudge: many open tabs, offers to save them as a session.

## 5. Sleep
- [ ] Bedtime and wake time. From 30 min before bed: pages warm and dim (a boost-style filter on every page, off by a click), a one-line wind-down note. During bedtime: late-night minutes counted and shown, optional lock on chosen sites, snooze 15 min.
- [ ] Morning summary: when the first browser use after wake time was.

# Import from another browser (plan, awaiting go-ahead)

## Why

A Brave or Chrome user who tries Panes today arrives with nothing: no bookmarks, no history, so the address bar suggests nothing, and the wrong search engine. Only passwords can come over, and only if they find the CSV import in Passwords on their own. Things people move when they switch, as listed in Zen's profile-migration guide and Firefox's migrator resource types: bookmarks, history, passwords, signed-in sessions, open tabs, extensions, search engine.

Checked on this machine 2026-11-04: Brave's `Local State` has five profiles and only `os_crypt.encrypted_key`. Edge also has `app_bound_encrypted_key` (Chrome's app-bound encryption, which only the browser's own elevation service can open). `node:sqlite` works in Electron 44 (Node 24.22.1, SQLite 3.53.4, no warning), so the SQLite files need no new dependency. Spaces share one session (`persist:panes`) and bookmarks and history are global, so one source profile goes in per import.

## Design

One import flow, two ways in: a step on the Welcome screen (between `welcome` and `look`) and a section in Settings. Pick a browser (your current default browser is preselected), pick a profile, tick what to bring, Import, then a result line per item ("1,204 bookmarks, 18,400 visits, search engine set to Brave Search").

Sources are data, not per-browser branches: a registry `{ id, name, family: 'chromium' | 'firefox', roots per platform }` covering Chrome, Brave, Edge, Vivaldi, Opera (Chromium) and Firefox, Zen, LibreWolf (Firefox). One reader per family. Chromium profile names come from `Local State` `profile.info_cache`; Firefox ones from `profiles.ini`. The default browser comes from the `UrlAssociations\https\UserChoice` ProgId on Windows (BraveHTML, ChromeHTML, MSEdgeHTM, FirefoxURL-*).

What comes over:
- Bookmarks: Chromium `Bookmarks` (plain JSON tree), Firefox `places.sqlite` `moz_bookmarks`. A bookmarks HTML file (the Netscape format every browser exports, including Safari and Arc) is the fallback for anything not on the list. Duplicates by URL are skipped, so running it twice is safe.
- History: Chromium `History` `urls`, Firefox `places.sqlite` `moz_places`. Chromium times are microseconds since 1601, Firefox's since 1970; both converters live in `src/shared` with tests. Merged by time with what Panes has, the newest 20,000 kept (the store's cap), same URL and time skipped.
- Search engine: Chromium `Preferences` `default_search_provider_data`, Firefox `search.json.mozlz4` skipped for now. Matched by host onto `SEARCH_ENGINES`; anything else leaves the setting alone.
- Passwords: a guided CSV step, like Firefox does for Chrome on Windows (`showsManualPasswordImport`). The step shows the exact clicks for that browser (Brave: `brave://password-manager/settings`, Export passwords), then a file picker feeds the existing `PasswordStore.importCsv`. Afterwards Panes offers to delete the CSV, since it holds every password in plain text.
- Not imported, said plainly on the result screen: signed-in sessions (sign in again once per site), open tabs, extensions (Panes loads none yet; ad blockers are covered by the built-in blocker, and the result screen says so when it sees uBlock Origin or Brave Shields).

Reading safely: each file is copied to a temp folder first and opened read-only from there; if the copy fails because the browser is running, the step asks to close it and retry. Temp copies are deleted when the import ends, success or not. The readers run in a `worker_threads` worker (same pattern as `adblockWorker.ts`) so a large `History` file never freezes the window. Nothing leaves the computer.

Prior art: Firefox's migration wizard (browser migrators plus file migrators, per-item progress, the manual CSV flow for Chrome passwords), Chromium's first-run import from the default browser (`import_bookmarks`, `import_history`, `import_search_engine`), Zen's guide (copy profile files by hand, the experience to avoid).
Copy: preselect the default browser, per-item results, a file import for everything else, the CSV password flow.
Skip: importing on first run without asking, reading other browsers' encrypted cookies or passwords directly (app-bound encryption blocks Chrome and Edge anyway, and it is exactly what malware does), extension migration.

## Steps

Built 2026-11-04:
- [x] `src/shared/importers.ts` (pure, tested): source registry; Chromium bookmarks JSON and Netscape HTML to rows; Chromium time converter; search host to `SearchEngineId`; merge (newest first, cap, dedupe).
- [x] `src/main/importWorker.ts` (`node:sqlite` on temp copies, always closed and deleted) and `src/main/importer.ts` (sources, profiles, default browser via `app.getApplicationNameForProtocol`, password CSV and bookmarks HTML pickers, deletes only the CSV it just imported).
- [x] `HistoryStore.importMany`, `BookmarkStore.importMany`; IPC `int:import-*`; typed in `shared/types.ts`.
- [x] UI: `ImportSection` in Settings and as the Welcome step after the first page.
- [x] Tests in `importers.test.ts`; the worker checked under Electron's Node against synthetic Chromium and Firefox profiles (times past 2^53, hidden pages, limit, Firefox WAL, missing profile, temp folder gone).
- [ ] Verify in the running app: a scratch `PANES_USERDATA` importing from the real Brave profile with Brave closed and open; counts match `brave://bookmarks`; run it twice, nothing doubles; Welcome step and Settings both; an HTML export and a password CSV (and its delete).
- [ ] `bun run build` once: confirm electron-vite leaves `node:sqlite` out of the worker bundle.

Later: Firefox passwords read directly (`logins.json` plus `key4.db`, no app-bound lock there), open tabs from Chromium `Sessions/` and Firefox `sessionstore.jsonlz4`, extensions once Panes loads them.

## Decisions (owner, 2026-11-04)

- Bookmarks stay flat: folders are dropped on import.
- Offered on the Welcome step and any time in Settings; never automatic.
- One profile per import.

# Ad blocker on Brave's engine (plan, awaiting go-ahead)

## Why

Reported: sites break, ads and empty boxes still show, the blocker feels heavy. Causes found: Panes blocks everything everywhere, where Brave's default Standard mode spares a site's own requests and content; the scriptlet file Panes downloads (Ghostery's copy of uBlock Origin's) was last updated 14 Aug 2026; and the cosmetic glue is patched around the Ghostery package (the YouTube scriptlet path, the `withoutScripts` proxy). "Heavy" gets a measured baseline before anything changes.

## Decisions (owner, 2026-11-04)

- Engine: Brave's `adblock-rs` (Rust via Neon). Rust on dev and release machines is fine.
- Lists: Brave's default catalog entries `default`, `4D715457-307C-4383-8873-73A2FD263F71` (privacy), `E99CBD02-FFD1-4651-9BDD-6A9ED7B87819` (first party). Not cookie notices, mobile promos or iOS.
- Standard by default, Aggressive as a setting and per site. YouTube is always Aggressive (Brave does the same).
- Must keep working with no Panes releases: lists and scriptlets both come from upstream on a schedule, with copies bundled at release as the fallback.

## Design

Package: `adblock-rs` 0.13.x has no prebuilt binary; its postinstall runs cargo, so it goes in `trustedDependencies`. Built on Node-API, so one `.node` works across Electron versions with no rebuild. It stays inside app.asar (the layers rule); Electron copies it to a temp file when loading it. The postinstall calls `npm run`; if that fails under bun, call `cargo-cp-artifact` from a bun script instead.

Lists (worker, every 12 h as now): fetch Brave's `list_catalog.json`, take the three UUIDs above, run Brave's `!#if` preprocessing with Brave's `IF_CONDITIONS` (data in `src/shared`, tested), and pass each list's `permission_mask` so uBO's trusted scriptlets work. Lists with `first_party_protections` also build a second, small engine. A catalog snapshot ships in the app for when GitHub is unreachable.

Scriptlets and redirects: `.github/workflows/adblock-resources.yml` runs daily. It checks out uBlock Origin's latest release, then `scripts/adblock-resources.ts` does what Brave's `generateResources` does (uBO `builtinScriptlets` as `application/javascript` resources, `uBlockResources` for redirects, plus Brave's own `dist/resources.json`). It builds a test engine with the result and publishes `resources.json` to a fixed release tag, `adblock-resources`. Panes downloads it alongside the lists and falls back to the copy bundled at release. Free, since the repo is public. GitHub pauses scheduled jobs after 60 days without repo activity, so the job re-enables itself through the workflow-enable API. uBO's code only ever runs in CI; on users' machines it is JSON data.

Main process (`src/main/adblock.ts`, same surface: `set`, `setOffSites`, `attach`, `siteState`, `blockedOn`; `youtubeScriptlets` goes):
- Saved engine named by package version (`adblock-<ver>.dat`). The binding's `deserialize` swallows errors, so every load runs a canary (a few requests that must block and a few that must not, after Brave's `sampleUnblockedNetworkRequests`); a failure means rebuild.
- Network: Panes' own `onBeforeRequest` per session (`identity.ts` only uses `onBeforeSendHeaders`, so they don't clash). The decision is a pure function in `src/shared` with tests: Electron resource type to engine type, first party or not, Standard or Aggressive, `$important`, redirects as data URLs, `$removeparam` rewrites only for GET/HEAD/OPTIONS (as Brave does).
- Site exceptions, the YouTube ad-request rule and the blocked count carry over as plain code instead of wrapped handlers.
- One known gap: `$csp` rules. The JS binding has no call for them, and Ghostery did apply them.

Page side: one frame preload, `src/preload/adblock.ts`, for http(s) frames, registered the way `youtube.ts` is. A sync `adblock:start` returns the page's scriptlet, hide selectors, procedural rules, exceptions and switches. The scriptlet runs at document start in every frame, which is what the YouTube special path existed for, so that path and `withoutScripts` are deleted. Styles go in with `insertCSS` (removable, as the YouTube preload notes). Generic class/id hiding: a batched MutationObserver asks main for `hiddenClassIdSelectors`. In Standard mode generic hides skip elements holding the site's own content, ported from Brave's `content_cosmetic.ts`. Procedural rules: port Brave's `procedural_filters.ts` (MPL-2.0, header kept). Frames that aren't http(s) are skipped, to keep the per-frame sync call cheap.

Looked at: Ghostery's `adblocker-electron` (current), Brave's `brave-core` (Shields network helper, cosmetic content scripts) and `brave-core-crx-packager` (list and resource generation).

## Steps

- [x] 1. Spike: Rust and `adblock-rs` installed, loads from a packed asar and in a worker, round trip, data-URL redirects. Brave's Standard rule came from its catalog (`first_party_protections`), not confirmed in `brave-core` source. Baseline was an engine benchmark, not an app perf run (below).
- [x] 2. Resources script, workflow with self re-enable, bundled `resources.json`. No catalog snapshot: the lists need the network anyway, so it would not help an offline start.
- [x] 3. `src/shared`: catalog picking, preprocessor, resource type map, request decision, engine file; tests.
- [x] 4. Engine build and swap, network blocking, canary. Downloads moved to the main process (`net.fetch`) after Node's fetch in the worker failed on most packed cold starts.
- [x] 5. Page preload (scriptlets, styles, generic hiding with Standard sparing, procedural); YouTube scriptlet path deleted.
- [x] 6. Aggressive setting: settings schema, Settings page, site panel.
- [x] 7. `@ghostery/*` removed, old `adblock-engine.bin` deleted on start.
- [x] 8. Verified, see review. Not checked: a YouTube embed, the "hide ad spaces" off toggle, the Aggressive switch in the app (only its decision logic, in tests), and the workflow (needs a push).

## Review (2026-11-04)

In the dev app (scratch data folder): adblock-tester.com 100/100; ad and tracker fetches fail on The Verge and BBC while a CDN and the site's own requests load; YouTube watch page has no ad placements or ad slots and the video plays; site exception and the global switch apply live; a tab opened with New Private Tab blocks too (not confirmed from outside that it was the private one).

Packed app (`build:unpack`): nothing beside app.asar (22.5 MB), engine ready 2-3 s after a cold start, a restart reuses the saved engine, a truncated file and a file with corrupted engine bytes are both refused and rebuilt (the canary catches the second).

Engine, same lists, same machine: build 0.62 s (Ghostery) vs 0.26 s (Brave); a request check 43 vs 14 µs; load 8 ms both; file 7.4 vs 9.1 MB (two engines). Memory not comparable from that run.

First start with no network: no blocking until the next hourly check finds the network. Same as before.

Known gap: `$csp` rules (the JS binding has no call for them).

Before release: push, run the workflow once by hand, and check `/releases/latest` still points at Panes.

Step 8 sites (owner had none in mind, 2026-11-04): YouTube plus three heavy news sites, picked during the step 1 baseline so the same pages are measured before and after.

## AI harness: acting on pages (started 2026-11-10)

Goal: the assistant can click, type, scroll and control media on any site, the small local model included, and it is
visible, safe, quick and recovers by itself. Test against the local Qwen and fixture pages.

- [ ] Local model gets a small action set (look, click, type, scroll, scroll_to, media, press_key) with short results
- [ ] Targeting: controls inside shadow DOM, covered controls fall back to a script click, stale numbers recover by themselves
- [ ] Loops: say when an action changed nothing, keep a short step history in the result
- [ ] Speed: wait for the page to go quiet instead of fixed sleeps
- [ ] Visible: an agent cursor glides to the control and ripples on click (the ring stays)
- [ ] Tests on stubbed pages; a fixture page driven over CDP

# beta.14: canvas polish, restart feel, RAM (plan, awaiting go-ahead)

## Review of the Gemini diff (uncommitted, 8 files)

Keep: AI-off/unconfigured gating (`aiAvailable`), busy ring on the dock, video face without fake play icon.
Rewrite:
- [ ] `streamExtra` streams every video tab on screen even when paused: each one is a painting, unthrottled page plus a capture. Stream only playing tabs; paused ones keep their last frame (capture once on pause, already done via `media-paused` -> `captureHidden`).
- [ ] LiveTab captures at least 960 px wide whatever the card size: back to `captureWidth(cardPx, dpr)`.
- [ ] `streamSource` setTimeout(invalidate, 60): hack to force a first frame; replace with one `invalidate()` when streaming starts in `setStreaming`.
- [ ] Video auto-fit effect: runs on every board change, `manuallySized` is a ref (lost on reload, so a resized video card snaps back), and the size math is copied in two places. Store "fitted" on the card (or only fit cards that still have the default size), one `videoCardSize(ar)` helper in shared/ai/canvas.ts with a test.
- [ ] `VIDEO_RECT_SCRIPT` now accepts paused videos: a paused hover-preview or ad video elsewhere on the page wins when nothing plays, so the card crops page content. Require visible + reasonably large (>= 25% of viewport area or the largest), ignore opacity 0 / hidden.

## Bugs

- [ ] Live video card shows page contents: the crop comes from a rect polled every REGION_MS; between polls the player moves (scroll, theater, reflow when the hidden view is resized to 800x600 min), and the stream turns `on` at first frame before a fresh rect. Fix: show the stream only with a rect newer than the stream start; drop to the picture when the rect is null or jumps; give the hidden streamed view the tab's real page size so the player does not reflow.
- [ ] Preview shows only the blurred picture after switching space / tab mode: board remounts per space and main resets canvas mode; reproduce first (scratch profile), then fix where the live view loses its place (suspects: `setLive` only re-adds the view to the window when the id changes, settle/awaiting gating in `applyVisibility`, the 7 s `liveReady` wait).

## Canvas UI

- [ ] Ask dock looks like the tab-view chat panel: reuse the chat panel's message/composer styles (components/chat/chat.css) instead of the dock's own; keep canvas-only bits (mentions, add to board).
- [ ] Unsplit from the canvas: split tabs get an "Unsplit" item in the card context menu (and the preview's bar), calling the same unsplit the tab view uses.
- [ ] Tidy: rename to "Arrange" with the tooltip "Tidy the board: group cards into sections by topic (your own sections stay)"; icon only in the bar.
- [ ] Bottom toolbar calmer (now ~15 controls): Select, Hand, Note, Text, Shape (menu), Draw (menu: pen, highlighter, line, connector), Frame, Block (menu) | Arrange | zoom pill. All letter shortcuts unchanged.
- [ ] Consistency pass: canvas context menus vs the app's (item height, padding, radius, shortcut hints, separators, disabled), canvas easings/durations vs styles.css tokens; fix mismatches, remove any emoji found.

## Restart feel and RAM

- [ ] Default startup to `restore` for new installs (now `newtab`: a restart loses every tab unless changed in settings).
- [ ] Save and restore per space: split layouts, last active tab, active space, canvas mode (open the board again if it was open).
- [ ] Restore each tab's back/forward history (`navigationHistory.restore`) when it is first loaded.
- [ ] Restored tabs not yet loaded show their last picture (canvas already caches thumbs) instead of a placeholder.
- [ ] Measure with scripts/perf-report.ts before/after: idle RAM with 20 restored tabs, cold start to first paint.
- [ ] AI: config already sound (lazy start, idle unload 5/15 min, 1 slot, -fa, GPU offload, no warm at startup); no change.

## Check list before release

- [ ] bun test, typecheck, lint
- [ ] Canvas: open/close (Ctrl+Shift+K), space switch with preview open, tab mode switch with preview open, preview of a video card, play/pause on card, resize video card then reload, unsplit, Arrange, toolbar menus open/close (Esc, click outside), context menu on card/frame/empty board, Ask dock open/close/send/streaming, AI off state
- [ ] Tab view: chat panel still fine, split/unsplit, context menu
- [ ] Quit and reopen: tabs, splits, active tab per space, active space, canvas reopened, back history works, only the active tab loaded (RAM)
- [ ] Packaged build started from a copy outside the repo with a fresh PANES_USERDATA (lessons.md)
- [ ] Release: commit per change with Notes: trailers, then `bun run release:win prerelease` (needs your go)

## beta.14 review (2026-11-10)

Done and checked in a scratch dev instance (CDP + main-process inspector), tests 1058 pass, typecheck clean:
- [x] Preview showed only the blurred picture after a space switch. Root cause: the new board's `canvas:open` came before the old board's `canvas:close`, so canvas mode ended under the open board and main parked the page off-screen. Main now counts open boards (main/ai/canvas.ts) and resets on a UI reload. Verified: live view SHOWN at the slot after switches, preview closed or left open.
- [x] Old live page left unthrottled after a switch with the preview open (setCanvasMode bypassed setLive).
- [x] Video cards: only playing tabs stream; paused ones keep their last cropped frame (LiveTab still grab), stream shows only with a crop asked after it began; capture sized to the card again; Gemini hacks removed.
- [x] Video card size: fitted to the video's shape unless sized by hand (`fit` on the card, saved), click on the edge fits, title on hover only.
- [x] Toolbar: Draw menu, Arrange (was Tidy), Settings gear; Settings in board menu and command menu; shape submenu renamed Order.
- [x] Unsplit in a split card's menu.
- [x] Ask dock matches the tab view's chat panel; orb removed.
- [x] Calls: a tab using camera/mic/screen streams first (whole page), is listed in the playing pill, opens live, and is never unloaded by the memory saver (it was before, which would hang up a silent call).
- [x] Restore: default startup is restore (new installs; existing settings files keep their value), split views and last tab per space, back/forward history per tab (also kept across memory unloads).
- [x] Canvas mode: memory saver and loading count only what is on screen (preview, live cards), not the tab view's tab; leaving the board reloads it.
- [x] AI: GPU start that is slow but alive is no longer marked failed; the CPU-only verdict expires after 7 days (this machine was stuck on CPU though Vulkan starts in 2 s).
- [x] Board exports go to the download folder and are listed in Downloads.
- [x] Preview opened by a new tab grows from and closes back to its card.
- [x] Canvas CSS hover/fade durations use --dur-fast (reduced motion respected).

Not verified: a real video call (needs camera permission), packaged build on a clean machine, the user's own profile.

# Panes PDF viewer (everywhere, all features) - plan 2026-11-11

On hold (2026-11-11): for now the browser's own viewer is used everywhere, the canvas included; Panes' reader is
switched off with OWN_PDF_VIEWER in canvas/Expanded.tsx. pdf.js still draws PDF cards' first page.

Goal: every PDF, in tab view and on the canvas board, opens in Panes' own viewer (`panes://pdf`), built on the
pdf.js viewer components already installed (`pdfjs-dist/web/pdf_viewer.mjs`). Chromium's viewer is no longer used.
Fixes: the flash (Chromium's viewer, then ours) and the flaky Ctrl+F in live PDFs.

## Phase 1: the viewer page
- [ ] New internal page `panes://pdf?src=<url>` (renderer entry like the other internal pages), pdf.js PDFViewer:
      only visible pages rendered, text layer (select, copy), links (internal jumps and web links), fit width / fit
      page / zoom, go to page, page count. Bytes served by main through the tab's own session (cookies, logins).
- [ ] Remembers your place per document (moves the existing store in main/pdf.ts over).
## Phase 2: every PDF goes there
- [ ] Turn Chromium's PDF plugin off; a PDF navigation then arrives as a download: when it is the page itself
      (not a link marked download), cancel it and open `panes://pdf` in that tab instead. Same for `file://` PDFs.
      Decision logic in src/shared (pure, tested): mime, disposition, extension, main frame or not.
- [ ] Back and forward, reload, the address bar (shows the PDF's real address), history, bookmarks all use the
      real address, not panes://pdf.
- [ ] Canvas: PDF cards open this viewer live in the preview; the old in-preview PdfReader goes (one viewer).
      Card pictures (first page) stay as they are.
## Phase 3: one find everywhere
- [ ] Ctrl+F opens Panes' own find bar for every page; on a PDF it searches through pdf.js (highlights, match
      count, next/previous, case) instead of Chromium's find. Same in tab view, split view and the canvas preview.
- [ ] Check find on: web pages, PDFs, the canvas reader view of articles, split panes, after reload.
## Phase 4: navigation and tools
- [ ] Sidebar: page thumbnails and the document's outline (chapters), toggled from the toolbar.
- [ ] Rotate, download (the original, or with your notes and form entries), print, dark mode (pages inverted).
## Phase 5: forms and notes
- [ ] Fill in forms; highlight text, free text and drawing (pdf.js annotation editors); save a copy with them.
## Verification
- [ ] Unit tests for the routing decision and the address mapping; CDP checks in a scratch instance for each
      phase (web PDF, PDF behind a login, local file, PDF link marked download stays a download, find, canvas).

## Board round, 2026-11-12 (preview, videos, gestures, top-left)

- [x] Edge swipe that closes the preview no longer also pans the board (board ignores touchpad and wheel until fingers lift)
- [x] Preview address keeps a usable width when the title is long (title gives way, not the address)
- [x] Preview More menu: Settings entry (opens main settings)
- [x] Board find / command menu: picking a tab result opens it straight away
- [x] Videos: all live, culled hard: no stream for cards off screen or tiny on screen; fps and resolution scale with on-screen size, from screen size; tiers hysteretic so zoom does not churn
- [x] Top-left: one space chip (colour dot + name) with a dropdown: spaces, New space, Undo history; history icon removed
- [x] Gestures (Windows touchpad): two-finger horizontal swipe on a page = back / forward with an arrow that fills; two fingers from the pad's left / right edge = previous / next tab; each on/off in Settings
- [ ] Release

## Chrome parity QA (2026-11-24)
Found by checking which of Electron's app-side hooks Panes handles (unhandled = refused or silent):
- [x] HTTP basic auth (`login`): sign-in card (e6d71eb)
- [x] File System Access (`fileSystem` permission, refused today): vscode.dev, Excalidraw, Photopea cannot save to a file
- [x] Storage Access (`storage-access`, `top-level-storage-access`, refused today): embedded sign-ins fail
- [-] Local network access: dropped, Electron cannot ask it (see kindsFor)
- [x] Client certificates (`select-client-certificate`): Electron silently uses the first certificate; Chrome asks
- [x] Context menu: Save link as, Copy image address, View page source, Copy link to highlight
- [x] Ctrl+G / Ctrl+Shift+G find next / previous
- [x] Global Privacy Control setting (Sec-GPC header + navigator.globalPrivacyControl)
- [x] HTTPS-first: http navigations try https first, fall back with a notice
- [x] Middle-click autoscroll (Chrome on Windows)
- [x] window.prompt() (Electron does not implement it)
- [x] QR code for a page (page menu, preview menu, command bar)
Not now (large, say if wanted): install web apps (PWA), page translation.
- [x] Address and card autofill (saved encrypted, offered in forms and asked to save on submit; managed on panes://passwords)
Already there: leave-site dialog, spellcheck + suggestions, HTML fullscreen, keyboard/pointer lock, device pickers, Ctrl+1-9, F3/F6/F11, print, find, PiP, picture/video context items.
