# Iteration 4 results: the read-only login and the full trading views

2026-12-15. Built, audited by two independent agents, fixed and validated offline. **Nothing of it was
run against the estate**: there is no `control.center` user on any box yet, so no login was ever sent.

## What was built

**The read-only login.** The Core logs in to each site's Sentinel as the fixed user `control.center`
(role `readonly`) and sends the token on a fixed list of 28 GET routes of Sentinel and Meridian. This
is the one planned exception to "GET only": two POST calls, the login and its renewal, to a Sentinel
lane and nowhere else. The password is typed by a person (`npm run estate-login -- set <site>`) into
a private file of this seat; the token lives in memory only. Rules R1 to R12 in `CLAUDE.md`.

**Two database reads.** Executed hunts and quoter configuration versions, by two fixed SELECTs, as the
role `ai_read`, through the application's own PostgreSQL client (no new dependency). Read-only
transaction, the plan is asked and checked first, 5 s limit, always rolled back.

**What the login opens**, read by the collectors and shown:

| Page | New |
|---|---|
| Seats | TRADER, blackout, the Guardian's presence check, hedge-auto, the seat's own book, and for a seat that is not quoting the facts that explain it |
| Trading | Books (each seat's own book, books against the physical position, credit line, position check against the clearer, forward bookings, OTC deals), Hunters (state per instrument, automatic thresholds, executed hunts), Rolls (pairs, checks, roll hunter, roll hedge), VolBot (with auto-centre and the quoting obligation) |
| Reference (new) | Quoter configurations and whether the engine took them, carry and its checks, MA-INT, stock guards, TRADER and blackout with its calendar, the instrument table |
| Timeline (new) | One stream from every site: operator messages, executed hunts, configuration versions; filters, paging, a density strip; kept 90 days locally |
| Settings | The login's state per site, the database's state, how to set a password |

A seat's own book (`/pnl/summary?book=<SEAT>`) is an open route and is read without the login.

**For the chats and Ask**: seven new readings (`books`, `hunters`, `rolls`, `volbot`, `reference`,
`timeline`, `login`), 16 in all, built from the same views, cleaned like every card.

**In MarketMaking**: branch `ctrllogin-1215`, pushed, not merged: the `[[auth.users]]` block for
`control.center` in both Sentinel configs, the allow-list line for
`SENTINEL_AUTH_CONTROL_CENTER_PASSWORD_HASH`, `.env.example`, a Go test (4 mutations caught), two gate
rows, the record `docs/program_records/2026-12/CTRLLOGIN-1215.md`. No service code changes.

Size: 35 files changed and 11 added in this repository (and this document), about 2,300 lines added to existing files and
1,700 in the eight largest new ones.

## Checks run

| Check | Result |
|---|---|
| `npm run check` (lint with no warning allowed, every test, interface build) | clean; 251 of 251 tests pass, none skipped |
| `npm run e2e` (browser, invented estate, stand-in for Claude Code) | 27 of 27 steps, among them the login on Settings, the four new Trading tabs, Seats, Reference, Timeline, and a sweep of ten pages for the planted price, account and host markers |
| `node tools/chat/real-check.mjs` (real Claude Code, this seat's own login, invented data) | 20 of 20 |
| `npm run status:replay`, `npm run collect -- --replay`, `npm run ask:evidence` | as before: 38 reads replayed; 235 reads in 15 s, the only failures the sample's NY5, which has no stack; 18 of 18 questions get their evidence |
| Mutation run | 25 deliberate faults in the new code: 24 caught. The one survivor is not a fault (a second check refuses the same thing) |
| Sentinel's own tests in MarketMaking with the new user block | `internal/config`, `cmd`, `internal/handler -run ReadOnly`: pass; `profile_consistency.sh` clean; CLAUDE.md size gate passes (99,902 of 100,000) |
| Ports | Checked from Windows before each listening run: nothing but this application in 46100–46399 |

Measured on the sample (not the estate): about 480 reads a minute without the login, about 650 with it.

## Audit findings and what was done

Two agents read the code independently: one the login, credentials and database path, one the readers,
views, cards and pages (and compared 28 readers with the Go handlers in MarketMaking: field names and
types match, none copies a price). Neither found a way for a token or a password to reach a log, the
database, an error text, a view or a fixture, nor for anything but GET and the two login calls to go
out. Fixed, each with a test:

*Login and database*

- Any start-up error of the database (starting up, too many clients, an impostor) was taken as a
  refused password and stopped the reads until a restart. Now only the server's own "wrong password"
  or "not allowed" counts.
- A database read that waited its turn, or was still connecting, ran after "Pause all collection", and
  was logged as refused although it was sent. Now a pause ends both, and the log says what was sent.
- A refusal of the login that arrived during a pause was forgotten, so the refused password went out
  again after the pause.
- The check of a database statement was a check of its shape (a UNION, a sub-select or a function
  call passed it). Nothing could reach it with another statement, but the runner now sends only the
  exact text of a listed statement.
- A token that had already ended (this PC's clock ahead of a box's) was kept and renewed every 30 s
  for ever. Now it is not kept, and a short token is renewed at half its life.
- A refused plan stopped a database read for good. Now it is asked again after ten minutes; and the
  two statements carry their own LIMIT, so the plan is that of a short read.
- **The database lane was opened for every site as soon as a link was up.** A lane is on this PC's
  loopback, which every Windows user of this PC can reach. It is now opened only for a site whose
  database password a person has set (rule R11).
- The transport would have put a token on any lane it was handed; it now refuses all but Sentinel's and
  Meridian's. Frames a database sent unasked are no longer taken as the next answer. The password
  command refused piped input with Windows line ends.

*Readers, views, pages*

- The realised P&L of each leg of an OTC deal was kept beside the deal's own price and quantity: the
  reference price the reader said it dropped could be worked back out. Dropped. For the same reason the
  total of a credit group that holds one symbol is no longer kept.
- "Not quoting: what was read that explains it" was built on old or missing readings: a three-hour-old
  gateway state during a pause, a seat told "no trading window" while six unlabelled windows were logged
  in, a reason given with no reading of the orders. Reasons now use only readings that are fresh.
- Cards turned "not known" into a statement: no position check run read as "DOES NOT match"; an engine
  that had not reported its hunters read as "not armed"; a blackout state Sentinel could not give read
  as "no window is on" (a green pill on the page). Each now says "not read".
- A Guardian that had fired, with the operator back, was shown as "does NOT see the seat".
- A calendar event a person forced off was listed like any other; "the next events" included past ones.
- Timeline paging lost events that share a time and an id across sites or kinds; an event id over 40
  characters was shortened; "Show older" failed silently; an "Error" filter that can never match; two
  sentences on the page that claimed more than is true.
- A kind, severity, source or instrument of a message that is not a name is dropped, so a number cannot
  pass in a field that is shown as a name. The sample now plants the price marker in 22 more
  price-like fields the real answers carry; no view or stored row holds it.

Also found while building: a read that was "not asked" waited a whole interval after its condition
held, so the pages stayed empty for up to a minute after a login. It now goes at the next tick.

Left as it is, on purpose:

- Numbers inside a message are masked wholesale, which also masks the digits of a symbol in the text
  ("SX01Z6" reads "SX#Z6"). Withholding is preferred to showing.
- Position rows carry average entry, net and unrealised P&L since iteration 2, from which a mark can be
  worked out. These are the desk's own figures as its own screens show them; whether that is a display
  use is the open ruling of READONLYROLE-1204, section 8. Not changed here.
- A refused login password is remembered in memory only: a restart of the Core tries it once more.

## Not proved

Nothing here was run against a box. In particular:

- The login itself: that Sentinel accepts `control.center`, the shape of its answer, the lifetime of
  its token, and that Meridian takes the same token at each site.
- That every one of the 28 routes answers the read-only role with 200, and what each answers on the
  real estate. A route that answers an error is held back ten minutes, because each is an audit row.
- The database: that `ai_read` can log in over the box's loopback by SCRAM, the real plans of the two
  statements, their cost on the real tables. The SCRAM client was tested against a stand-in written
  from the same specification, not against a real PostgreSQL.
- **Whether a box's database trusts its own loopback without a password** (`pg_hba`). If it does, the
  lane would give every Windows user of this PC that access once a database password is set here. To be
  looked at on the box first.
- The read rates with the login, on the estate. The figures above are from the sample.
- The gate row `GEN-CTRLLOGIN-USER-1215` as a whole: this seat's rules refuse a shell command that
  names the deploy script, which the row's allow-list check does. Its other parts were run and pass.
- The pages in a browser against real data, and the page under Remote Desktop with the new tables.

## What the owner does to switch it on

1. Review and merge the pull request of `ctrllogin-1215` in MarketMaking.
2. Per site: `./scripts/gen_password_hash.sh control.center`, the hash into the deploying clone's root
   `.env` as `SENTINEL_AUTH_CONTROL_CENTER_PASSWORD_HASH`, then the site's next deploy and launch.
3. On this seat: `npm run estate-login -- set aur` (and `ny51`), the same password. The Core picks it
   up within a minute; Settings shows "logged in".
4. For the two database reads, later and separately: a password for `ai_read`, a look at `pg_hba` on
   the box, then `npm run estate-login -- set-db <site>`.

Worth confirming with the desk: that `SENTINEL_AUDIT_READ_REQUESTS` is unset (otherwise every read of
this application is an audit row), and whether the credit line's group totals may be shown at all.

## State left

- This repository: nothing is committed or pushed.
- MarketMaking: branch `ctrllogin-1215` is pushed (one commit); the clone is back on `master`.
- The Core runs with `--live`, collection paused as it was. No password file exists, so nothing of the
  login is sent even when collection is resumed.
