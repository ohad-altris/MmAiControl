# Iteration 7 results: the quote ribbon, the audit of every page, the desktop launcher

2026-12-15. The last iteration of the plan. Built, audited by three independent agents (two looked at
pictures of every page, one read the code), fixed and validated offline. **Nothing of it was run against
the estate**, and it adds no read: the ribbon is drawn from the history the Core already writes.

## What was built

**The quote ribbon** (`LiveEstate.ribbon()` in `core/src/collect/live.ts`, route `/api/live/ribbon`,
`RibbonView` in `ui/src/pages/TradingVisual.tsx`, Trading → Quote ribbon). For one instrument, over the
last 15, 30 or 60 minutes before now or before the moment the scrubber shows: the desk's own resting
quantity on each side, one column every ten seconds (bid above the line, ask below), and the desk's own
fills as marks by time, side and quantity. A stretch that was not read is hatched, never a zero. Under the
picture the same in words (how long both sides, one side, nothing, not read) and a table of the fills.
A symbol on the heat-map leads to its ribbon.

**It has no price.** The design drew our quotes against the reference price. Whether this application may
display market data is still not ruled by the desk (C6, H8), so there is no price axis and no price on the
ribbon: not the market's, not a reference, not an order's and not a fill's (a fill's price stays on the
Fills tab). A strategy that is not a plain name is left out, so a figure cannot ride in on one.

**The desktop launcher** (`tools/launcher/`). The shortcut "MM AI Control Center" on the desktop of the
Windows user `mm_control` starts the Core in this seat's own WSL distro when it is not running, and opens
`http://127.0.0.1:46100/` in the default browser. See "The launcher" below.

**The page tour** (`tools/e2e/run.mjs`, the step "every page at three widths"). Every page (25) at 1440,
1024 and 390 px: nothing wider than the window, nothing cut by a box that does not scroll, nothing over the
edge of its card, no pill over another, every control with a name, every picture with a description, no id
twice, one main heading. Whole-page pictures go to `var/e2e/tour/`. A page that breaks one of these fails
`npm run e2e`.

## Decisions taken (owner's standing instruction: the best fit for this PC)

| Item of the plan (P7) | Decision | Why |
|---|---|---|
| Quote ribbon | Built, without a price | Above |
| Link to the Scribe hub | Removed from the plan by the owner on 2026-12-15 | Redundant (D7 closed) |
| Depth terrain | Not built | It is market depth: market data the application does not read and may not draw (H8, C6) until the desk rules |
| Access for operators from the office PCs (D4) | Not built | The interface listens on this PC's loopback only (I1). Serving other PCs is a change of a hard limit and of the login, not an addition |
| CTRLSTREAM (a stream from the boxes) | Not built | New code in MarketMaking and a new way to reach a box; the collectors' reads cover what the pages show |
| Sessions on the seat PCs | Not built | A seat PC is never a target (L8, and "a seat PC is never a target of the application's reads") |
| Workbench rich mode, P&L skyline | Already built (iterations 3b and 5) | |

## The launcher

`bash tools/launcher/install.sh` wrote two files of this user: `Desktop\MM AI Control Center.lnk` and its
icon under `%LOCALAPPDATA%\MmAiControl`. The shortcut runs `wsl.exe -d Ubuntu-24.04 --cd ~ -e bash
<repository>/tools/launcher/start.sh`. What `start.sh` does:

1. Asks `http://127.0.0.1:46100/api/hello`. If this application answers, it opens the browser and ends.
2. Otherwise it starts one program, `node core/dist/src/cli/serve.js --live` (building `core/dist` and
   `ui/dist` first only if they are missing). The Core asks Windows by itself whether its port and the lane
   ports are free on the whole PC and does not start otherwise. Collection stays as it was left: paused
   until a person presses Resume.
3. When the Core answers, it opens the page in the default browser.
4. The Core runs in the launcher's window. Closing the window stops the application and nothing else; the
   window says so when the Core ends, and why.

It stops nothing, registers nothing with Windows, needs no administrator, and names no other distro or
user. `install.sh --remove` takes the two files away.

Proved on this PC on 2026-12-15: the shortcut was started the way a double click starts it; the Core came
up paused (`estate: live, collection is PAUSED`), Edge opened the login page, and the taskbar showed the
launcher under its own icon. A second start found the application running and only opened the page.

## Audit findings and what was done

The first tour found nothing, which was the tour's fault: it only looked for things wider than the window,
and its pictures stopped at the fold because the page scrolls inside its frame. Two agents then read the
pictures and a third the code. The tour now checks what they found by eye.

**Layout (all fixed, and now checked by the tour):**

- The top bar hid chips behind its right-hand block at 1024 px and on a phone (NY5, the incident count, the
  clock). It now wraps to a second line; nothing is covered.
- The Trading and Knowledge tab strips were cut on a phone (4 of 10 views unreachable). They wrap.
- Tables ran over the edge of their card or were cut by it (P&L, own books, the services of a site, the
  access log, the heat-map). A box that holds a table now scrolls it; the book and P&L cards got more room.
- On a phone the scrubber's buttons and the moment shown were off screen; the bar wraps. The rail's
  open-incident badge was hidden; it shows. Wide tables keep readable columns and scroll.
- The skyline's text shrank to 3 px on a phone and its lower axis label sat on a seat name: the chart keeps
  a minimum width and scrolls; the labels moved into a gutter.
- Pills touched the value before them in a dozen places ("012345678[not master]"). A space each.
- Labels on the map were struck through by the floor's edge and the links: each label has a plate behind it.
- Account rows did not line up (the last column took its width from its button): fixed width. Gauge labels
  ran into each other at 1024 px: they wrap.

**Wiring (fixed):**

- A pause that did not reach the Core was silent: the button came back and the bar still said "reading".
  The bar now says, as an alert, that collection is not known to be paused.
- When the Core stopped answering, the top bar went on showing its last answer as if it were now. It says
  "the Core does not answer: what follows is its last answer" and greys the chips.
- Five loads that are always about now followed the scrubber (chats, sessions, settings, a knowledge
  document, a search): dragging the scrubber for over a second emptied an open chat and closed a terminal.
- The Seats page showed a seat's quoting under the stamp of its positions. It has its own stamp now
  (`quotingStamp`), so "no order resting" is no longer said for orders that were not read.
- The Sites page called a service stale after a fixed 45 s instead of asking the Core; with slow rates
  every service flickered "stale". Unhedged lots that were never read showed "0 open"; they say "not read".
- A list of chats or sessions that failed to load read "No chat yet". It says it could not be read.
- The terminal said "the session keeps running, Reconnect" for every close. It now tells apart a session
  that is gone, every channel in use, and a login that ended.

**Accessibility (fixed):**

- The terminal took Tab, so a keyboard could not leave it, and its lines were not given to a screen reader.
  F6 leaves it; screen-reader mode is on.
- The dim grey failed contrast (3.3 to 3.8 to 1) on "not read", on every label of a value list and on the
  map. It is 4.8 to 1 now. Rows of rules that are off, stale values and field borders were raised too.
- The whole chat was a live region, so every streamed word was announced; the scrubber's note announced
  itself each second; so did the map's side panel. None of them is a live region now.
- The focus ring of a tab was clipped; tabs answer the arrow keys, Home and End; a seat and this PC can be
  chosen on the map from the keyboard; a "Skip to the page" button; the tab's title names the page; the
  incident chip says its worst severity in words; legend swatches match what they explain.

**The ribbon (fixed, each with a test):**

- Meridian says with its list whether its own view of the engine is alive (`feed_alive`). The application
  ignored it, so a dead list would have been drawn as "both sides quoted" for as long as Meridian answered.
  A dead list is now an old reading everywhere it is used: a gap on the ribbon and the heat-map, "stale" on
  Seats and Estate.
- An instrument the Guard withholds was drawn as zero on both sides. It says "withheld".
- The fills of a window were searched from its end backwards with no start, which on a site with no fills
  would have walked the whole table every ten seconds. The search is bounded by the window.
- A side that is not BUY or SELL was drawn as a sell. It is counted and said, not drawn. A strategy text
  that carries a figure is left out. In replay the instrument keeps the name it had then.

**Found and not changed** (small, and said here so that nobody takes them for proved): the draft that
"Ask about this" leaves is not announced on the chat list; the model list of a chat is fixed in the page;
focus is lost when "Back to now" removes itself; minute bars on the access log and the timeline say a bad
minute by colour (the totals are in words); the old one-shot Ask routes are still served and unused (kept
for the Watcher's diagnosis). The Trading "tabs" are a list of tabs without tab panels.

## Checks run

| Check | Result |
|---|---|
| `npm run check` (lint, every test, interface build) | lint clean; 308 of 308 tests (299 before: 2 for the ribbon, 7 for what the mutation run of iteration 6 found untested); interface built |
| `npm run e2e` (browser, stand-in for Claude Code, the sample) | 41 of 41 steps, with the tour: 75 page views, no finding |
| `node tools/bench/map.mjs` | 30 frames a second at all three sizes; Core 93 MB |
| `node tools/chat/real-check.mjs` (the real Claude Code, this seat's login) | 20 of 20 |
| `npm run status:replay`, `npm run collect -- --replay fixtures/live-sample.json`, `npm run ask:evidence` | 38 reads replayed; 235 reads replayed; 18 of 18 questions |
| The launcher, through the shortcut itself | Core up and paused, browser on the login page; a second start only opens the page |
| Mutation run on the ribbon and the audit fixes (17 deliberate faults) | 13 caught at first; the 4 that survived (a strategy with a figure, a list that was cut, the two sides swapped, the start of the fills window) each got an assertion and are caught: 17 of 17 |
| Mutation run on iteration 6 (the one that was not finished when it was committed) | 122 faults applied: 95 caught, 27 survived. 13 of the survivors were real gaps in the incident store and the clone reader (no test at all followed a link, left the refs folder, closed twice, aged out an incident): `core/test/repos-incidents.test.ts` now catches all 13. 3 are no fault (the same behaviour by another road). 11 remain uncaught and are listed under "Not proved" |

Every listening run was preceded by a machine-wide port check from Windows. The estate was not read.

## Not proved

- Eleven lines of iteration 6 that a deliberate fault did not make any test fail. The code was read and is
  believed right; no test would notice if it broke: the relay rule's limit when a person changed it from 250 ms;
  a hold that is forgotten when its finding disappears; the Watcher's tick after `stop()`; the cleaning of
  evidence inside a diagnosis question; a card counted as resting from the engine's list when the seat's own
  list lacks it; the first moment of a link failure kept across retries; the fault said after a pause by the
  Core; and four "not told is not false" facts (`guardian.sees`, `blackout`, `traderOn`, who closed an incident).
- Anything on the estate: the ribbon has only ever drawn the invented sample. On the estate the history
  fills in from the moment collection is resumed.
- The pages under a screen reader. The roles, names and live regions were read in the code and checked by
  the tour; nobody listened to them. xterm's screen-reader mode is taken on the library's word.
- The pictures were looked at by agents and by the tour's rules at three widths, in Chromium. Not in
  Edge by a person, and not at other sizes.
- The launcher after a reboot of the PC (Sunday 23:59): the first start then also starts this user's WSL,
  which takes longer. `start.sh` waits 30 s for the Core before it gives up opening the browser by itself;
  the window stays and says where the page is.

## State left

- The Core runs on `127.0.0.1:46100` with `--live`, **paused**, started through the desktop shortcut, in
  the launcher's window. Closing that window stops it.
- For the owner, unchanged: merge the `ctrllogin-1215` pull request and set the read-only login
  (`npm run estate-login -- set aur|ny51`), the first supervised Resume, whether the first diagnosis may be
  automatic, the desk's ruling on displaying market data (it decides the price line of the ribbon and the
  depth terrain).
