---
name: eod
description: End-of-day summary of the desk per site and seat - books, positions left open, the day's trading, checks, incidents. Use at the close or when the operator asks for a day summary.
---

# End of day

## Read

1. `mcp__estate__estate`, `mcp__estate__seats`, `mcp__estate__pnl`, `mcp__estate__pnl_history`.
2. For each site that is read: `mcp__estate__books` (each seat's own book, the position check against the clearer, the credit line, forward bookings, OTC deals), `mcp__estate__positions`, `mcp__estate__fills`.
3. `mcp__estate__incidents` and `mcp__estate__timeline`.

## Write

1. One line: the day in a sentence.
2. **Books** - a table: site, seat, the seat's own book total, realised, unrealised, open positions. Then the site totals. Say once that these are Meridian's figures over its whole ledger; the day's P&L of Nexus is not read here, and the move of the site total through the day is given below.
3. **The day** - per site: first, last, change, high and low of the total with times; fills by seat and by strategy.
4. **Left open** - positions that are not flat, largest first; unhedged lots; forward bookings and OTC deals of the session.
5. **Checks** - the position check against the clearer (matches or not, how many rows differ, when it was run and for which date), the credit line, the drift between the seats' books and the physical position.
6. **Incidents** - opened today, still open, closed, in a table.
7. `> [!WARNING]` for what must not be left overnight as it is; `> [!NOTE]` for what was not read.
