# F37 Board selection chrome: spec (phase 1)

Goal (user, 2026-12-01): the colour bar over a selected note, section or drawing, and every selection handle (resize,
scale, rotate, connector ends, selection outline), should look like Figma / FigJam: precise, quiet, consistent.
This is the written spec only. Nothing in src/ changes until the user signs it off (plan step 3 in
tasks/feedback-2026-11-30.md, section 10).

Sources are marked **[C]** (a page that was fetched says it), **[S]** (seen only in search results) and **[I]**
(commonly observed, no source found: measure in a live Figma session before relying on it). Figma publishes its
colours and behaviour but no pixel sizes for canvas chrome, so most sizes below are proposals, not quotes.

## 1. Screenshots of the current state

Folder: `tasks/f37-shots/` in this worktree (untracked, not committed:
`C:\Users\User\Documents\Software\panes-browser\.claude\worktrees\agent-ab57dc91474c69e0f\tasks\f37-shots\`).
Name pattern `<scheme>-<scene>-<zoom>.png`, scheme `light` | `dark`, zoom `50` | `100` | `200` (50% shots are taken at
2x so the handles can be read). 60 files:

| Scene | What is selected |
|---|---|
| `note` | one sticky note |
| `section` | the "Research" section (FrameBar showing) |
| `card` | one page card inside the section |
| `shape` | a filled rectangle (MarkBar showing) |
| `text` | a text label (MarkBar showing) |
| `pen` | a pen stroke (MarkBar showing) |
| `connector` | an arrow between two notes (connector bar showing) |
| `multi-notes` | two notes, Shift+click |
| `multi-marks` | a shape and a text, Shift+click (MarkBar for both) |
| `hover-card` | a card under the pointer, not selected |

Example: `tasks/f37-shots/light-shape-50.png` shows the bar sitting on the shape and hiding its rotate knob;
`dark-note-200.png` and `light-note-200.png` show the handles at twice their 100% size.

Taken from a hidden dev copy (`PANES_OFFSCREEN=1`, scratch profile, own ports 5189/9466/9467) driven over CDP. The
capture scripts are in the session scratchpad (`f37/seed.ts`, `f37/capture.ts`).

## 2. Inventory (current state)

Units: "board px" scale with the zoom k; "screen px" do not. `--hs` is the label scale,
`clamp(0.62 / k, 1, 2.6)` (`shared/boardView.ts labelScale`), written on the elements listed in `HS_READERS`
(`useViewport.ts`) once the board comes to rest. `--vk` is k itself, on `VK_READERS`. So a board-px thing scaled by
`--hs` measures `size * k * hs` on screen: **constant only between 24% and 62%**, and it **grows with the zoom above
62%** (10 px at 100%, 20 px at 200%, 25 px at 250%). That is the main reason the handles feel hand-wavy.

Accent: every selection colour today is `--accent`, which is the space's colour, muted and pushed until it has 3:1
contrast (`shared/color.ts accentFor`). For the same space (#6e7bff) the test copy got **#000000 in light** and
**#8b93e2 in dark**. A light board's selection is black, the same as ink, text and the black swatch.

### 2.1 Selection outlines

| Kind | Where | Look now | Zoom |
|---|---|---|---|
| Section `.cv-frame.sel` | surfaces.css:60 (wins over menu-preview.css:401 and board-cards.css:186) | `0 0 0 2px accent` + `0 0 0 6px accent 14%` halo, follows the 22px radius; its name chip turns solid accent | 2px * hs board px: 2 px at 100%, 4 px at 200% |
| Section hover `.cv-frame.hov` | surfaces.css:55 | 1.5px accent 45% | same |
| Card `.cv-card.sel > picture` | surfaces.css:488 (board-cards.css:273 outline is cancelled) | 2px accent ring + 6px 16% halo + shadow, 14px radius, rings the picture not the title | same |
| Note `.cv-note.sel` | surfaces.css:166 (board-cards.css:935 underneath) | 2px accent + 6px 16% halo, 8px radius. Hover: `scale 1.012` + deeper shadow | 2px board px, no `--hs` at all |
| Shape, text, block `.cv-mark-handles .outline` | Marks.tsx:196, menu-preview.css:251, surfaces.css:649 | 1.5px solid accent rect, 3 board px outside the box; a filled shape shows its own outline inside it, so two lines | stroke is non-scaling (constant 1.5 screen px), offset scales |
| Pen stroke `.cv-marks path.sel` | menu-preview.css:215 | no box, no handles: a 3px accent drop-shadow glow on the path | glow scales with zoom |
| Connector `.cv-link.sel` | reading-connectors.css:495 | line recoloured to accent, 2.25px | non-scaling |
| Connector label `.cv-klabel.sel` | reading-connectors.css:564 | 1.5px accent ring | board px |
| Multi-selection | none | each item shows its own kind's ring; **no group box, no group handles** | |
| Marquee `.cv-marquee` | board-cards.css:984 | 1px accent border, accent 12% fill, 4px radius | screen |

### 2.2 Handles

Handle CSS is declared **three times** for the same elements (reading-connectors.css:673 / commands-widgets.css:455
and :943 / menu-preview.css:458 / surfaces.css:595); surfaces.css wins by specificity. Effective look:

| Handle | DOM | Look | Hit area | Zoom |
|---|---|---|---|---|
| Section corners `.cv-rz.nw/ne/sw/se` | 8 `<i>` per section, Cards.tsx (RZ) | 10x10 white, 3px radius, 1.5px accent ring, `0 1px 3px` shadow | 10 px + `::after` inset -6 px (22 px) | scale(--hs), hover 1.3x, active 1.12x |
| Section sides `.cv-rz.n/s/e/w` | same | **visible pills** 20x7 / 7x20 | same | same |
| Card corners `.cv-crz.nw...se` | 8 per card, always mounted, opacity 0 until hover/selected | 10x10 as above (commands-widgets.css said 9x9) | 22 px | scale(--hs); the se corner also appears on plain hover after 0.15 s |
| Card sides `.cv-crz.n/s/e/w` | same | invisible 8 px bands, 10 px in from the corners | 8 px band | not scaled |
| Note `.cv-nrz.se` | 3 per note (e, s, se) | se: 10x10 as above; shown on hover too | 22 px | scale(--hs) |
| Note sides `.cv-nrz.e/s` | same | invisible 8 px bands, 12 px in | 8 px | not scaled |
| Shape/text resize `.cv-mark-handles rect.grip` | Marks.tsx:199 | **one** grip only, bottom-right (middle-right for text and blocks), 10x10, rx 2, white, 1.5px accent, drop-shadow | the 10 px rect | scale(--hs), hover 1.3x, pops in from 0.4x |
| Shape/text rotate `circle.grip` | Marks.tsx:210 | **visible knob**, r 5, 18 board px above the top middle; custom curved-arrow cursor | the circle | scale(--hs); sits under the bar at every zoom (see shots) |
| Connector ends `.cv-kend` | Connectors.tsx:260 | r 5 circle, fill `--card-bg` (dark in dark mode, not white), 2px accent stroke; on the arrow tip it overlaps the head | circle | scale(--hs) |
| Connect dots `.cv-handle` | Connectors.tsx:284 | 4 circles r 5, 16 px * hs outside each side of the hovered or selected note/card/shape; white fill, 2px accent; hover fills accent and grows 1.35x | circle | scale(--hs) |
| Note colour dot `.cv-note-color` | Cards.tsx:948 | 16 px circle bottom-right inside a selected note, 2px `--card-bg` ring; a click **cycles** to the next colour | | board px |

### 2.3 Bars and menus

| Bar | Component | Shown for | Look | Zoom / placement |
|---|---|---|---|---|
| FrameBar `.cv-fbar.screen` | Cards.tsx:768 `FrameBar`, mounted Canvas.tsx:1176 | one section | 8 swatches (space colour + fc0-6) \| "Rename" text button \| trash. padding 5, gap 2, radius 14 (`--r-menu`), `--popover-bg`, `--float-shadow` | screen space, 10 px above the section's top edge (flips below), clamped 10 px from the window sides. Overlaps the section's name chip at 50% |
| MarkBar `.cv-fbar.cv-mbar` | MarkBar.tsx | drawings only (any mix of shape/text/pen/block) | 8 swatches (m0 = `--fg`, m1 = `--accent`, then 6 hues) [+ "no fill" + "Outline" text toggle] [+ "A-" 16 "A+"] \| "Arrange" text menu \| "Group" \| "Lock" text \| trash. Text buttons have no icons | on the board, `scale(1/vk)`: constant size, but the gap to the selection is **14 board px** (7 px at 50%, 28 px at 200%); at 50% it covers the top of a shape and its rotate knob. In light mode m0 and m1 are both black: two identical swatches |
| Connector bar `.cv-kbar` | Connectors.tsx:311 | one connector | 3 line shapes \| 3 heads \| label \| delete; 28 px icon buttons, radius 7, padding 4 | `scale(1/vk)`, 18 board px above the line's middle |
| ContextMenu colour row `.cv-ctx-dot` | ContextMenu.tsx:550, menu-preview.css:84 | right-click on a note/section | 10 px dots in a menu list (`shared/ai/canvasMenu.ts`) | screen |
| Notes | none | | colour only through the dot (cycle) or the right-click menu | |
| Cards | `.cv-acts` hover buttons (expand, close) on the picture | | not a bar | |

Swatch `.cv-swatch` (reading-connectors.css:743): 20 px circle, `inset 0 0 0 1px rgb(0 0 0 / .12)`; hover scales
1.12; chosen = `0 0 0 2px popover-bg, 0 0 0 3.5px <its own colour>`; focus = 2px accent outline.
Separator `.cv-ksep`: 1x16 px `--border`. Buttons `.cv-kbtn`: 28x28, radius 7, hover `--surface-hover`, on =
`--surface-active` + accent icon.

Three palettes, three orders: sections fc0-6 (gray, red, orange, amber, green, blue, violet, plus "space"),
drawings m0-7 (ink, accent, red, orange, yellow, green, blue, violet), notes c0-5 (yellow, pink, green, blue, violet,
orange).

## 3. Reference: Figma and FigJam

| Topic | What Figma / FigJam do | Source |
|---|---|---|
| Selection colour | `--figma-color-border-selected` = `--figma-color-bg-brand` = **#0D99FF**; `border-selected-strong` #007BE5; `bg-selected` #E5F4FF; `text-onbrand` #FFFFFF; component purple `bg-component` #9747FF | [C] https://developers.figma.com/docs/plugins/css-variables/ |
| Dark selection colour | not confirmed; often said to be about #0C8CE9 | [I] |
| Outline weight | 1 px on screen at any zoom | [I] |
| Corner handles | white squares, 1 px blue border, constant on-screen size, about 7-8 px | [I] |
| Small objects | handles hidden on small objects: they can be moved, not resized or rotated | [C] https://bjango.com/articles/designtoolcanvashandles/ |
| Edges | no visible edge handle: the whole side resizes in one direction | [C] bjango, above |
| Edge hit areas | larger than in most tools | [C] https://tldraw.dev/blog/a-review-of-design-tool-hover-areas |
| Rotation (Figma) | no knob: an arc-shaped zone wraps outside each corner, smaller than the edge zones | [C] tldraw, above |
| Rotation (FigJam) | no knob: hover near a corner until the rotate cursor shows; 15 degree steps around the centre. Shapes, text, images, marker, highlights, stamps, components and groups rotate; stickies, connectors, tables are not listed | [C] https://help.figma.com/hc/en-us/articles/1500006206242 |
| Drag start | Figma centres the handle under the cursor, so the first frame can jump | [C] bjango |
| Size label | a #0D99FF pill under the selection, white 11 px text, radius 2-4 px | [I]; recreation: https://www.framer.com/marketplace/components/figma-selection/ |
| Hover | a blue box around the hovered layer; "Highlight on hover" can be turned off | [C] https://help.figma.com/hc/en-us/articles/360040449873, [S] for the preference |
| Multi-select | "All selected objects are wrapped in a blue bounding box", and each object in a drag-selection gets its own blue box | [C] help article 360040449873, above |
| Marquee | blue border, blue fill about 10% | [I] |
| FigJam contextual toolbar | one per sticky, shape, connector, section; colour, text formatting, stroke and endpoints are set there | [C] https://help.figma.com/hc/en-us/articles/1500004414542, https://help.figma.com/hc/en-us/articles/4939765379351 |
| Toolbar look | dark bar (about #2C2C2C, = Figma's `bg-inverse`) in light mode, 40-44 px high, radius 8-13 px, round swatches 20-24 px with a ring on the chosen one, 1 px separators, 16 px glyphs in 24 px boxes, 8-16 px above the selection | [I] (bg-inverse token itself [C], CSS variables page) |
| FigJam palettes | sticky: white #FFFFFF, gray #E6E6E6, green #B3EFBD, teal #B3F4EF, blue #A8DAFF, violet #D3BDFF, pink #FFA8DB, red #FFB8A8, orange #FFD3A8, yellow #FFE299. Shape/section/connector strong: #B3B3B3, #1E1E1E, #66D575, #5AD8CC, #3DADFF, #9747FF, #F849C1, #FF7556, #FF9E42, #FFC943; light: #D9D9D9, #757575, #CDF4D3, #C6FAF6, #C2E5FF, #E4CCFF, #FFC2EC, #FFCDC2, #FFE0C2, #FFECBD | [C] https://help.figma.com/hc/en-us/articles/1500004291341 (the page prints the gray sticky as "#E6E6EE6"; a forum thread says the sticky colours changed since [S]) |
| Connector ends | a "blue dot" at each end, dragged to move it; a "path handle" per segment reshapes it | [C] help article 1500004414542 |
| Connector options | colour (gray default), solid/dashed, thin/thick, endpoints none/solid/line/triangle/diamond, label with optional background | [C] same |
| Sections | title editable from the toolbar or by double-click; lock all / lock background | [C] help article 4939765379351 |
| Cursors | custom resize and rotate cursors | [I] |

Where the sources stop: nothing official gives pixel sizes for handles, the size label, the toolbar or the cursors,
or the dark selection colour. The values below for those are proposals, chosen to match what is commonly observed and
Panes' own scale. Before building, ten minutes in a live FigJam file with a ruler (screenshot at 100% browser zoom)
would settle them.

## 4. The spec

All sizes are **screen px**, the same at every board zoom unless stated. One set of tokens, one handle overlay, one
bar, for every kind.

### 4.1 Tokens (new, on `.cv` in surfaces.css)

| Token | Light | Dark | Use |
|---|---|---|---|
| `--sel` | #0D99FF | #0C8CE9 [I] | outline, handle border, size label, marquee border, connector end dots |
| `--sel-strong` | #007BE5 | #0D99FF | pressed handle border |
| `--sel-tint` | #E5F4FF | rgb(13 153 255 / 0.2) | a toggled button's background in the bar |
| `--sel-fill` | rgb(13 153 255 / 0.08) | rgb(13 153 255 / 0.12) | marquee fill |
| `--sel-on` | #FFFFFF | #FFFFFF | text on `--sel` (size label) |
| `--grip` | 8px | | corner handle side |
| `--grip-fill` | #FFFFFF | #FFFFFF | handle fill (white in both, as Figma) |
| `--sel-w` | 1px | | outline width |
| `--bar-h` | 40px | | contextual bar height |
| `--bar-gap` | 12px | | bar to selection box |

`--sel` is fixed, not the space accent (open question 1). The accent stays for the app's own controls.

### 4.2 Outline

- One rectangle, `--sel-w` (1px) solid `--sel`, square corners, drawn on the object's bounding box (no offset, no halo,
  no shadow, no radius). This replaces the 2px rings with 6px halos on sections, cards and notes, the 1.5px mark rect,
  and the pen glow.
- A card's box is its picture (as now, not the title row). A rotated shape or text: the box rotates with it.
- A pen stroke gets the same box as any other object (Figma treats a vector the same way).
- A connector: no box. Its line keeps its own colour and width; a 1px `--sel` copy of the path is drawn on top of it
  (hover and selected), plus the end dots (4.6).
- Constant 1px on screen at every zoom (non-scaling stroke).
- Locked objects: the outline in `--fg` at 40%, no handles, no bar colour row (today's `.locked` outline does this
  in `--fg-dim`).

### 4.3 Hover

- An unselected object under the pointer: the same 1px `--sel` outline, no handles. Sections as well (replaces the
  1.5px 45% ring). A pen stroke: a 1px `--sel` copy along the path, not a box.
- Shown 0 ms after the pointer arrives, gone at once when it leaves. Not shown while dragging, panning, zooming or
  drawing, nor on the object already selected.
- The note's own hover lift (scale 1.012 + deeper shadow) is object styling, not selection chrome: keep the shadow,
  drop the scale (open question 4).

### 4.4 Handles (one set for every resizable kind)

| Part | Look | Hit area | Cursor |
|---|---|---|---|
| Corner (4) | 8x8 square, `--grip-fill`, 1px `--sel` border, radius 0, no shadow, centred on the corner | 16x16 centred | `nwse-resize` / `nesw-resize` (turned with the object's rotation) |
| Edge (4) | invisible | the whole side between the corner zones, 8px band centred on the edge (4 in, 4 out) | `ns-resize` / `ew-resize` |
| Rotate (shapes, text, pictures; not notes, sections, cards, connectors, as FigJam) | invisible | a 16px wide quarter-ring outside each corner, from 8px (the corner zone's edge) to 24px from the corner | a curved arrow (today's SVG cursor), turned per corner |

States:
- hover: no change to the square (no grow); the cursor is the feedback.
- pressed / dragging: border `--sel-strong`; every other handle and the bar hide; the size label shows.
- disabled (locked): not drawn.
- focus: handles are pointer-only. Keyboard resize stays on the existing keys; no focus ring on handles.
- Appear and leave with an 80 ms opacity fade, no pop-in scale (today's `cv-grip-in` goes).

Which corners and edges, per kind:
- section, card, shape, picture, pen, group / multi box: 4 corners + 4 edges.
- note: 4 corners + 4 edges (today only e, s, se). A note keeps its auto height: a vertical drag sets `minH`, as the
  s handle does now.
- text: left and right edges and the 4 corners scale the text (as FigJam); today it has one middle-right grip.
- blocks (table, checklist, code): left and right edges only (width), as now.

Small objects: when the box is under 24px on screen in either direction, draw the outline only (no corners, no
rotate zone); edges stay as hit areas only if the box is at least 12px. Moving is always possible.

Zoom far out (`.cv.lod`, below about 25%): outline only.

### 4.5 Multi-selection and groups

- Each selected object: its 1px outline, no handles.
- One group box around them all: 1px `--sel` outline + the 4 corners and 4 edges of 4.4 (scale the whole selection),
  rotate zones only when every member can rotate.
- A mark group (Ctrl+G) is one object: one box, members without their own outline until you double-click into it
  (open question 6).
- Shift+click adds or removes; the marquee adds what it touches.

### 4.6 Connectors

- End dots (when one connector is selected): 8px circle, fill `--sel`, 1.5px white ring
  (`0 0 0 1.5px #fff` as SVG stroke), centred on the end. Hit area 16px. Cursor `move`. Hover: 10px. They sit on the
  end point, not on the arrow tip: the head is drawn up to the dot's edge.
- Connect dots (`.cv-handle`, the four "drag a new arrow from here" dots on a hovered note, card or shape): 8px
  circle, `--grip-fill`, 1px `--sel` border, 12px outside the middle of each side. Hover: fill `--sel`, no grow. Hidden
  during multi-selection, while dragging, and on objects smaller than 24px on screen.
- Path handle (later, with bendable lines): 6px white circle with 1px `--sel` border at each segment's middle.

### 4.7 Size label

- `W × H` of the box in board units, rounded, `×` U+00D7 with thin spaces.
- Shown only while resizing or scaling (FigJam does not show it at rest), centred 8px under the selection box (above
  if that runs off the board).
- Pill: `--sel` background, `--sel-on` text, 11px / 16px line, weight 500, tabular numbers, padding 0 4px, radius
  3px, no shadow.

### 4.8 Marquee

1px solid `--sel` border, `--sel-fill` background, radius 0. Objects it touches get their hover outline while it is
drawn.

### 4.9 The contextual bar (one component for every kind)

Placement and behaviour:
- Screen space, always (like FrameBar today): never scaled by the board.
- Centred over the selection box, `--bar-gap` (12px) above its top edge, or above the top of the section's name chip
  for a section (so it never covers the chip). Below the box when there is less than `--bar-h + 20px` above it.
  Kept 8px inside the board's sides.
- Never covers the selection or its handles (handles are on the box edge; 12px clears an 8px handle and the rotate
  zone mostly; the rotate zone stays reachable at the bottom corners).
- Hidden while dragging, resizing, rotating, panning, zooming or drawing; back 120ms after the board rests, with a
  120ms opacity fade (no slide, no scale).
- Its width does not change when a value changes (the size readout has a fixed width), so it never jumps under the
  pointer.

Surface:
- Height 40px (`--bar-h`), padding 4px, gap 2px, radius 12px.
- Background `--popover-bg` (light in light mode, dark in dark mode), `--float-shadow` (Panes' floating shadow:
  light `0 0 0 1px rgb(16 22 34/.1), 0 1px 2px rgb(16 22 34/.05), 0 3px 10px -2px rgb(16 22 34/.12)`; dark
  `0 0 0 1px rgb(255 255 255/.1), 0 1px 2px rgb(0 0 0/.2), 0 3px 10px -2px rgb(0 0 0/.32)`). Frosted glass follows the
  app setting as other bars do. Open question 2 asks whether it should be FigJam's dark bar instead.

Items:

| Item | Size | Rest | Hover | Pressed | On / chosen | Disabled |
|---|---|---|---|---|---|---|
| Icon button | 32x32 box, 16px icon (1.5px strokes), radius 8px | icon `--fg` at 80% | bg `--fg` 6% (light) / 8% (dark), icon `--fg` | bg `--fg` 10% / 12% | bg `--sel-tint`, icon `--sel` | opacity 0.4, no hover |
| Swatch | 20px circle in a 32x32 box | its colour + `inset 0 0 0 1px` rgb(0 0 0/.12) light / rgb(255 255 255/.16) dark | 1.5px ring `--fg` 30% at 2px gap | colour darkened 8% | 1.5px ring `--fg` at 2px gap (bar colour in the gap) | opacity 0.4 |
| "No fill" swatch | as swatch | `--popover-bg` with a 1.5px red diagonal | | | | |
| Dropdown (size, arrange) | 32px high, padding 0 8px, 13px text + 12px chevron | `--fg` | as icon button | | open: as "on" | |
| Separator | 1x20px | `--fg` 10% | | | | |

- No scale animations on hover or press anywhere in the bar.
- Every item has a tooltip: after 500ms hover (at once when moving between items once one is shown), 6px under the
  bar, bg #1E1E1E in both schemes, #FFFFFF 11px / 16px text, shortcut after it in 60% white, padding 4px 8px,
  radius 6px, no arrow. Native `title` goes.
- Keyboard: the bar is `role="toolbar"`, one tab stop, arrow keys move between items, Esc returns focus to the board
  and keeps the selection. Focus ring: the global `:focus-visible` ring (design-tokens.md, `--ring`), not a
  per-component outline.

Contents per kind (left to right; text buttons become icons with tooltips, FigJam style):

| Selection | Bar |
|---|---|
| Note | note colours \| more (Duplicate, Bring to front, Send to back) \| delete |
| Section | section colours \| rename (pencil) \| delete (tooltip: "Delete section and close its tabs") |
| Shape | colours, no fill \| outline toggle \| text size \| arrange \| lock \| delete |
| Text | colours \| text size \| arrange \| lock \| delete |
| Pen / marker | colours \| arrange \| lock \| delete |
| Block (table, checklist, code) | text size \| arrange \| lock \| delete |
| Connector | line: straight, curved, elbow \| ends: end, both, none \| label \| delete |
| Several of one kind | that kind's bar, applied to all; "group" added for drawings |
| Mixed kinds | arrange (align, distribute, order) \| delete |
| Card | no bar (its own buttons on the picture stay); open question 5 |
| Locked | unlock \| (nothing else) |

Colour rows: every kind shows its palette in the same order and the same swatch look. Notes lose the in-note colour
dot (the bar replaces it; the right-click menu keeps its colour row, restyled to 12px dots with the same chosen ring).
In the drawing palette, the `--accent` swatch (m1) is dropped from the bar because it duplicates ink in light mode;
see open question 3 for the full palette question.

## 5. Before / after per component

| Component | Before | After |
|---|---|---|
| `.cv-frame.sel` (surfaces.css:60, menu-preview.css:401, board-cards.css:186) | 2px accent + 6px halo, rounded 22px, scales with zoom; name chip turns solid accent | 1px `--sel` square box at constant width; name chip keeps its colour (selection is the box). Hover 1px `--sel` |
| `.cv-rz` (Cards.tsx RZ, 3 CSS copies) | 10px rounded squares + side pills, scaled by `--hs`, grow on hover | shared overlay: 8px squares, invisible edge zones; per-section `<i>`s removed |
| `.cv-card.sel` (surfaces.css:488) | 2px ring + halo + shadow on the picture | 1px `--sel` box on the picture |
| `.cv-crz` (8 per card, always mounted) | 10px corners, 8px invisible sides, se corner on hover | shared overlay only while selected; no hover corner |
| `.cv-note.sel` (surfaces.css:166, board-cards.css:935) | 2px ring + halo, hover scale | 1px `--sel` box; hover outline; no scale |
| `.cv-nrz` (3 per note) | se grip + e/s bands | shared overlay, 4 corners + 4 edges |
| `.cv-note-color` (Cards.tsx:948) | cycling dot inside the note | removed; note bar |
| Marks `.cv-mark-handles` (Marks.tsx:195) | 1.5px rect 3px out, one resize grip, visible rotate knob | shared overlay: box, 4 corners, 4 edges, rotate zones |
| `.cv-marks path.sel` | glow | box + handles like every object; hover traces the path |
| `.cv-link.sel` | line turns accent, 2.25px | line unchanged + 1px `--sel` path on top |
| `.cv-kend` | r 5 circle, `--card-bg` fill, accent stroke, scales | 8px `--sel` dot with white ring, constant |
| `.cv-handle` | r 5 white circle, accent 2px, 16px*hs out, grows 1.35x | 8px white circle, 1px `--sel`, 12px out, fills on hover |
| `.cv-marquee` | 1px accent, 12% fill, 4px radius | 1px `--sel`, `--sel-fill`, radius 0 |
| FrameBar (Cards.tsx:768) | own component, 10px above the frame edge (covers the name chip at 50%) | `SelectionBar` kind "section", above the name chip |
| MarkBar (MarkBar.tsx) | on the board with `scale(1/vk)`, gap 14 board px (7-28 screen px), text buttons, A-/A+ | `SelectionBar` kinds shape/text/pen/block, screen space, 12px gap, icons + size dropdown |
| Connector bar `.cv-kbar` (Connectors.tsx:311) | 28px buttons, radius 7, `scale(1/vk)`, 18 board px up | `SelectionBar` kind "connector" |
| `.cv-swatch` | 20px, hover 1.12x, chosen ring in its own colour | 20px in a 32px box, no scale, chosen ring in `--fg` |
| ContextMenu `.cv-ctx-dot` | 10px dot | 12px dot, chosen ring as the bar's |
| `--hs` on handles | grows handles with zoom above 62% | handles leave `HS_READERS`; overlay uses 1/k |

## 6. Build notes (phase 4, for review, not decided)

- One `SelectionOverlay` (one SVG) for the whole selection, drawn from the selection's boxes, instead of handle
  elements inside every card, note and section. It lives in the board's moving layer and reads one counter-scale
  (`1/k`) set on that one element per frame (as `VK_READERS` do), so pans and zooms restyle one element, not every
  card. This also removes 8 always-mounted `.cv-crz` per card.
- It emits the same data attributes the gesture code reads today (`data-rz`, `data-crz`, `data-nrz`, `data-mh`,
  `data-kend`) or one new `data-grip="<dir>" data-target="<key>"` that `useBoardGestures` maps to the old paths.
  The new rotate zones and the group box are new gesture paths and need tests in `src/shared/` (hit testing as a
  pure function: point, box, rotation, k -> grip).
- One `SelectionBar` with a per-kind item list, replacing FrameBar, MarkBar and the connector bar.
- The handle CSS that exists three times today goes away with the old elements; the tokens live in one block.
- Verification (plan step 5): every kind at 25%, 100%, 300%, light and dark, multi-select, during drag; check the bar
  against everything anchored near it (the section name chip, the bottom toolbar, the top strip).

## 7. Open questions for the user

1. **Selection colour**: fixed Figma blue (`--sel` #0D99FF), recommended, or keep the space accent? The accent comes
   out black on a light board (#000000 in the test, the same as ink and the black swatch) and changes per space.
2. **Bar surface**: theme-following (light bar on a light board, like Panes' toolbar and menus), recommended, or
   FigJam's dark bar in both schemes?
3. **Palettes**: today sections, drawings and notes each have their own colours, count and order, and the drawing
   palette has ink plus the accent (two blacks in light mode). Unify into one hue family (FigJam style: strong for
   lines and section edges, light for fills and note paper, same order everywhere)? This remaps colour indexes saved
   in boards, so it should be its own change after F37; F37 itself would only restyle and drop the duplicate swatch.
4. **Note hover**: drop the 1.2% grow on hover (recommended, quieter) and keep only the shadow?
5. **Cards**: no bar (recommended; their buttons sit on the picture), or a bar with open / close / move to section?
6. **Groups**: show member outlines inside a selected group, or only the group box until you double-click in
   (Figma's behaviour, recommended)?
7. **Sizes**: 8px corners, 40px bar, 12px gap and 12px radius are proposals ([I]). Measure live FigJam first, or go
   with these?
