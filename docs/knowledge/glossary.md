# Glossary of the desk

Status: draft, not confirmed by the desk. Every entry was taken from the MarketMaking source or a
program record on 2026-12-16 and names it. An entry the desk has corrected loses the word "draft" in
its line. Where the source did not say, the entry says "not established".

## Sites and seats

- **aur**: the Aurora (Chicago) site. CME equity index and sector futures and CME credit futures; four seats. Its hedge ETF order books arrive over the relay from ny51. Source: MarketMaking CLAUDE.md (Servers, Architecture); records SECTORROLL-0910, SOFTOP-1128.
- **ny51**: the main New York site. CFE and NYSE; iBoxx futures on the MM seat and crypto futures hedged with spot-crypto ETFs on CRYPTO_CFE. It runs the relay that feeds aur. Source: records CRYPTOSEAT-1110, FBTFET-1119, RELAYOWN-1125.
- **ny5**: the second New York site, launched independently of ny51. Its products are not established. This control room cannot reach it. Source: record NYINDEP-1210.
- **Seat (seat group)**: a group of operators with its own book of executions. Source: meridian/internal/seatbook/seatbook.go.
- **MM**: the primary seat of a site; a caller with no seat label counts as MM. Source: seatbook.go (Normalize).
- **SP_SECTORS**: the second aur seat: sector futures. Source: record SEATSEP-0825.
- **CREDIT_FUTURES**: the third aur seat. Source: record CREDITSEAT-0916.
- **ROLL**: the fourth aur seat: calendar rolls and the roll hunter. Source: records ROLLSEAT-0922, ROLLSEAT-V2-0925.
- **CRYPTO_CFE**: the second New York seat. Source: record CRYPTOSEAT-1110.

## Systems

- **Apex**: the C++ trading engine on each box. Source: MarketMaking CLAUDE.md (Architecture).
- **Meridian**: positions, fills, P&L and risk. Source: same.
- **Sentinel**: configuration (quoter cards, switches) and logins. Source: same.
- **Pulse**: Bloomberg and reference data. Source: same.
- **Conduit**: the WebSocket gateway between the box and the operators' screens. Source: same.
- **Nexus**: the operators' desktop screen. Source: same.
- **Oracle**: the AI assistant inside the trading system (not this control room). Source: same.
- **Guardian**: the kill switch on each seat PC, with a watchdog that judges whether the seat is present. Source: guardian/README.md.
- **Warden**: part of the engine; it pulls quotes and never disarms a hunter. Source: record WARDEN-0925.
- **Notify (notify-router)**: turns the box's alerts into incidents and a ladder of phone calls; its rules decide who is told. Source: record PHONEALERT-1126; notify/internal/rules/notify_rules.json.
- **SoftOp**: the software operator: rules that would act as an operator does. Proven on the simulator, off in production. Source: record SOFTOP-1128.
- **Ledger**: compares the desk's records with the clearer's drop copy, alert only; it holds the position check and the credit line. Source: ledger/cmd/ledger/main.go.
- **The relay**: carries NYSE reference order books from ny51 into the engine at aur. Source: record RELAYOWN-1125.

## Trading terms

- **Quoter (quoter card)**: a card that rests automatic quotes on a future, priced from its reference ETF. Source: docs/overview.md, section A (an old document).
- **Two-sided, one-sided**: quoting on both sides or on one. A fill can leave a card one-sided. Not formally defined in the source. Source: record IEMDECHO-1104.
- **Hunter**: buys or sells the future against the ETF when the profit per side reaches its threshold. It is armed by a person and has one open hunt at a time. Source: docs/hunter/outright_hunter_executive_overview_2026-09-28.md, section 14.
- **Cover order**: the ETF hedge sent after the futures leg has executed. Source: same.
- **Unhedged lot (naked lot)**: executed futures whose hedge has no execution. Source: same.
- **Hedge-auto**: a switch per seat, off at every start. With it on, the hedge is sent through the touch a limited number of times; a second failed attempt disarms that hunter. Source: record HEDGEAUTO-1118.
- **Roll hunter, roll hedge**: the roll hunter hunts a calendar roll against thresholds per pair and hedges with the ETF through the roll hedge; a missed hedge disarms the pair. Source: record ROLLSEAT-V2-0925.
- **VolBot**: a strategy inside the engine with its own orders; at aur it uses its own session and does not touch a card's quotes. Its purpose is not established here. Source: records VOLBOT-0902, NL9-1130.
- **Auto-centre**: an estimator a quoter can opt into. Details not established. Source: record AUTOROLL-0825.
- **Quoting obligation**: the width a venue requires; a tracker measures the time the desk's quotes are inside it. Source: records CFEPAIR-1006, REGLIMIT-1022.
- **TRADER switch**: the master switch of a seat. Off (red) means no automatic trading, enforced by the server and the engine. A curfew turns it off in the late evening, Israel time. Source: record TRADERGATE-0724.
- **Blackout window**: quotes are pulled around an economic data release taken from the Bloomberg calendar. Source: record ECOBLACK-0805.
- **Dead-man, presence**: each seat's watchdog judges presence by the seat's Remote Desktop session. One seat not seen stops that seat's quotes; no seat seen stops the site. Source: record SEATSEP-0825.
- **TPS hold**: the engine holds orders back when it reaches the exchange's cap of orders per second. Source: record TPSCAP-0912.
- **Carry**: the days and reference figures a future's fair value is built from, taken at the carry save. Source: record DTESETTLE-0825; hunter overview, section 14.
- **MA-INT**: a 30-minute moving average shown beside a card; display only. Source: record MAINT-1006.
- **Revcon, forward booking**: a reversal or conversion booked by hand; its stock leg has no price and carries no P&L. Source: record FWDREVCON-1012.
- **OTC deal (EFP booking)**: a deal booked by hand; it counts in the day's P&L of the seat and session it was booked in and can be changed the same day only. Source: record EFPPNL-1014.
- **Credit line**: the firm's stock exposure: long stock at the mid plus short stock at the mid, as absolute amounts. Source: record CREDITLINE-1013.
- **Position check**: the clearer's daily position file against the desk's positions at the close, per instrument, with no tolerance. Source: record LEDGER-POSCHECK-0917.
- **Session date**: the trading session; the CFE session starts at 17:00 New York time. Source: record EFPPNL-1014.
- **Stock guards**: caps on single and outstanding stock orders. Details not established. Source: record ROLLSTABLE-1208.
