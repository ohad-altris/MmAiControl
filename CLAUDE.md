# MM AI Control Center

A read-only control room for the market-making estate, run only from its own dedicated seat on
AUR-TRADER-01 (Windows user `mm_control`, WSL distro `Ubuntu-24.04`, Linux user `mm_control`). It
shows the state of the three boxes and the seats, answers operators' questions with evidence, and
hosts Claude Code sessions for development. It never acts on production.

The project moved here from the Israel control PC on 2026-12-14; `docs/HANDOVER_2026-12-14.md` is the
record of that move. The full design is `docs/design/index.html` (its desktop shell, 3D scene and
hardware sections are superseded: see the handover, section 5). The estate reference
`docs/CONTROL_PC_CONNECTIVITY_REFERENCE_2026-12-14.md` is kept local and is not on this PC; until the
owner copies it in, use `docs/operations/infrastructure_connectivity_reference_2026-09-30.md` in the
MarketMaking clone. Do not push either into this repository.

## This PC is a live seat PC

AUR-TRADER-01 carries the four live AUR seats (`MM`, `SP_SECTORS`, `Credit_Futures`, `Roll`), the
simulator seat, the AUR launch clone, the seat tunnel, the Scribe hub and four Guardian watchdogs. A
wrong command here stops quotes. On this PC, never:

| # | Never | Why |
|---|---|---|
| S1 | Run `wsl --shutdown`, `wsl --terminate` or `wsl --update`, for any distro and any reason | It took every AUR seat dark for 8 minutes on 2026-10-20 |
| S2 | Listen on a seat port. Check a port is free machine-wide (from Windows) before listening on it | Windows loopback is shared by every user, and WSL relays each distro's `127.0.0.1` listeners onto it |
| S3 | Touch the MM distro, its tunnel, its bridge sshd (`127.0.0.1:2223`), `/home/MM/projects/MarketMaking`, `/opt/scribe`, or the boot tasks `AURSeatBoot` / `AURSeatBootStartup` | The seats' lifeline and the launch source of truth |
| S4 | Log on, log off, disconnect or lock a seat's Windows user | A seat is judged present by its Remote Desktop session; losing it trips the dead-man |
| S5 | Run `op_scripts/deploy.sh`, `full_cycle.sh`, a tunnel script or a launch icon; or build from `~/Dev/MarketMaking` for a launch | That clone is for reading and pull requests only |
| S6 | Start, stop or restart a process that is not this seat's own | Includes the Guardians, the notify sender, Scribe, anything in another user's session |
| S7 | Copy or commit `AUR-TRADER-01_BUILD_GUIDE.md`, a root `.env`, `~/.dxoeg` or any key | They hold credentials |
| S8 | Reboot the PC or change its Windows settings | It reboots by itself every Sunday at 23:59 Israel time |

The application's own ports (46100 for the interface, 46180–46395 for the lanes) are visible to every
Windows user of this PC. The interface must have a login before it is left running. Before the first
listen of a run, confirm the range is free from Windows:
`netstat -ano | findstr "LISTENING" | findstr ":46"`.

## Hard limits

These are enforced in code by the Guard (`core/src/guard/`) and pinned by tests. A change that needs
one of them relaxed is a design decision for the owner, not a code change.

| # | The application never | Enforced by |
|---|---|---|
| L1 | Sends anything but GET to a box. One exception since iteration 4 (owner's design decision): the read-only login's own two calls to Sentinel, `POST /api/auth/login` and `/api/auth/refresh` | `guard/transport.ts` has `get` and `login` and nothing else; `login` takes one of those two paths on a Sentinel lane and no other; `architecture.test.ts` |
| L2 | Opens Conduit's or Oracle's socket (ports 9090, 9200, 9201) | No lane exists for them (`sites.ts`); no socket client in the code; a link is not opened when ssh's own settings for the alias (`ssh -G`, which connects nowhere) add a forward or a remote command, or cannot be asked (`settingsProblem` in `link/manager.ts`) |
| L3 | Calls a GET that changes state: Meridian `/orders/outstanding` and `/orders/outstanding/:id`, Pulse `/dte/probe`, Pulse report downloads, Sentinel `/quoters/:id/templates` | `guard/routes.ts`: only the allow-list is sent; the never-list names these |
| L4 | Sends a malformed or unauthenticated GET to Sentinel (a failed one writes an audit row) | Parameters and required query keys validated before sending; a route that needs the login is refused (`needs-login`) while there is no valid token, never sent without one; a Sentinel route that answered an error is not asked again for 10 minutes |
| L5 | Stores, shows, logs or forwards a NYMEX crude price | `guard/redact.ts` scrubs every answer before anything else sees it. One crude name in a list takes the list and the object around it; the one exception is a top-level field a route declares to be a list of instrument keys and nothing else (`keyLists` in `guard/routes.ts`, after its handler was read): there the crude keys alone are taken out. Only Sentinel `/seat-groups` (`shared`) declares one |
| L6 | Runs `deploy.sh`, `full_cycle.sh`, a seat tunnel script, or binds a seat port | `.claude/settings.json` deny rules; `config/workbench-settings.json` for the application's sessions and chats (pinned by `deny-rules.test.ts`; it also refuses ssh, scp, sftp and rsync to a box); the application's ports are 46100–46399 only |
| L7 | Runs a free command on a box, or a free statement on its database | `guard/boxread.ts`: a fixed list of read commands chosen by name; `guard/dbread.ts`: a fixed list of SELECTs chosen by name |
| L8 | Opens Remote Desktop as a seat user | There is no such feature |
| L9 | Acts on the estate for an AI | A Claude Code chat or session works on this PC only, inside this seat's deny rules and a person's approval. Towards the estate the application gives it the Core's own read-only readings and nothing else; what should be done there is described for a person |

Also binding on every session in this repository:

- Never start, stop or restart a process on a box or a seat PC. Never send a power command to a BMC.
- Never `wsl --shutdown` or `--terminate` any distro on a seat PC, this one included.
- A seat PC (`aur-trader-01`, `ny-trader-01`) is never a target of the application's reads.
- Do not copy a root `.env`, `~/.dxoeg` or any credential file into this repository or onto this PC.
- No estate address is written in source. Use the ssh aliases (`aur`, `ny51`, `ny5`) and the lanes.

## The interface server (since iteration 1)

The Core serves the interface on `127.0.0.1:46100` (`core/src/local/`). These are as binding as the
hard limits above, and `architecture.test.ts` and `local-server.test.ts` pin them:

| # | The interface server never | Enforced by |
|---|---|---|
| I1 | Listens on anything but `127.0.0.1`, or on a port outside 46100–46179 | `local/server.ts` is the only listener; the port range is checked at start |
| I2 | Starts when the port is taken anywhere on this PC, or when Windows could not be asked | `local/portcheck.ts`, called by `cli/serve.ts` |
| I3 | Answers anything but its own page, the login call and the hello call (name, version, whether a user exists) without a valid session. One route is not for a person: `/mcp` answers the Claude Code process of a running chat, by the token made for that process, and a page or a login token gets nothing from it | `local/server.ts`; the tests try every route without one |
| I4 | Opens the terminal channel without the right Host, the right Origin and a valid session in the first message. Host and Origin are `127.0.0.1:<port>` only: `localhost` is refused, because it can also mean `::1`, where this server does not listen | `local/server.ts`, `local/ws.ts` |
| I5 | Keeps a login alive by polling or by what a terminal sends: only a person's key press or click extends it; idle 30 minutes, 12 hours at most | `local/auth.ts`; terminal input does not count, the page reports activity itself |
| I6 | Puts the session token in a cookie or a URL | Header only: cookies on 127.0.0.1 are shared by every port of the machine |
| I7 | Starts any program but Claude Code, anywhere but the two repositories, an account's connect folder, the empty Ask folder or the desk folder of the trading chats, without the deny rules, or beyond the cap (a terminal session, a connect terminal and a running chat each count) | `local/sessions.ts`, `local/pty.ts`, `local/chat.ts`, `local/proc.ts` |
| I7b | Runs any short command of Claude Code but the two of an account check (since 2026-12-16): `auth status --json`, and `-p /usage` with no tool, no MCP server, no history and the seat's rules, in the empty Ask folder, in the short environment. One account at a time, each run ended after 20 s; when the Core starts, every fifteen minutes, when a login terminal ends and on a person's "Check now". The usage report sends nothing to a model and uses none of the allowance (measured on this seat: no tokens, cost 0, about a second). These runs are not counted under the cap | `checkOne`, `probe`, `checkAccounts` in `local/sessions.ts`; `architecture.test.ts` pins both argument lists and that there are two |
| I8 | Passes the Core's environment to a session | A fixed list of variables in `local/sessions.ts` |
| I9 | Moves a terminal session to another account by itself, or a chat whose account a person chose. A chat set to "automatic" is moved by the application, between turns or after a turn the account's limit refused, to the account with the most room, and every move is written into the chat (owner's decision of 2026-12-15) | `continueOn` is called only from a person's click; `local/chat.ts` (`send`, `rollOver`, `move`) |
| I10 | Reads a login file beyond its plan name, or sends any part of one to the page. What the page knows of a login beyond that is what Claude Code itself prints (`claude auth status`): whether it stands, the day it ends and the plan tier. The mail address and the organisation in that answer are never taken | `local/accounts.ts` (`plan`, `parseAuthStatus`); `chat.test.ts` plants both in the stand-in's answer and searches the page's data for them |
| I11 | Reaches the estate except through the live estate (`collect/live.ts`), whose every read goes through the Guard | `architecture.test.ts` limits what `local/` may import |
| I12 | Loads anything from outside this PC into the page | Fonts and scripts are built in; the security policy allows `'self'` only, plus inline styles and `data:` images, which load nothing |

## Collection (since iteration 2)

Nothing is read unless the Core is started with `--replay <fixture>` or `--live`. With `--live` the
collectors (`core/src/collect/`) read the two reachable boxes again and again, at fixed rates, until a
person presses "Pause all collection". These bind every change to them:

| # | Collection never | Enforced by |
|---|---|---|
| C1 | Reaches a box except by `Guard.get`, the four named box reads and the two named database reads | `collector.ts` is handed a Guard, a BoxReader and a DbReader and nothing else; `architecture.test.ts` |
| C2 | Asks for anything outside the plan in `collect/live.ts` (`plan()`) | `collect.test.ts` pins the list of reads; a new read is a new line there, after the route was checked for side effects |
| C3 | Asks more often than a tier's lower bound (`RATE_BOUNDS`), whatever a person sets | `cleanRates`; the engine's metrics port serves one caller at a time, so `metrics` is never under 10 s |
| C4 | Keeps hammering a box that is slow or down | Three slow or failed answers halve a read's rate, down to once a minute; a site where nothing answers gets health only, every 30 s; a failed link is retried after 5 s, then up to 5 min, and a link that fell again within a minute of coming up keeps its growing waits. A hold (ten minutes after an error of Sentinel, a refused plan) is kept apart from the rate: a changed rate or a clock set back does not release it (`holdUntil`) |
| C5 | Reads while paused, or starts reading again by itself | Pause stops the schedule, makes the Guard and the box reader refuse, and closes every link in the same call; it is kept in the database, so a restart of the Core stays paused |
| C9 | Makes a read it cannot log | A failed write to the database pauses collection in the name of the Core; a database file that cannot be opened is put aside and collection starts paused |
| C6 | Keeps or shows a market price (bid, ask, mid, mark, last) | `collect/model.ts` copies named fields only. The desk has not ruled whether showing them is a display use (READONLYROLE-1204, section 8). The desk's own fill and order prices are kept. Nor a figure a reference price can be worked out of: the realised P&L of the legs of an OTC deal, the total of a credit group that holds one symbol. A name from a box (a kind, a severity, a symbol) that is not a name is dropped, so a number cannot pass as one (`collect/trading.ts`) |
| C7 | Asks for the whole desk without naming it | Meridian answers an unlabeled caller for the MM book only: positions, P&L and fills are asked with `book=physical`, and the Guard refuses the three routes without a book (`required` in `guard/routes.ts`) |
| C8 | Lets its history grow without bound | `store/db.ts`: a time per table and a size cap (1 GiB unless `--db-cap-mb`); the boxes remain the record |

The database is `var/app/control.db`. It can be deleted when the Core is stopped; only history and the
pause and rate settings are lost. A real recording (`npm run collect -- --live --record <file>`) holds
the desk's positions and fills, and market prices as the boxes sent them: keep it under `var/`, which git ignores, and never commit it. The
fixture in the repository, `fixtures/live-sample.json`, is invented data in the real shapes
(`npm run sample` writes it).

## History and replay (since iteration 5)

Every ten seconds the Core writes down what each estate view says, as changes (`collect/history.ts`,
tables `snapshot` and `snapshot_run`). The time scrubber shows a moment again from that. The map moves
(reads on a link, books on the relay, a fill on its way to a seat). These bind every change:

| # | History, replay and the moving map never | Enforced by |
|---|---|---|
| H1 | Read the estate to write the history or to show a moment: the history is made of the views the Core already holds | `snapshot()` and `replay()` in `collect/live.ts` call no Guard, box or database read; `history.ts` is functions over plain values |
| H2 | Show a view of a moment from the model of now | `replay()` builds from the store only. The lists (fills, timeline, access log) end at the moment; the state of a site or a login beside them is not given for another moment |
| H3 | Show a state of the estate for a moment nobody was looking at | A look counts for 15 s. Between two runs, or inside one (failed writes, a frozen machine, a clock set forward), the views are refused ("the application was not looking at that moment") and the heat-map shows a gap; the scrubber offers the last look before it |
| H4 | Show a moment wrong rather than not at all | A row that cannot be read or does not fit hides its moment (`isOps`, `applyTo` throw); a clock behind rows already written writes nothing |
| H5 | Keep in the history what a view may not hold | The history is the views (C6, L5, R3 apply to them); `history.test.ts` searches every row and every replayed view for the planted price, crude, account, host and token |
| H6 | Take a moment on a route that is not a view of the estate, or one that is not a whole number inside the kept days | `REPLAYED` and `at` in `local/server.ts`; `moment()` |
| H7 | Grow without bound | Seven days at most; whole copies every six hours, after 400 rows of changes or 100 kB; over the database cap the history gives its oldest fifth first, and `history()` then offers only what is still kept |
| H8 | Draw market data on the map, the skyline, the heat-map or the quote ribbon | The heat-map is the desk's own resting size (`resting()`); a fill on the map has no price (`pulses()`); market depth is not read. The quote ribbon (iteration 7, `ribbon()`) is the desk's own quantity on each side and its own fills by time, side and quantity: it has no price axis and no price, not a fill's either, and a strategy that is not a plain name is left out. A list Meridian calls dead (`feed_alive` false) is an old reading (`workingStamp`): a gap, not a quote. An instrument the Guard withholds is said to be withheld, never drawn as zero |
| H9 | Move for a reason other than a reading: nothing moves on a link that is down, paused or whose reads all failed, on a relay that was not read, or on a page the Core stopped answering 20 s ago; a fill travels once, when it is new at the moment shown | `drawMotion` and `EstateMap` in `ui/src/EstateMap.tsx` |
| H10 | Draw faster than the rate set (30 frames a second at most), or at all while the page is hidden, the map is off screen, movement is off or the browser asks for reduced motion | `EstateMap.tsx`; the states are a second canvas, drawn only when a reading changes |

## The desktop launcher (since iteration 7)

The shortcut "MM AI Control Center" on the desktop of the Windows user `mm_control` runs `wsl.exe -d Ubuntu-24.04 … bash
tools/launcher/start.sh`. It starts one program, this application's Core (`serve --live`), only when the hello call on
46100 is not answered by this application, and opens `http://127.0.0.1:46100/` in the default browser. Before it starts the Core it builds the Core and the interface again when their source is newer than the build, so it always runs the code as it stands; when a Core started before the latest change of the code is still running, it says so and how to get the latest (close that window, use the launcher again): it stops nothing itself. The Core makes its
own machine-wide port check and stays paused if it was left paused. The Core runs in the launcher's window: closing the
window stops the application and nothing else. The launcher stops nothing, registers nothing with Windows, and never
names another distro or user (S1 to S8 hold). `install.sh` writes two files of this user: the shortcut and its icon under
`%LOCALAPPDATA%\MmAiControl`.

A page that follows the scrubber says so in the bar at the bottom ("Replay · this page shows …: not now");
a page that is always about now (chats, accounts, knowledge, settings) says that instead. The top bar and
the pause button are always about now. "Ask about this" is not offered in replay: a chat reads the estate
as it is now.

## The Watcher and the Development page (since iteration 6)

The Watcher (`core/src/watch/`) judges fixed rules over what the Core already read, every five seconds, and
keeps incidents in the local database (tables `incident`, `incident_note`). It detects and tells. The
Development page shows what this PC knows about the code without leaving the PC. These bind every change:

| # | The Watcher and the Development page never | Enforced by |
|---|---|---|
| W1 | Reach a box, open a socket, start a program or change collection: the Watcher is handed the facts and its own part of the store, and nothing else | `watchFacts()` and `watchStore()` in `collect/live.ts`; `architecture.test.ts` pins the imports of `watch/` and the two calls it makes of the live estate |
| W2 | Let an AI decide what is an incident: a rule is a fixed condition in the source (`RULES` in `watch/rules.ts`), a pure function with no clock and no state | `evaluate`; `architecture.test.ts`; a person can switch a rule off and set its limit inside its bounds, nothing more (`cleanRuleSetting`) |
| W3 | Open or close an incident on a reading that is old, was never made, or while nothing is read: a finding is `firing`, `clear` or `unknown`, and only the first two act | Each fact carries whether it is on time (`onTime` in `watchFacts()`: within three of its tier's rates, or, for a read the collector slowed down, within its slowed schedule); paused or no source makes every finding about the estate `unknown`; an open incident then stays open and says since when it is not checked (`unknownSince`). "No incident is open" is never said alone: the pages say beside it when the Watcher is not judging, has not judged for half a minute, or how many findings were not judged (`watchNote`, `noneOpen` in `ui/src/incidents.tsx`) |
| W4 | Open on a blip or close on one good read: a condition holds for the rule's time without a break before it opens, and is clear for 20 s of fresh readings before it closes | `holdMs`, `CLEAR_MS` in `watch/watcher.ts`. Both are times, not counts of readings; a clock set back starts a hold again. The age of an unhedged lot is its age when it was read, so a reading that only gets older opens nothing; a link failure lasts from its first moment until the link is up, whatever the retries in between (`linkFailed` in `collect/live.ts`) |
| W5 | Open an incident for a box that was never reached since the Core started (ny5 from this PC): that is "not read", not news | `reached` in the facts; `service-down`, `link-down` and `collectors` are `unknown` for such a site |
| W6 | Re-open what a person closed by hand while its condition still holds, or forget an open incident at a restart | `muted` until the condition has cleared once, kept in the setting `watch.muted` so that it holds across a restart; open incidents are read back from the database at start, and what the database already holds open is taken up, never opened twice (`adopt`, `judge`) |
| W7 | Put a price in an incident: the words of a finding are names, counts, times and builds. A lot is a count and an age, a message its type and seat, never its text | The makers in `rules.ts`; the words are cleaned like a line of an evidence card (`safeLine`) before they are kept and again before a question leaves the PC, because the words of a link or of a fault come from programs; `watch.test.ts` refuses a decimal figure in any finding and searches every incident of the sample for the planted price, crude, account, host and token |
| W8 | Ask the AI by itself unless a person switched that on in Settings (default off), more than six times an hour, or in any form but the one-shot answer with no tool (A1) | `DIAGNOSIS_DEFAULT`, `AUTO_PER_HOUR`, `want` in `watcher.ts`; the question is composed by the Watcher from the incident's own words |
| W9 | Carry out, send or schedule anything a diagnosis says (L9, A4): it is text kept with the incident, scrubbed like a chat (`scrubChat`), shown as text | `followDiagnoses`; `ui/src/Markdown.tsx` |
| W10 | Keep a person's note unscrubbed (`scrubChat`, then `safeLine` line by line), longer than 1000 characters as written, or more than 200 on one incident | `note` in `watcher.ts` |
| W11 | Show an incident of a moment with what happened to it afterwards: in replay the close, the acknowledgement, the notes and the answer of a diagnosis that came later are left out, and nothing can be done to it | `view`, `item`, `list` with `at`; the words of an incident are those of the last time it was seen and the page says so (`wordsAt`). Whether an incident was being checked at that very moment is not kept: the page says "open at that moment", and says when the application was not looking then (`replay.covered`) |
| W12 | Keep incidents without bound | A closed incident and its notes go after 90 days (`RETENTION.incidentMs`); at most 20 lines of evidence of 300 characters; a diagnosis of 12 000 characters; an awaited diagnosis is collected whenever its answer comes and given up after an hour |
| D1 | Run git or any program for the Development page, follow a link, or write into a clone | `local/repos.ts`: files opened once with no-follow, up to a fixed size; a branch or file name that is not a plain name is left out |
| D2 | Reach GitHub or anything outside this PC and the lanes: pull requests, their checks, the migrations a box has applied and the gate reports are not read, and the page says so with the reason | `development()` in `local/server.ts` (`notRead`) |

The rules (id, severity, hold): `service-down` high 30 s, `build-drift` medium 60 s, `build-behind` low 60 s
(off until a person wants it: a box takes master only at a launch), `quoter-dark` high 2 min (it opened eleven times on single cards in one healthy day at 30 s), `feed-stale` high
30 s (limit 60 s without a tick), `relay` high 30 s (limit 250 ms), `presence` critical 20 s, `guardian-fired`
high at once, `cover-halt` critical 10 s, `naked-lot` high at once (limit: read open 60 s after it was opened; only lots opened in the day before the reading: Meridian lists a lot open until someone closes it, and the older ones are a backlog counted on the Sites page, `unhedgedFact`), `tps-hold` medium 30 s,
`clock` high 60 s, `critical-message` critical at once (ten minutes), `link-down` high 30 s, `collectors`
medium 60 s (limit 3 reads), `core-fault` critical at once, `login-refused` medium 60 s, `accounts` low 5 min, `claude-login` medium 5 min (limit 7 days: Claude Code says the login of a connected account ended, or ends within the limit; counts and days, no account name).
Not watched, because nothing the application reads could carry it (`NOT_WATCHED`): the CME registration, the
CME message and CFE fee budgets, the relay units on ny51 and RELAY SILENT.

No recording of a real past event exists (the estate was never read from this PC), so each rule is proven in
`watch.test.ts` on an invented event in the real shapes: the sample is read through the real readers, the
answer of a "box" is changed in the middle of the run, and the incident must open after its hold and close
after the answer went back. What the audit of iteration 6 found is proven the same way (a card that rests orders
before its first fill, a lot whose reading only gets older, a link that retries, a read the collector slowed
down). The design's other condition (a week of running with no false incident the
operators object to) can only be met on the estate.

## The read-only login and the database reads (since iteration 4)

The application logs in to each site's Sentinel as the fixed user `control.center` (role `readonly`:
Sentinel and Meridian refuse it everything but GET) and reads two fixed statements from each box's
database as the role `control_read` (its own role since 2026-12-15: `ai_read` is Oracle's, with Oracle's password and far wider grants; migration 176 of MarketMaking creates it with no password). Until a person has set a password for a site, nothing of this is
sent there and the pages say "not read". These bind every change:

| # | The login and the database reads never | Enforced by |
|---|---|---|
| R1 | Take a user name, a role or a database name from anywhere but the source (`sites.ts`) | `CONTROL_USER`, `DB_USER`, `DB_NAME`; nothing reads them from a file or an argument |
| R2 | Keep a password anywhere but the private file `~/.config/mm-ai-control/estate-login.json` (mode 600, a plain file of this user, in a private folder), or take one as an argument | `guard/credentials.ts`; `npm run estate-login` asks for it on the terminal; a file with another mode, owner or a link is refused and the page says why |
| R3 | Write, show, log or record a password or a token | The token lives in the Guard's memory only; the access log, the database, the views, the fixtures and every error text are checked for both by `login.test.ts` and `trading.test.ts` |
| R4 | Send the token anywhere but on a route marked `needsToken`, to the site that issued it, on a Sentinel or Meridian lane of this PC | `Guard.get`; `transport.ts` (`assertToken`, `TOKEN_LANES`, no redirects) |
| R5 | Keep a token whose role is not `readonly`, or one with less than ten minutes to live (this PC's clock ahead of the box's) | `guard.ts`: such a login is dropped and reported as a problem; a token is renewed two hours before its end, or at half its life when that is sooner |
| R6 | Send a password Sentinel refused a second time, or try a login more often than every 30 s (then 60, 120, 300, 600 s; 90 s after a 429) | `guard.ts`; a refusal that arrives during a pause is remembered too; Sentinel's limiter allows five failures a minute. The memory is the Core's: a restart tries a refused password once more |
| R7 | Log in where Sentinel is not known to be up, or while collection is paused | `loginTick` in `collect/live.ts`: health 200 within 90 s, link up, not paused |
| R8 | Speak to a database in clear text or MD5, or believe a server that cannot prove it knows the password | `guard/pgwire.ts`: SCRAM-SHA-256 (or trust) only, the server's signature is checked |
| R9 | Run a statement that is not on the list, that writes, that names a denied table, that reads a large table whole, or that may run longer than 5 s | `guard/dbread.ts`: the runner sends only the exact text of an entry of `DB_QUERIES` (`isListed`; `assertStatement` checks the shape of the list itself), in a read-only transaction that is always rolled back, after the plan was asked and accepted (`planProblem`), with a limit in the statement and on the rows. A refused plan is asked again after ten minutes, not every minute |
| R10 | Send a database password the server refused a second time, or give a password up for anything but a refusal | `DbReader.usable`; only the server's own "wrong password" or "not allowed" (28P01, 28000) counts: a database that is starting, full, or not the database is a failure that is tried again |
| R11 | Open a lane to a box's database for a site whose database password nobody set | `link/manager.ts` (`withDatabase`, asked when a link is opened); `collect/live.ts` opens a site's link again when its database password is set or removed. The lane is on this PC's loopback, where every Windows user of this PC can reach it: whether the box's database trusts its own loopback without a password is to be checked on the box before a database password is set here |
| R12 | Run a database read, or keep a session, after a pause | `PgDbRunner` counts its closes: a read that waited its turn or was still connecting when the pause came ends there; what did reach the box is logged as sent |

The client of the database is the application's own (`guard/pgwire.ts`, about 300 lines over
`node:net`), so the login adds no dependency. The lane of the database is 46x95 (`postgres` in
`sites.ts`): the box's own loopback port, through the same ssh forward as the other lanes, and only
when R11 allows it.

What is read with the login is the list `PLAN_LOGIN` in `collect.test.ts`; a route is on it only
after its handler in the MarketMaking source was read for side effects. Still never asked, login or
not: Meridian's two outstanding-order lists, Pulse `/dte/probe` and report downloads, Sentinel
`/quoters/:id/templates`. Sentinel `/quoters` and `/quoters/:id` are not asked either: the names are
in `/quoters/configs`, and the plain list comes back emptied by the non-display scrub at AUR.

## Chats: Claude Code in the page (since 2026-12-15)

The owner decided on 2026-12-15 that the AI of this application is Claude Code itself, with everything
it has (tools, agents, skills, commands), on the five subscription accounts, default model Fable, shown
step by step as its own editor window shows it. The Ask page is a trading chat; the Workbench page is a
development chat; the Terminal page is Claude Code in a terminal, as before. These bind every change:

| # | A chat never | Enforced by |
|---|---|---|
| K1 | Is anything but Claude Code, started with the fixed arguments and the short environment, in a repository (development) or the desk folder (trading) | `launch` in `local/chat.ts`; `architecture.test.ts` pins the two lines |
| K2 | Runs without this seat's deny rules, or in a mode that skips approval. A trading chat asks a person before it runs or writes anything (`manual` or `plan`); a development chat may also accept edits or use Claude Code's auto mode | `PERMISSIONS` in `local/chat.ts`; the deny rules are given to every chat and session as a private copy outside both repositories (`~/.claude-accounts/seat-rules.json`, written at each start from `config/workbench-settings.json`), and no chat starts when the copy no longer says what the Core read; a trading chat does not start when the desk folder holds a `CLAUDE.md`, a `.claude` folder or an `.mcp.json`. Two things Claude Code does without asking, in any mode (seen with the real one on 2026-12-16): it writes notes into its own memory folder, and it runs a shell command it judges to be read-only (`cat`, `ls`). The memory is shown on the Memory page (K13) |
| K3 | Puts a shell command that matches a deny rule to a person: the Core refuses it itself | `asked` in `local/chat.ts`, with the rules of `config/workbench-settings.json` as patterns (`denyPatterns`: the fixed parts of a rule, in order) |
| K4 | Reaches the estate through the application except by the readings of the fixed menu (`TOOLS` in `ask/engine.ts`), made from the views the Core already holds, cleaned like an evidence card, marked old when they are, and logged with the chat (`var/app/estate-tools.jsonl`) | `local/mcp.ts`, `reading` in `ask/engine.ts` |
| K5 | Gets those readings without the token of its own running process; the token is in a private file, never an argument, and ends with the process | `local/chat.ts`, `tools()` in `local/server.ts` |
| K6 | Keeps, shows or forwards a line that names crude oil with a number | `scrubChat` over every text, tool input (also while it is being written), tool result, agent description and title the Core stores or sends to the page, over what a person writes before it goes to Claude Code, and over the query in the tools log. It is a pattern match on a line, the line under a name and the rows of a table; what Claude Code reads by its own tools and sends to Anthropic does not pass through it |
| K7 | Keeps "always allow" anywhere but in the chat itself, accepts a suggestion that widens the mode beyond accepting edits, or one that adds a folder | `asked` in `local/chat.ts` |
| K8 | Is rendered as HTML | `ui/src/Markdown.tsx` and `ui/src/Chat.tsx` build elements from text |
| K9 | Starts with a briefing that is not the fixed text of the source, or on an effort outside the three offered (standard, high, maximum; a desk chat starts on standard, a development chat on high) | `BRIEF` in `local/brief.ts` (no value of the estate is put into it); `EFFORTS` and the action `effort` in `local/chat.ts`; `architecture.test.ts`, `chat.test.ts` |
| K10 | Gets a reading of the past from the model of now, or a reading of now for a moment it asked for and that cannot be given: a moment is one UTC form, a reading that is always about now refuses one, and a moment the application did not look at is refused (H2, H3) | `moment`, `parseRequest`, `AT_TOOLS` and `then()` in `ask/engine.ts` (`live.replay`); the header of such a reading says `PAST MOMENT`; `ai.test.ts` |
| K11 | Reads more of a record than the index holds, or by anything but the number a passage gave: never a path | `document` in `ask/engine.ts` (`knowledge.doc`) |
| K12 | Gets its desk commands and agents from anywhere but the plain files of `config/desk/`, copied at each start into the accounts' shared folder (never into the desk folder: K2 stands) | `installDesk` in `local/accounts.ts`: a link, a large file or a name that is not plain is left out |
| K13 | Shows what the desk chats remember as anything but scrubbed text, or removes a remembered file except by a person's click and its plain name | `deskMemory`, `forgetDeskMemory` in `local/accounts.ts`; `/api/desk/memory` in `local/server.ts` |
| K14 | Says what an answer rests on from anything but the headings of the readings the Core itself gave in that turn | `sources` in `local/chat.ts` (the tool results of `mcp__estate__*`, by `SOURCE_HEAD`); the page shows them under the turn |

What the application does not control: Claude Code in a chat or a terminal runs as this seat's user. It
can read the clones and, once a person approves a command (or in a development chat's auto mode), run
it. The deny rules and the approval are the restraint there, not the Guard. What a chat sends to
Anthropic, through the account's own login, is what the person writes and whatever Claude Code reads.

The thinking of the model is shown (owner's decision of 2026-12-16): the seat's rules file carries `showThinkingSummaries`, so
Claude Code sends the summary of its thinking: in a chat the page shows it as text, scrubbed like the rest; in a terminal session
Claude Code prints "Thought for N s" and opens the text with Ctrl+O. The estate readings are loaded when a chat starts (`alwaysLoad` in the chat's own MCP file): measured with the real
Claude Code on 2026-12-16, a chat otherwise spends a step on looking them up.

Remote Control: a terminal session is started with `--remote-control` unless the person unticks it, so
the Claude app of the same account (a phone) can follow and drive it. Claude Code connects outwards for
it; nothing listens on this PC. The application's own pages are not reachable from a phone (I1).

## Ask and Knowledge (since iteration 3)

The one-shot answer of iteration 3 (one headless run with no tool, from evidence the Core gathers,
checked before it is shown) is still in the Core and tested, but no page uses it since the chats: it
is the form for an answer nobody is there to approve (the Watcher of iteration 6). Its readings are
the same menu the chats use as tools. These bind every change to it:

| # | Ask and Knowledge never | Enforced by |
|---|---|---|
| A1 | Give the AI a tool, an MCP server, a slash command, a repository to stand in, or a session that is kept | `SessionHost.ask` in `local/sessions.ts`: fixed arguments (`--tools ""`, `--strict-mcp-config`, `--disable-slash-commands`, `--no-session-persistence`, `--safe-mode`, the deny rules), an empty folder, a prompt file that is a plain private file with one name; neither a question nor an account check starts when the Ask folder, or a folder above it up to the accounts' root, holds a `CLAUDE.md`, a `.claude` or an `.mcp.json` (`askFolderProblem` in `local/accounts.ts`); `architecture.test.ts` pins the two lines |
| A2 | Make a reading that is not on the menu (`TOOLS` in `ask/engine.ts`), whoever asks for it | `parseRequest` and `gather`; a request from the AI outside the menu is refused and logged with the question |
| A3 | Reach a box for a question | The engine sees only the views of `collect/live.ts` and the index; `architecture.test.ts` lists the calls it may make |
| A4 | Execute, send or schedule anything an answer says (hard limit L9) | A prepared action is text on the page; the engine can start one thing, the run it is handed, in one place |
| A5 | Show the AI's account of a reading as evidence | The cards are built by the Core before the AI runs; a mark like `[E2]` is checked against them and a mark with no card is flagged |
| A6 | Send or show a crude price, a market price, an address, an internal host name or a secret | `safeLine` over every card line and `safeLines` over the answer; the views hold no market price (C6); the index is cleaned when it is built (`cleanLines`: a line, and what only its neighbours show: a key, a table, a value on the next line). It is a pattern match: it prefers withholding a line to showing it |
| A7 | Present an old reading as fresh | Each card carries the time of its oldest reading and is old if any figure on it is; an old figure says so beside it; a card that leaves rows out says so; while collection is paused every live card is marked old and the answer is flagged |
| A8 | Make a reading for a question that is not kept with it | `calls` on the item, shown on the page; the last 100 questions of 30 days are kept in `var/app/ask-history.json` |
| A9 | Run two questions at once, more than 30 an hour, on an account a session is using, or beyond the session cap | `ask/engine.ts`, `local/ask.ts`, `SessionHost.ask` |
| A10 | Index a file whose name says credentials or connectivity, a file with a second name, or one whose name cleaning would change; follow a link, run a program (git included), or write into a clone | `store/knowledge.ts`: a file is opened once, for reading, without following a link; a line that looks like a secret, or names crude with a number, is replaced before it is stored |

What a question sends to Anthropic, through the account's own login: the question and the evidence
cards shown under the answer (positions, P&L, the desk's own fills, service states, passages of
records). Nothing else, and never a market or crude price. Whether that is acceptable for live data is
the owner's decision D2 of the design; the Ask page says it beside the Ask button.

References (since 2026-12-16). At each start the Core writes four kinds of reference into `var/app/references/generated/`
from the MarketMaking clone, by fixed rules and with no AI (`store/references.ts`): the alert catalogue, the quoter parameter
dictionary, the database table guide and the list of each service's routes. Each source file is opened once, without following a
link; nothing is run. They are indexed as the kind `reference`, cleaned like every indexed line, together with the two written
references of `docs/knowledge/` (the glossary and the P&L definitions: drafts, each entry with its source, not yet confirmed by
the desk). The `glossary` reading searches the references first. A search word of the desk also finds its other names
(`ALIAS_SETS` in `store/knowledge.ts`: a pair only when both mean the same in this estate).

The index is `var/app/knowledge.db` and can be deleted at any time: the next start builds it again
from the files (about 400 documents in a few seconds, then only what changed, every ten minutes).
Indexed: program records, operations runbooks, playbooks, support notes, the skills, four code
registries of Nexus, the architecture and spec documents, both `CLAUDE.md` files and this repository's
`docs/`. Left out on purpose: audits, plans, source code other than the four registries, and any file
named for credentials, secrets, tokens or connectivity.

## This PC's resources

AUR-TRADER-01 has 2 x Xeon Gold 5218 (64 logical processors) and 256 GB, shared with the live seats.
This seat's WSL is capped by `C:\Users\mm_control\.wslconfig` (48 GB, 16 processors, 8 GB swap; it
applies from this user's next WSL start, which is never forced). Windows are software-rendered under
Remote Desktop, which is how the owner views the application.

- Visuals are 2D canvas and SVG, capped at 30 frames a second and stopped when hidden. No WebGL,
  three.js or 3D unless the owner decides otherwise after a measurement on this PC.
- No compiled desktop shell. The Core serves the interface on this PC's loopback, behind a login.
- Node 24 (`.nvmrc`). The local database is the SQLite built into Node (`node:sqlite`), so it adds
  no dependency.
- No runtime dependency without a reason written beside it. There is one: `node-pty`, the
  pseudo-terminal behind a Workbench session (`core/src/local/pty.ts`). The interface's libraries
  (React, xterm.js, fonts) are build-time: they are bundled into `ui/dist/` and the Core serves files.
- An account's state (since 2026-12-16) is what Claude Code says, not that a login file exists: `connected` is the file, `login`
  is Claude Code's own answer (`ok`, `ended`, `unknown`), and an account whose login ended is neither recommended nor given a chat.
  Usage comes from three places and the newest reading of each window counts: the status line of a terminal session, the limits a
  chat is told in its stream, and Claude Code's own usage report. Only the report names the weekly limit of a single model
  (Fable has its own): `recommend` and `fit` take the model, and an automatic chat goes to the account with the most room for its
  model. A report that gives no 5-hour figure is shown as "not reported" (the report of a Max login that had been in use for hours gave none on 2026-12-16), never as zero and never as "no window open": why Claude Code leaves it out is not known. The report is
  text for people: `parseUsageReport` and `parseReset` take only lines in the form seen on 2026-12-16 and give nothing otherwise.
- At most six Claude Code processes at once (`--cap`, 1 to 8): terminal sessions and running chats
  together. A chat nobody has used for 20 minutes gives its place back and reopens at the next message.
  Measured here on 2026-12-15: a chat process holds about 150 MB after its first turns, and a session that has
  run for 15 hours about 250 MB, so six is under 2 GB of this seat's 48 GB.
- Apex or Nexus may be built here for reading and testing, never as a launch source.
- `ny5` is not reachable from this PC (no route on 2026-12-14); the status shows it as "not read".
- Measured budgets are in `docs/ITERATION_0_RESULTS.md`. Run `npm run budget` to measure again.
- What iteration 1 built, proved and left unproven is in `docs/ITERATION_1_RESULTS.md`; iteration 2
  (collectors, database, estate pages) is in `docs/ITERATION_2_RESULTS.md`; iteration 3 (Ask and
  Knowledge) is in `docs/ITERATION_3_RESULTS.md`; the chats are in `docs/ITERATION_3B_RESULTS.md`;
  iteration 4 (the read-only login, the trading views, Reference, Timeline) is in
  `docs/ITERATION_4_RESULTS.md`; iteration 5 (the moving map, the time scrubber and replay, the P&L
  skyline, the heat-map of our own resting size) is in `docs/ITERATION_5_RESULTS.md`; iteration 6 (the Watcher and its incidents, the first
  diagnosis, the Development page) is in `docs/ITERATION_6_RESULTS.md`; iteration 7 (the quote ribbon, the audit of every page for layout,
  wiring and accessibility, the desktop launcher, and what of the plan was left out and why) is in `docs/ITERATION_7_RESULTS.md`. The AI enhancement of
  2026-12-16 (thinking shown, the briefing and the form of an answer, 25 readings with past moments, the references, the desk
  commands, memory, what an answer rests on) is in `docs/AI_ENHANCEMENT_RESULTS_2026-12-16.md`; its plan is `docs/AI_ENHANCEMENT_PLAN_2026-12-16.md`. The full audit of 2026-12-16 (every area read, the
  running application's own records, what was fixed and what was left) is in `docs/FULL_AUDIT_2026-12-16.md`. The interface change of 2026-12-18 (room for the answers: drawers, focus view, every page) is in `docs/UI_FOCUS_RESULTS_2026-12-18.md`; its plan is `docs/UI_FOCUS_PLAN_2026-12-18.md`.

## Layout

```
core/src/sites.ts            sites, services, lane ports, non-display instrument ids
core/src/guard/routes.ts     ALLOW (everything that may be sent) and NEVER (named dangers)
core/src/guard/guard.ts      decide() and Guard.get(): the only HTTP read path
core/src/guard/transport.ts  the only fetch; GET, 127.0.0.1, lane ports, no redirects
core/src/guard/redact.ts     non-display scrub
core/src/guard/boxread.ts    named ssh reads
core/src/guard/credentials.ts the private password file of the read-only login (read, check, write)
core/src/guard/pgwire.ts     the application's own PostgreSQL client: SCRAM-SHA-256, extended query, limits
core/src/guard/dbread.ts     named database reads: the list, the plan check, the read-only transaction
core/src/guard/access-log.ts every read tried, sent or refused (var/access-log/)
core/src/link/manager.ts     ssh forwards for the lanes
core/src/fixtures/fixture.ts record and replay
core/src/estate.ts           estate status collector
core/src/estate-run.ts       one status run, live or replay (the status command uses it)
core/src/collect/collector.ts the schedule: tiers, rates, back-off, pause; owns no way to reach a box
core/src/collect/model.ts    readers from an answer to the live model; no market price is kept
core/src/collect/trading.ts  readers for what the login opens: TRADER, blackout, Guardian, hunters, rolls, VolBot, configurations, carry, messages
core/src/collect/live.ts     the plan (every read and its tier), the model, the views the interface reads; the history of the views and a moment shown again
core/src/collect/history.ts  the history behind the scrubber: a view made small, the changes between two, a moment rebuilt; reaches nothing
core/src/store/db.ts         the local database (node:sqlite): access log, samples, fills, events, settings, the history of the views, the incidents and their notes; retention and cap
core/src/store/knowledge.ts  the knowledge index (FTS5): which files, how a line is cleaned, search
core/src/store/references.ts the generated references: alert catalogue, parameter dictionary, table guide, route lists; from files of the clone, by fixed rules
core/src/ask/engine.ts       Ask: the menu of readings, evidence cards, the prompt, checking the answer; starts nothing itself
core/src/watch/rules.ts      the Watcher's rules: fixed conditions over the facts, each finding firing, clear or unknown; pure
core/src/watch/watcher.ts    the Watcher: incidents (open after a hold, close after 20 clear seconds), what a person does to one, the first diagnosis, the views
core/src/local/server.ts     the interface server: the only listener; API, static files, terminal channel
core/src/local/auth.ts       application users, login throttle, sessions
core/src/local/ws.ts         server side of the browser's terminal channel
core/src/local/accounts.ts   the five Claude account folders, usage readings, the recommendation
core/src/local/sessions.ts   session host: Claude Code in a pseudo-terminal; stop, resume, continue; the headless run of a question
core/src/local/brief.ts      the briefing of a chat: the rules, the primer of the estate and the form of an answer; fixed text
core/src/local/chat.ts       chat host: Claude Code in its streaming form; the transcript, approvals, accounts, roll-over
core/src/local/proc.ts       the pipe behind a chat (node:child_process spawn, one program, no shell)
core/src/local/mcp.ts        the estate tools of a chat: the menu of readings, served to Claude Code
core/src/local/repos.ts      the Development page's reading of the two clones, from their files; git is not run
core/src/local/ask.ts        which account a question runs under
core/src/local/pty.ts        node-pty adapter (the one runtime dependency)
core/src/local/portcheck.ts  asks Windows which ports are listening, machine-wide
core/src/cli/                commands: estate-status, serve, user, collect, estate-login
core/test/                   tests (node:test)
config/workbench-settings.json  deny rules given to every Workbench session
config/desk/                 the desk commands (skills) and agents of the trading chats, copied for the accounts at each start
docs/knowledge/              the written references: glossary, P&L definitions (drafts until the desk confirms them)
ui/                          the interface (React, Vite); built to ui/dist/ and served by the Core
tools/e2e/                   browser end-to-end proof and a stand-in for Claude Code; its last steps walk every page at three widths (var/e2e/tour/)
tools/launcher/              the desktop launcher: start.sh (starts the Core if needed, opens the browser), install.sh (writes the shortcut)
tools/ask/                   the acceptance questions and the evidence the Core gathers for each (no AI)
tools/chat/                  a check of the chats against the real Claude Code, on this seat's own login; eval.mjs is the evaluation set (forty desk questions, the six desk commands), judged by fixed checks
tools/fixtures/              writes fixtures/live-sample.json (invented data in the real shapes)
fixtures/                    baseline.json: health and builds of the real estate on 2026-12-14; live-sample.json: invented
tools/bench/                 resource and canvas measurements; map.mjs measures the real estate map
tools/probes/                account and seat probes that need a person
```

## Commands

```bash
npm test                  # build and run every test; offline
npm run lint              # ESLint over the Core, the interface and the tools; no warning is allowed
npm run check             # lint, every test, and the interface build: run it before a commit
npm run status:replay     # estate status from the recorded baseline; offline
npm run status            # LIVE: health and build of the three boxes, through the Guard (after npm run build)
npm run status -- --record var/fixtures/<name>.json   # a real recording: under var/, never committed
npm run budget            # measure memory and canvas frame time on this PC
node tools/bench/map.mjs  # the real map against the sample: frames a second, frame gaps, cost of the page and the Core (listens on 46130)
npm run build:ui          # type-check and build the interface into ui/dist/
npm run user -- set <name>   # create an application user or change its password (typed, never an argument)
npm run estate-login -- set <site>      # the read-only login's password for aur, ny51 or ny5 (typed, never an argument)
npm run estate-login -- set-db <site>   # the database read role's password for a site
npm run estate-login -- list            # which sites have one; never the value.  remove <site> takes both away
npm run serve             # the interface on http://127.0.0.1:46100/ ; nothing is read
npm run serve -- --replay fixtures/live-sample.json   # the estate pages from the invented sample
npm run serve -- --live   # LIVE: the collectors read the estate until a person pauses them
npm run collect -- --replay fixtures/live-sample.json   # the collectors without the interface; offline
npm run collect -- --live --seconds 25   # LIVE: about 200 reads, then a summary and every link closed
npm run e2e               # browser end-to-end proof with a stand-in for Claude Code; offline. Pictures of every page at 1440, 1024 and 390 px go to var/e2e/tour/
E2E_PORT=46140 npm run e2e   # the same on another port of 46100–46179, while the application itself runs on 46100
bash tools/launcher/install.sh   # writes the shortcut "MM AI Control Center" on this user's Windows desktop (--remove takes it away)
npm run ask:evidence      # the acceptance questions and the cards the Core gathers for each; no AI, offline
npm run serve -- --model <name>   # the model a new chat starts with: fable (default), opus, sonnet, haiku
node tools/chat/real-check.mjs    # the chats against the real Claude Code: this seat's own login, a few short messages, invented estate data
node tools/chat/eval.mjs          # the evaluation set on the real Claude Code: forty desk questions (--desk: the six desk commands; --model fable; --only 1,5; --dist <another build>); listens on 46165
```

`npm run serve`, `npm run e2e`, `npm run budget`, `tools/bench/map.mjs`, `tools/chat/real-check.mjs`, `tools/chat/eval.mjs` and the server tests listen in 46100–46179 for as
long as they run. `serve` checks the port machine-wide by itself. Before the others, check from
Linux with PowerShell (`Get-NetTCPConnection -State Listen`, see `docs/ITERATION_0_RESULTS.md`).

`npm run status` makes about 38 read-only requests and takes about 5 seconds. It opens its own ssh
forwards and closes them when it ends. Do not run it, or `collect --live`, while `serve --live` is
collecting: the lanes are already held by the Core, so the second program refuses to open its own.

`serve --live` makes about 480 reads a minute at the default rates (about 240 per box) without the
login, and about 650 with it (about 325 per box): measured on the sample on 2026-12-15, not on the estate. It refuses
to start when a lane port is already in use on this PC.

## Working rules

- All development is on `main`. No other branches.
- To let the application read something new: add the route to `ALLOW` with validators for every
  parameter and query key, add a test, and check the route in the MarketMaking source for side
  effects first. Never widen a validator to "anything".
- A new way to reach the estate (a client, a socket, a process) belongs in the Guard, or it does not
  get written. `architecture.test.ts` fails otherwise.
- Tests run offline against fixtures. Only `npm run status`, `npm run collect -- --live` and
  `npm run serve -- --live` touch the estate.
- To let collection read something new: first the route into `ALLOW` as above, then one line in
  `plan()` with its tier, a narrow reader in `model.ts`, and the line in `collect.test.ts`.
- A route that needs the login is marked `needsToken` in `ALLOW` and listed in `PLAN_LOGIN`; its reader goes
  in `collect/trading.ts` and copies named fields only. A new database read is a name in `DB_QUERIES` with
  named columns, a row limit and a cursor, after the table's size and indexes were looked at; never `SELECT *`.
- Never print, log or commit `~/.config/mm-ai-control/estate-login.json`, and never put a password of the
  estate on a command line.
- The account folders are `~/.claude-accounts/a1..a5`. They hold the company's logins: never copy,
  commit, print or open a `.credentials.json`, and never make one of them this working session's folder.
- What the live audit of 2026-12-15 settled (`docs/LIVE_AUDIT_2026-12-15.md`): a box this PC never reached since the Core started is
  "not reachable" (grey, dotted), never "link failed"; a read that is not asked is not a read that is late; "stale feeds" means
  instruments our orders rest on with stale market data (`staleFeeds`), and the engine's count of quiet instruments is a count
  (`quietFeeds`), never an alarm; the Hunters, Rolls and VolBot pages list every configured card and mark one the engine has not
  reported on (`frame: false`) instead of giving it a state; the Guard keeps the body of an error answer only for a health route
  whose 503 has the shape of its 200 (`errorBody` in `guard/routes.ts`), scrubbed like any answer; a lot with instrument 0 keeps no
  price; a clock status file its probe stopped writing (five minutes) says nothing about the clock. The end-to-end run writes its own
  copy of the invented sample dated for the run (`SAMPLE_NOW`, `SAMPLE_OUT` of `tools/fixtures/make-sample.mjs`).
- What the full audit of 2026-12-16 settled (`docs/FULL_AUDIT_2026-12-16.md`): a resting-orders list Meridian calls dead is not a reading for the Watcher or the map (`workingNow`); the count "not judged" is of the sites that are read, and a box never reached is named beside it (`notReached`); a refusal by the Guard is neither a failure nor a good answer of a read; a Guardian session that names no seat counts for every seat of its site, but only where no session of the site names one (`seatSessions`), and a session labelled with a seat that is not ours is left out; an account whose login ended gets no question, no diagnosis and no chat; a class of the stylesheet that sets a size is never shared between a page element and a mark of a chart (`div.bar`); a time sent to a box is recent (`recentMs` in `guard/routes.ts`), and its caller never sends one ahead of this PC's clock; "not asked" is a read the Guard would not send, and a refused database plan is a failing read; the generic ticker of a data vendor is taken for crude in capitals only; a page in replay says of a list that it is what is kept up to that moment, never "not read"; the Core has a last resort (`cli/serve.ts`): a promise nobody caught is said and the Core goes on, an exception nobody caught ends it the ordinary way.
- A page or a card never turns "not read" into a statement: a value that was not read, or is old, is said to be so. A reason
  given for something (a seat that is not quoting) is built only on readings that are fresh now.
- Interface code lives in `core/src/local/` and `ui/`. It gets estate data only from the views of `collect/live.ts`.
- A new estate view that should follow the scrubber: its name in `snapViews()` and a case in `replay()`, its route in
  `REPLAYED`, `view()` in `ui/src/api.ts`, and the page in `REPLAYED_PAGES`. A load that is always about now passes
  `follows = false` to `usePoll`. A page uses `useNow` for ages on estate data and `useRealNow` for everything else.
- A new thing that moves on the map moves because of a reading named beside it in words, and stops when that reading is old.
- A page must pass the tour of `npm run e2e`: nothing cut by its box, nothing over the edge of its card, every control with a
  name, every picture with a description. A table wider than its box scrolls inside it (the stylesheet does that for any box that
  holds a table). A load that is always about now passes `follows = false`. A reason is never only in a `title`.
- The terminal takes every key; F6 leaves it. Do not take F6 away from the page.
- The frame rolls up (since 2026-12-18, `docs/UI_FOCUS_RESULTS_2026-12-18.md`): the rail to icons, the list of chats and of sessions to a
  drawer, the scrubber to one line on a page that is always about now (never while a past moment is shown), and focus view rolls
  all of it. The site chips, the incidents chip and "Pause all collection" are never rolled away, in any view; the tour refuses a
  page that loses the pause button in focus view. What a page explains folds behind "About this page" (`PageHead`): it is real
  text, never only a tooltip. A choice of layout or filter is kept with `useStored` (this browser, no estate data).
- A page head is `PageHead`; a page's main table takes the height that is left (`.fillpage`, `.fillcard`); a list that is filtered
  or held says so beside it, and "no problem" or "reading" is said of a site only while it is being read now.
- A finished turn of a chat folds its steps, never one that asks, failed or was refused, also inside an agent. What waits for a
  person is in the bar above the message box. The end-to-end run measures the share of a 1920 x 1080 window an answer gets
  (`var/e2e/tour/chat-share.json`) and fails under 45 %.
- A new style goes into the file of its part: `shell.css` (the frame and shared parts), `chat.css`, `pages-estate.css`,
  `pages-tools.css`; they load after `styles.css`.
- Type and drawing (since the enhancement of 2026-12-15, `docs/UI_ENHANCEMENT_RESULTS_2026-12-15.md`): no text under 12 px and no
  fractional font size, on a page, the map or a chart (the tour refuses both). Sizes are 12, 13, 14, 15, 16, 18, 24 and 32 px; small
  mono text is weight 500. A chart is drawn at the width of its box (`useWidth` in `ui/src/hooks.ts`, `fit` on `Spark`), one unit
  for one pixel, never stretched by a `viewBox`. The states canvas of the map is snapped to the pixel grid (`snap` in
  `EstateMap.tsx`). Spacing between cards is 16 px. Under reduced motion colours may fade; nothing moves or animates (H10 stands).
- A reading that can be asked for a past moment is in `AT_TOOLS` and takes the moment through `then()` (the history of the views,
  never the model of now); one that cannot refuses a moment. A new argument of a reading is read in `parseRequest` in a fixed form
  (a name, a whole number, a moment) and refused otherwise; its words go into the tool's schema in `local/mcp.ts`.
- A new desk command is a folder in `config/desk/skills/` with a `SKILL.md` that tells Claude Code which readings to make and in
  what form to answer, and a line in `DESK_ACTIONS` of `ui/src/Chat.tsx`. It gives the chat no tool it did not have.
- A new generated reference is a function in `store/references.ts` over the text of named files, with its test on a small clone in
  `ai.test.ts`; it says in its first lines what it was made from.
- To let Ask and the chats use a new reading: a name in `TOOLS`, a case in `gather` that reads a view of
  the live estate or the index and nothing else, its line in `READINGS` and in the prompt's menu, and tests. Never hand the AI a
  tool, a file path or a way to choose what is run; never render its text as anything but text.
- A new rule of the Watcher: an entry in `RULES` (`watch/rules.ts`) with its condition in words, a maker that says
  `unknown` whenever the reading it rests on is not fresh, the fact it needs in `watchFacts()` (made from the model
  the views are made from, with its freshness, and no price), and its event in `watch.test.ts`: the answer of a
  "box" of the sample changes, the incident opens after its hold and closes when the answer goes back. A rule that
  would be open on an ordinary day is `on: false`. What cannot be read goes into `NOT_WATCHED` with the reason.
- The Watcher gets no way to act: no Guard, no box reader, no program, and nothing an AI answers is carried out.
- To index more files: a line in `RULES` of `store/knowledge.ts`, after reading what those files hold.
  Source code is not indexed beyond the four registries.
- Changes to the MarketMaking repository follow that repository's own rule: program branch, pull
  request, review, merge. Merging never deploys.
