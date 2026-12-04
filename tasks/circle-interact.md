# Circle to interact (planned 2026-12-04)

Circle anything on a page, then do something _to it_, not only search for it. Today's circle to search
(main/circle.ts, shared/circle.ts) is the base: a frozen picture with a lasso, text read from the DOM in an isolated
world, a bar with Search / Search image / Copy / Ask AI. This turns it into the way Panes edits, rewrites and
reshapes pages.

## The feel (Apple level, measurable)

- Starts in under one frame from the trigger: the overlay view is made ahead (as the menu view is, menuFloat.ts),
  not built and loaded on demand as now (a new WebContentsView + data: URL per use).
- The page does not freeze into a picture until the lasso closes. While drawing, the live page stays live under a
  soft glow; only what is circled is lifted (the rest dims with a 180 ms ease).
- The stroke is a real ink: pressure-free but speed-aware width, smoothed (Catmull-Rom on coalesced events), drawn on
  a canvas at 120/60 fps with no layout. The closed shape morphs (spring) into the tight outline of what it caught.
- What was caught lifts: the element(s) under the lasso get a lit outline that follows their real boxes (not the
  rough lasso), with a gentle scale of the cut-out picture (1.0 to 1.02, spring).
- The action bar grows out of the selection (origin at the nearest edge), keyboard-first: type to ask
  ("make this bigger", "translate", "only show prices"), arrows over suggestions, Enter does, Esc steps back.
- Every change previews live on the page before it is kept: Enter keeps, Esc undoes. Kept changes show a small
  pill ("2 edits on this site") with undo and a list.
- 60 fps throughout on the 2-core stand-in; reduced motion turns every spring into a 120 ms fade.

## What it can do to what is circled

Instant (no model, local, works offline and in private tabs):

- Hide this (and "always hide this on this site").
- Copy text / copy picture / copy as Markdown table (a table or list circled).
- Read aloud.
- Bigger / smaller text, more contrast, dark (for that region).
- Pin (the circled part floats over every page of the site, as a mini picture in picture of a DOM region, e.g. a
  price, a score, a build status).
- Watch (tell me when this part changes; the tab may sleep, see roadmap).
- Search / Search image (as now).

With AI (normal tabs only, AI on; local model for simple CSS, online model when signed in, per polish-2 decision):

- Rewrite in place: simpler, shorter, translate, explain, a different tone. The text changes in the page, with a
  shimmer while it is written, and an "Original" toggle.
- Reshape: "make this a table", "sort by price", "only the ones under $50", "show as cards".
- Restyle by words: "make this look like the rest of my theme", "bigger, calmer".
- Ask about it (as now, into chat).
- "Always do this here": the change is saved as a site rule (CSS + a small DOM script) and re-applied on every visit,
  repaired by the model only when the page's structure changes.

## How it works

1. Trigger -> the prepared overlay view goes over the page (raiseViews), transparent, live page visible under it.
2. Lasso -> points (CSS px of the page) -> isolated-world script picks elements: those whose boxes fall mostly inside
   the polygon, merged up to their smallest common block (shared/circle.ts regionTextInPage, extended to return
   element handles as stable selectors and the region's HTML, capped).
3. Instant actions run as isolated-world scripts on those elements. AI actions send the region's text/HTML (never
   the whole page, never in private/Tor) to the model, which answers with a patch: CSS, text replacements, or a small
   DOM operation from an allowlist (no arbitrary script from the model).
4. Patches apply in the page's isolated world, are kept per tab with undo, and "Always" stores them per site
   (JsonStore), applied on did-finish-load / DOM-ready in the isolated world.

Safety: a model's patch is data, not code: an allowlisted set of operations (hide, set text, set style, reorder
children, wrap as table/cards) checked before it is applied. No network from patches. Never on panes:// pages,
password fields or payment forms.

## Decisions (asked and answered 2026-12-04)

Chosen: 1A (right-drag a loop, plus Ctrl+Shift+S, the page menu and a button) and 2 recommended (live page while
drawing, a picture only once something is picked).

1. Trigger. The mouse shake shipped in beta.69 and was replaced in beta.70 by the page menu + Ctrl+Shift+S (no
   reason recorded). Options:
   A) Hold the right mouse button and draw a loop (a mouse gesture: never accidental, as a plain right-click still
   opens the menu). Plus Ctrl+Shift+S, the page menu and a button in the top bar / preview header. Recommended.
   B) Bring back the shake, with a setting to turn it off.
   C) Keyboard and menu only (as now) plus a toolbar button.
2. Page freezing: live page under the lasso (smoother, harder: the page may scroll or change while drawing; the
   overlay must forward wheel to the page) vs a frozen picture (as now, simple, but a visible "snap"). Recommended:
   live while drawing, picture only once something is picked.

## Phases

- [x] P0 Overlay made ahead and reused (no per-use view and load), raised with raiseViews, numbered uses so a closed
      one never closes the next. Probe: experiments/circle-probe/gesture.ts.
- [x] P1a Right-drag loop (preload/circleGesture.ts, shared/circle.ts LoopGesture), live page while drawing, the
      picture taken once something is caught. Windows only: on macOS and Linux the menu opens as the button goes down.
- [x] P1b Ink built a point at a time and smoothed (no per-move rebuild, no filter), a ring that springs from the
      loop onto what it caught (words' box for a loop), that part lifted, the bar grows from the selection's edge,
      reduced motion honoured. Warm: 60 fps drawing and picking. The first use in the first seconds after launch
      still drops frames (as the menu's; main idle; a rehearsal did not help).
- [ ] P1c Keyboard-first: type into the bar to ask or command.
- [ ] P2 Instant actions: hide (+always), copy as table, bigger/contrast/dark, read aloud, undo + edits pill.
  - [x] Hide (bar button, Delete/Backspace): the outermost elements wholly in the loop (a tree walk pruned to what
        touches it), else the block under its middle; fades out, an Undo pill (closed shadow root) for 6 s, Ctrl+Z.
        Page only until P3. Probe: experiments/circle-probe/hide.ts. About 5 ms on a 20k-element page.
- [ ] P3 Site rules: store, re-apply on load, list and remove in site settings.
- [ ] P4 AI rewrite/reshape/restyle with allowlisted patches, live preview, Original toggle.
- [ ] P5 Pin and Watch (need the roadmap's sleeping-tab conditions).

Each phase is done only with: unit tests for the pure parts (shared/), a CDP probe timing trigger-to-first-frame and
frames during the gesture, and no regression on the menu and preview probes.
