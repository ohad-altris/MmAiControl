# Audit of the live data flow, 2026-12-15

The owner resumed collection on 2026-12-15 and said the application did not look right: links shown down that
were up, and the Hunter, Roll hunter and VolBot pages without the data the operators' panels show. Three
read-only audits traced every read from the box's handler in the MarketMaking source to the page, against the
application's own live readings. Nothing was run on a box for the audit.

## What was true on the boxes

Both links up, six services answering at both sites, positions, P&L totals, fills, gateway, order counts,
builds and the four box commands read with the right names and units. NY51 reports no relay because it is the
relay's source. The 31 to 33 reads per site that were not asked are the reads of the read-only login, which
is not on the boxes yet.

## What the application got wrong, and what was changed

| Seen | Truth | Change |
|---|---|---|
| Venue gates crossed, "44 feeds stale" | The engine's tick-age gauge covers every instrument that ticked once, market open or not; every quoted instrument had live data | `staleFeeds` is now the quoted instruments with stale data; the engine's count is `quietFeeds`, shown in grey |
| Two high incidents for 20 and 29 unhedged lots | Open lots of July to early December on expired contracts: Meridian lists a lot until someone closes it | The Watcher is told of lots of the last day (`unhedgedFact`), with the backlog counted beside them; the reader keeps the session date and reason code |
| NY5 red, crossed, "link failed" | No route from this PC: never reached | Verdict "not reachable", grey and dotted; red is for a link that was up and failed |
| Amber "not asked" on 31 reads, "37 of 68 on time" | They wait for the login | Grey, and counted apart: "37 of 37 asked reads on time, 31 not asked" |
| Three grey pills on each seat | Login not set | One line per seat card |
| Seat P&L with the opposite sign to its own book | The first is the catalogue owner's instruments | Labelled "P&L of owned instruments" with the difference in words |
| Seat fills above site fills | 24 hours against the session | Both labelled with their window |
| Dealerweb "status 503" | The body says off or down | The Guard keeps the body of a health route's 503 (`errorBody`); the page says "switched off on this box" or the state |
| A price could be kept for a lot with instrument 0 | Meridian writes 0 for an unmatched venue fill | No price and no instrument for such a lot (L5, C6) |
| A quoted instrument that never ticked read as fresh | Meridian says -1 for "never" | Read as no tick time, which the feed-stale rule takes as late |
| "Locked" from a dead clock probe | The file says when it was written | A file older than five minutes (live reads only) says nothing about the clock |
| Heat-map understates multi-level quotes | It reads the best level | Said on the page; the source is unchanged |

## Hunters, Roll hunter, VolBot

Rows now come from the configured cards with the engine's frame over them; a card the engine has not reported
on is listed as "no word yet" with what the desk set, never with a state. Added from routes already in the
plan (no new route): hunter stack available, order amount, uncovered in all, profit-valid, alarm thresholds and
whether armed, the automatic thresholds' sessions, position and time; roll hunter seat, pair, own-at-touch,
unbound, frame age, order amount, applied against saved version, alarms armed; roll hedge ETF per roll, roll
days, age, saved version; VolBot round and session volume, iterations, participations, modes, ten status
flags, orphan remaining, the parameters the engine applied and the saved version against it.

Not shown, by the limits in force: profit in ticks, roll bid and ask, implied financing, the base and NAV of a
card, VolBot's event, resting and manual prices (market or reference prices: C6); anything that arrives only on
Conduit's socket (live quoter cards, working orders, the hunt activity log: L2). Left for the owner's ruling
and not read: the hunter's study figures (t_opt, band, exit, entry edge), and VolBot's tape statistics
(direction changes, volume in window, unknown-side share).

## The login (not in this repository's hands)

`control.center` exists only on the MarketMaking branch `ctrllogin-1215` (two commits, not merged). Role
enforcement is already in master. To work on a box: merge; a person generates the password hash and puts it
in the deploying clone's root `.env`; launch; then `npm run estate-login -- set <site>` here. The database
role `ai_read` exists in master with the grants the two reads need; its password on each box and whether the
box's loopback is trusted have to be checked on the box by a person (R11). The audit found no planned login
route that the read-only role is refused, none that needs a parameter the application does not send, and no
GET that writes to a database.

## Checks

`npm run check`: lint clean, 312 of 312 tests, interface built. `E2E_PORT=46140 npm run e2e`: 41 of 41 steps,
tour with 0 findings (one earlier run logged a single 401 in the page's console and failed its last step; it
did not happen again and its cause was not found). `status:replay` 38 reads; `collect --replay` 235 reads;
`ask:evidence` 18 of 18.

## Not proved

- The new code has not read the live estate yet: it runs from the next start of the Core. The verdicts above
  on the live values were reached from the readings of the running Core and the source.
- The login reads and the three pages were compared with the Go source field by field, not with a real answer:
  five Meridian and three carry routes only on a spot check.
- Whether the engine sends a frame for a card that was never armed.
- "Not reachable", the clock file's age and the Dealerweb wording are not pinned by a test of their own.
- Which 44 instruments were quiet at AUR.

## Later the same day: the database role

The AUR seat's read of its box found that `ai_read` is Oracle's role, with Oracle's password; by migration 006 of MarketMaking it is also granted fills,
positions and P&L. The owner chose a role of its own: the application now reads as `control_read` (`DB_USER` in
`core/src/sites.ts`), which migration 176 of MarketMaking (branch `ctrldbrole-1215`) creates with no password and
`SELECT` on the two tables of `DB_QUERIES` only. The two database reads stay off at a site until a person gives the
role a password on the box and types it here (`npm run estate-login -- set-db <site>`). AUR's database asks for a
password on its own loopback (no trust line), so R11's condition holds there; NY51's was not read yet.
