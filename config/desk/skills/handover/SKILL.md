---
name: handover
description: What happened on the desk since a given time, for the next shift. Give the time as an argument (for example /handover 2026-12-16T06:00Z or /handover 8 hours); without one it covers the last 8 hours.
---

# Shift handover

Tell the incoming operator what changed and what is still open, since: $ARGUMENTS

If no time was given, use eight hours ago. Work out the moment in UTC and write it like `2026-12-16T06:00Z`. If the argument is a clock time without a date, ask which day only when it is ambiguous.

## Read

1. `mcp__estate__estate` and `mcp__estate__seats` now.
2. `mcp__estate__changes` for each site that is read, with `from` set to the moment.
3. `mcp__estate__timeline` - operator messages, executed hunts, configuration versions.
4. `mcp__estate__incidents`, and `mcp__estate__incident` for each one that opened in the period.
5. `mcp__estate__pnl_history`.

If the history refuses the moment (the application was not running then), say so plainly and use the earliest moment it does hold; never present a later moment as the one asked for.

## Write

1. One line: the state now, and whether the period was quiet or not.
2. **Still open** - what the next shift inherits: open incidents, unhedged lots, halted hunters, seats not seen, failed checks, configuration saved and not applied. A table when there are three or more.
3. **What changed** - from the changes readings: switches, seats, services, builds, configurations. Leave out figures that move all the time.
4. **What happened** - from the timeline, in time order, the events that matter: critical and high messages, hunts, configuration versions. Group repeats ("14 hunts on ... between 09:10 and 11:40").
5. **P&L** - first, last, high, low with times; the largest moves.
6. `> [!NOTE]` for gaps: stretches the application was not reading, sites not read.

Times in UTC. No names of people beyond what a reading gives.
