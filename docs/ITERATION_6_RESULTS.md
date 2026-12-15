# Iteration 6 results: the Watcher and its incidents, the first diagnosis, the Development page

2026-12-15. Built, audited by two independent agents, fixed and validated offline. **Nothing of it was
run against the estate**, and it adds no read: the Watcher judges what the collectors already read, and
the Development page reads files on this PC.

## What was built

**The rules** (`core/src/watch/rules.ts`). Eighteen fixed conditions over the facts the live estate hands
out (`watchFacts()`): service down, build drift, build is not master (off by default), quoter dark, feed
stale, relay, presence, Guardian fired, cover halt, unhedged lot, order-rate hold, clock, critical
message, link down, reads failing, collection stopped itself, read-only login refused, no Claude account
has room. A rule is a pure function: no clock, no state, no AI. A finding is `firing`, `clear` or
`unknown`; `unknown` is what a rule says when the reading it rests on was not made or is old, and it
neither opens nor closes anything. A person can switch a rule off and set its limit inside fixed bounds.
Four rules of the design are not built, and the page says why: the application reads nothing they could
rest on (the CME registration, the CME and CFE budgets, the relay units on ny51 and RELAY SILENT, a Claude
login about to end).

**The Watcher** (`core/src/watch/watcher.ts`). Every five seconds it judges the rules. An incident opens
when its condition has held for the rule's time without a break, and closes when the condition has been
clear for 20 seconds. While a reading is old or collection is paused, an open incident stays open and
says since when it is not checked. A person can acknowledge an incident, add notes, and close it by hand;
one closed by hand is not opened again until its condition has cleared once, across a restart too.
Incidents are kept in the local database for 90 days after they close.

**The first diagnosis.** One answer of the AI with no tool (the one-shot form of iteration 3), on a
question the Watcher composes from the incident's own words, from evidence the Core gathers. It is text
kept with the incident. Nothing it says is carried out. A person asks for it on the incident's page; the
Watcher asks by itself only when a person switched that on in Settings (default off), for the chosen
severities, six times an hour at most.

**The pages.** Incidents (list, filters, one incident with what was read, the rule in words, what the rule
cannot see, notes, the diagnosis; "Ask about this" and "Open a development chat" prepare a message for a
person to send). An incident count in the top bar and on the rail, marks on the map and a strip under it,
"Follow new incidents", marks on the scrubber that lead to the moment an incident opened. The incidents
follow the scrubber: at a past moment the page shows which were open then, without what was done to them
afterwards. Settings has the rules, their limits, what is not watched and the diagnosis switch. The
`incidents` reading is on the menu of Ask and the chats (17 readings now).

**The Development page** (`core/src/local/repos.ts`). The two clones as their `.git` files say (branch,
head, where origin's master pointed at the last fetch, the branches of origin, when it was last
fetched), the build every service of every box reports beside master, the migrations in the clone by
file name, and the program records by month with a search. Git is not run and no file is followed
through a link.

## Decisions taken (owner's standing instruction: the best fit for this PC)

- **No pull requests, checks, pending migrations per site or gate report on the Development page.** Pull
  requests are on GitHub, which the application does not reach (D2) and this seat has no login for. The
  applied migrations are in a table the read role may not read. The page says each with its reason and
  shows branches and the clone's migrations instead. Reading applied migrations needs a grant in
  MarketMaking and a named read here.
- **Automatic first diagnosis is off** until the owner switches it on: it sends an incident's words and
  the Core's evidence to Anthropic and uses an account's limit.
- **"Build is not master" is off by default**: a box takes master only at a launch, so it would be open
  most days.
- **A box never reached since the Core started opens nothing** (ny5 from this PC): "service down", "link
  down" and "reads failing" are `unknown` for it. The cost: a box that is already down when the Core
  starts is "not read", not an incident, until it has answered once.
- **Hold and clear are times, not counts of readings.** For a reading made once a minute or less often
  (builds, the clock, the lots) one reading can span the whole hold.
- **A read the collector slowed down still counts as on time** while it arrives on its slowed schedule
  (once a minute at most). Otherwise no rule could hold for its time exactly when a box is in trouble.
- **The age of an unhedged lot is its age when it was read.** The lots are read once a minute, so a lot is
  flagged at the first reading that finds it older than the limit: up to a minute late, never on a
  reading that only got older.
- **TRADER counts as on for a seat only when the seat's own switch was read on**, and a blackout only when
  the schedule said whether it is in force. Where Sentinel does not say, "quoter dark" is not judged.

## Checks run

| Check | Result |
|---|---|
| `npm run check` (lint, every test, interface build) | lint clean; 299 of 299 tests (295 before the audit, 4 added for its findings); interface built |
| `npm run e2e` (browser, stand-in for Claude Code, the sample) | 39 of 39 steps, run again after the audit fixes |
| `node tools/bench/map.mjs` (the map with incident marks) | 30 frames a second at all three sizes; median frame gap 33.3 ms; Core 91 to 94 MB |
| `node tools/chat/real-check.mjs` (the real Claude Code, this seat's login) | 20 of 20 |
| `npm run status:replay`, `npm run collect -- --replay fixtures/live-sample.json`, `npm run ask:evidence` | 38 reads replayed; 235 reads replayed; 18 of 18 questions |
| Mutation run on the new code (about 140 deliberate faults in the rules, the Watcher, the facts, the incident store and the clone reader) | Finished on 2026-12-15, after the commit: 122 applied, 95 caught, 27 survived. What was done about the 27 is in `ITERATION_7_RESULTS.md` |

Every listening run was preceded by a machine-wide port check from Windows. The estate was not read.

## Audit findings and what was done

Two independent agents read the code after it was built: one the Core, one the interface. Neither found
a hard limit broken. What they found, and what was done:

**Core**

| # | Finding | Done |
|---|---|---|
| 1 | High. "Quoter dark" opened for a card that rests orders, when its instrument had no position, fill or allocation yet: resting was counted by the site's data, the card's owner by Sentinel's table | Resting is now any order of ours on the instrument at the site; the same fix in the map's cards. Test through the real readers |
| 2 | High. "Unhedged lot" fired on a reading that only got older (the age was recomputed every five seconds from a reading made once a minute) | The age is the age at the reading. Test: a lot ten seconds old, read once, never opens |
| 3 | Medium. A diagnosis asked on an incident closed more than two hours ago stayed "asked" for ever | Every awaited diagnosis is followed, whatever the incident's age, and given up after an hour |
| 4 | Medium. A read the collector slowed down made its reading "old", so incidents flapped between checked and not checked, and some rules could not open while a box was slow | On time includes the slowed schedule. Test: a service away for five minutes stays "checked" throughout |
| 5 | Medium. "Link down" opened late: every retry broke the hold | A failure lasts from its first moment until the link is up. Test through the collector's own hook |
| 6 | Medium. At a past moment the list counted later notes, and nothing said the application was not looking then | Notes are counted up to the moment; the answer carries `covered`, and the page says so. Whether an incident was being checked at that very moment is not kept: the page says "open at that moment" |
| 7 | Low. The hand-close was forgotten at a restart | Kept in a setting; tested across two restarts |
| 8 | Low. A clock set back lengthened a hold | The hold starts again; tested |
| 9 | Low. Evidence, notes and the question to the AI were cleaned like a chat only | Also like a line of an evidence card (addresses, host names, secrets); tested with a planted address, password and token |
| 10 | Low. A failed read at a start left two open rows for one condition | Duplicates are closed at a start, and an open row is taken up instead of opened twice; tested |
| 11 | Low. Notes past the 200th were kept but not shown | 200 notes at most |
| 12 | Low. A diagnosis over 40 000 characters was cut into unreadable JSON | Control characters are removed from an answer; a text that does not fit is not written |
| 13 | Nit. A user may be named `watcher` | The Watcher signs "the Watcher", which no user name can be |
| 14 | Hold and clear count time, not readings | Kept, and said (see Decisions) |
| 15 | "Not told" became false in five facts (the Guardian's heartbeat, the blackout schedule, the seat's TRADER switch, a build not read, the relay's clock) | Each is now "not judged" |
| 16 | "Collection stopped itself" could clear after a restart while the Core's own pause still held | The pause by the Core is itself the fact |
| 17 | Failed writes set flags all the same; one failing finding ended the round | Flags follow the write; each finding is handled by itself |
| 18, 19 | Growth of a list in memory; a nested branch not counted; an index error as a server error; user names in the `incidents` reading | Pruned; counted; caught; the reading says "a person" |

Not changed: incidents are not part of the over-cap deletion (90 days only); the marks of the scrubber are
the newest 400; `O_NOFOLLOW` guards the last part of a path (the paths are fixed in the source).

**Interface**

| Finding | Done |
|---|---|
| "No incident is open" was said while rules were not judged, the Core did not answer, or the Watcher had not run | One helper for every place: the top bar, the strip, the page and Settings say why what is shown may not be now, and how many findings were not judged |
| "Clear" on Settings for a rule that was not judged | The pills are counts of the last round: holds, not judged, clear, or "nothing judged" |
| "Nothing opens and nothing closes" while paused was not true of the two rules about this PC | Reworded |
| The prepared message for a chat could lose its end, where the question and "do not change or run anything" are | The evidence is cut, never the end |
| "Follow" jumped when the scrubber moved | Follow is about now only |
| A time in an incident led into replay where there is no scrubber, or to "now minus a few seconds" | It is a button only where the scrubber exists and the moment is not now |
| The records card opened on "other"; a branch could be linked to a README | Newest month first; only program records are linked |
| "Saved." hid the Watcher's state; the strip and the marks could disagree; later notes; small wording and accessibility points | Fixed |

Left as they are, and known: an incident about a seat or a venue of ny5 has no mark on the map (ny5 has
no seats drawn); marks that opened together overlap on the scrubber, where the Incidents page lists
them; a prepared question waits for the next chat of its kind that is opened; only the latest diagnosis
of an incident is kept.

## Not proved

- **No rule was proven on a recorded real event.** No recording of the estate exists on this PC. Each
  rule is proven on an invented event in the real shapes, read through the real readers
  (`watch.test.ts`). The design's condition for this iteration was a recorded past event.
- **No week of running.** Whether the rules produce incidents the operators object to can only be seen
  on the estate. The limits (60 s without a tick, 250 ms of relay lag, 60 s for a lot, 3 failing reads)
  are first guesses.
- **Whether Sentinel lists every seat** in its TRADER groups and blackout rows. Where it does not, "quoter
  dark" says "not judged" for that seat rather than guessing.
- **The first diagnosis on real data.** It was run with the stand-in in the browser test; the one-shot
  form itself was proven against the real Claude Code in iteration 3.
- **The map's frame rate under Remote Desktop**, as before: measured headless only.

## State left

- Iterations 5 and 6 are in the working tree, not committed.
- The Core runs on `127.0.0.1:46100` with `--live`, paused, as before this iteration.
- For the owner: decide whether automatic first diagnosis should be on; the read-only login is still not
  set (`npm run estate-login -- set aur|ny51`), so the four rules that need it say "not judged".
