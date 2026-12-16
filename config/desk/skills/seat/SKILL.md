---
name: seat
description: One seat in depth - state, its own book, positions, fills, hunters, and what explains it if it is not quoting. Give the seat and optionally the site (for example /seat SP_SECTORS or /seat MM ny51).
---

# One seat in depth

The seat: $ARGUMENTS

Seats: MM, SP_SECTORS, CREDIT_FUTURES, ROLL at aur; MM and CRYPTO_CFE at ny51. If the name fits two sites (MM) and no site was given, cover both, one after the other. If no seat was given, ask which.

## Read

1. `mcp__estate__seats` - the seat's line: windows, gateway, TRADER, blackout, Guardian, its own book, and the reasons if it is not quoting.
2. `mcp__estate__books` for the site - the seat's own book by instrument, and the drift against the physical position.
3. `mcp__estate__fills` for the site with `seat` set - what it traded, with the totals.
4. `mcp__estate__hunters` for the site; for the ROLL seat `mcp__estate__rolls`; where the seat runs VolBot, `mcp__estate__volbot`.
5. `mcp__estate__reference` for the site only if a configuration question comes up (a card disabled, a version not acknowledged).

## Write

1. One line: is the seat trading normally; if not, why, in the words of the seats reading.
2. A short state table: windows, gateway, TRADER, blackout, Guardian, hedge-auto.
3. The seat's own book: total, realised, unrealised, and the largest positions in a table. Say once that these are Meridian's figures over its whole ledger, not the day's P&L.
4. Trading: fills by side, strategy and instrument, with the time span.
5. Hunters or rolls of the seat: armed, halted, uncovered lots, misses.
6. `> [!WARNING]` for what is wrong; `> [!NOTE]` for what was not read.
