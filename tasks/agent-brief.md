# Brief for every agent working on Panes in parallel (2026-12-03)

Panes is an Electron 45 + React 19 + TypeScript browser at E:\Software\panes (Windows dev machine, Bun not npm).
Read E:\Software\panes\CLAUDE.md first. Six agents work in this same checkout at once; these rules keep them from
breaking each other's work.

## Hard rules

- **Git:** do NOT commit, push, stash, reset, checkout, or run any git command that changes state. Leave your
  changes uncommitted; the lead commits them, one feature per commit. Read-only git (`status`, `diff`, `log`) is fine.
- **Never run** `bun run dev`, `bun run build`, `bun run release*` or `electron-vite dev`. A dev server restarts on
  every file anyone saves. To run Panes, use only the board stress script, which builds once into out/ and holds a
  machine-wide lock, so runs never overlap:
  - `bun scripts/perf-board-stress.ts --build ...` (read its header for every flag);
  - `--hold` leaves the instance up for your own CDP probes on its `--port`. Kill the instance when done; the lock
    frees when the script exits.
- **Stay in your own files** (see "Who owns what"). If you need a change in another agent's area, make it minimal and
  clearly separate, and list it in your report. Re-read a file just before editing it: someone else may have
  changed it.
- **Performance is the product.** The hard requirement is locked 60fps worst case:
  - nothing new on hot paths (per frame, per keystroke, per tab-state push, per chat message render);
  - no sync IO in main or renderer hot paths; CSS over JS for layout;
  - unref'd, coarse timers;
  - think through async ordering (restart, reconnect, debounce vs shutdown) before calling a fix done.
- **Never merge or consolidate files.** New concerns go in new files; keep splits like src/main/tabs/*.
- **Nothing beside app.asar:** native .node modules cannot be unpacked next to it (see CLAUDE.md, app layers). Native
  code means WASM, or a separate executable downloaded on demand into userData, as the llama.cpp runtime is
  (src/main/ai/runtime.ts).
- **Code style:**
  - no emojis anywhere;
  - no AI attribution;
  - no `any` without a justification comment;
  - DRY, explicit over clever;
  - match the codebase's plain, descriptive comment style.
- **Tests:** pure logic goes in src/shared/ with colocated `bun:test` tests; be thorough. Before reporting, run
  `bun run typecheck`, `bunx eslint <your files>` and `bun test`. Lint warnings that are only CRLF (`Delete ␍`) are
  pre-existing noise. A typecheck error in a file you did not touch is another agent mid-edit: say so, don't fix it.
- **Measure, don't guess:** a performance change needs a before/after number from the stress script or a CDP trace
  (see scripts/perf-*.ts). Revert changes that don't move the number.

## Worst-case machine (how to test it)

`cmd /c start /affinity 0x3 /b /wait bun scripts/perf-board-stress.ts --build --tabs 500 --start 500 --max-loaded 8
--throttle 6 --video E:/tmp/stress/clip.mp4 --chromium "--use-angle=swiftshader"`

That is 2 cores, the interface's CPU slowed 6x, and a software GPU. Add `--ai E:/models` for local AI on. Also try
`--chromium "--force-device-scale-factor=1.5"`. Baseline numbers on 4 cores / 4x throttle / real GPU: 0.5% frames
dropped with AI off, 1.1% with AI on.

## Who owns what

| agent | owns |
|---|---|
| cactus | src/shared/ai/topics*, src/main/ai/topicWorker.ts, new src/main/ai/cactus* / src/shared/ai/cactus* files, the Smart tidy setting row |
| ui-perf | src/renderer/** (React re-renders, animations, CSS, images, flashes, the board's frame budget) |
| engine | src/main/** except ai/, share.ts and the mac files; src/shared/performance.ts, memory.ts; Chromium/V8/Node flags; electron.vite.config.ts (build output) |
| mac | src/main/macButtons.ts and other mac-only paths, `.mac`/darwin CSS, window drag regions, titlebar |
| apple-ai | new src/main/ai/apple* files, a provider in src/main/ai/providers.ts, the Swift helper source under native/, AI settings rows |
| parity | web-platform features a page expects from a browser: dialogs, popups, file pickers, WebAuthn, print, media keys, protocol handlers, permissions (not DRM) |

## Report (keep it concise)

What you measured before and after (numbers), what you changed and why, every file touched, test/typecheck results,
and what is unverified (UI you could not see, Mac code you could not run).
