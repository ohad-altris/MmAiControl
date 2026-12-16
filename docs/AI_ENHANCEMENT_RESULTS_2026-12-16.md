# AI enhancement: what was built, proven and left out (2026-12-16)

The plan is `docs/AI_ENHANCEMENT_PLAN_2026-12-16.md`. The owner approved it on 2026-12-16 with all eight
decisions as recommended. This is the record of what exists after it.

Nothing here changes how the application reaches the estate. Every new reading is made from views the Core
already holds, or from the history it already writes; no route, box read or database read was added.

## 1. What a person sees now

| On the Ask and Workbench pages | Before | Now |
|---|---|---|
| The model's thinking | Hidden | Shown as text above the answer, with its length, folded when the answer is done |
| An answer | Free prose | Verdict first, figures in tables, callouts for what is wrong, important, a note, or steps for a person |
| A table in an answer | Plain | Numbers right-aligned, gains and losses coloured, click a heading to sort, copy as a sheet |
| Names of the desk | Plain text | Sites link to their page; seats and state words (HALTED, OLD, not read, up) are marked |
| An estate reading | A block of raw text | A card per part: title, when read, fresh / old / past moment, a link to the page it comes from |
| What an answer rests on | Not said | A strip under each turn: every reading and record passage used, with its time and state |
| Effort | Fixed | Standard, high or maximum per chat (desk starts on standard, development on high) |
| Desk commands | None | Six buttons: Desk brief, Handover, End of day, A seat, An incident, Explain |
| Old chats | A list | Searched by their words; a chat can be exported as a text file |
| What the chats remember | Invisible | Its own page (Ask, "What the desk chats remember"); a person can remove an entry |

## 2. What the AI knows and can read now

**The briefing** (`core/src/local/brief.ts`). Every desk chat starts with a fixed primer: the sites, the
seats, the systems and what each does, how the desk trades, what each figure means, and the form of an
answer. It is text in the source; no value of the estate is put into it.

**Readings: 17 became 25.** New: `pnl_history`, `activity`, `changes`, `incident`, `builds`, `accounts`,
`glossary`, `document`. Changed: `fills` takes a seat, a strategy and an instrument and adds totals by side,
seat, strategy and instrument; a long reading is read on in parts; sixteen readings take a past moment.

| Reading | What it gives |
|---|---|
| `pnl_history` | The P&L of each site through the twelve hours before the reading, with the largest moves |
| `activity` | The desk's own resting quantity on each side of one instrument, and its own fills, by minute. No price |
| `changes` | What a site's readings said at two moments, only the lines that differ |
| `incident` | One incident whole: evidence, notes, the first diagnosis |
| `builds` | What each box runs, beside master of this PC's clone |
| `accounts` | The usage and room of the five Claude accounts |
| `glossary` | The references first: glossary, alert catalogue, parameter dictionary, table guide, route lists |
| `document` | More of a record a passage named, by its number, 160 lines at a time |

**The records: about 400 documents became 481** (7 589 passages, built in 4.2 s on this PC). Added: the
hunter, soft-op, Oracle, phases, compliance and simulation documents, the order-management documents, four
named plans, four more Nexus registries, the quoter schema, the notify rules.

**References the Core writes itself** (`core/src/store/references.ts`, no AI, from the clone's files):

| File | Holds |
|---|---|
| Alert catalogue | 51 alerts: subject, label, meaning in Nexus's own words, the notify rule |
| Quoter parameter dictionary | Every field of the quoter configuration with the comment beside it |
| Database table guide | 91 tables with their columns and comments, as the migrations declare them |
| Route lists | Meridian 105, Sentinel 139, Pulse 23, Conduit 26 routes, with method and handler |

**Written references** (`docs/knowledge/`): a glossary and the P&L definitions. Both are marked as drafts
until the desk confirms them; each entry names the source it was taken from.

**Other names.** A search for "naked" also finds "unhedged", "realised" finds "realized", and so on for
fifteen pairs (`ALIAS_SETS`).

## 3. The P&L question the owner raised

Verified in Meridian's source: on a physical-book row the seat is the seat that **owns the instrument**
(stamped by the handler), not the seat that traded. A seat's own book is the seat's own executions. The two
differ by design whenever a seat trades an instrument another seat owns. The pages already said "Owner
seat"; the AI's reading did not, and now says "instruments owned by seat X" and "the seat's own book (the
P&L of its own executions)". The briefing and `docs/knowledge/pnl_definitions.md` explain it. Meridian's
figures are over the whole ledger, not a day's P&L; that is said too.

## 4. What was proven

| Check | Result |
|---|---|
| `npm run check` (lint, every test, interface build) | Clean; 323 of 323 tests (313 before, 9 new in `core/test/ai.test.ts`, more assertions in `chat.test.ts`) |
| `E2E_PORT=46140 npm run e2e` | 41 of 41 steps; the open desk chat and the memory page pass the tour at 1440, 1024 and 390 px |
| `node tools/chat/real-check.mjs` (the real Claude Code 2.1.348, this seat's own login, invented estate data) | 27 of 27 |
| The desk skills and agents, real Claude Code in a scratch folder | All six skills and both agents are listed and offered as commands |
| The index over the real clones | 481 documents, 4 left out by name (credentials, connectivity), 558 lines withheld |

What the real Claude Code showed: the thinking arrives as text; the turn names its sources; the glossary is
used and cited for the P&L question, and the answer is right; a chat on "high" answers on it; the estate
readings no longer cost a look-up step at the start of a chat (first answer 4.8 s against 6.7 to 7.7 s).

The tests found three faults in the new code, all fixed before this record:

1. The summary line of `pnl_history` was withheld by the price filter (the words "high" and "last" beside a
   figure). It now says "highest", "lowest", "newest sample".
2. The chat search route was placed where no query is accepted, so every search answered "bad query".
3. A moment given to a reading that is always about now was ignored and the reading answered as of now.
   It is now refused.

What the new tests pin: a moment is one form and nothing else; every argument outside its form is refused;
a past reading is marked PAST MOMENT and refused where the application was not looking; `activity` carries
no decimal figure; no planted price, crude name, account, host or token is in any new reading, at now or in
the past; a planted secret, address and crude figure do not come out of the index; a linked or oversized
file is never installed, indexed or shown; memory is removed by plain name only; the new routes answer
nothing without a login.

## 5. What the first pass left open, and how it was closed

| From the plan | State |
|---|---|
| The evaluation set of about forty desk questions | Built: `tools/chat/eval.mjs`. Forty questions put to the real Claude Code on this seat's own login, over the invented sample, each its own chat, each judged by fixed checks (the turn ended well, a reading of the right kind was made, the answer holds what it must, no market price, the turn says what it rests on). No AI judges an answer |
| Scored before and after | Done on eight questions on Fable, against this build and against the last commit built beside it (`--dist`). See the figures below |
| Cost before and after | Measured in the same two runs |
| Knowledge page: contents by source, which documents the chats use | Built: the counts by source, a References filter, and "Used by the chats" (the records the chats opened, newest first) |
| "Ask about this" handing over context | Built: the question names the readings to make for the thing asked about |
| Context meter | Built: a chat shows how much of the model's window its last step filled |
| Pinned plan of work | Not built, and nothing to build it from: Claude Code 2.1.348 offers a chat no plan or to-do tool (its tool list was read), so there is no plan to pin |
| The Watcher on a login about to end | Built: rule `claude-login` (medium, five minutes, limit seven days), with its cases in `watch.test.ts` |
| A scheduled brief | Left out on purpose (decision 7): the brief runs on a click |

The evaluation, 2026-12-16, real Claude Code 2.1.348, invented sample:

| Run | Passed | Mean time | Mean steps | Tokens read | Cost at list price |
|---|---|---|---|---|---|
| Forty questions, haiku, this build | 40 of 40 (see the note) | 7.5 s | 3.3 | 3.34 million | $0.14 |
| Eight questions, Fable, this build | 8 of 8 | 8.6 s | 4.5 | 757 000 | $2.38 |
| The same eight, Fable, the build of the last commit | 8 of 8 | 10.7 s | 5.3 | 821 000 | $2.20 |
| The six desk commands, Fable, this build | 6 of 6 | 27.6 s | 13 | 831 000 | $2.95 |

Note on the forty: the first run passed 37. The three that failed (the two P&L terms, the limits of the application)
were answered correctly from the briefing with no reading, and the check had demanded a reading. The check was
wrong, not the answer: those three now accept an answer without a reading, and passed when run again.

What the comparison says: on these eight questions the new build is about a fifth faster and takes fewer steps
(the readings are loaded at the start, so no step is spent on looking them up), reads 8 % fewer tokens and costs 8 %
more (probably the longer briefing, written to the cache once for each chat; not measured apart). Seven of the eight answers carry a callout in the
new build and none in the old one. Both builds answered all eight correctly: on questions this plain the gain is in
speed and form, not in right or wrong. Both runs used the seat's rules file as it is now, so the old build showed
its thinking too. Eight questions are a small sample.

The subscription accounts are not billed by the token; the cost column is what the same work would cost at list price.

## 6. What was checked afterwards, and what only a person can do

Checked on 2026-12-16:

- **The desk commands, to their end.** The text of each of the six was sent to a desk chat on Fable with the argument
  a person would give (`node tools/chat/eval.mjs --desk`). All six ended well, made 3 to 17 readings, answered with
  tables and callouts and said what they rest on. In the handover the model also tried a shell command for the time;
  the check refused it, as a person could.
- **Memory.** Asked to remember a preference, the real Claude Code in a desk chat wrote two files into its memory
  folder (`MEMORY.md` and one note) and the folder's name is the one the Memory page reads. **It did not ask first:**
  Claude Code writes into its own memory folder, and runs a shell command it judges to be read-only (`cat`, `ls`),
  without putting it to a person, whatever the mode. K2 in `CLAUDE.md` now says so. The Memory page shows every such
  file and a person can remove it.
- **Past readings on the real history.** On a private copy of this PC's own history (ten runs): 21 of 21 past
  readings answered as `PAST MOMENT`; a moment inside a gap was refused ("the application was not looking at that
  moment"), one before the history too; no withheld line, crude name or address in any of them. The copy was deleted.
- **The thinking in a terminal session.** With the seat's rules file the real Claude Code prints "Thought for 2s"
  above its answer (the text opens with Ctrl+O, as in any terminal); without it, nothing. To make this check, the
  first-run screens of Claude Code on this seat's own login were passed with Enter (default theme) and an empty
  scratch folder was marked trusted.
- **The five account folders.** The application's own check was run on them (never a login file read): two connected,
  both logins verified, tier, end date, week and Fable week read; three not connected.
- **"Current session".** The label of the 5-hour line is in Claude Code's own text; it was still never seen printed.

What only a person can do:

- Run a desk chat on the live estate with this build. The Core that is running was started before these changes:
  close its window and use the desktop launcher again.
- The glossary and the P&L definitions are drafts from the source and the records. The desk has not read them.
- `alwaysLoad` and `showThinkingSummaries` are settings of Claude Code 2.1.348 found by trying them. A later
  version may rename them; `node tools/chat/real-check.mjs` would then fail on "the thinking is shown".
- The design's condition for the Watcher (a week of running with no false incident) holds for the new rule too.

## 7. Accounts: connection and usage (added the same day)

The owner connected two accounts and the Accounts page did not show them fully. Inspection of the page, the code and
the two account folders (never a login file) found these gaps; all are closed.

| Gap | Cause | Now |
|---|---|---|
| "Connected" was never verified | It only meant that a login file exists | Claude Code is asked (`auth status`): verified, ended, or not asked yet with the reason |
| The day a login ends was "not exposed" | The page's note was wrong: Claude Code prints it | Shown per account, with a warning from seven days before |
| A new account showed "no reading" until its first answer | Usage came only from a running session or chat | Claude Code's own usage report is read for every connected account: at start, every 15 minutes, when a login terminal closes, and on "Check now". It costs nothing |
| "5-hour: no reading" on an account in use | Claude Code gives no 5-hour figure for these logins: not in the status line, not in a chat's stream, not in its usage report (seen on a Max login in use for hours). Why is not known | Said as "not reported" once the report was read, never as zero |
| A model's own weekly limit was invisible | Only the all-models week was read | Shown as its own gauge (this seat's own login on 2026-12-16: week 38 %, Fable 73 %). The recommendation and the automatic choice of a chat's account use the fuller of the two for the chat's model |
| A recommended account lost its "connected" mark | One pill for both | Two pills; the plan tier (max 20x, max 5x) beside them |
| After "Connect" nothing seemed to happen on a long list | The login terminal opened below the fold | It is brought into view |
| The `accounts` reading of the chats said less than the page | It was written before the check | It carries the login, its end and each model's limit |
| The Watcher did not alarm on a login about to end | No rule | Rule `claude-login`: Claude Code says the login of a connected account ended, or ends within seven days (1 to 30). Counts and days, no account name |

Proven: `npm run check` (the stand-in for Claude Code prints a mail address and an organisation with the login status,
and the tests search the page's data for both), `E2E_PORT=46140 npm run e2e`, the same check against the real Claude
Code 2.1.348 on this seat's own login (2.9 s for both calls), and the application's own check on the five account
folders (3.3 s): two logins verified with tier, end date, week and Fable week; three not connected.

Not seen: what the usage report prints while a 5-hour window is reported. The label "Current session" is in Claude
Code's own text, but the line was never printed for these logins. If its form differs from the two lines that were
seen, the page keeps saying "not reported" while a chat's own stream still gives the figure.
