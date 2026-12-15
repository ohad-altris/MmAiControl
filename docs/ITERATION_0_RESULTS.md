# Iteration 0 results

Recorded 2026-12-14 on the Israel control PC ("the old PC"). Everything below was measured or run on
that day; nothing is estimated unless it says so. The project moved the same day to its own seat on
AUR-TRADER-01; what was measured there is in the section "Measured on the new seat" and is marked as
such wherever it changes an older statement. The old PC's numbers are kept as they were.

## Done when: met

| Criterion | Result |
|---|---|
| One command prints live health and build of all three boxes through the Guard | `npm run status`: AUR up, NY51 up, both on build `704fc7978`; NY5 has no stack running. 38 reads, about 5 seconds, 0 refused. |
| Every forbidden request is refused in tests | 58 tests pass, offline. They include a 60,000-request fuzz and a regression test for each audit finding. |
| The measured budgets are written down | The table below. |

## Measured on the old PC

| What | Value |
|---|---|
| Memory, Windows | 4,009 MB total, 483 MB free at the time |
| Memory, Linux side | 1,861 MB total, 565–785 MB available; the 1 GB swap was full by the end of the run |
| Processor | i7-4790S, 8 logical cores |
| Graphics | Microsoft Basic Display Adapter: no graphics driver, so no acceleration of any kind |
| TypeScript build | 191 MB peak, 2.9 s |
| Test suite | 84 MB peak, 0.9 s |
| Core code loaded and idle | 42 MB |
| Status command, from a fixture | 48 MB peak, 0.07 s |
| 2D canvas scene (220 isometric objects, 700 moving particles, 24 labels, 1280×800) | 59 frames a second; 2.1 ms to draw a frame on average, 3.6 ms at the 95th percentile. Linux-side Chromium, headless, software rendering. |

Budgets that follow from this:

- The Core must stay under 150 MB. It starts at 42 MB.
- The 2D canvas approach has more than ten times the headroom needed for 30 frames a second.
- Not yet measured, because they need iteration 1: the memory of the interface in a browser window,
  and the memory of one Claude Code session. The two-session cap stays a plan until then.

Run `npm run budget` to measure again. Raw results are saved under `var/budget/`.

## Measured on the new seat (AUR-TRADER-01, 2026-12-14)

Windows user `mm_control`, WSL2 distro `Ubuntu-24.04`. The seats were live during the measurement.

| What | New seat | Old PC |
|---|---|---|
| Memory, Windows | 261,801 MB total, about 213,600 MB free | 4,009 MB total, 483 MB free |
| Memory, Linux side | 128,632 MB total, about 125,660 MB available; 32 GB swap, unused | 1,861 MB total; swap full |
| Processor | 2 x Xeon Gold 5218, 64 logical processors | i7-4790S, 8 logical cores |
| Graphics | Matrox G200eh3 (HPE), NVIDIA A2, Microsoft Remote Display Adapter; viewed over Remote Desktop | Microsoft Basic Display Adapter |
| TypeScript build | 206 MB peak, 3.1 s | 191 MB peak, 2.9 s |
| Test suite | 81 MB peak, 1.2 s | 84 MB peak, 0.9 s |
| Core code loaded and idle | 42 MB | 42 MB |
| Status command, from a fixture | 48 MB peak, 0.09 s | 48 MB peak, 0.07 s |
| 2D canvas scene, Edge 159 on Windows, headless | 60 frames a second; 1.2 ms to draw a frame on average, 1.4 ms at the 95th percentile | could not run |
| 2D canvas scene, Chromium 160 on the Linux side, headless | 60 frames a second; 1.5 ms on average, 2.5 ms at the 95th percentile | 59 frames a second; 2.1 ms, 3.6 ms |

Notes on these numbers:

- The Linux-side memory is WSL's default (half of the machine). A cap was written to
  `C:\Users\mm_control\.wslconfig` (48 GB, 16 processors, 8 GB swap); it applies from this user's next
  WSL start, so the next measurement will show the capped figures.
- Both canvas runs were headless. The frame rate inside a Remote Desktop window, which is how the
  application will be viewed, has not been measured.
- Single-thread speed is about the same as the old PC (the build and the tests take as long); what
  the new seat adds is memory and processor count.

**Live status from the new seat.** `npm run status`: AUR up and NY51 up, both on build `704fc7978`,
engines running, clocks locked, gateways open, the same sessions as the baseline. 28 reads, 0
refused. NY5 was "not read": this PC has no route to `ny5` (no answer on port 22, no ping reply),
and the owner set it aside for now.

**Windows can reach the Core here.** `curl.exe` and Edge on Windows both load a page served from the
Linux side on `127.0.0.1` and on `localhost`. The finding below is the old PC's alone.

**The bench had a bug that looked like that finding.** `measure.mjs` started Edge with a blocking
call, so its own server could not answer while Edge was open, and it reported "Edge on Windows could
not reach the server". Fixed on the new seat (the launch no longer blocks). On the old PC `curl` also
timed out, so the old finding stands for that PC, but the bench could not have passed there either.

**How to check that a port is free on this PC.** From Linux, use PowerShell:
`Get-NetTCPConnection -State Listen` filtered to 46100-46399. It sees every user's listeners (it
shows the seats' 8180, 9190, 2223 and 8600) and it shows a WSL listener as `127.0.0.1`. The
handover's `netstat -ano | findstr ":46"` returned nothing while a listener of ours was open on
46100 when it was run through `cmd.exe /c` from Linux, so do not rely on that form from a Linux shell.

## A finding that changes iteration 1 (old PC only; see above)

**Windows cannot open a connection to a server on the Linux side of this PC.** A request from Windows
to `localhost`, to `127.0.0.1` and to the Linux side's own address all time out, although a ping
succeeds. No firewall rule on the Linux side explains it. The same PC earlier showed stale
Windows-to-Linux call sockets, so the cause is most likely on the Windows side of WSL.

This matters because the plan was for the Core (Linux side) to serve the interface to Edge (Windows).

- First thing to try: restart WSL on this PC once (this PC only, never a seat PC), then run
  `npm run budget`, which tests exactly this path.
- If it still fails: open the interface in a Linux-side browser window. Windows shows Linux windows
  on its desktop, and that path needs no Windows-to-Linux connection. The canvas test above ran in
  that browser.

## Proving tests

| # | Question | Status |
|---|---|---|
| U1 | Can a session move from one account to another with no login? | Not run: needs two logged-in account folders. Probe ready. Claude Code 2.1.346 has an option made for this (`--allow-account-switch`), documented for print mode. |
| U2 | Does the status line carry the usage figures? | Not run: needs one logged-in account folder. Probe ready. |
| U4 | Can Claude Code on a seat PC be driven from here? | Not run: needs the owner at the seat PC, outside trading hours. |
| U5 | Does a one-year token draw on the same limits? | Not run: needs one account. Steps written. |
| new | Can this PC draw the planned visuals without a graphics card? | Passed: see the canvas row above. |
| new | Can Windows reach the Core on the Linux side? | Old PC: failed, see the finding above. New seat: passed. |

The probes are in `tools/probes/`. None of them has been run, so treat them as untested scripts.

## Audit

An independent review attacked the Guard after it was built. What held, and what it broke:

**Held under attack**

- Only GET, only to 127.0.0.1, only to the 24 lane ports, no redirects.
- No path trick reached a forbidden route (encodings, dot segments, unicode, case, control characters).
- Routes that need the read-only login are always refused.
- Box reads can only run the four fixed commands on the three boxes.
- The access log never holds an answer body.

**Broken, and fixed** (each has a regression test in `core/test/hardening.test.ts` or `redact.test.ts`)

| Finding | Fix |
|---|---|
| A query given as a `Map` or similar added unchecked keys to an allowed route | The query must be a plain map; its entries are copied once, checked, and only the copy is sent |
| A request object could answer differently on a second read, which bypassed the crude scrub | Every request field is read exactly once |
| The crude scrub fell open when JSON did not parse, and missed several shapes | A JSON route's answer that is not JSON is withheld. The scrub now covers key spellings, id formats, id-keyed maps, columns and tuples, and removes the object around a label so a price cannot outlive it |
| A fixture could store an answer the scrub had failed on | The recorder uses the same scrub and stores a failure instead |
| Two simultaneous starts could leave an ssh forward nobody owned | One attempt per site; every failure path stops its own ssh |
| A foreign listener on a lane could be reported as the link | After the lane answers, our ssh must still be alive and every lane must answer |
| The status command kept reading a site whose link had failed | That site is shown as "not read" |
| `--replay` with no file ran live | A flag without its value is an error |
| One allow-list path was wrong (Pulse's Dealerweb health) | Found by checking every route against the MarketMaking source; corrected |

**Known limits, left as they are**

- The crude scrub is a pattern match. It never treats a bare number as an instrument id, so a shape
  such as `[[276, 71.2]]` would pass. What actually protects the licence is that the engine does not
  publish those instruments' ticks to the office, and that the Guard refuses to ask for them.
- The scrub prefers dropping too much: a row whose `source` or `src` is 276 or 277 is dropped at AUR
  even when that is not an instrument. Every answer reports how many items were dropped.
- If the status command is killed outright (not a normal stop), its ssh forwards stay open. The next
  run then refuses to read those sites and says why, until the leftover ssh is stopped.
- The architecture test is a tripwire for honest mistakes, not a defence against code written to
  dodge it.
- A route check by search could not find 5 of 53 routes; each was confirmed by hand (three answered
  live, two were read in the source).
- CI is written (`.github/workflows/ci.yml`). Whether it has run since the first push was not checked.
