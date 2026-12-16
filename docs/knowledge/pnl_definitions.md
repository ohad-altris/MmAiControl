# P&L: what each figure means

Status: draft, not confirmed by the desk. Taken from Meridian's source on 2026-12-16; each statement
names its file. Paths are in the MarketMaking repository.

## The physical book and the seat books

- The **physical book** holds one position per instrument for the whole desk. Every seat's executions on that instrument are pooled in it. Source: meridian/internal/seatbook/seatbook.go (header).
- A **seat book** holds, per instrument and seat, the sum of that seat's own executions: fills, corrections and the legs of OTC bookings. The physical position is the sum over the seats. Source: same.
- Which seat an execution belongs to: the seat recorded on the order when Meridian sent it for a person; otherwise the seat that owns the instrument the order was hedging; otherwise the seat that owns the instrument itself. Source: same ("the one rule").
- There are no transfers between seats. Source: same.

## Two "per seat" figures that are not the same

- A row of the physical book carries a seat: it is the seat that **owns the instrument** in the catalogue, stamped when the row is read. It does not say who traded. Source: meridian/internal/handler/positions.go (GetAllPositions); meridian/internal/model/model.go (SeatGroup: "owning seat group").
- So "P&L of the instruments a seat owns" (the physical rows grouped by that seat) and "the seat's own book" answer different questions. A seat that trades an instrument another seat owns (a shared hedge ETF, a roll hedge, a manual order) has that P&L in its own book, and the owner has it in the first figure.
- The two are expected to differ, sometimes by a lot. The difference is not an error and not a loss. The site's total is the same either way.
- The seat's own book is the seat's P&L as Meridian and Nexus mean it: a seat's operators see their own book by default. Source: meridian/internal/handler/seat_books.go.

## What period the figures cover

- Meridian's realised and unrealised figures are first-in-first-out over its whole ledger of fills, rebuilt at every start. They are not reset at the start of a session. Source: meridian/cmd/meridian/main.go (ledger replay; a floor in days is optional and off by default).
- The day's P&L an operator sees in Nexus (end of day, daily, overnight) is computed in Nexus from the day's fills against reference anchors; every session starts flat at 17:00 New York time. This control room does not read it. Source: nexus/src/lib/carryPnl.ts; record EFPPNL-1014.
- So no figure in this control room is "today's P&L". The change of the site total through the day (the P&L skyline, the pnl_history reading) shows how the total moved while the application was reading.

## Units and parts

- The figures are US dollars. The answer of Meridian carries no currency field; futures use a dollar multiplier per point, ETFs count one for one. Source: meridian/internal/pnl/fifo.go.
- A position whose mark is stale counts with its realised part only. Source: meridian/internal/handler/pnl.go.
- The legs of an OTC deal carry a realised figure taken against fair-value anchors, not from matching lots. The stock legs of a revcon or forward booking carry no P&L. Source: meridian/internal/model/model.go; meridian/internal/pnl/fifo.go.
- "basis" in the summary is always zero on the physical book. Source: meridian/internal/pnl/fifo.go.

## Not established

- Which Nexus panel, if any, shows Meridian's total as it is.
- Whether the replay floor is set on a box.
