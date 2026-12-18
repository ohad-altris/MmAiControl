# Interface: space for the answers, fewer actions. Audit and plan, 2026-12-18

Asked by the owner on 2026-12-18, with a screenshot of the Ask page at 1920 × 1080: the chat window must use
the screen, the list of chats must not stand open all the time, and whatever can roll away (menus, navigation,
settings) should, on every page. This is the audit and the plan. It was implemented the same day with the
recommended options of section 7: see `docs/UI_FOCUS_RESULTS_2026-12-18.md`.

How it was done: the source of every page and the stylesheet were read; the owner's screenshot was measured; the
tour pictures of the last end-to-end run (every page at 1440 px, invented data) were looked at one by one, the
chat pages and the shell by one reader and the other 23 pages by a second. Not done: nothing was measured on the
Remote Desktop screen itself, and the 1024 and 390 px pictures were looked at only for the chat page.

## 1. What the screenshot shows

Of the 1920 × 1080 screen, the text of the answer has about 825 × 615 px: roughly a quarter.

| Taken by | Size | Why it is there |
|---|---|---|
| Top bar | 2 rows, about 80 px | Four clocks and the curfew push the right-hand group onto a second row |
| Left rail | 200 px wide | Icon and word for 14 pages, always open |
| List of chats | about 320 px wide | New-chat form (model, account, title, button), search, memory link, then the chats: always open |
| Empty margins | about 250 px each side | The transcript column is capped at 920 px and centred (`.transcript .col`) |
| Chat bar | about 50 px | Title, state, four selects, Export, Forget |
| Desk commands, box, footer | about 150 px | Six buttons on their own row, the box, two lines of details |
| Time scrubber | about 55 px | Full controls, on a page that is always about now and cannot be replayed |

Other things seen on the same screenshot:

- The three chats are all called "Desk chat": the list cannot be told apart.
- "Rests on" takes four rows of chips under one answer.
- The model, effort, approval and account are shown twice (bar and footer).
- To approve a step, a person must find it in the transcript; nothing by the box says one is waiting.

## 2. Phase 1: the Ask page and the Workbench chat (one component, both gain)

Target: the answer gets about 70 % of the screen in the ordinary view and more in the focus view.

| # | Change | Where | Size |
|---|---|---|---|
| A1 | **The list of chats is a drawer.** Closed while a chat is open; a "Chats" button in the chat bar (and a key) slides it over the transcript, a pin keeps it open beside it. With no chat open the list is the page, as now. The state is remembered | `pages/ChatPage.tsx`, `.wb.chats` | M |
| A2 | **New chat is one button** ("+") in the chat bar, with the defaults. Model, account and title of a new chat move into the drawer, behind "Options" | `ChatPage.tsx` | S |
| A3 | **A chat names itself** from the first words of its first question (scrubbed like every title, 60 characters), until a person renames it | `local/chat.ts` (`send`), test in `chat.test.ts` | S |
| A4 | **The transcript uses the width.** Prose keeps a readable measure (about 110 characters); tables, readings, code, steps and the "for a person to do" boxes take the full column, up to about 1600 px. The box and the footer follow the same column | `.transcript .col`, `.composer`, `.md` in `styles.css` | S |
| A5 | **The chat bar is one thin row.** Title and state on the left; model, effort, approval and account become one summary ("fable · standard · ask me · automatic, now OhadA") that opens a small panel with the four selects; Export and Forget go into a "more" menu | `Chat.tsx` (`ChatWindow`) | M |
| A6 | **The footer is one line.** The desk commands move into the row of the box as compact chips (and stay under "/"); the details (tools, agents, skills, context, cost) fold behind one "details" control; the sentence about what goes to Anthropic stays visible, short, beside Send (owner's decision D2) | `Chat.tsx` (`Composer`, footer) | S |
| A7 | **A finished turn is compact.** Its steps fold into one line ("11 steps · 9 readings · 23 s", opens on click); thinking stays folded; "Rests on" is one row with "+6 more". A running turn stays open as now | `Chat.tsx` (`Part`, `Sources`) | M |
| A8 | **Moving through a long chat.** A "latest" button when scrolled up; previous and next question by key; the question of the turn on screen stays as a thin line at the top of the transcript | `Chat.tsx` | M |
| A9 | **A waiting approval comes to the person.** A bar above the box says what waits, with Allow and Refuse and their keys, and a jump to the step. What a person approves is unchanged (K2, K3, K7) | `Chat.tsx` (`Approval`) | M |
| A10 | **Answer tools.** Copy on an answer, on a table and on a code block; "export this answer"; tables in an answer get a sticky header and right-aligned figures | `Markdown.tsx`, `Chat.tsx` | S |
| A11 | **The list itself.** Two lines a chat instead of three; "Today", "Earlier"; a chat waiting for a person sorts first | `ChatPage.tsx` | S |
| A12 | **Memory** ("What the desk chats remember") becomes a tab of the drawer | `ChatPage.tsx` | S |

Keys (shown in a small "Keys" panel, never only in a tooltip): open the chats drawer, new chat, focus the box,
previous and next question, focus view. The terminal still takes every key and F6 still leaves it.

## 3. Phase 2: the shell, for every page

| # | Change | Where | Size |
|---|---|---|---|
| S1 | **The rail rolls up** to icons (48 px), by a button and a key, remembered. Each icon keeps its name for a screen reader and shows it on hover and focus; the incident count stays on its icon | `App.tsx` (`Rail`), `.app`, `.rail` | M |
| S2 | **The top bar is one row at 1920.** One clock (Israel) with the others and the curfew in a panel that opens from it; the right-hand group stays on the row. The site chips, the incidents chip and "Pause all collection" never fold | `App.tsx` (`TopBar`) | S |
| S3 | **The scrubber is thin where it has nothing to do.** On a page that is always about now it is one 24 px line that still says so ("this page is always about now"), and opens to the full bar on click. On a page that follows it, it stays as now | `Scrubber.tsx` | S |
| S4 | **Focus view.** One key or button: rail to icons, drawers closed, top bar to its thin form (chips and Pause stay), scrubber thin. The same key brings everything back | `App.tsx` | M |
| S5 | **One page head.** Title on one line; the description and the rules text at the foot of a page go behind a remembered "About this page"; the "recorded fixture" sentence is dropped where the top bar's chip already says it. The paused and no-source banners stay | shared `PageHead` in `live.tsx`, every page | M |
| S6 | **One toolbar row** for view tabs, site tabs and filters, staying at the top while the page scrolls | `live.tsx`, Trading, Reference, Timeline, Incidents, Access | M |
| S7 | **Choices are remembered**: filters, the site, a window, "show flat" (`useStored` in `hooks.ts`); a change of view keeps the site | `hooks.ts`, the pages | S |
| S8 | **Tables**: the main table of a page takes the height that is left (no fixed `vh` caps, one scroll bar), its header stays, columns sort, a "compact rows" switch (text stays 14 px) | `styles.css`, `live.tsx` | M |
| S9 | **Small faults**: long labels in a value list wrap (`dl.kv`); half-width cards cut 9 and 10 column tables; three unstyled controls (Timeline "Show older", Knowledge "Used by the chats", Accounts "rename") | `styles.css`, three pages | S |

## 4. Phase 3: page by page

Each line is what is specific to the page, beyond phase 2.

| Page | Found | Change | Size |
|---|---|---|---|
| Estate | Map is a fixed 460 px high; 13 select buttons and a three-row legend always open; site cards below the first screen | Map height from the window; buttons into one "Select"; legend folds; incident strip into the side column | M |
| Sites | 4260 px long: the reads table is 67 rows with no filter; five P&L reads look identical; latency column off screen | Reads: "problems only" first, grouped by tier, folding; show the book each read asks for; services full width | M |
| Seats | Six cards of 480 px: two screens, no comparison; one sentence repeated six times; the reason a seat is not quoting is at the bottom | A matrix on top (one row a seat), cards on click; reason under the card's head | L |
| Trading · Positions | No sort, no symbol find | Sort (total first), find box | M |
| Trading · P&L | A site not read takes a whole card; no desk total | One-line strip for a site not read; a desk total that names what it leaves out | M |
| Trading · Fills | Table cut at 64 % of the height; rows move every 3 s while being read | Full height; hold the list while scrolled, with "n new"; instrument find, side filter | M |
| Trading · Books | 1950 px on one scroll; four seat books as 3 + 1 | Four in a row; jump chips (Books, Reconciliation, Clearer, Credit, Forward, OTC) | S |
| Trading · Hunters | Column meanings only in tooltips (against the rule "a reason is never only in a title"); a 90 px chart of a flat line; thresholds table cut | A visible column key; chart into the header; thresholds full width | S |
| Trading · Rolls | Two tables of 9 and 10 columns in half-width cards | Stack them full width | S |
| Trading · VolBot | A cell full of dashes when parameters are missing; a column with no heading | One "not reported" pill; "Flags" heading; events fold | S |
| Trading · Skyline | Fixed 320 px high, bars capped at 44 px: half the card empty; a bar is named only on hover | Height from the window; symbol under a bar; a bar links to its ribbon | M |
| Trading · Depth | Cells fixed at 12 px: the right of the card empty; no time marks | Cells sized to the card; time marks | M |
| Trading · Ribbon | The "now" label at the right edge looks cut on the 1440 picture (to be checked: the tour would refuse it); no time marks | Fix the label; summary as five tiles above; time marks; previous and next instrument | S |
| Reference | One find box shared by two views; cells wrap to two lines | A find per view, remembered; no wrap | S |
| Timeline | 350 px before the first event; five filters, none kept | Site state as one pill each, opening when something is not read; severity as three chips; full height | M |
| Incidents | Only the title opens an incident; acknowledge takes three steps; the list keeps half the width beside a detail | Whole row opens; "Ack" in the row; narrow list beside the detail; actions in the detail's head; move by key | M |
| Terminal | The session list (320 px) cannot be closed; the new-session form is always open | The same drawer as the chats; form behind "+ New session"; gauges as two figures | M |
| Development | 1950 px, seven cards; three "not master" pills a row for an ordinary state | Tabs or folding cards; mark only the exception | M |
| Accounts | An account not connected takes a full row with empty gauges; login terminal opens below and the page jumps | One compact row each; terminal beside the list | M |
| Knowledge | Status cards stand above the search and above an open document | Hide them in a document; search box takes the width | S |
| Access log | Charts capped at 480 px wide; rows move while read; no route find; a row's age only in a tooltip | Charts share the width; hold while scrolled; route find; age as text | M |
| Settings | 3900 px; 19 Watcher rules of 80 to 130 px each; 900 px of empty panel beside | A rule is one line with its text folded; balanced columns; a strip of sections | M |

## 5. What does not change

- "Pause all collection", the site chips and the incidents chip are never folded away, in any view.
- A value that was not read still says "not read"; a page in replay still says so; a page that is always about now
  still says that (S3 keeps the words on the thin line).
- A reason is never only in a tooltip: what folds is real text in the page, behind a control with a name.
- Type stays on the scale (12 to 32 px, nothing under 12); no 3D; nothing loaded from outside this PC; no new
  dependency. Remembered choices are kept in the browser of this PC and hold no estate data.
- The chat is still Claude Code with the same rules, approvals and scrub. A3 is the only change in the Core.
- The terminal takes every key; F6 leaves it.

## 6. Proof

- `npm run check`, and the end-to-end tour at 1440, 1024 and 390 px, with a new width of 1920 and each page
  walked in both forms (open and rolled up, ordinary and focus view). The tour's own rules (nothing cut, every
  control named) apply to both.
- New steps in the end-to-end run: the drawer opens and closes by button and key and is remembered; a chat is
  named from its first question; an approval is given from the bar by the box; focus view keeps Pause reachable.
- A measurement written into the results: the share of a 1920 × 1080 window the transcript gets, before and after.
- The owner looks at it on the Remote Desktop screen: that is the one check the tour cannot make.

## 7. Order, and what the owner decides

Order: phase 1 with S1 to S4 (everything the screenshot is about), then S5 to S9, then the pages, the longest
first (Sites, Settings, Seats, Development, Books).

To decide:

1. **The thin scrubber on pages that are always about now (S3).** Recommended. It changes how a rule of the
   interface is met (the words stay, the bar shrinks).
2. **How the chat opens.** Recommended: drawer closed and rail open by default, each remembered once changed.
   The alternative is to start in the focus view.
3. **Prose width (A4).** Recommended: a measure of about 110 characters for prose, full width for tables and
   readings. The alternative is everything at full width, which is harder to read on a 1920 screen.
