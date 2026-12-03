# Experiments and benchmarks

Measurements behind decisions in Panes, kept so a later session (or another agent) can rerun them instead of
redoing the work. The main board benchmark lives in `scripts/perf-board-stress.ts`; these are the one-off probes and
experiments around it. Nothing here ships; eslint and typecheck skip this folder.

Downloads (models, runtimes) are never committed: each section says where to get them. Put each download in its own
new, empty folder and pass the path as an argument.

## board-probes/ (CDP probes for a running Panes)

Start a Panes to probe, with 500 tabs and a video, from a minified build that edits to the sources do not restart:

    bun scripts/perf-board-stress.ts --build --hold --tabs 500 --start 500 --max-loaded 8 --video <clip.mp4>

It listens on port 9471. The test video (20 s, 720p, H.264 + AAC tone) is made with:

    ffmpeg -f lavfi -i testsrc2=size=1280x720:rate=30 -f lavfi -i sine=frequency=440 -t 20 -c:v libx264 -pix_fmt yuv420p -c:a aac -shortest clip.mp4

| script                       | what it does                                                                                                                                  |
| ---------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------- |
| `cdp.ts "<expr>"`            | evaluate an expression in the interface page, print the result                                                                                |
| `zoomto.ts <n> <delta>`      | n pinch notches of `delta` (positive zooms out)                                                                                               |
| `esc.ts`                     | press Escape (closes the preview)                                                                                                             |
| `notch.ts <delta>`           | 12 single notches, style/layout/js per notch and class changes on `.cv`                                                                       |
| `openclose.ts`               | open a card, close it: style/layout/js and long frames for each                                                                               |
| `trace.ts [close]`           | trace opening a card (hover-finds one drawn by the GPU layer, `CARD=n` skips n); prints long events per thread. `MIN=<us>` sets the threshold |
| `pinchtrace.ts [pinch\|out]` | trace a fast pinch or zoom-out; style recalcs and what invalidated them                                                                       |
| `idletrace.ts ["<css>"]`     | 2 s of idle: style recalcs on the busiest renderer; optional CSS injected first to compare                                                    |
| `pin.ps1 -Mask 15`           | pin a running Panes (port 9471) and its children to CPUs by mask (15 = 4 cores)                                                               |
| `process-memory.ts`          | checks `src/main/processMemory.ts` (koffi GetProcessMemoryInfo) against this process                                                          |

Findings (2026-12-03, Ryzen 2700X + GTX 1070, 4 cores via affinity):

- Production build, AI off, interface CPU /4: 0.5% of frames dropped across all phases, worst frame 33 ms.
- Style during a fast zoom-out: at most 1.5 ms per frame in a build. The large style numbers seen first came from
  the dev build and the throttle.
- The equalizer bars on the now-playing strip cost about 1.6 ms a second of style while audio plays; `will-change`
  does not change it. Not worth touching.
- Opening a card the first time is the expensive gesture (tab load); the second open of the same card is ~17 ms.

## results/

JSON from `perf-board-stress.ts --json`, 500 tabs + video, 4 cores:

- `base4c.json`: dev build, no throttle.
- `t4.json`: dev build, interface CPU /4.
- `b-ai.json`: build, CPU /4, local AI on, before background AI jobs waited for the board: 19.2% dropped.
- `b-ai2.json`: same, after: 1.1% dropped.

## ai-embed-server/ (local embedding server memory)

`bench.ts [variant]` starts llama-server with the embedding model in several configurations (Vulkan, `--no-mmap`,
CPU, smaller batches, `-ngl 0`) and prints start time, ms per embedding and working set / private MB. Needs the
runtime that Panes downloads (`%APPDATA%/panes/ai/runtime`) and the model (`MODEL=<path to
embeddinggemma-300M-Q8_0.gguf>`).

Findings: the Vulkan build holds ~650 MB (driver overhead, whatever the batch size; 67 ms per page), the CPU build
~190 MB (1.5 s per page). Panes keeps the GPU build and stops the servers sooner when memory is tight (`idleLimitMs`).

## prefetch-bfcache/ (speculative loading in Electron 45)

Plain Electron scripts against a local server that counts hits (run with `node_modules/.bin/electron <script>`):

- `prefetch.js`: `<link rel=prefetch>` then navigate. `CC=<cache-control>` sets the page's header. With `no-cache`
  (most HTML) the page is fetched twice: no gain. With `max-age` it is reused (11 ms).
- `bfcache.js`, `bfcache-switch.js`: back/forward cache. Not restorable in Electron 45, with or without
  `--enable-features=BackForwardCache`. Back is served from the HTTP cache (~12 ms) anyway.

Conclusion: no hover prefetch; Panes keeps preconnect on hover and tab preloading.

## cactus/ (Cactus Compute for Smart tidy)

Downloads: from [Cactus-Compute/cactus](https://huggingface.co/Cactus-Compute/cactus) release 4.2.2, the WASM build
(`cactus.js`, `cactus.wasm`); from [Cactus-Compute/needle3](https://huggingface.co/Cactus-Compute/needle3),
`needle3.cact`. All three in one folder, passed as the first argument.

- `quality.ts <dir>`: Needle 3 embeddings against Panes' TF-IDF grouping (`src/shared/ai/topics.ts`) on the 40-tab
  fixture from `topics.test.ts` and a synonym fixture.
- `probe.mjs`, `probe2.mjs <dir>`: load the model, embed a few titles, print similarities.
- `gen.mjs <dir>`: ask the model for each tab's topic through a tool call.

Findings: 65% of tabs beside their own topic against 94% for TF-IDF, 40% on synonyms (TF-IDF 0%), ~118 s for 500 tabs,
~150 MB RAM. Needle 3's embeddings are not trained for similarity. Not shipped; rerun if Cactus publishes a small
similarity-trained embedding model.
