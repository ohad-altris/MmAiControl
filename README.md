# MM AI Control Center

A read-only control room for the market-making estate, run from the Israel control PC.

- What it is and the rules it works under: [CLAUDE.md](CLAUDE.md)
- Full design: [docs/design/index.html](docs/design/index.html)
- What iteration 0 built and measured: [docs/ITERATION_0_RESULTS.md](docs/ITERATION_0_RESULTS.md)

```bash
npm install
npm test                # offline
npm run status:replay   # offline, from the recorded baseline
npm run status          # live, read-only
```
