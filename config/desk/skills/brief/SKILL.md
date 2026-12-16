---
name: brief
description: The state of the desk right now, in one screen - sites, seats, P&L, what is open or odd. Use when the operator asks for a brief, a status, a morning check or "how is the desk".
---

# Desk brief

Give the operator the state of the desk now, from the control room's readings only.

## Read, in this order

1. `mcp__estate__estate` - every site.
2. `mcp__estate__seats` - every seat.
3. `mcp__estate__incidents` - what the Watcher has open.
4. `mcp__estate__pnl_history` - how the P&L moved today.
5. Only where a reading above shows something wrong at a site: `mcp__estate__site` for that site, and `hunters`, `volbot` or `books` for what is named.

Make the first four calls together. Do not read what is not needed.

## Write

1. One line: is the desk in order or not, and the single most important thing if not.
2. A table of sites: site, verdict, build, P&L total, open positions, fills today, quoting (two-sided / one-sided), stale feeds.
3. A table of seats: site, seat, windows, gateway, TRADER, Guardian, the seat's own book total, quoting. Use the seat's own book for a seat's P&L, never the figure of the instruments it owns.
4. `> [!WARNING]` for each thing wrong now: an open incident, a service not healthy, a seat not seen, a halted hunter, unhedged lots, a failed check, a seat that should quote and does not (with the reason the seats reading gives).
5. `> [!NOTE]` for what could not be read (a site not read, an OLD reading, the login not set up) and what that leaves unknown.
6. One line on the day: first, last, high and low of the P&L from the history, with the times.

Keep it to one screen. No advice unless something is wrong; then say what a person should check first, as `> [!ACTION]`.
