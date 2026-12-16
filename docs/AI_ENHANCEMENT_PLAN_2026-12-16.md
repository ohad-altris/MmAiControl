# AI enhancement plan, 2026-12-16

The owner asked for a deep inspection of everything that is AI in this application (the Ask page, the
Workbench page, the estate tools, the knowledge index, the accounts) and a plan to raise it: better
structured answers, the thinking shown, the knowledge used shown and widened, highlights, and more
tools for the desk. This is the inspection and the plan. Nothing was changed in the application.

## 1. How it works today

| Part | What it is | Where |
|---|---|---|
| A chat | One Claude Code process per chat (version 2.1.348), in its streaming form, on one of the five accounts, model Fable by default | `core/src/local/chat.ts` |
| Its briefing | Four sentences for a trading chat, three for a development chat: rules only, no knowledge of the desk | `BRIEF` in `chat.ts` |
| Its estate tools | 17 readings, each of the state now, made from the views the Core holds: estate, site, seats, positions, pnl, fills, books, hunters, rolls, volbot, reference, timeline, login, problems, incidents, collection, knowledge | `TOOLS` in `core/src/ask/engine.ts`, served by `core/src/local/mcp.ts` |
| Knowledge | A full-text index of 409 files (271 program records, 76 runbooks, 41 architecture and spec documents, 4 code registries, 17 of this repository), 5,482 passages. One tool: search, four passages of about 1,400 characters | `core/src/store/knowledge.ts` |
| The page | Text as it is written, thinking, each tool step as a folded row, agents, approvals. Formatting: headings, lists, tables, code, bold | `ui/src/Chat.tsx`, `ui/src/Markdown.tsx` |
| The one-shot answer | Still in the Core for the Watcher's first diagnosis; no page uses it | `AskEngine` |

## 2. What the inspection found

Each finding was checked on this PC unless it says otherwise.

### 2.1 Thinking is hidden, and one setting shows it

The one real chat (16 December, "What is the P&L of each seat right now?") shows "Claude Code did not
share the words of this thought". Claude Code's own history of that chat holds the thought with no
words and a signature: the model thought, and the words were not sent.

Tested on this seat with a small question: with the setting `showThinkingSummaries` the same streaming
form sends the words (157 characters for a three-step sum); without it, none. The page and the chat
host already carry thinking text end to end, so this is a setting, not a rebuild.

How hard the model thinks is a separate control (`--effort`: low, medium, high, xhigh, max; Fable's
default is medium). The page has no control for it.

### 2.2 The chat does not know the desk

- The briefing says what not to do. It says nothing about what the desk trades, what a seat is, what
  the services are, or what a figure means.
- The trading chat stands in an empty folder, by rule K2, so it has no `CLAUDE.md` either.
- In the real chat the model wrote "the tools don't state a currency or the period covered", and
  treated the difference between a seat's P&L and "the seat's own book" as a possible error, with
  advice to check against the clearer. Whether that difference is a real fault, a fault of this
  application's view, or simply two definitions was not checked in this inspection: it is the first
  item of stage 5.
- The readings are lines of text with no units, no definitions and no pointer to the page that shows
  the same thing.

### 2.3 The knowledge is narrow where a trader needs it most

A survey of the MarketMaking clone found that the index holds records and runbooks well, and misses
most of what explains the trading itself:

| Missing | Where it exists | Size |
|---|---|---|
| A glossary of the desk's terms | Nowhere as one document. Parts in the hunter overview (section 14), the CME licensing appendix, the trading knowledge base | to be written |
| What every alert means | `nexus/src/lib/alertLabels.ts` (about 50, each with a long description), `guardLabels.ts`, `orderStateLabels.ts`, `quoterHoldMessages.ts`, the alert files of VolBot, Warden, roll hunter, relay; the routing table of notify | about 100 kB |
| What every quoter parameter means | `proto/quoter_config.proto` (476 comment lines), `docs/oracle/QUOTER_CONFIG_SCHEMA.md`, Sentinel's validators for the ranges | about 45 kB |
| Hunters | `docs/hunter/` (3 documents) | 147 kB |
| The desk playbook (SoftOp) | `docs/softop_integration/` (11 documents), 119 rule files with their parameters | 610 kB and the rules |
| System overview and the pricing algorithms | Seven documents in `docs/` itself | 173 kB |
| Risk limits, cover policy, TPS and message budgets | Comments in `apex/src/risk/`, `cover_order/`, `hunter/`, `config/` | about 4,500 lines |
| The data model | 180 migrations with 178 column comments, `MIGRATIONS.md` | 161 kB and the SQL |
| The API of each service | Only in the route files of Sentinel, Meridian, Pulse, Conduit | about 400 routes |
| Sessions and calendars | Code in Nexus, Meridian, Pulse | about 40 kB |
| Roll and P&L definitions | Only in plans (`roll_seat_native_definitions`, `pnlapp_1214`), which the index leaves out on purpose | 4 documents |
| The NYSE order system | `nyse-oms/docs/` (16 documents) | 130 kB |
| Exchange rules and entitlements | `docs/compliance/` (2 documents) | 79 kB |
| Guardian, Chronicle, phase specs, simulator, venue flags | READMEs and `docs/phases/`, `docs/simulation/` | about 400 kB |

No written document exists at all for: P&L definitions, the credit line, risk limits, instrument and
contract specifications, sessions, the WebSocket messages, and help for what a trader sees in Nexus.

Search itself is thin: four passages, no way to read on in a document that was found, no synonyms (a
question that says "kill switch" does not find "dead-man").

### 2.4 The tools only know "now"

The Core keeps seven days of history of every view, the fills, the timeline, the access log and the
incidents. A chat can ask for none of it:

- no reading of a past moment, though the scrubber shows any moment of seven days;
- fills are the latest 40 of a site, with no filter by seat, instrument, strategy or time;
- no P&L over time (the skyline's series), no resting size or ribbon (the desk's own quantity);
- no builds and code state (the Development page), no account usage, no single incident with its
  notes and diagnosis;
- a reading that was cut says so and offers no way to get the rest.

Each call also cost an extra round: the estate tools arrive "deferred", so the model first had to load
them with a search step. The question used 76,000 input tokens, nearly all Claude Code's own prompt.

### 2.5 The page shows the work as raw text

- An estate reading is a block of plain lines inside a folded row. Fresh or old is a word in the text.
- A knowledge hit shows the file and lines as text; it does not open the document.
- Nothing under an answer says what it rests on. The one-shot answer had evidence cards and checked
  marks; the chats lost that.
- Formatting has no callouts, no colour for negative and positive figures, no right-aligned numbers,
  no marks for words like OLD, HALTED or "not read", no copy button, no code colouring.
- Events the host ignores: a retry while the account waits for its limit (with the time it ends), a
  refused permission, suggested follow-up questions, and the text of agents (only their counts show).
- No search over chats, no export of an answer, no pinned plan of work.

### 2.6 Claude Code's own features are present and unused

Skills, agents, commands and output styles all work in the streaming form. The accounts share one
folder for them (`~/.claude-accounts/shared/`): its `agents` and `commands` are empty and `skills`
holds only what the account synced. There is nothing of the desk's own. MarketMaking's six skills are
indexed as text for search; they are not available to a trading chat as skills.

## 3. The plan

Five stages. Each ends with `npm run check`, the end-to-end run, the real-Claude check
(`tools/chat/real-check.mjs`) and a results document, as the iterations did. Every hard limit stands;
where a stage touches one, it is listed in section 4 for the owner's decision.

### Stage 1: see the thinking, structured answers, highlights

1. **Thinking shown.** `showThinkingSummaries` in the settings every chat is given. The thought opens
   while it is written and folds when the answer starts, with its length and time. It passes through
   the same scrub as every text (K6).
2. **Effort control** beside Model: standard, high, maximum. Kept per chat.
3. **A proper briefing for a trading chat**, in two parts, both fixed text in the source:
   - the *desk primer* (about one page): sites, seats, services, what each reading is, the units and
     the period of each figure, the definitions that prevent the mistakes of 2.2;
   - the *answer form*: the verdict in the first line; then the figures as a table; then "what I read"
     (reading, time, fresh or old); then "what I could not read"; then, only if something should be
     done on the estate, steps for a person. Short when the question is short.
4. **Highlights in the renderer**, still built as elements from text (K8):
   - callouts (note, warning, action for a person) from the standard quote marks;
   - figures: right-aligned in tables, negative and positive coloured, thousands separated;
   - state words as chips: OLD, not read, HALTED, OFF, withheld;
   - site and seat names as chips that open their page;
   - code colouring, a copy button on code and tables, a table that sorts by a column.
5. **Sources under every answer**, made by the Core from the steps of the turn, never from what the
   model says about itself: each reading (name, site, time, fresh or old) and each document passage
   (title, file, lines), each opening its page or the document at that line.
6. **A reading as a card**, not raw lines: title, time, a fresh or old badge, the lines, "open page".
7. **The events now ignored**: the wait for a limit with the time it ends, refused permissions,
   agents' own text, suggested follow-up questions as buttons.

### Stage 2: knowledge

1. **Index what exists** (each folder read first, as the working rule says): `docs/hunter`,
   `docs/softop_integration`, the seven documents in `docs/`, `docs/oracle`, `docs/phases`,
   `docs/compliance`, `nyse-oms/docs`, `docs/simulation`, the Guardian and Chronicle READMEs,
   `MIGRATIONS.md`, and the four definition documents among the plans, by name.
2. **More registries**, the same way the four of Nexus are indexed today: the alert, guard, order
   state and hold labels of Nexus; the quoter configuration schema; the message schema; the notify
   routing table; the SoftOp rules and parameters.
3. **Generated references**, written by a script of this repository from the source, with no AI, kept
   under `var/` and indexed: the alert catalogue (code, label, meaning, severity, who is told), the
   quoter parameter dictionary (field, meaning, range), the table guide (table, columns, comments),
   the API list of each service (route, method, what it returns). Each line names the source file.
4. **Written references**, in this repository's `docs/knowledge/`: the glossary and the definitions
   nobody wrote down (P&L, the credit line, sessions, risk limits). I draft them from the source and
   the records, each statement with its source; the owner or the desk corrects them. They are marked
   "draft, not confirmed by the desk" until then, and a chat says so when it uses one.
5. **Better search**: up to eight passages; a kind for glossary and catalogue that is tried first for
   "what is" questions; synonyms from the glossary; a new reading `document` that reads on in a
   document already found (by its id and lines, never by a path).
6. **The Knowledge page** shows what the index holds per source, what was left out and why, and which
   documents the chats used most.

Left out, as today: audits, the other plans, files named for credentials or connectivity, the venue
provisioning folders (many addresses), configuration files with addresses, vendor specifications.

### Stage 3: tools for the desk

All from what the Core already holds, cleaned like every reading, logged with the chat (K4). No tool
reaches a box, and none carries a market price (C6, H8).

| New reading | What it answers |
|---|---|
| `at` on every estate reading | "What did AUR look like at 14:30?": the same reading from the history, refused for a moment nobody was looking at (H3) |
| `changes` | What changed between two moments at a site or a seat: states, flags, positions, configuration versions |
| `pnl_history` | P&L of a site or seat through the day: the series behind the skyline, with its high, low and largest moves |
| `fills` with filters | By seat, instrument, strategy and time, with paging; totals by side and by strategy |
| `activity` | The desk's own resting size and fills of one instrument over time (the ribbon): quantities and times, no price |
| `incident` | One incident whole: evidence, notes, diagnosis, what was read when it opened |
| `builds` | What each box runs against `master`, and the state of the two clones (the Development page) |
| `accounts` | Usage and room of the five accounts |
| `glossary`, `document` | From stage 2 |
| "more" on a cut reading | The next part of a reading that did not fit |

Also: the estate tools loaded from the start of a chat, so a question does not spend a round finding
them (to be confirmed against Claude Code's settings).

### Stage 4: the desk's own skills, agents and memory

1. **Desk skills**, written by the application at each start into the accounts' shared folder from
   files of this repository (as it writes the seat's rules today), offered in the page as buttons and
   as `/commands`:
   - `/brief`: the state of the desk now, in the answer form: sites, seats, P&L, what is open or odd;
   - `/handover`: what happened since a given time, for the next shift;
   - `/seat <name>`: one seat in depth: state, P&L through the day, fills, hunters, what explains it;
   - `/incident <id>`: an incident review: timeline, what was read, what the runbook says, steps for a person;
   - `/explain <alert or term>`: from the catalogue and glossary, with the runbook passage;
   - `/eod`: end-of-day summary per seat.
2. **Desk agents** for long questions: a records researcher (knowledge only) and a session analyst
   (history readings only), so a deep question does not fill the chat.
3. **Memory the owner can see**: a page that shows what the trading chats keep as memory, with remove
   and edit. Nothing is remembered that the scrub would withhold.
4. **Chats**: search across chats, pin, export an answer or a whole chat as a file on this PC, a
   pinned plan of work, the context used so far.
5. **"Ask about this"** from every page hands the chat the name of what was on screen (site, seat,
   instrument, incident), so the first reading is the right one.

### Stage 5: prove it

1. **The P&L difference of 2.2** is run down first: which of the two figures means what, and whether
   this application's "P&L by seat" is right. A fault of the view is fixed; a matter of definition
   goes into the primer and the reading.
2. **A question set**: about 40 real desk questions with the readings a good answer must use and the
   facts it must state, run against the invented sample with the real Claude Code. It is the measure
   for each stage: before and after.
3. **An audit of every new path** for the limits: no price, no crude figure, no address, no secret, in
   any reading, card, source strip, generated reference or exported file.
4. **Cost**: tokens and seconds per question before and after, and what the primer adds.

## 4. Decisions for the owner

Each has my recommendation first. None is taken until you say so.

| # | Decision | Recommended |
|---|---|---|
| 1 | Show thinking: it adds a setting to the file every chat and session is given, which today holds the deny rules only | Yes. The deny rules stay as they are and stay pinned by their test |
| 2 | Index more of MarketMaking, including four named plans and more code registries (rule A10 says plans and source code are left out) | Yes, by name, each file read first; audits and the other plans stay out |
| 3 | Generated and written references kept in this repository | Yes; written ones marked as drafts until the desk confirms them |
| 4 | Desk skills and agents in the accounts' shared folder (K2 forbids configuration in the desk folder; this is a different folder, written by the application from its own source) | Yes, written at each start and checked like the seat's rules |
| 5 | History readings send past desk data to Anthropic, as today's readings send present data (decision D2 of the design covers it) | Yes |
| 6 | Memory for trading chats | Yes, with the page to see and remove it |
| 7 | A brief made by itself on a schedule (rule W8: the AI is asked by itself only when a person switched that on) | Not now: `/brief` on a click first |
| 8 | Default effort | Standard for the desk chat, high for development |

## 5. What was not checked

- Whether the output-style and skill folders follow each account's own folder: Claude Code's
  documentation does not say. Stage 4 starts with that test.
- Whether Claude Code offers a setting to load the estate tools at once.
- The meaning of the P&L difference at AUR (stage 5, item 1).
- No answer of a chat was compared with a Nexus panel.
- The size limits of a tool's answer in Claude Code.
