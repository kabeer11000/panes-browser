# Wellness: smarter screen time

Builds on screen time (shared/screenTime.ts, main/screenTime.ts, pages/ScreenTime.tsx). All local, all counted on the
existing 5 s tick (no new hot-path work), private and Tor tabs never seen.

## Candidates

| # | Idea | UX | How it stays out of the way | Cost |
|---|------|----|-----------------------------|------|
| 1 | Check counter | Each site row says "opened 14 times today"; header shows checks today | Read-only numbers on a page you open yourself | Low: an "open" is the site coming back to the front after 30 s away, found on the tick |
| 2 | Checking-loop pause | Third open of a site within an hour shows a short pause page: "You opened instagram.com 4 times in the last hour", an optional "what are you here for?" line, Continue after a few seconds | Opt-in per site; only on a reopen in a loop, never mid-session; the wait grows with the loop (5 s, 10 s... up to 20 s); Continue always there | Low-medium: one gate page, an in-memory list of recent opens |
| 3 | Gradual weaning | In the limit menu, "Ease down to 30 min": starts at your current daily average, drops a fixed step each week, reaches the goal in about six weeks | No cliff: this week's limit is always close to what you already do; the row shows this week's limit and the goal | Low: the limit is computed from the plan, so time's-up just works |
| 4 | Focus session | "Focus 25 / 50 / 90 min" on the screen time page; sites you limit or pause are held with "Focusing, 18 min left", End focus right there | Started only by you; holds only sites you already marked; one honest End button | Low |
| 5 | Weekly insight | One line on top: "This week 9 h, 20% less than last week. Most checked: x.com, 11 times a day" | Text on the page, no notifications | Low: pure function over kept days |
| 6 | Pause suggestions | A site checked 8+ times a day gets "Checked often" and a highlighted Pause button | Shown only on the screen time page, never pushed | Very low |
| 7 | Grayscale past a soft limit | Past the limit the page fades to gray instead of being blocked | No block at all | Medium: needs a webContents watcher and insertCSS per tab; a filter on the whole page costs GPU on that page |
| 8 | Quiet hours | Scheduled hours where limited sites are held | Automatic | Medium: schedule UI, overlaps with focus |
| 9 | "Let it go" counter | Count pauses where the person chose Not now: "You let 6 checks go today" | Positive framing | Low, but another field and IPC |
| 10 | Chrome badge with time left | Small countdown near the address bar in the last minutes | Glanceable | Touches the chrome and tab-state pushes (hot path) |
| 11 | Daily budget across all sites | One overall daily budget | Simple | Low, but blunt; per-site limits already cover the habit sites |
| 12 | End-of-day wind down | After a set hour, limited sites get half their limit | Automatic | Medium, policy is hard to explain |

## Critique (challenges raised against the list)

- Tick-based opens miss glances under 5 s and the pause lands up to 5 s after the page shows. Accepted: no
  navigation hooks in tabs/* (off limits now, and hot), and the loop pages (feeds) survive a reload. Continue returns
  to the same address.
- A pause after Continue must not count as another open (the pause page took the site off the front). Continue marks
  the site as seen now, so the next tick is the same visit.
- Time's-up "Go back" went back to the limited page itself (history was [site, time's up]) and stayed there, since
  the tick skips a tab it already sent. All gate pages now leave two steps back, or open a new tab page.
- Automatic pauses for everyone would nag. Default: counting on, friction off; the page suggests it for sites checked
  often (6), one click to turn on.
- Weaning must not start below current use or it is just a limit. It starts at the 7-day average of days the site
  was used, rounded up to 5 min.
- Grayscale (7) is attractive but adds per-page GPU cost and a new watcher; deferred. Quiet hours (8) overlap with
  focus; deferred. Chrome badge (10) is on the hot path; rejected.

## Picks

1, 2, 3, 4, 5 and 6: counting feeds the loop detection, which feeds the pause and the suggestions; weaning and focus
reuse the limit machinery and the same gate page; the insight closes the loop by showing the trend. Every friction
has its own honest override: Continue, 15 more minutes, End focus, and turning a plan or pause off in the row.

## Built

- shared/wellbeing.ts (+ test): opens and loops (OpenTracker), pause length, weaning math, focus, insight.
- shared/screenTime.ts: opens per day, plans and pauses in the stored data; limits come from limitOf (plan or fixed).
- main/screenTime.ts: on the tick, a new open is counted, a loop on a paused site shows the pause, focus holds.
- pages/ScreenTimeGate.tsx: the gate pages (time's up, pause, focus) sharing one shell.
- pages/ScreenTime.tsx: insight line, checks, focus controls, pause button, "Ease down to" in the limit menu.

Deferred: grayscale soft limit (7), quiet hours (8), "let it go" counter (9).
