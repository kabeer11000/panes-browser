
# Lessons

- Temporary debug harnesses go into src/main/index.ts: back the file up right before inserting one and restore from that fresh copy, never from an older backup (an old restore wiped real edits once). Check `grep -c TEMP- src/main/index.ts` is 0 and `git diff` is only what was meant.
- Releases: `bun run release:win prerelease` (or patch/minor/major/exact version; no bump repeats the package.json version after a failed run). Notes are generated from commits that touch src/ since the last tag: a `Notes: <plain user line>` trailer in the commit message wins, else a feat/fix/perf subject is used as it is. Write the trailer on every user-visible commit; preview with `bun scripts/release-notes.ts`, override with `--notes`. The script does not pause before publishing. Needs a clean tree and HEAD pushed; it bumps package.json, commits `chore(release)`, pushes, and the tag is made by GitHub at publish. `--dry-run` builds without touching git or GitHub, and `bun pm version --dry-run` still writes package.json, so never use it. It makes a draft release, uploads installer, latest.yml and the app layer from one build, checks the asset list, then publishes as latest (a pre-release is not "latest" and breaks the website and updater links). A failed run leaves a draft that the rerun reuses; never hand-edit assets of a published release, a second build changes the installer bytes and leaves latest.yml disagreeing. A release without `app-layer.json` gives existing users no update at all.
- Updates: a release on the same Electron reaches users as an app layer (a delta of a few hundred KB, started on the next launch); only a new Electron goes through the installer. Try one locally before releasing: `bun scripts/release-layer.ts --asar <new app.asar> --out <dir> --base <old app.asar>`, serve `<dir>`, run the old build with `PANES_LAYER_FEED=http://127.0.0.1:<port>` and `PANES_USERDATA=<scratch>`. A local `electron-builder --dir` build has no app-update.yml, so copy one into its resources folder or updates are off.
- Large literals with quotes in shell heredocs get mangled by the tool wrapper: write such files with the Write tool and run a script from disk.
- Update visibility: a silent installer shows nothing; on Restart to update Panes shows its own "installing" state and a small progress window until the new version is running. Never show that window when Panes is simply quit: the installer does not reopen Panes then, and the window waited out its 2 minutes saying it would.
- Prettier: run it on the files you changed, never on a directory (src/renderer/src, src/main...). Doing that reformatted ~50 untouched files (line endings) and two with real diffs, which had to be restored with `git show HEAD:path > path`.
- Dev app testing: `electron-vite dev` restarts the Electron main process when main/preload files rebuild, and if its npm process dies the orphan Electron is left showing chrome-error://chromewebdata/. Before trusting a DOM check, confirm the page is the real UI (title "Panes", `#root` present). Use a restart script that kills only `electron.exe` processes whose command line has node_modules and no `--type=`.
- CDP harness scripts (bun) must call process.exit(0) at the end, or the open WebSocket keeps bun alive and blocks a chained command. `TaskStop` does not kill the bun children it spawned: kill that one by PID (find it by its command line). Never `taskkill //IM bun.exe`: with other agents or the user running Panes it kills their `bun run dev` wrappers and scripts too (it did on 2026-11-09).
- A CSS rule that caps or centers an element (`.strip .address`) needs checking against every layout variant (`.strip.full`, `.strip.hstrip`) before it ships.
- Native overlay views (WebContentsView): never resize them to fit content. A resized view shows its old frame at its new top-left until the page repaints (flash/clip). Give it a fixed size and let the content move inside, or use two views and only move/show/hide them.
- Own the product, not just the diff. After a change, use it as an end user would and check the states next to it: every way in (shortcut, click, hover) and out (Esc, click outside, another panel or the sidebar opening, resize), in the running app with screenshots. Fix breakage found next to the change in the same pass. (Search popover: floated detached with the bar hidden, no right-click menu, stayed open when the sidebar opened. All three were found by the user, not by me.)
- A component that lives in more than one place is tested in every one of them. The space editor opens from the pinned sidebar, the hover sidebar, the auto-hidden top bar (sidebar collapsed) and the horizontal tab bar; I fixed and tested the hover sidebar and called it done, and the user found it still shut from the top bar. Before testing, grep where the component is rendered (`<SpaceSwitcher` has three hosts) and list each route.
- Testing in the user's dev profile changes their data (a wheel click recoloured their Home space). Test in a `PANES_USERDATA` scratch profile; if the real one is needed, note every value before touching it and put it back.
- Auto mode may block the Write and Edit tools (no classifier verdict): write files from Bash. A heredoc over about 150 lines fails with "unexpected EOF while looking for matching" (split it into several `cat >>` calls), and a double backslash in it collapses to one (write `\x5c` in a regex, or build the character with String.fromCharCode(92)). Many files in src/ are CRLF: edit them with a script that keeps the line endings (replace on LF text, write back with the original ending), and run prettier with `--end-of-line auto`.
- Electron-vite dev does not restart the main process when main files change here: kill only the dev tree you started (by its --remote-debugging-port) and start it again. A restart during a model download throws the download away (it is not resumable yet), so let it finish first.
- bsdtar on Windows exits non-zero for "Can't restore time" while unpacking a zip: pass -m.
- Testing chat tools needs no real model: point "Your server" at a tiny scripted OpenAI-compatible server that returns tool calls named in the user message (tasks/ai/phase-4.md). Both E: and C: were nearly full (exFAT E: has no hard links), so a fresh profile cannot copy the 1.1 GB local model; use the mock instead.
- When several dev instances run (the user's on 9333, a subagent's), find yours by its --remote-debugging-port and stop only that one; `bun run dev` in a PowerShell background task can exit and orphan its Electron, so start it from Bash.
- A mode that holds the page overlay for its whole life (canvas) must not count as "something is over the page" for the hover sidebar and top bar, or they open on hover and never close. Since 2026-11-10 the board mounts no tabs chrome and switches both edge watchers off, so the overlay it holds pins nothing (ui:overlay-pins is gone). Test hover with the real cursor (SetCursorPos on a focused test window), since main reads the real cursor, not DOM events.
- Dev instances side by side share `out/`: one instance rebuilding main or preload can leave another's freshly loaded page without its preload (`window.panesInternal` undefined, blank page). Reload the page before calling it a bug.
- A CSS file split out of a shared one (controls.css out of internal.css) must be imported by every entry that used those classes: welcome/main.tsx lost its toggles and segmented controls until it imported controls.css too. Grep the class users per entry after a split.

## A packaged build must start where nothing else is installed (2026-11-10)

beta.9 would not start on another computer: `zod`, which the AI SDK needs, was in node_modules here but not in
package.json `dependencies`, so electron-builder left it out of app.asar. It worked on the dev machine only because
the repo's own node_modules sits above `dist/win-unpacked`, and Node found it there.

- Every package the built main process or a preload imports, and every peer dependency of one of them, goes in
  `dependencies` (bun does not install or pack peers for you).
- Before a release, start the packaged app from a copy outside the repo: copy `dist/win-unpacked` to a temp folder, use
  `PANES_USERDATA=<fresh folder>`, and check a window opens. To test the layer path too, put `app.asar` in
  `<userData>/app-layers/` with a `state.json` naming it, on an installed copy whose `panesBuild` is lower.

## Local AI work (2026-11-10)

- Edit scripts go through the Write tool, never a heredoc: `\n` and `\s` in a heredoc were mangled three times in one
  session (a literal newline inside a string, a regex that matched nothing). The rule above already said so; follow it.
  Again 2026-11-10: `\b` in a Python heredoc string became a backspace byte in sites.ts. Use the Edit tool for
  small changes; a script only via Write, with raw strings.
- Never put `bun run dev &` (or any app launch) on the end of an unrelated command. One slipped in and started a dev
  Panes; kill such a stray by PID after listing processes created in the last minutes, nothing broader.
- Killing processes by command-line match (`CommandLine -match 'ai-bench.ts'`) also matches the shell running the
  kill: it killed itself. Match by PID or exclude the current process tree.
- Measure the local model before tuning it: `bun scripts/ai-bench.ts --dir E:/ai-bench --affinity FF` (4 cores + HT,
  an i5 stand-in). Guesses were wrong twice: Q4_0 was slower than Q4_K_M on AVX2, and the 8-bit KV cache that was
  meant to save memory halved prompt reading at depth.
- Small models copy the surface form of prompt examples: prose like "scroll_to with target X" came back as that text,
  and `<tool_call>` examples got the request lines echoed. Worked turns as real messages (LOCAL_EXAMPLES) are the
  form that holds.

## Native view state: ask main, not the page (2026-11-10)

- `document.visibilityState` of a tab page is no proof it is on screen: a page with background throttling off reports
  "visible" while hidden or parked. Read the truth from main: start dev with `-- --inspect <port>` and list
  `BrowserWindow.getAllWindows()[0].contentView.children` (getVisible, getBounds, webContents URL; last child is on
  top). That showed the canvas preview parked at x=-20000 in one call, after reading code had found nothing.
- Keyed React remounts (a board per space) can deliver the new instance's "open" before the old one's "close" (exit
  animations). A main-side on/off flag driven by such pairs must count, not toggle, or the late close wins.

## A layout fix is done when it holds in the app, not in a unit test (2026-11-10)

I called resized split cards fixed after unit tests passed; the user found them still overlapping. Two misses: the
tests covered overlap with the cards above and below but not the members with each other (the case the user hit),
and the board's split effect had a 3-try guard that, once spent, never reset, so no layout ran at all in the app.
- Write the test for the exact case reported first, and see it fail on the old code before trusting it.
- Drive the change in the running app (CDP drag, then read the DOM after it settles; mid-animation boxes lie) before
  saying it is fixed.
- A "give up after N tries" guard must reset when the input changes, or it silently disables the feature.

## Measuring the dev app (2026-11-14)

- `--disable-features=...` passed on the dev command line is overridden by Panes' own `disable-features` switch
  (main/performance.ts), so Windows occlusion stays on: with the window behind the terminal, tab pages report
  `hidden`, never paint, and first-paint or picker tests give false results. Check `document.visibilityState` of the
  page under test before trusting a paint or permission measurement.
- `PANES_DEBUG=1` is not a plain log switch: any value runs the debug-page branch in main/index.ts (opens an internal
  tab and takes debug screenshots), which adds startup stalls. Leave it off when measuring.
- CDP `Page.captureScreenshot` of the UI page never contains the native page views; a blurred `.pane-frozen` picture
  in it is the backdrop under the view, not an overlay.
- Main-thread JS profiling misses GPU cost: compare the GPU process's `cpuTime` (SystemInfo.getProcessInfo on the
  browser target) with and without a style injected, as for the recent-use glow (blur cost 10-13% during zoom).

## Facts measured, not assumed (2026-11-14, beta.52)
- `desktopCapturer.getSources` on Windows blocks the main thread for its whole run (690 ms names, 440 ms screen pictures). Never call it speculatively; every call freezes pages, board and touchpad input.
- Chromium already runs hidden tab renderers at idle priority (os.getPriority 19). Lowering them by hand raises them. Check before "fixing" priority.
- A page being tab-captured keeps painting at full size even when its view is hidden. Hiding streamed views or disabling the track during a pan saved nothing.
- Electron's permission check handler is boolean: "ask" reads as "denied" to `navigator.permissions.query` and `Notification.permission`, and no `change` events fire. The frame preload shim (preload/frame.ts) fixes both.
- With `--disable-gpu` the window tops out around 30-37 fps whatever is drawn: Chromium's software compositor redraws the whole window each frame. Not caused by board content, shadows, blur or Mica (each A/B'd).
- A/B before shipping a perf idea: three of today's plausible fixes measured as zero gain.
- Releases: never edit files while `release:win` builds (it builds the working tree, not HEAD). Twice on 2026-11-17 a backgrounded release hung inside electron-builder (idle, no network); the same command in the foreground (`timeout 590 bun run release:win`) finished in ~4 min. Run releases in the foreground. A stuck run that already made its `chore(release)` commit is finished with `bun run release:win` (no bump).
- Smaller model is not automatically cheaper: Qwen3 0.6B vs 1.7B for section names was barely faster once batched and RAM barely moved (the 8192-token KV cache dominates). Measure before tiering by model.

## Check a new overlay against everything that shares its spot (2026-11-22)

I put the notification deck in the board's top-right corner and checked it on a board with nothing else there. The
now-playing pill lives in that corner too and the deck covered it; the user found it. I had even seen the pill in a
card screenshot minutes earlier and did not connect it.
- Before placing anything absolutely, grep the stylesheet for other rules anchored to the same edges (top/right...)
  and test with all of them showing at once.
- Prefer one container that stacks a corner's contents (flex column) over separately positioned siblings.

## No git pull, even a "harmless" one (2026-11-22)

After a release I ran `git pull --ff-only` to sync. The user's rules forbid any state-changing git command without
an explicit ask; this one happened to be a no-op, which is luck, not a reason.
- The release script commits locally and pushes; HEAD is already current after it. Nothing to pull.
- Read-only checks only (`git status`, `git log origin/main -1`) unless the user asks for the operation.
- Push only under the standing auto-release authorization (commit, push, release), nothing else.
- Same day: ran `git checkout -- <file>` to drop my own trace lines. Also on the forbidden list. Undo my own edits
  with an Edit or a script that removes exactly the lines I added, never a git command.

## A real click lands on whatever window is on top there (2026-11-23)

Testing Ctrl+T with real input, I brought my test window to the front and checked it was the foreground window, then
clicked at screen coordinates. The user's own preview window covered that spot, so the clicks went to it (no harm
found: empty board space). The foreground check guards keys, not clicks.
- Before every real click, check `WindowFromPoint` (its root window) is the target; abort otherwise (E:/tmp/keys.ps1
  does now).
- Prefer a test window placed where nothing of the user's is, and never click into the user's windows.
- The parked test copy (PANES_OFFSCREEN) is unfocusable by design: real keys never reach it. Real-key tests need a
  visible copy with its own profile.

## Check what is already done before working an item (2026-11-23)
Worked GitHub issues #1, #2, #20, #21 as open when they had already been fixed earlier the same day (the issues were
filed from stale polish-3 items; TURN was set up at 16:41). User was angry: "did u fix stuff that was already fixed".
Before starting any listed item: grep .remember/today-*.md and `git log --since=<filing date>` for it, and reproduce
it on current main. If it does not reproduce, say so and close it with the commit that fixed it; do not write a
"safety net" change unless asked.

## Two dev copies share port 5173 unless told otherwise (2026-11-24)
A second `bun run dev` bound [::1]:5173 while the first held 127.0.0.1:5173, so both windows loaded modules from
both servers: two copies of liveHost, a live share stuck on "Connecting". I chased it as an app bug.
- Before blaming the app in a two-copy test, check `netstat -ano | grep 5173` shows one listener.
- Start the second copy with its own renderer port: an untracked config in the repo root that imports
  electron.vite.config and sets `renderer.server = { port: 5174, strictPort: true }`, run with `-c`; delete it after.

## Read the whole handler before calling a binding missing (2026-11-24)
I said Ctrl+Shift+D was unbound after reading only the first half of handleKey's Ctrl+Shift chain, added it, and
committed; the binding was further down, so mine was dead code (no-dupe-else-if caught it after the commit). My
handleKey test passed because of the original line.
- Grep the key across the whole function (`grep -n "k === 'd'"`) before adding a binding.
- Gate commits on lint: `eslint ... && git commit`, not `;`.
- The dev server's watcher can miss a second write to the same file a moment after the first (a script that edits
  the JSX, then the imports, in two writes): it keeps serving the first, so new imports are "not defined" at runtime
  while tsc and lint pass, even after a reload (2026-11-25: TabStrip's IncognitoIcon, Toolbar's StopwatchIcon crashed
  the board). Write each file once per edit, or `touch` it afterwards; check a change in the running app, not just tsc.
- Regex edits through sed or a python heredoc lose `\b` (it becomes a backspace or a bare `b`), and the file still parses. Make regex edits with the Edit tool, then grep the line back.
- The dev server does not rebuild preloads reliably on save: after a preload or shared change a page uses, check out/preload/<name>.js has it, or restart `bun run dev`.
- Python `open(p,'w')` on Windows writes CRLF. Pass `newline=''` or run prettier on every file a script rewrote before committing.

## Infer from the user's own notes before asking (2026-11-30)
Asked what "Option to chat is not visible" meant although the note sat in the user's tab-view feedback and the code
showed the chat buttons are hidden while AI is off. The user: "cant you infer that?". Read the item against the code
and the view it was written in, state the inferred meaning, and only ask when two readings lead to different work.

## Measure only fresh code (2026-11-30)
Half an hour went to chasing renders that came from stale modules: the dev server's watcher missed files written
by a python edit script, and `location.reload()` run through CDP Runtime.evaluate did not reload the page (the
counters carried on), so hot-swapped old modules kept running. Instrumented render counts and two perf rounds were
read on code that was not the code on disk.
- After a scripted edit, `touch` the file and check the served module (`curl localhost:<port>/src/...`) has it.
- Reload with CDP `Page.reload` (the reload: step in scratchpad/cdp-board.ts), then confirm a fresh page (a counter
  or flag set before is gone) before measuring.
- React's fiber flags stay on subtrees it skipped: counting "rendered" fibers from onCommitFiberRoot over-counts.
  Count renders with a temporary counter in the component itself.

## Releases from GitHub add a commit (2026-11-30)
The windows.yml workflow commits `chore(release)` on GitHub. After it runs, local main is behind: a push is rejected,
and a release started right after the rejected push builds without the new commits (one was cancelled for that).
Before pushing after a GitHub release: `git fetch` and `git rebase origin/main`, then push, then start the next run.

## panes:// pages (2026-11-30)

- Never Write a file under tasks/ without reading it first: tasks/todo.md is a long tracked document, and writing a
  plan over it wiped 380 lines (restored with `git show HEAD:tasks/todo.md`). Add a section with Edit instead.
- `document.documentElement` is null while a preload runs. Anything that must be on `<html>` before first paint goes
  on from a MutationObserver on `document` (childList), which fires as the parser inserts it.
- The panes:// tab pill rules live twice: the old ones in shell-lists.css and the live compact design in
  software-ai-settings.css, which wins. Change the later one, and check the computed style, not just the source.
- CDP screenshots of a tab in a background window do not advance CSS transitions after a live viewport change; reload
  under the emulated size before judging a responsive layout.

## A release chain must stop on failing tests (2026-12-01)
My chained "rebase, test, push, release" command grepped the test summary and went on with 4 failures: the grep
matched "4 fail" too. Gate on `bun test` itself (`bun test && git push ...`), never on a grep of its output. The
workflow's own test step stops a broken release, but main on GitHub had failing tests until the fix.

- Never pipe `git push` into `tail` in a release chain: the pipe hides a rejected push and the release still runs on the old commit. Chain `git push && gh workflow run ...` with no pipe, and wait for any running release to finish (it commits to main) before pushing.

## A second dev copy rebuilds out/ and kills the first (2026-12-01)

Starting a second `bun run dev` (even on another renderer port) rebuilt out/main and the first copy's electron-vite
restarted its Electron: the user's preview window died mid-test. For a test copy beside a running one, start only an
Electron on the running dev server's build: `ELECTRON_RENDERER_URL=http://localhost:5173 electron . --remote-debugging-port=N`
(scripts/perf-board-stress.ts `--dev-url`). Offscreen copies (`PANES_OFFSCREEN=1`) keep painting and never cover
the user's screen; covered or minimised windows report `hidden` and stop processing input.

## WebGL layer pitfalls found by measuring (2026-12-01)

- A worker's `transferToImageBitmap` is GPU-backed in another context: `texSubImage3D` from it read the pixels back
  (3 s for a board). Send pixels (`ImageData` buffers) from workers instead.
- The window's CSP had no `connect-src`: `fetch(panes-thumb:)` failed silently and every picture fell back to the
  slow DOM pipeline. Check fallbacks are not the path actually taken (log the first failure).
- An A/B screenshot diff of exactly 0 meant both shots took the same path, not a perfect match.
- Chromium re-rasterizes every element's pictures at each smaller scale while zooming out (20 fps with a few dozen
  full-size page pictures); zooming in is free. Measure both directions.

## Agents and stray Electron windows (2026-12-01)

A subagent ran Electron on a scratch script without ELECTRON_RUN_AS_NODE: Electron started as an app and showed
"A JavaScript error occurred in the main process" on the user's screen. Another ran `electron .`, and a stress run
the user stopped had already started a dev copy that stayed behind. Every agent brief must say: no Electron with a
window (`electron .`, `bun run dev`), plain-Node runs only with ELECTRON_RUN_AS_NODE=1. After any interrupted run,
list electron.exe processes and stop the ones I started (by their port or command line), then delete their
temp profiles.


## Plain flows broke while perf tests passed (2026-12-01)

After a long performance round, the user hit simple things: leaving a Tor page left the board's GL sections purple
(the GL layer read its colours at the start of the theme's 180 ms ease and never again), and dropping a tab into a
split next to a Tor page broke the split. Stress runs measured frames, not whether the plain flows still worked.
Before calling a change done, walk the everyday flows it touches end to end (open/close a private and a Tor page on
the board at every zoom, split with each kind, switch themes), not only the numbers. Anything that reads computed
CSS once must also re-read when a transition ends.

## Commit as the configured git user (2026-12-02)

I committed as Kabeer (the name in recent history) with `-c user.name/email`, overriding the repo's configured
identity (Ossaid). Commit with the configured `git config user.name/email` as is; never pass another person's
identity. Only change identity when the user asks.

## A piped build step can fail silently (2026-12-02)

`time electron-vite build | tail -5 && electron-builder ...` ran the packager after a failed build (a pipeline exits
with tail's status), and a dmg holding a month-old `out/` was uploaded. Never pipe a step whose failure must stop the
next one; check `out/` timestamps before packaging.
