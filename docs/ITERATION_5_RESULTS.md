# Iteration 5 results: the moving map, the time scrubber and replay, the skyline, the heat-map

2026-12-15. Built, audited by two independent agents, fixed and validated offline. **Nothing of it was
run against the estate**, and it adds no read: everything is made from what the collectors already read.

## What was built

**The history behind the scrubber.** Every ten seconds the Core writes down what each estate view says
(`overview`, `seats`, `pnl`, and per site the site page, positions, books, hunters, rolls, VolBot,
reference and the desk's resting sizes). A view is made small first (`collect/history.ts`): a reading
that is on time becomes a mark, clocks are dropped, charts are left to their own tables. Only the
changes since the last look are kept; a whole copy is written at the first look of a run, every six
hours, after 400 rows of changes or when the changes pass 100 kB. Kept for seven days at most.

**Replay.** Every estate route takes `?at=<ms>`. The answer is rebuilt from what was written down, never
from the model of now, and says which moment it is (`replay: {at, covered, lookedAt, keptAt}`). The
lists (fills, timeline, access log) end at the moment. Charts are computed up to the moment.

**The scrubber** (bottom bar of every page): a slider over 1 hour to 7 days with the stretches the
application was looking in drawn on it, steps of 10 s and 1 min, Play at three speeds, "Back to now".
While a past moment is shown the frame is outlined, the bar says "Replay · this page shows … : not now",
and a page that is always about now (chats, accounts, knowledge, settings) says that instead. The top
bar and the pause button stay about now. A time on the Timeline is a button to that moment.

**The moving map** (two canvases: the states, drawn only when a reading changes, and a layer for what
moves). New on it: the relay from New York to Chicago with its lag in words, a gate per site for the
venues and the market-data feeds, TRADER and blackout on each seat, the quoter cards of a seat as
columns, fill counts. What moves: reads on each link, books on the relay, a fill travelling from the
venue gate through the box to its seat (a triangle up for a buy, down for a sell, sized by quantity,
no price). Movement can be turned off, and its rate and density set, in Settings.

**The relay reading** comes from the engine metrics that were already read (four more names copied from
the same answer): lag at the source and on the wire (p99), whether the clock is locked, how many books.

**Trading · Skyline**: one bar per instrument, grouped by owner seat, above the line a profit, below a
loss. **Trading · Quote depth**: the desk's own resting size per instrument over the last 30, 60 or 120
minutes, one column every 30 s; a column that was not read is hatched, nothing resting is a faint cell.

**"Ask about this"** on a selected object of the map puts a question into the desk chat's composer for
a person to change and send. It sends nothing by itself and is not offered in replay.

## Decisions taken (owner's standing instruction: the best fit for this PC)

| Decision | Why |
|---|---|
| 2D only: canvas and SVG, no WebGL | CLAUDE.md; windows are software-rendered under Remote Desktop |
| The depth view shows **our own resting size**, not market depth | Market depth sizes are market data of the same class as prices, which the desk has not ruled on (C6, READONLYROLE-1204 section 8). This is narrower than what I first proposed (market sizes by level rank) |
| Not drawn: order sessions per venue, the A and B legs of market data | The application reads neither. The venue gate says so in words |
| A moment nobody was looking at shows no state of the estate | A verdict or a link state has no time of its own that could be marked old; showing the last one kept would pass for the state then. Found by the audit; see below |
| Left for later, as planned | Incident markers and "Follow" (iteration 6); quote ribbon and depth terrain (iteration 7) |

## Checks run

| Check | Result |
|---|---|
| `npm run check` (lint with no warning allowed, every test, interface build) | clean; 269 of 269 tests pass, none skipped |
| `npm run e2e` (browser, invented estate, stand-in for Claude Code) | 33 of 33 steps. New: the map moves at about 30 frames a second and the states are not redrawn; movement off draws nothing; a scripted broken link is said by the chip, the map's words, the card and the fault colour within ten seconds; replay shows AUR paused while the top bar shows AUR up; every estate page, the skyline and the heat-map ask with the moment; stepping and Play; a moment nothing was kept for shows no estate; "Ask about this" fills the composer without sending |
| `node tools/bench/map.mjs` (the real map, headless Chromium, the Core reading the sample, this Claude Code session running on the seat) | 30 frames a second at 1440x900, 1920x1080 and 2560x1440; gap between frames 33.3 ms median, 33.8 ms at p95, 38 ms at worst, none over 50 ms in 20 s each; the states redrawn about once every two seconds (when the estate answer arrives); page script under 1 % of one processor, the whole page 9 to 16 %; the Core 1 to 5 % and 92 MB |
| `node tools/chat/real-check.mjs` (real Claude Code, this seat's own login, invented data) | 20 of 20. One check failed twice before it passed and was changed: "the text arrived as it was written" looked at the first turn only, where Claude Code, after thinking, handed over the whole answer between two looks 30 ms apart. It now watches every turn. The chat code itself was not touched in this iteration, and Claude Code streams as before when asked directly |
| `npm run status:replay`, `npm run collect -- --replay`, `npm run ask:evidence` | as before: 38 reads replayed; 232 reads in 15 s, the only failures the sample's NY5; 18 of 18 questions get their evidence |
| Mutation run | 43 deliberate faults in the new Core code. First run: 34 caught, 7 survived, 2 did not apply. Five survivors showed tests that were too weak (lists of another length, an empty row of changes, the cut list of resting sizes, what the scrubber offers, a route answering now for a moment); those tests were strengthened and the faults are caught. Final: 41 caught. The two left are not faults: a second check refuses the same damaged row, and a whole copy older than its life cannot be there after retention |
| Ports | Checked from Windows before each listening run: nothing but this application in 46100–46399 |

Measured on the sample, not the estate: one look (writing all views) takes about 8 ms; a still estate
writes almost nothing; rebuilding a view 360 rows after its whole copy takes 10 to 17 ms (it was 40 to
104 ms before the audit's fix); the heat-map over two hours 14 ms.

## Audit findings and what was done

Two independent agents were given the code and the rules, not my conclusions. One read the Core and ran
its own scripts against it; one read the interface.

**Core**

| Finding | Done |
|---|---|
| A stretch without a look inside one run (failed writes, a frozen machine, a clock set forward) was replayed as "read on time", and the heat-map showed sizes for it. Reproduced | A look after more than 15 s without one starts a new stretch with whole copies. Tests: the gap between runs, the gap inside one, writes that fail and recover |
| The Timeline and Fills replays carried the state of now: site verdict, login, session date, strategies of the last week from today | Not given in replay; strategies counted up to the moment. A place in the list after the moment no longer opens what came after it. Tests insert a later event and fill, which the old test did not have and so could not fail |
| Rebuilding a moment copied the whole view for each row of changes: 4 s of the Core's one thread for 20 scrub steps | Changes are applied in place on one copy (`applyTo`): 0.7 s for the same steps. The page now waits 150 ms after a change of moment before asking, so a drag is one question |
| Seven days do not fit under the 1 GiB cap on a busy estate: about 62 MB a day on the sample with positions moving; the auditor's estimate for ten times the instruments is two days | Not solved, made honest: the scrubber offers only what is still kept, Settings says "up to 7 days". The times of health readings no longer count as a change at every look. See "Not proved" |
| Tests that could not fail (lists at a moment; no test for the 400-row boundary, a failed write, an unreadable row) | Added; see the mutation run |
| A clock set back across a restart could put new rows before old ones | The first look of a run reads the last look written and writes nothing until the clock has passed it |
| A box naming a health check `constructor` would have hidden that site from the history | Such a key never enters a copy |
| A covered moment lasted 20 s after the last look; more than 2000 runs made the look-up pick an old one; a number passed as a venue name; more than 400 resting instruments became zeros | 15 s; newest runs first; a name needs a letter; the cut is said and a missing instrument is then a gap, not a zero |

**Interface**

| Finding | Done |
|---|---|
| For a moment the application was not running, the map drew the last state as healthy and moving; only the scrubber's pill said otherwise | The Core refuses the views of such a moment; the scrubber says so and offers the last look before it |
| A value read for one moment could stay on the page under the next (slow answers during Play, the estate of the previous replay on entering a second one) | A value for another moment is dropped after 1.2 s if the answer for the new one has not come; a load that is switched off forgets what it showed |
| Every change of moment re-asked everything, also what is always about now | Marked as such (`follows = false`); 150 ms of settling |
| The tooltip kept the words from when the pointer came in | It is made from the current drawing |
| Fills travelled again on "Back to now", after a hidden tab, at each scrub step | A fill travels only when it is new at the moment shown and the moment moved on by time passing |
| Dots kept moving when the Core stopped answering, and on a link whose reads all failed | Nothing moves on an estate answered more than 20 s ago, or where no read was answered |
| "No positions" for a P&L that was not read; "0 buys and 0 sells" where fills were not read; P&L without "old reading" | Said as not read or old |
| A Timeline time older than seven days led to a moment that is not kept | Such a time is text, not a button |
| The red-pixel check of the broken link could not fail (NY51's own colour is a red): it in fact counted fewer red pixels with the fault than without | It counts the exact fault colour before and after. Other steps were made to prove what their names say |
| Wording in replay ("Press Resume", "Now", "right now"); the map's description did not say it was the past | Fixed; "Ask about this" is not offered in replay |
| Relay and venue details opened only by a mouse click on the canvas | Buttons beside the map |
| The draft of "Ask about this" survived Lock; the display card showed this tab's last save; a duplicate key and a lost half-column in the pictures; the canvas was reallocated at each draw on a fractional pixel ratio | Fixed |

Left as they are, on purpose: the buttons say "10 s" (the pace is a constant); with a span shorter than
the moment's age the slider's thumb rests at the left edge; two bars of a seat with one instrument can
crowd their label.

## Not proved

- **The frame rate inside a Remote Desktop window.** Measured in headless Chromium in this seat's WSL.
  The owner's view is Edge under Remote Desktop, software-rendered: that needs a person looking at the
  legend of the map, which shows the frames a second it reaches. Settings offers 10, 15, 20 and 30.
- **The ten-second test with a real newcomer.** It is scripted (a link broken on purpose is named in
  three places and drawn in the fault colour within ten seconds). A person has not been timed.
- **"With a session running"** was measured with this Claude Code session running on the seat, not
  with six.
- **How many days fit.** The volume of history on the real estate is not known: it depends on how many
  positions and resting orders move at every look. If the scrubber reaches less than seven days back,
  the choices are a larger cap (`--db-cap-mb`), or writing the fast-moving views less often.
- **Replay across a restart of the Core** is covered by the store's tests and by reasoning, not by a test
  that restarts a Core over the same database file (the tests' database is in memory).
- Nothing was read from the estate for this iteration, so the relay reading and the cards were seen
  only on the invented sample. The metric names are those of the engine's source.

## State left

- Nothing is committed: all of iteration 5 is in the working tree on `main`.
- The Core runs again with `--live`, collection paused as it was (started after the port check; output in `var/app/serve.out`).
- The MarketMaking branch `ctrllogin-1215` (the `control.center` user) is merged up to master and
  pushed; the pull request is not opened (no GitHub login on this seat). Until it is merged and the
  hash is in each launch clone's root `.env` before a launch, no login is sent anywhere.
