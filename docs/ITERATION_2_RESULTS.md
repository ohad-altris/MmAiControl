# Iteration 2 results: live estate

Recorded 2026-12-14 on the project's seat on AUR-TRADER-01. Everything below was run on that day on
this PC. What was not run, and what waits for the owner or the desk, is listed at the end.

## What was built

With `--live` the Core now reads the two reachable boxes continuously, keeps a short history in a
local database, and shows the estate on seven pages.

| Part | Where | What it does |
|---|---|---|
| Collectors | `core/src/collect/collector.ts` | A schedule and nothing else: six tiers with rates and bounds, back-off, a cap on requests in flight, health-only for a site that is down, link retry, pause |
| Plan and views | `core/src/collect/live.ts` | The list of reads per site (29 routes and 4 box reads) and the summaries the pages get |
| Readers | `core/src/collect/model.ts` | From an answer to the model: named fields only, every type checked, every list capped |
| Database | `core/src/store/db.ts` | SQLite built into Node: access log, per-minute counts, link and gauge samples, fills, settings. A time per table and a size cap |
| Interface routes | `core/src/local/server.ts` | Eight reads and two writes (pause, rates), all behind the login, each with a strict query |
| Pages | `ui/src/` | Estate (2D map), Sites, Seats, Trading (positions, P&L, fills), Access log, Settings; "Pause all collection" in the top bar |
| Command | `npm run collect` | The collectors without the interface, replay or live, with an optional recording |
| Sample | `fixtures/live-sample.json`, `npm run sample` | An invented estate in the real answer shapes, with a planted non-display instrument |

No runtime dependency was added. Node moved from 20 to 24 so that `node:sqlite` is available.

### The plan: what is read, and how often

| Tier | Default | Bounds | Reads |
|---|---|---|---|
| fast | 2 s | 1–5 s | Meridian working-top, gateway, outstanding count |
| normal | 5 s | 2–15 s | Meridian positions, P&L summary, today's fills (only what is new), market quotes (identity and feed state only) |
| health | 10 s | 5–60 s | `/health` of six services, gateway of five seat groups |
| metrics | 15 s | 10–120 s | Conduit and engine metrics |
| slow | 60 s | 15–300 s | Build identity of three services, Sentinel metrics, unhedged lots, price-pin count, allocations, Dealerweb health, calendar status |
| box | 120 s | 60–600 s | The four named ssh reads |

That is about 220 reads a minute per box. Allowed but deliberately not polled: `/reports/eod`,
`/fills`, `/fills/sessions` (database reads on the box), `/positions/summary`, `/positions/:id/lots`,
`/market/book/:id`, `/ready`.

The defaults are slower than the design's (fast 1 s, normal 3 s, metrics 5 s). The engine's metrics
port serves one caller at a time and Prometheus already asks it every 15 s, so `metrics` cannot go
under 10 s.

## Done when

| Criterion | Result |
|---|---|
| The access log shows only allowed reads | Met, live. Two runs, 5,996 reads in total, 0 refused. The distinct reads are exactly the 33 of the plan |
| The map matches what the seats see | **Not checked: deferred by the owner** until all iterations are built. Live, the pages showed AUR and NY51 up on `704fc7978`, four AUR seats and two New York seats with their windows, and fills counting up during the run |
| Pause stops everything | Met, live. Every ssh link was gone 17 ms and 50 ms after the press in the two runs; no read was logged in the following 21 s; resume was back to "up" in about 1 s |

## Checks run

| Check | Result |
|---|---|
| `npm test` | 140 pass, 0 fail, 0 skipped. 40 are new for this iteration (27 written with the code, 13 after the audit) |
| `npm run e2e` | 19 of 19 steps in Chromium on the sample: map drawn and described, sites, seats, positions by book, P&L, fills, access log with 0 refused, pause and resume, settings, then iteration 1's steps; nothing non-display on any page; no page error; nothing asked outside this PC |
| Architecture fence, by mutation | 18 forbidden changes were each planted in a copy of the source and each failed the test, including the two bypasses the audit demonstrated |
| `npm run status:replay` | Unchanged: 38 reads, 0 refused |
| Offline soak | 4 simulated hours on the sample: heap after collection flat at about 6 MB |
| Live run 1 (5.5 min) | 3,303 reads, 0 refused, 9 failures: all the expected 503 of NY51's Dealerweb health |
| Live run 2, after the fixes (5 min) | 2,693 reads, 0 refused, 10 failures of the same kind; all 33 reads per site on time |
| Non-display | Live: 630 engine-metric lines of the non-display instruments were removed before anything saw them; no fill of id 276 or 277 is in the database |

### Load on the boxes

The read rate was doubled for one to two minutes (about 440 a minute, then about 920) and the
answer times were compared.

| | 440 reads/min | 920 reads/min |
|---|---|---|
| AUR Meridian positions, average | 5.5 ms | 6.9 ms |
| AUR Meridian working-top, average | 4.2 ms | 3.3 ms |
| AUR engine metrics, average | 7.3 ms | 7.7 ms |
| NY51 Meridian positions, average | 28.8 ms | 32.2 ms |
| Core CPU on this PC | 2.7 % of one processor | 4.3 % |

No answer time moved beyond its own scatter, and the boxes' load averages (about 9 at AUR, about 10
at NY51) were the same before and after. This is the application's side of the load check (U8). The
owner's side, watching a seat's own screen while collection runs, was not done.

### This PC

The Core's memory went from 68 MB to 188 MB in five minutes of live collection and was still
stepping up at the end. The offline soak shows no growth of the heap once collected, so this is
uncollected garbage from large answers (Sentinel's metrics page is about 750 kB), not a leak; where
it levels off on this PC is not yet measured. The database was 5.7 MB after the two runs.

## The audit

An independent audit attacked the new code offline. It found no way past the Guard and no leak of a
non-display price on realistic answers, and 16 defects. All are fixed, each with a test.

| # | Found | Fix |
|---|---|---|
| 1 | Back-off made reads with a rate above one minute faster, for good | Back-off never goes under the read's own rate; the page shows "failing" from the last result |
| 2 | With a database that could not be written, reads went on unlogged, a healthy box looked down, and a pause was not saved | A database write never throws; the first failed write pauses collection in the name of the Core and the top bar says so; a pause that could not be saved is shown as not saved |
| 3 | The Estate page showed the dead-man as "armed" when it was only enabled, and from readings of any age | The page says armed only when enabled and armed; the reading carries its time and is shown as stale |
| 4 | An ssh link still opening could survive Pause or a stop | Closing a link stops an open in flight, before or after its ssh starts; a late answer of an overtaken attempt is ignored |
| 5 | One answer with a 16-digit fills cursor stopped that read until restart | Such a cursor is not taken |
| 6 | A Meridian without a cursor would be asked for the whole session every 5 s | Detected from the answer; that read then runs at the slow rate, and the fills are stored in one transaction |
| 7 | A step back of the clock stopped every read while the pages stayed green | The schedule restarts; a reading stamped in the future counts as stale |
| 8 | Fills: a seat filter missed older fills, the seat card counted only the newest 500, paging lost fills of the same millisecond | Filters and counts run in the database; a page is continued by time and id |
| 9 | The fence let `live.ts` call its own transport, and `local/` import the Guard by another spelling | Every line of `live.ts` that names the transport or the runner must be a hand-over; imports are followed to the file they name |
| 10 | A position's notional gave its mark back; a recording was world-readable | Notional and our orders' prices are no longer kept; a recording is written for this user only |
| 11 | Free text from a box (a reason, an error, a health word) could carry a number | Numbers in such text are masked; a lot that names no instrument keeps no price; a parser's own message is never kept |
| 12 | Upkeep of a large database stopped the Core for seconds; a damaged file kept the Core from starting | Upkeep works in slices and comes back soon when there is more; a file that cannot be opened is put aside, a new one is started, and collection starts paused |
| 13 | A hanging service delayed the health reads of the others | Health and box reads have their own allowance |
| 14 | A partial or wrong rate setting silently reset the rest; a quicker rate waited for the old one; any change cleared all back-off | Only the tiers named change, a wrong value is refused, a changed tier starts at once, the others keep their state |
| 15 | After a stop, the views threw | A closed database answers with nothing; stop also makes the Guard and the box reader refuse |
| 16 | Nine changes to the code that no test noticed | Tests added for each that mattered |

Kept as it is, by decision: an answer already in flight when Pause is pressed is still written (it
was asked before the pause); "paused" as a verdict hides what the site's state was before.

## What is not proved, and what waits for a decision

| Item | State |
|---|---|
| Operator side-by-side check of the map against the seats | Deferred by the owner until all iterations are built |
| Load check from a seat's point of view (U8) | Not done; the application's side is above |
| Market prices | Not kept and not shown, until the desk rules whether showing them here is a display use (READONLYROLE-1204, section 8). Unrealised P&L with average entry and quantity still implies a mark for an open position; that is the desk's own P&L and is shown |
| Default rates | Slower than the design; a person can set them inside the bounds on the Settings page |
| `snapshot` and `event` tables of the design | Not built; they belong to the Timeline and Incidents iterations |
| Master commit | Read from the local MarketMaking clone's ref file, so it is as fresh as that clone's last fetch. The application never fetches |
| NY5 | No route from this PC. Its link is retried with a growing wait, at most every 5 minutes, and it shows "link failed" |
| NY seat PC (`ny-trader-01`) | Never read. New York seats are shown from the box's own account of them |
| Where the Core's memory levels off under live collection | Not measured beyond five minutes |
| Real Claude accounts (iteration 1) | Still unproven; the owner will test by hand |
| Windows under Remote Desktop | The map is drawn only when something changes (checked in Chromium). Its cost in a software-rendered Remote Desktop window on this PC was not measured |

## State left on this PC

- The Core is running on `127.0.0.1:46100` with `--live`, and collection is **paused** (saved in the
  database, so it stays paused across a restart). "Resume" in the top bar starts it.
- `var/app/control.db` holds the access log and samples of the two live runs.
- `var/fixtures/live-2026-12-14.json` is a real recording from before the fixes. It holds the desk's
  positions and fills, is ignored by git, and must not be committed.
- Nothing is committed or pushed.
