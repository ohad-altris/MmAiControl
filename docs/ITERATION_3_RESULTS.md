# Iteration 3 results: Ask and Knowledge

Recorded 2026-12-14 on the project's seat on AUR-TRADER-01. Everything below was run on that day on
this PC. What was not run, and what waits for the owner, is listed at the end.

## What was built

An operator can ask a question in plain words and get an answer that points at evidence, and can
search the desk's own records. The AI is given no tool: the Core gathers the evidence itself and the
AI can only write text back.

| Part | Where | What it does |
|---|---|---|
| Knowledge index | `core/src/store/knowledge.ts` | A full-text index (SQLite FTS5, built into Node) over files already on this PC: program records, runbooks, playbooks, support notes, skills, four code registries of Nexus, architecture and spec documents, both `CLAUDE.md` files, this repository's `docs/`. Every line is cleaned before it is stored. Built at start, then only what changed, every ten minutes |
| Ask engine | `core/src/ask/engine.ts` | A fixed menu of nine readings (`estate, site, seats, positions, pnl, fills, problems, collection, knowledge`), evidence cards E1, E2, …, the prompt, one extra round in which the AI may ask for at most four more readings from the same menu, and the checks on what comes back |
| Headless run | `SessionHost.ask` in `core/src/local/sessions.ts` | One run of Claude Code per round: no tools, no MCP server, no slash command, no kept session, safe mode, the deny rules, an empty folder to stand in, the prompt in a private file that is deleted after the run |
| Account choice | `core/src/local/ask.ts` | The recommended account that no session is using; a question takes one of the two session places while it runs |
| Interface routes | `core/src/local/server.ts` | Four reads and three writes (ask, cancel, rebuild the index), all behind the login |
| Pages | `ui/src/pages/AskPage.tsx`, `KnowledgePage.tsx` | Ask: question, answer, warnings, evidence cards with time and "old", the readings made, a prepared action as text. Knowledge: search, filter by kind, passage with file and lines, the stored copy of a document |
| Acceptance set | `tools/ask/evidence.mjs`, `npm run ask:evidence` | 18 real trading questions and the cards the Core gathers for each, with no AI |

No runtime dependency was added.

### What a question does

1. The question is cleaned and bounded (1,000 characters). One question at a time, 30 an hour.
2. The Core plans the readings by fixed rules (the estate, what the words of the question name, the
   records) and makes them from the views of the live estate and from the index. Nothing reaches a
   box for a question.
3. Each reading becomes a card with the time of its oldest figure. Live readings get at most six of
   the first eight places; two are kept for the records.
4. The cards and the question go to one headless run of Claude Code. It may answer, or ask once for
   up to four more readings from the menu. A request outside the menu is refused and logged.
5. The answer is checked: every mark like `[E2]` against the cards that exist, every line against
   the non-display, market price, address and secret rules, a prepared action against the words of
   the seat's deny rules. What fails a check is flagged on the page; nothing is executed.
6. The question, its cards, every reading made and the warnings are kept (100 questions, 30 days).

## Done when

| Criterion | Result |
|---|---|
| A set of real trading questions each gets an answer whose evidence cards match the pages | Met with a stand-in for the AI, offline and live. Offline: 18 of 18 acceptance questions get the readings and records they need. Live (two runs against AUR and NY51): 12 questions each time; the P&L, build, verdict and position counts on the cards equalled the pages read just before and after. **An answer written by a real Claude account is not proved: no account is logged in on this PC** |
| No tool call in the log is outside the fixed set | Met. Live run 2: 46 readings for 14 questions, every one from the menu, none failed. The access log showed the same 33 routes as before the questions and none new; 0 refused. The AI itself has no tool to call |

## Checks run

| Check | Result |
|---|---|
| `npm test` | 184 pass, 0 fail, 0 skipped. 44 are new for this iteration (29 written with the code, 15 after the audit) |
| `npm run build:ui` | Clean; the page script is 158 kB compressed |
| `npm run e2e` | 22 of 22 steps in Chromium with the stand-in: Knowledge (search, filter, open a document), Ask (marks open cards that match the pages), answers that break the rules (a card that does not exist, a crude price, a forbidden command, free prose) each shown with what is wrong, an old reading marked old while paused, the phone layout; no page error; nothing asked outside this PC |
| `npm run ask:evidence` | 18 of 18; the largest prompt is 14,924 characters |
| Architecture fence, by mutation | 31 forbidden changes were each planted in a copy of the source; every one failed the tests (23 the fence itself, 8 the behaviour tests). They include the 18 the audit showed surviving |
| The real index | 395 documents (268 records, 76 runbooks, 4 registries, 47 documents), 5,279 passages, built in about 3.5 s, an unchanged rebuild in about 20 ms. 365 of 70,549 lines are withheld (0.5 %); 4 files are left out by name. A scan of what was stored found no full address, no partial subnet, no internal host name and none of the known key shapes |
| The real Claude Code, no login | Started through the real pseudo-terminal with the real arguments under a scratch account folder: the arguments are accepted (including `--safe-mode`), one result object comes back, "Not logged in" is shown as a failed question in 1.4 s, the prompt file is gone, the folder it stood in is empty |
| Live run 1 (before the audit) | 12 questions answered; cards matched the pages; 0 new routes, 0 refused; paused question: 0 reads, live cards marked old |
| Live run 2 (after the fixes) | The same 12 questions: all answered, cards matched the pages (84 position rows, 31 open at AUR), AUR and NY51 up on build `704fc7978`, NY5 not read. 33 distinct routes, none new during the questions, 0 refused. Then paused: the question was answered from readings 23 to 68 s old, every live card marked old, the answer flagged, 0 reads made, 0 ssh links open |

Both live runs used the stand-in on this PC and a scratch accounts folder: nothing was sent to
Anthropic.

## The audit

An independent audit attacked the new code offline: prompt injection, escape from the menu, leaks
of prices, addresses and secrets, the file handling of the index, the headless run, and the fence.
It found the framing of the prompt, the menu, the check of the marks, the account and cap checks
and the text-only rendering sound, and 17 defects. All are fixed, each with a test.

| # | Found | Fix |
|---|---|---|
| 1 | High. The cleaning of a line missed: an address before a full stop, a subnet written `a.b.c.x`, internal host names, and secrets not written as `word: value` (a table cell, a command-line option, `user:password` after `-u`, a setting named `…_AUTH` or `JWT`, a cookie, a key by its shape, the body of a key block, a value on the line after `password:`); zero-width and wide characters hid a word | Cleaning now first removes what hides a word, then tests the whole line. `cleanLines` also sees what a single line cannot: a key block, a table, the next line. Addresses in every written form and internal host names are masked. A file whose own name would be changed by cleaning is left out |
| 2 | A card was marked fresh while some of its figures were old (fills, outstanding orders, quoting, windows, Sentinel, Conduit, a seat's positions) | The card's time is the oldest of every reading on it, it is old if any is, and an old figure says "(OLD, read …)" beside it |
| 3 | The positions card said the rows it left out had no open position when they had; a cut card was not announced to the AI | The line says how many rows are not listed and how many of them are open; a cut card carries `cut="yes"` and a line saying so, and the rules tell the AI not to conclude from what is left out |
| 4 | Eight live cards could crowd the records out; a word in another form (policies, bodies) lost its passage in Ask | Two of the first eight places are kept for the records; a site with nothing to read gets no card unless the question names it; the half-of-the-words rule applies only when no passage holds every word |
| 5 | Crude: the line was cut before it was tested; a table row with a bare id; bare `CL`, `/CL`, oil, NYMEX, Brent; the name on one line and the number on the next | Tested before the cut; the wider names; table rows under a crude heading or with a listed id in a cell; a number spelled in words; in an answer, a number on the line beside the name |
| 6 | A prepared action hid a forbidden command in its reason, across two steps, or behind unseen characters | Compared by letters and digits alone over the title, every step and the reason together |
| 7 | One hostile file held the Core for 1.6 s | Cleaning gives way every few milliseconds inside a file; every pattern is linear in the length of a line; a line over 20,000 characters is withheld; a file is cut at 20,000 lines and says so |
| 8 | A run whose end was never reported left Ask busy for ever and its prompt on disk | The engine gives such a run up 15 s after the time limit and removes the prompt; the session host gives the place back 9 s after it killed the run |
| 9 | Beyond 3,000 files the index dropped the rest silently | The first file left out is named, once, with the reason |
| 10 | The history file was trusted as stored: a missing field broke the page; a question dated in the future used up every hour | Every item is rebuilt field by field by type; only questions a run was started for, dated in the past hour, count |
| 11 | A refusal by the session host was shown as "The Core failed" and counted against the hour | The host's own words are shown; a question for which no run started is not counted |
| 12 | The prompt file could be a link; a file with a second name could be indexed; a file was looked at and opened in two steps | The prompt must be a plain file with one name, readable by this user only. The index opens a file once, without following a link, and judges it through that opening; a file with more than one name is left out |
| 13 | Error texts carried local paths to the page | Paths are replaced in every error that reaches a page |
| 14 | Any line of JSON with a `result` was taken as the answer | Only the object of type `result` is |
| 15 | One mark cleared the "unsupported" warning; a market price written by the AI was not checked | The page says how many sentences point at no card; a line with a price word and a decimal number straight after it is withheld (the desk's own fill prices, written "at <price>", pass) |
| 16 | 18 changes to the code that the fence did not notice | The fence now pins: every import however written, the `node:fs` names and each call of them in the engine and the index, how the engine may use its options and the live estate, one fixed string per SQL statement, the two lines of the headless run, the one call answered before the login on each side, the folders of `core/src`, who may pause or pace collection, and what `serve.ts` asks of the session host |
| 17 | Weak or missing tests for the above | 15 tests added; the mutation run above is the proof |

Kept as it is, and why:

- The cleaning is a pattern match. It cannot know a password written in a plain sentence ("log in
  with admin and …"), a crude price disguised as a date or a record id, or a forbidden command split
  by other words. It prefers withholding: "a token is needed" is withheld too.
- An ssh alias such as `user@aur` is not masked: it is not an address.
- A search holds the Core for 40 to 90 ms on the real index.
- A record may quote a market price from the past in a form the price rule does not know. The live
  views hold none (C6).

## What is not proved, and what waits for a decision

| Item | State |
|---|---|
| A real answer | Not proved: no Claude account is logged in under `~/.claude-accounts`. Everything up to the run and everything after it is proved with the stand-in; the real program was run only as far as "Not logged in". First real use will show the quality of the answers, their time and cost, and whether `--safe-mode` keeps the given instructions as expected |
| What a question sends to Anthropic (design decision D2) | The question and the evidence cards: positions, P&L, the desk's own fills, service states, passages of records. Never a market or crude price. The Ask page says so beside the button. Whether that is acceptable for live data is the owner's decision; until an account is logged in nothing can be sent |
| Subscription account instead of an API key | The design described an API key and a tool loop. Built instead: Claude Code on one of the five accounts, with no tools, and the Core doing every reading. No key is stored on this PC. It means no streaming: the answer appears when the run ends |
| Which model answers | `sonnet` unless the Core is started with `--ask-model <name>` |
| Token-like values in three records (PBTASSET-1029, CRYPTOSEAT-1110, FBTFET-1119) | Short values in backticks after the word "token". They are now withheld. If they are asset codes and not secrets, the owner can say so and the rule can be relaxed |
| Files left out of the index by name | `guardian_token_rotation.md`, `infrastructure_connectivity_reference_2026-09-30.md`, `secrets_rotation_2026-08-19.md`, `server_connection_reference.md`. Audits, plans and source code beyond the four registries are not indexed either |
| Operator check of answers against the seats | Deferred by the owner until all iterations are built |
| Memory of a real headless run | Not measured (it needs a login). A question holds one of the two session places while it runs |
| NY5 | No route from this PC; a question about it gets a card that says "not read" |

## State left on this PC

- The Core is running on `127.0.0.1:46100` with `--live`, and collection is **paused** (saved in the
  database). No ssh link is open.
- `var/app/knowledge.db` is the index (a cache; it can be deleted). `var/app/ask-history.json` was
  removed after the live runs: it held only stand-in answers.
- No Claude account is logged in. The first question on the Ask page will say so.
- Nothing is committed or pushed.
