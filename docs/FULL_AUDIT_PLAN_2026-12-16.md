# Full audit, 2026-12-16: coverage, implementation and integration plan

Every finding of the audit (`docs/FULL_AUDIT_2026-12-16.md`) is listed here once, with its state, where it
lives in the code, how it is implemented, what it touches, and how it is proven. 64 findings: 63 are
implemented in the working tree and pass the checks, part C included (the six that were open and the missing test); one (S17) is left as it is, with the reason. A review after the
implementation found fifteen more faults in the fixes themselves, all fixed: they are listed in the record. Part D is how the
whole of it reaches the running application.

Nothing in this plan relaxes a hard limit. Three findings tighten one (G7, G8, S5).

States: **Done** = implemented, tested, in the working tree, not yet committed. **Done (part C)** = was open when this plan was written, implemented since as part C describes.

## A. Coverage: every finding

### A1. The Guard, the links, the collector

| Id | Finding | State | Where | Implementation | Touches | Proof |
|---|---|---|---|---|---|---|
| G1 | A changed rate or a clock set back released a ten-minute hold (L4, R9) | Done | `collect/collector.ts`: `Slot.holdUntil`, `setRates`, `tick`, `finish` | A hold is its own time on the slot. `finish` sets it from the read's floor (`atLeastMs`, the down-site floor); a refused plan sets it to now + `PLAN_HOLD_MS`. `setRates` takes `max(holdUntil, …)`. The clock-back branch subtracts the step from the hold and never drops it | Every read with `atLeastMs` in `collect/live.ts` (error hold, fills without cursor, `carry-daily`), database plan refusals | `collect.test.ts` "a hold is not a rate…": a held read, a new rate at +70 s, no read for ten minutes, one read after |
| G2 | A link that flapped was reopened every 5 s for ever (C4) | Done | `collector.ts`: `SiteSlot.linkUpAt`, `LINK_STEADY_MS`, `linkLost`, `openLink` | The failure count is reset only when the link stayed up 60 s. Coming up records the time; it no longer clears the count | `link/manager.ts` is unchanged; the `link-down` rule sees the same phases | `collect.test.ts` "a link that comes up and falls again…": 300 s of flapping, at most 12 opens, a wait of 60 s or more |
| G3 | A database connect that hung never ended and blocked that site's reads | Done | `guard/pgwire.ts`: `guarded` | The time limit rejects the call itself (`Promise.race` with a rejecting timer) as well as closing the socket | `guard/dbread.ts` chain per site; collector slot no longer stays `running` | No test of its own: see C7 |
| G4 | A box read in flight outlived a pause and its answer was used (C5) | Done | `guard/boxread.ts`: `SshBoxRunner.stop`, `BoxRunner.stop?`, `BoxReader.pause`, `read` | The runner keeps its own ssh children and kills them on pause. `BoxReader` counts pauses: an answer that was out during one is logged as sent with nothing kept, and refused as `paused` | Only this seat's own ssh processes are ended (S6 holds). `collect/live.ts` pause path is unchanged: it already calls `box.pause()` | `boxread-link.test.ts` "a pause ends a box read that is out…" |
| G5 | A refusal counted as a good answer and showed as "ok" (C4) | Done | `collector.ts`: `finish(bad: boolean \| null)`, `failed`, `tasks` | `paused`, `too-soon`, `needs-login`, `closed` pass `null`: strikes, good count and `lastBad` are left alone. `tasks()` shows such a slot as `not asked` | Sites page table "What is read here"; `collectors` rule counts are unchanged (it counts `failing` and `backed off`) | Second half of the G1 test: a route that needs the login, never sent, is not `ok` |
| G6 | A clock set back held the login and the rate-limited routes | Done | `guard/guard.ts`: `decide` (`minIntervalMs`), `ensureLogin` | A last time in the future is treated as long ago; the login's `lastCallAt`/`nextAt` are pulled back to now | R6 back-off steps are unchanged for a clock that runs forward | Covered by `login.test.ts` staying green; no new case |
| G7 | Validators wider than meant | Done | `guard/routes.ts`: `RFC3339_Z`, `GROUP`, `book` on `/positions`, `/pnl/summary`, `/fills/today` | Real months, days, hours; the five seat groups by name; `book` is `required`, so C7 is enforced by the Guard and not by the plan alone | The plan in `collect/live.ts` already names a book everywhere; nothing else calls these routes | `collect.test.ts` and `guard.test.ts`: the three routes without a book are refused |
| G8 | The crude scrub missed generic tickers and roots outside a symbol field (L5) | Done | `guard/redact.ts`: `CRUDE_SYMBOL`, `ROOT_ALONE`, `isSymbolKey`, `walk` | `CL1`, `CL1 Comdty`, `CL Comdty` are crude symbols. A key whose name says symbol, ticker, underlier, root or product is a symbol key. The bare root as a map key, or beside a number in one tuple, is withheld. Two letters alone are not taken for crude | Every answer through `Guard.get`, box output, the knowledge index is unchanged (its own cleaner) | `redact.test.ts` "crude by its generic ticker…", with the negative case |
| G9 | A file unreadable for a moment forgot a refused password; the folder was not checked (R2, R6) | Done | `guard/guard.ts`: `ensureLogin`; `guard/credentials.ts`: `load` | `refusedFor` is no longer cleared in the "no password" branch. The folder must be a plain folder of this user, not writable by others | This PC's folder is mode 700 (looked at, not the file) | `login.test.ts` green; folder check has no case of its own |
| G10 | The login's log was written before its state | Done | `guard.ts`: `ensureLogin` | The retry and the refusal are recorded first, the log line after | Matters for `FileAccessLog` on a full disk (`estate-run.ts`) | Order only; existing tests |
| G11 | A forward under a box's alias in `~/.ssh/config` would ride along with a link (L2, L6) | Done (part C) | `link/manager.ts` | Part C1 | | |
| G12 | `since` of the audit messages is checked by form, not by recency | Done (part C) | `guard/routes.ts`, `guard.ts` | Part C2 | | |

### A2. Collection, the model, the history, the Watcher

| Id | Finding | State | Where | Implementation | Touches | Proof |
|---|---|---|---|---|---|---|
| W1 | A resting-orders list Meridian calls dead was judged as fresh (W3, H8) | Done | `collect/live.ts`: `workingNow`, `watchFacts`, `staleQuotedCount`, `cardsOf`, `seatsOf` | One helper returns the list only when it was read just now and `feedAlive` is not false. The Watcher's `working` is null otherwise, so `quoter-dark` and `feed-stale` say unknown; the map draws no cards | Estate map, Seats page reasons, two rules | `watch.test.ts` "a list Meridian calls dead is not a reading…": no `quoter-dark` at AUR after 200 s, `held` and `resting` null |
| W2 | "Not judged" counted a box that is never reached (W5) | Done | `watch/watcher.ts`: `facts`, `notReached`, `state` | The count is over findings of sites that were reached. `state()` also gives `judged` and `notReached`. The page says "n of m conditions not judged · NY5 not read" | `ui/src/App.tsx` chip, `ui/src/incidents.tsx` (`watchNote`, `noneOpen`), `api.ts` types | Same test: `notReached` is `['ny5']`, the count equals the unknown findings of the other sites |
| W3 | `login-refused` took "not tried" for "a password is set" | Done | `guard/guard.ts`: `hasPassword`; `live.ts`: `hasLoginPassword` | Existence is asked of the Guard (the architecture pin forbids `live.ts` reading the passwords itself) | `login-refused` rule; nothing shows the value | `architecture.test.ts` pin holds; `watch.test.ts` green |
| W4 | A Guardian session with no seat was invisible | Done | `live.ts`: `watchFacts`, `seatMore` | A session whose seat is null counts for every seat of its site | `presence`, `guardian-fired`, the `quoter-dark` exemption, Seats page | Existing Guardian cases green; no site-wide case in the sample (see D4) |
| W5 | Sites page showed old values as the present | Done | `live.ts`: `siteSummary`, `siteDetail`; `ui/src/pages/SitesPage.tsx`, `live.tsx` (`VO`) | New stamps `hostStamp`, `sessionStamp`, `dealerwebStamp`, `ecoStamp`, `pinsStamp`; each service row has `stale` | Replay: an old snapshot has no such field, and `VO` shows the value as it is then | Tour of `npm run e2e` |
| W6 | Fills marked old when only asked less often | Done | `live.ts`: `fillsStamp` | The stamp uses the slow rate while `fillsWhole` | Estate, Trading, Fills pages. A side effect found in testing: the site view no longer changes every few seconds for this reason | `history.test.ts` was resting on that flicker and now changes a real value |
| W7 | A watchdog that never heartbeated was "0 s ago" | Done | `collect/trading.ts`: `readGuardian` | A negative age is null | `presence` evidence line, Seats page | Reader only |
| W8a | A down site's health flipped between fresh and old at a quick rate | Done | `live.ts`: `watchFacts` (`stackDown`, `onTime`) | The 30 s down-site schedule counts as the schedule of the health tier | `service-down` can hold its 30 s during an outage | Existing "slowed read is still judged" case green |
| W8b | A failing read counts as on time while another read of its tier is slowed | Done (part C) | `collector.ts`, `live.ts` | Part C3 | | |
| W9 | Unhedged lots "0" when not read | Done | `live.ts`: `positions`; `ui/src/pages/TradingPage.tsx`, `SitesPage.tsx` | `unhedged` is null when not read; the pages say "not read"; the lots table says "showing 60 of N" | | Tour |
| W10 | After a cap cut, changes with no whole copy were kept (H7) | Done | `store/db.ts`: upkeep | After the oldest fifth goes, each view's changes older than its first whole copy go too | `history()` offers only what can be shown | `history.test.ts` green; the cap path has no new case |
| W11 | A minute of samples averaged in two parts | Done | `store/db.ts`: upkeep | The roll-up edge is on a whole minute | Charts only | |
| W12 | `quoter-dark` opened eleven times in one healthy day (from the live records) | Done | `watch/rules.ts` | Hold 30 s → 120 s | `CLAUDE.md` rule list; a card dark for longer still opens | `watch.test.ts` event case with the new hold; the sample case runs 180 s |

### A3. The interface server, the chats, the accounts, the readings

| Id | Finding | State | Where | Implementation | Touches | Proof |
|---|---|---|---|---|---|---|
| S1 | A question or diagnosis went to an account whose login ended | Done | `local/ask.ts`: `askAccount` | `login.state !== 'ended'` in the filter | Watcher diagnoses, the one-shot Ask | `ask.test.ts` extended |
| S2 | A 5-hour refusal was erased by a report with no session line | Done (narrower) | `local/accounts.ts`: `noteCheck` | A full reading (100 %) whose reset is ahead is kept; any other figure is still cleared by such a report, because "not reported" must replace an older partial figure | `recommend`, `fit`, automatic roll-over | `ai.test.ts` extended |
| S3 | `changes` against now hid the "old" marks and called itself fresh (A7, K4) | Done | `ask/engine.ts` | Marks are stripped only for comparing; the stamp is the worst of the now-side; it is always-fresh only when `to` is given | Desk commands `handover`, `incident` | `ai.test.ts` "a past moment…" extended |
| S4 | `fills`, `timeline`, `activity` answered for a moment not looked at (K10) | Done | `engine.ts`: `gather` | `replay.covered === false` is refused with the words of the other readings | | Same test |
| S5 | The Core's deny check missed quoted or split commands (K3) | Done | `local/chat.ts`: `asked` | The tested copy has backslash-newline removed and quotes and backslashes stripped; any tool with a string `command` is tested. What the person sees is unchanged | `config/workbench-settings.json` patterns are unchanged | `chat.test.ts` "audit of 2026-12-16…" |
| S6 | Static files followed a link | Done | `local/server.ts`: `file` | `lstat` plain file only; real path under the real root | | `local-server.test.ts` with two links |
| S7 | A message sent while a process was ending was lost | Done | `chat.ts`: `send` | It waits for the exit and launches again | Idle close, effort, account, stop | Same chat test |
| S8 | A refusal message and answers went on unscrubbed (K6) | Done | `chat.ts`: `permit` | Both pass through the scrub | | Same |
| S9 | A check for one account joined a round that had passed it | Done | `local/sessions.ts`: `checkAccounts` | It joins only if the round has not started that account; else one waiting round runs after it. Still one account at a time (I7b) | "Check now", the exit of a login terminal | `ask.test.ts` new case |
| S10 | A chat started on an account whose login ended | Done | `chat.ts`: `launch`, `create`, the `account` action | Refused with 409 "log in again"; the fallback prefers a login that stands | Accounts page, roll-over note | Same chat test |
| S11 | A new chat's title was stored unscrubbed (K6) | Done | `chat.ts`: `create` | Scrubbed before `cleanTitle` | | Same |
| S12 | A `CLAUDE.md` above the desk folder would brief every trading chat (K2, K9) | Done | `chat.ts`: `launch` | Refused when one is found up to the accounts root | The home folder's own files are not looked at | Same |
| S12b | The Ask folder has the same exposure | Done (part C) | `local/sessions.ts`: `ask` | Part C6 | | |
| S13 | Figures nested under a crude name in a tool input were kept | Done | `chat.ts`: `clean` | The flag goes down the recursion | | Same |
| S14 | A roll-over at shutdown could start a process after the stop | Done | `chat.ts`: `stopped`, `launch`, `stopAll` | Refused once stopping | | Same |
| S15 | Chat search changed the words and hid a failure | Done | `server.ts` `/api/chats/search`; `chat.ts`: `search`; `ui/src/api.ts`, `ChatPage.tsx` | `q` is read as text (1 to 80), split on spaces, matched as typed; an error is shown | | `chat.test.ts` "the search of the chats…" |
| S16 | A reset time can be an hour off on the day the clocks change | Done (part C) | `accounts.ts`: `parseReset` | Part C4 | | |
| S17 | An account never read sorts first for a recommendation | Left as it is | `accounts.ts`: `recommend` | Part C5 | | |

### A4. The interface

| Id | Finding | State | Where | Implementation | Proof |
|---|---|---|---|---|---|
| U0 | Map: tiny dashed boxes read as broken letters; soft text; no redraw on font load or scale change | Done | `ui/src/EstateMap.tsx`: `columns`, `PANEL`, `scaled`, `sharp` | Solid bars for cards that quote or are held, a count in words for those that are off; an opaque layer; a redraw on `document.fonts` and on a change of resolution | Tour; `run.mjs` red-pixel step adjusted |
| U1 | An old health reading shown green | Done | `EstatePage.tsx`, `SitesPage.tsx` | `stale` → the `off` look and "(old)" | Tour |
| U2 | Totals of zero for a site never read | Done | `TradingPage.tsx`, `TradingVisual.tsx` | Shown only when the positions have a stamp | Tour |
| U3 | Values with no age | Done | `SeatsPage.tsx`, `EstatePage.tsx`, `EstateMap.tsx`, `SitesPage.tsx` | Each wrapped in `V` with its stamp; "feeds alive" only on a fresh quoting reading | Tour |
| U4 | An account never read showed "0 %" | Done | `App.tsx`, `ChatPage.tsx`, `Chat.tsx`, `WorkbenchPage.tsx` | `pct()`: "no reading" | Tour |
| U5 | One page error blanked everything | Done | `App.tsx`: `ErrorBoundary` | Around the page area; reset on a change of page; optional fields of old snapshots guarded | Build; no case that throws on purpose |
| U6 | "Loading…" beside an error | Done | `TradingMore.tsx`, `ReferencePage.tsx`, `SettingsPage.tsx`, Accounts | Hidden when the load failed | |
| U7 | Chat search (page side of S15) | Done | `api.ts`, `ChatPage.tsx` | | e2e search step |
| U8 | Accounts row overflowed between 821 and 1017 px | Done | `styles.css` | Two columns from 821 px, four from 1040 px | Tour at 1024; no tour at 960 (see D4) |
| U9 | Ribbon on fractions of a pixel | Done | `TradingVisual.tsx` | Whole-pixel columns and heights | Tour picture looked at |
| U10 | Skyline cut its last groups; labels could overlap | Done | `TradingVisual.tsx` | The chart grows to fit and scrolls; a group is as wide as its label | Tour |
| U11 | A reason only in a tooltip | Done | `SeatsPage.tsx`, `live.tsx` (`PartHead`), `App.tsx` | Said in words beside the pill | |
| U12 | A switch not read shown as "off" | Done | `live.tsx` (`tri`), `TradingMore.tsx`, `ReferencePage.tsx` | Three-way | |
| U13 | Unhedged lots table cut without a word | Done | `SitesPage.tsx` | "showing 60 of N" | |
| U14 | Mono weights not bundled | Done | `main.tsx`, `styles.css`, `Term.tsx`, `EstateMap.tsx` | Weight 600 is bundled (already installed, no new dependency); 700 is not used | Build |
| U15 | "Nothing matches" where nothing was read | Done | `TradingPage.tsx`, `TimelinePage.tsx` | Every site listed with "not read" and its error | |
| U16 | Smaller breaks: 22 px heading, 14 px gap, stretched scrubber track, swallowed errors | Done | `styles.css`, `SettingsPage.tsx`, `Scrubber.tsx`, `AccountsPage.tsx`, `Chat.tsx` | 18 px; 16 px; real width; errors shown | Tour, e2e scrubber step |
| U17 | Skyline bars ten pixels tall | Done | `styles.css`: `div.bar` | The gauge rule no longer matches a chart's `rect.bar` | Tour picture looked at |

### A5. Checks and tools

| Id | Finding | State | Implementation |
|---|---|---|---|
| T1 | The real check judged "thinking is shown" on one turn | Done | `tools/chat/real-check.mjs` looks at both chats before it |
| T2 | Both check tools left the history of temporary chats under this login | Done | They remove their own project folders at the end |
| T3 | Three evaluation questions demanded a reading for an answer the briefing holds | Done | `tools/chat/eval.mjs`: those three accept an answer without one |

## B. Integration: how the fixed parts fit together

1. **Contracts between the Core and the page.** New fields are optional on the page (`api.ts`), because a
   replayed snapshot written before today does not hold them: `services[].stale`, the five new stamps,
   `unhedged: null`, `judged`, `notReached`. A page shows the value as it is when its stamp is absent (`VO`).
   No field was renamed or removed, so an old page against a new Core, or the reverse during a restart, works.
2. **The history.** Views grew by a few fields. The first snapshot after the restart is a whole copy for each
   view (a new run always starts with whole copies), so no change row is applied onto an older shape.
3. **The Watcher after the restart.** Open incidents are read back from the database and adopted. With the
   longer hold a `quoter-dark` that was open stays open until its condition clears; none is reopened early.
4. **The collector's states.** "not asked" now also means "the Guard would not send it". The `collectors`
   rule counts only `failing` and `backed off`, so its meaning does not move.
5. **The deny check.** It only ever refuses more. A command that was put to a person and is now refused by
   the Core is one that matched a deny rule once its quotes were removed.
6. **Documents.** `CLAUDE.md` carries C4, C7, the rule list and a paragraph of what the audit settled;
   `docs/FULL_AUDIT_2026-12-16.md` is the record.

## C. The six open findings and the missing test: implementation plan

State on 2026-12-16: C1, C2, C3, C4, C6 and C7 are implemented as written below. C5 was tried and taken back: see C5.

Each is small. Recommended order: C6, C3, C4, C2, C7, C1, then C5 after the owner's word.

### C1. G11: forwards from `~/.ssh/config` (recommended: check at link open)

- **What:** before a link is opened, ask ssh what it would do for the alias and refuse the link if the answer
  holds a forward or a remote command that the application did not give.
- **How:** in `link/manager.ts`, a function `aliasProblem(alias)` runs `ssh -G <alias>` (it prints the
  effective settings and connects to nothing) through the same runner the manager already has, and looks for
  `localforward`, `remoteforward`, `dynamicforward`, `remotecommand`, `proxycommand` lines. Any of them → the
  link is not opened and its detail says "this seat's ssh settings add a forward for <alias>".
- **Integrates with:** `collector.openLink` (a failed open with a reason, retried on the growing waits), the
  `link-down` rule (its evidence line carries the reason), `architecture.test.ts` (the manager still starts
  one program, ssh).
- **Test:** `boxread-link.test.ts` with a stand-in runner: a clean answer opens; an answer with a
  `localforward` line does not, and no forward command is started.
- **Decision for the owner:** this refuses a link on a settings file the application does not own. The
  alternative (a settings file of the application's own, `-F`) would need the boxes' addresses in a file of
  this repository's making, which the rules forbid.

### C2. G12: `since` by recency

- **How:** a query rule gets an optional `recentMs`. In `decide()` (`guard/guard.ts`), after the form check,
  a value under such a rule must be a time between `now − recentMs` and `now + 60 s`; otherwise `bad-query`.
  `/audit/messages` declares `recentMs: 24 h` (the collector asks from its last cursor or ten minutes back).
- **Integrates with:** `collect/live.ts` messages task: after a pause longer than a day its cursor is older
  than allowed, so the task must clamp its `since` to `now − 24 h`. That is one line there, and its test.
- **Test:** `guard.test.ts`: a `since` of last year is refused; `collect.test.ts`: after a long pause the
  first request is sent with the clamped value.

### C3. W8b: "on time" by the read's own period

- **How:** `Collector.tasks()` adds `periodMs = max(interval, floor)` to each row. In `watchFacts`, `onTime`
  takes the task id of the reading (each `Piece` is filled by one task: the id is passed where `val(...)` is
  called) and compares the age with that task's own period plus 10 s, instead of the largest slowed interval
  of the tier.
- **Integrates with:** nothing outside `watchFacts`; the pages keep their own three-rates rule.
- **Test:** `watch.test.ts`: two reads of one tier, one slowed, the other stopped: the stopped one is unknown
  after its own period, not after the slowed one's.

### C4. S16: reset time on a clock-change day

- **How:** `parseReset` works out the zone's offset at its first guess of the instant, then again at the
  corrected instant, and uses the second (two passes of `Intl.DateTimeFormat` with the named zone).
- **Test:** `ai.test.ts`: "resets Mar 14, 3am (America/Los_Angeles)" and "Nov 7, 1am" in a year where those
  are change days.

### C5. S17: an account whose usage was never read (owner's decision)

**Outcome:** left as it is (the alternative below). The recommended change broke five tests that hold "never read counts
as unused" as a decision, and it was taken back.

- **Recommended:** an account with no reading sorts after every account that has a reading and room, and
  asking for a recommendation while one has no reading starts a check of it (`checkAccounts(id)`: free, about a
  second). So it is never first on a guess, and it gets a reading within seconds.
- **Where:** `accounts.ts` `recommend`, `fit`; `server.ts` `accountsView`.
- **Alternative:** leave as it is (a fresh account is tried first). Since the usage report is read for every
  connected account at start and every fifteen minutes, "never read" is now a short state either way.

### C6. S12b: the Ask folder

- **How:** move the check of S12 into one function, `briefedFromAbove(dir, root)`, in `local/accounts.ts`, and
  call it from `ChatHost.launch` and from `SessionHost.ask` and the two account-check runs. A hit refuses the
  run with the same words.
- **Test:** `ask.test.ts`: a `CLAUDE.md` in the accounts root, a question is refused and nothing is started.

### C7. G3: a test for the hanging connection

- **How:** `PgSession` takes an optional socket factory in its options (default `new Socket()`). The test
  gives one whose `connect` never calls back, and expects `connect()` to reject with `timeout` within the
  limit and a following read on the same site to run.
- **Integrates with:** `architecture.test.ts` pins that `pgwire.ts` imports `node:net` and nothing else: the
  factory is a parameter, not an import.

## D. Rollout

1. **Commit and push** to `main` (one commit: the map fix, the audit fixes, the two documents). Waiting for
   the owner's word.
2. **Restart.** Close the application's window, use the desktop launcher. It builds the Core and the
   interface when their source is newer, checks the ports machine-wide, and stays paused if it was paused.
3. **First five minutes on the live estate, to look at:**
   - The top bar: "n of m conditions not judged · NY5 not read". Settings → Watcher shows which rules the
     remaining ones are; before the restart eight of them were not NY5 and could not be told from the code alone.
   - Sites → AUR and NY51: no read "ok" that needs the login when the login is down; Dealerweb, calendar and
     pins with their age.
   - Estate map: bars and "n off" above the seats; sharp letters on the Remote Desktop screen.
   - Trading → P&L skyline: full bars.
   - Access log: no new refusal by the Guard (`bad-query`) on positions, P&L or fills. If one shows, a caller
     without a book exists that the code reading did not find.
4. **The first week:**
   - `quoter-dark`: how often it opens at two minutes. Still noisy → the next step is to judge a seat with
     other cards quoting as a lower severity, which is a design change of the rule, not a number.
   - Whether NY51 runs a site-wide Guardian session (W4): the Seats page of NY51 shows a watchdog for each seat
     if so.
   - The Accounts page at a half-screen window (about 960 px), which the tour does not cover.
5. Part C is in the same change (see its state above).

## E. Checks at the time of writing

After part C and the review's fixes: `npm run check`: clean, 339 of 339. `E2E_PORT=46140 npm run e2e`: 41 of 41. `node tools/chat/real-check.mjs`:
27 of 27. Thirteen evaluation questions: 13 of 13. None of it ran against the live estate.
