# Audit of iterations 0 to 2 against the plan

Recorded 2026-12-15 on the project's seat on AUR-TRADER-01.

The plan is the design (`docs/design/index.html`, sections 3 to 19; phases P0, P1, P2 of section 18),
as amended by the handover (`docs/HANDOVER_2026-12-14.md`, sections 2, 5 and 7) and bound by
`CLAUDE.md`. Three independent auditors, one per iteration, extracted every requirement of their
phase, looked for the code and the test behind each, read the code against the MarketMaking source,
and reported. None of them trusted the results documents. Their findings were then checked and the
real defects fixed, each with a test. Nothing was read from the estate for this audit: collection
stayed paused.

After the fixes: `npm test` 202 of 202, `npm run e2e` 23 of 23.

## Verdict per iteration

| Iteration | Built and tested | "Done when" of the plan |
|---|---|---|
| 0 Foundations | Yes: Guard, allow and never lists, transport, scrub, box reads, links, fixtures, status command | Met for AUR and NY51 live and for all three boxes by replay. `ny5` has no route from this PC. Every forbidden request is refused in tests |
| 1 Accounts and Workbench | Yes: login, interface server, accounts, terminal sessions, continue on another account | **Not met.** It needs the five accounts connected and one real move. No account is logged in. Proved with the stand-in only |
| 2 Live estate, flat | Yes: collectors, model, database, pause, access log, pages, 2D map | **Not met.** The side-by-side check with an operator was deferred by the owner. Only allowed reads: proved offline on the sample |

## Defects found and fixed

### Iteration 0

| Defect | Fix |
|---|---|
| The lots of a position are asked by instrument id, and the Guard did not refuse a non-display id there (only the scrub stood behind it) | The route carries the non-display check; a test requires it of every route with an id in its path |
| `/reports/eod` was on the allow-list but could never be read: Meridian answers CSV unless JSON is asked | `format=json` is required; `session` may be `current` or `previous` |
| `/positions` took any book-shaped word | Only the books Meridian knows |
| The JSON scrub knew fewer keys and shapes than the text scrub (`instr`, `instrument_no`, an instrument given as an object, `CL.F27`, `NYMEX:CL`, `symbol=CL` in text) | Both now know the same; tests for each shape |
| `status` and `collect --live` opened lanes without asking Windows whether the ports are free (seat rule S2); only `serve` asked | Both ask first and do not start otherwise |
| A box read did not switch off a shared ssh master | `ControlMaster=no`, `ControlPath=none` |
| A box whose services answer was called "unreachable" when only its ssh read failed | Unreachable only when nothing answers |
| The rules for the application's sessions missed the dangerous orders read when its address was quoted or followed by `?`, a pipe or `;`, and had no rule against ssh to a box (design 9.1) | Rules added; `deny-rules.test.ts` pins 39 commands that must be refused and 8 that must not |

### Iteration 1

| Defect | Fix |
|---|---|
| A status-line draw without usage figures wiped the account's reading, so a full account showed as empty and was recommended | The script keeps the last reading unless the new draw carries figures |
| A login terminal left open (another page, a reload, a lock) could not be reached or closed, and blocked every further Connect | The Accounts page takes it up again |
| A session stopped before anything was said could never be resumed; "Continue" on it claimed to carry a history that did not exist | Such a session is begun again under the same id; the page says it starts empty |
| Terminal sessions did not check that the deny rules are still the ones the Core started with (chats did) | They check too, and so does a question of the one-shot engine |
| No branch shown, no rename button | The branch is read from the repository's HEAD file; rename button added |
| The usage history file grew without bound | Kept to two files of 5 MB |

### Iteration 2

| Defect | Fix |
|---|---|
| **Dead-man shown as "NOT armed" in red when it was armed.** `enabled` is the armed state; `disable_all_armed` only says a second action is configured | Armed is `enabled`; the second action is shown as its own note |
| **Seat gateway misread.** A closed site gateway still showed every seat "open"; on a site without per-seat gateways the pill said "site gateway closed" while it was open | A seat is open only when the site gateway is, and its group is where groups exist |
| **Totals included rows with a stale mark**, which Meridian leaves out of its own total (one such row could move a page total by its whole open P&L) | Summed as Meridian sums; the number of stale-mark rows is returned |
| **The map drew old readings as current**: service slabs, engine mark, presence and gateway ring | An old reading is drawn as a ghost and its hover text says so; each service reading carries its age |
| Per-seat P&L and the "Book" selector are by the seat that owns the instrument in the catalogue, not the seat's own book | Relabelled honestly ("owner seat", "instruments of"). The real fix is a decision below |

## Open, for the owner

1. **Per-seat books.** A seat's own positions and P&L need `/positions?book=<seat>` and
   `/pnl/summary?book=<seat>` per seat. The allow-list already takes them. It adds about 60 reads a
   minute per site (now about 220). Recommended: add them at the normal rate, then measure (U8).
2. **`.claude/settings.json`** (this repository's own rules for Claude Code sessions opened in it)
   lags the application's list: no `wsl --update`, `wsl -t`, `logoff`, `tsdiscon`,
   `Restart-Computer`, and the orders read is missed in its quoted forms. It was not changed, because
   it is the permission file of the session that made this audit. Recommended: bring it to the same list.
3. **The non-display list is fixed in code** (two AUR ids). The design reads it from the site. One of
   the two contracts expires this month; a new crude contract gets a new id, and until the list is
   updated only the symbol match protects it. Recommended: update the list at each roll, and read it
   from the site once the read-only login exists.
4. **A down site still gets four ssh reads every two minutes**, while rule C4 says "health only".
   The reads tell a dead stack from a dead box. Recommended: keep them and amend the wording of C4.
5. **A 503 answer loses its body**, so the dead-man reading goes old exactly when Conduit is degraded.
   Recommended: read the body of a 503 on the health routes.
6. **`fixtures/baseline.json`, committed in iteration 0, holds the boxes' host names.** No address.
   Recommended: replace the names in the fixture before the next push.
7. **Operator mode does not exist yet**: every login is a developer and can change rates and resume.
   Design 02 makes those developer-only. It was deferred in iteration 1.

## Planned in the design, not built, and where it goes

| Item | Plan | State |
|---|---|---|
| Box file reads: log tails and markers, market-data watchdog log, TIM, hunter study, curfew block | 6.1, P2 | Not built, no named read exists. The curfew shown is a fixed clock, labelled so. Needs new named reads in the Guard: iteration 4 |
| `/ready`, `/fills/sessions`, `/positions/summary`, lots, `/reports/eod`, Oracle build | 6.1, P2 | Allowed, not polled. Four engine gauges of the design are not read |
| Sites page: relay panel, market-data legs, order sessions, log markers | 11, P2 | Not built; they depend on the reads above |
| Map: venues, relay, market-data legs, quoter columns | 12 | Not drawn; the map has boxes, services, seats and links |
| Access log kept 90 days | 08 | Single reads 2 days, problems 90 days, per-minute totals 30 days (size cap of this PC) |
| Who changed a setting and when | 08 | Kept for pause only |
| Accounts page: 7-day chart, extra-usage flag, login end date, remove account, preferred order | 10, P1 | Not built. The end date would need more of the login file than rule I10 allows |
| Command palette, fork a session, diff viewer in a terminal session | 9.1, 11 | Not built. The chats show diffs |
| Shared between accounts: settings and memory | 10 | History, skills, agents and commands are shared; settings stay per account for the status line |
| Operator and developer modes | 02 | Deferred (see 7 above) |
| CI | P0 | Written, never run: nothing has been pushed since iteration 0 |
| U1, U2, U5 probes | 19 | Written, not run: they need logged-in accounts |
| `ny-trader-01` | handover 7.2 | Deferred |

## Known limits left as they are

- A fills snapshot above 8 MiB is refused and retried at the backed-off rate; above 20,000 fills in
  one answer the rest are not fetched. Not seen; the volume is not known from this PC.
- The access log line of a read is written after the answer, so a crash in between leaves one read
  unlogged; ssh link attempts and the query of a read are not logged.
- "Connected" means the login file exists; an expired login shows as connected until it is used.
- A box read in flight is not killed by Pause; it ends within 20 seconds and nothing follows it.

## Not proved

- Everything that needs a logged-in account (iteration 1's "done when").
- The side-by-side check with an operator (iteration 2's "done when").
- Any live behaviour of the fixes in this audit: they are proved by tests and by the sample.
