# MM AI Control Center

A read-only control room for the market-making estate, run from its own dedicated seat on AUR-TRADER-01.

- What it is and the rules it works under: [CLAUDE.md](CLAUDE.md)
- Full design: [docs/design/index.html](docs/design/index.html)
- What each iteration built, proved and left open: [iteration 0](docs/ITERATION_0_RESULTS.md), [iteration 1](docs/ITERATION_1_RESULTS.md), [iteration 2](docs/ITERATION_2_RESULTS.md), [iteration 3](docs/ITERATION_3_RESULTS.md), [the chats: Claude Code in the page](docs/ITERATION_3B_RESULTS.md), [iteration 4: the read-only login, trading views, Reference, Timeline](docs/ITERATION_4_RESULTS.md), [iteration 5: the moving map, the time scrubber and replay, the skyline and the heat-map](docs/ITERATION_5_RESULTS.md), [iteration 6: the Watcher and its incidents, the first diagnosis, the Development page](docs/ITERATION_6_RESULTS.md), [iteration 7: the quote ribbon, the audit of every page, the desktop launcher](docs/ITERATION_7_RESULTS.md)
- Audit of iterations 0 to 2 against the plan: [docs/AUDIT_ITERATIONS_0_2_2026-12-15.md](docs/AUDIT_ITERATIONS_0_2_2026-12-15.md)

```bash
npm install
npm test                # offline
npm run status:replay   # offline, from the recorded baseline
npm run status          # live, read-only
npm run build:ui && npm run serve -- --replay fixtures/live-sample.json   # the interface on an invented estate; offline
```
