# MM AI Control Center

A read-only control room for the market-making estate, run only from the Israel control PC. It shows
the state of the three boxes and the seats, answers operators' questions with evidence, and hosts
Claude Code sessions for development. It never acts on production.

The full design is `docs/design/index.html`. The estate reference is
`docs/CONTROL_PC_CONNECTIVITY_REFERENCE_2026-12-14.md` (kept local: do not push it without asking).

## Hard limits

These are enforced in code by the Guard (`core/src/guard/`) and pinned by tests. A change that needs
one of them relaxed is a design decision for the owner, not a code change.

| # | The application never | Enforced by |
|---|---|---|
| L1 | Sends anything but GET to a box | `guard/transport.ts` has only `get`; `architecture.test.ts` |
| L2 | Opens Conduit's or Oracle's socket (ports 9090, 9200, 9201) | No lane exists for them (`sites.ts`); no socket client in the code |
| L3 | Calls a GET that changes state: Meridian `/orders/outstanding` and `/orders/outstanding/:id`, Pulse `/dte/probe`, Pulse report downloads, Sentinel `/quoters/:id/templates` | `guard/routes.ts`: only the allow-list is sent; the never-list names these |
| L4 | Sends a malformed or unauthenticated GET to Sentinel (a failed one writes an audit row) | Parameters validated before sending; Sentinel API routes are refused until the read-only login exists |
| L5 | Stores, shows, logs or forwards a NYMEX crude price | `guard/redact.ts` scrubs every answer before anything else sees it |
| L6 | Runs `deploy.sh`, `full_cycle.sh`, a seat tunnel script, or binds a seat port | `.claude/settings.json` deny rules; the application's ports are 46100–46399 only |
| L7 | Runs a free command on a box | `guard/boxread.ts`: a fixed list of read commands chosen by name |
| L8 | Opens Remote Desktop as a seat user | There is no such feature |
| L9 | Acts on an AI answer | The AI produces a prepared action for the operator; no tool executes it |

Also binding on every session in this repository:

- Never start, stop or restart a process on a box or a seat PC. Never send a power command to a BMC.
- Never `wsl --shutdown` or `--terminate` a seat's distro.
- A seat PC (`aur-trader-01`, `ny-trader-01`) is never a target of the application's reads.
- Do not copy a root `.env`, `~/.dxoeg` or any credential file into this repository or onto this PC.
- No estate address is written in source. Use the ssh aliases (`aur`, `ny51`, `ny5`) and the lanes.

## This PC's limits

The application must run on this PC as it is: 4 GB of memory (about 1.9 GB on the Linux side), an
i7-4790S, and no graphics acceleration (Windows uses the Basic Display Adapter). No upgrade is planned.

- No WebGL, no three.js, no 3D. Visuals are 2D canvas and SVG, capped at 30 frames a second and
  stopped when hidden.
- No compiled desktop shell. The Core serves the interface on this PC's loopback.
- No runtime dependency without a reason written beside it. Today there are none.
- At most two Claude Code sessions at once.
- Do not build Apex or Nexus on this PC.
- Measured budgets are in `docs/ITERATION_0_RESULTS.md`. Run `npm run budget` to measure again.

## Layout

```
core/src/sites.ts            sites, services, lane ports, non-display instrument ids
core/src/guard/routes.ts     ALLOW (everything that may be sent) and NEVER (named dangers)
core/src/guard/guard.ts      decide() and Guard.get(): the only HTTP read path
core/src/guard/transport.ts  the only fetch; GET, 127.0.0.1, lane ports, no redirects
core/src/guard/redact.ts     non-display scrub
core/src/guard/boxread.ts    named ssh reads
core/src/guard/access-log.ts every read tried, sent or refused (var/access-log/)
core/src/link/manager.ts     ssh forwards for the lanes
core/src/fixtures/fixture.ts record and replay
core/src/estate.ts           estate status collector
core/src/cli/                commands
core/test/                   tests (node:test)
fixtures/                    recorded answers; baseline.json is the real estate on 2026-12-14
tools/bench/                 resource and canvas measurements
tools/probes/                account and seat probes that need a person
```

## Commands

```bash
npm test                  # build and run every test; offline
npm run status:replay     # estate status from the recorded baseline; offline
npm run status            # LIVE: health and build of the three boxes, through the Guard (after npm run build)
npm run status -- --record fixtures/<name>.json
npm run budget            # measure memory and canvas frame time on this PC
```

`npm run status` makes about 38 read-only requests and takes about 5 seconds. It opens its own ssh
forwards and closes them when it ends.

## Working rules

- All development is on `main`. No other branches.
- To let the application read something new: add the route to `ALLOW` with validators for every
  parameter and query key, add a test, and check the route in the MarketMaking source for side
  effects first. Never widen a validator to "anything".
- A new way to reach the estate (a client, a socket, a process) belongs in the Guard, or it does not
  get written. `architecture.test.ts` fails otherwise.
- Tests run offline against fixtures. Only `npm run status` and the recorder touch the estate.
- Changes to the MarketMaking repository follow that repository's own rule: program branch, pull
  request, review, merge. Merging never deploys.
