# Interface: space for the answers, fewer actions. Results, 2026-12-18

The plan is `docs/UI_FOCUS_PLAN_2026-12-18.md`. The owner chose the recommended options: the thin scrubber on
pages that are always about now, the chat list as a drawer that starts closed, prose at a readable width with
tables and readings at full width. All three phases were built in one change.

## The measure

Of a 1920 × 1080 window, the column of an answer in a desk chat:

| | Width × height | Share of the window |
|---|---|---|
| Before (measured on the owner's screenshot, with the browser's own bars) | about 825 × 615 px | about 24 % |
| Now, ordinary view | 1600 × 876 px | 68 % |
| Now, focus view | 1600 × 892 px | 69 % |

The end-to-end run measures this at every run and writes it to `var/e2e/tour/chat-share.json`; it fails under
45 % (ordinary) or 60 % (focus).

Page lengths at 1920 px on the sample: Sites about 4260 → 1290 px, Settings about 3900 → 2230 px.

## What was built

**The frame (every page)**
- The rail rolls up to icons (button, Alt+R), remembered. Under 820 px it is the bar at the bottom, as before.
- The top bar is one row at 1920 and at 1440: one clock, the others and the curfew in a panel that opens from it.
- A "View" menu: focus view (Alt+Z), rail rolled up, compact rows in tables, and the list of keys.
- Focus view rolls up what can roll. The sites, the incidents and "Pause all collection" stay on the bar; the tour
  checks the pause button on every page in focus view.
- On a page that is always about now the scrubber is one line that says so and opens when asked. While a past
  moment is shown it is always the full bar.
- Shared parts: `PageHead` (title on one line, the notes behind "About this page"), `Fold`, `Find` (`/` reaches
  it), `useSort`, `useStored` (a choice kept in this browser), a page whose main table takes the height left.

**The chats (Ask and Workbench) and the Terminal**
- The list is a drawer (button, Alt+C), closed while a chat is open, with a pin to dock it; "+" and Alt+N start a
  chat with the defaults; the options of a new chat fold.
- A chat names itself from its first question (Core, scrubbed like every title; a rename always wins).
- The bar is one row: title, state, one summary of model, effort, approval and account that opens the four
  selects, and "More" with Export and Forget.
- The transcript uses the width (to 1600 px); prose keeps about 110 characters.
- A finished turn folds its steps into one line; a step that asks, failed or was refused, also inside an agent,
  stays on the page. "Rests on" is one row with "+N more".
- What waits for a person is in a bar above the message box, with "Show the step".
- "Latest" when scrolled up; Alt+↑ and Alt+↓ between questions; the question of the turn on screen as a thin line.
- Copy on an answer, a table and a block of code. The text is still built as elements, never as HTML (K8).
- The foot is one line: context, the sentence about Anthropic, "Details".

**The pages**
- Estate: map height from the window, one "Select", folding legend, incidents beside the map.
- Sites: services full width; the reads list shows problems first, by tier, with find and sort.
- Seats: a matrix of all seats on top, the cards below with the reason first.
- Trading: one toolbar row; the site is kept across views; Positions sort and find; a desk total on P&L that names
  what it leaves out; Fills at full height with find, side and a held list ("N new fills"); Books in one row with
  jump buttons; wide tables stacked on Hunters and Rolls; Skyline and Depth sized to the window and the card, time
  marks on Depth and Ribbon, the Ribbon's cut label fixed.
- Reference: a find per view, sortable lists at full height.
- Timeline: one pill a site, severity chips, find, full height. Incidents: the row opens, "Ack" in the row, j/k,
  a narrow list beside the detail. Development: tabs, one mark a row of the build matrix. Accounts: compact rows,
  rename in place, the login terminal beside the list. Knowledge: status in one line, a document takes the page.
  Access log: route find, held list, charts at the card's width. Settings: one line a rule, section strip.

## The review after the implementation

Two independent readers read the change. Eighteen findings, all fixed:

| Found | Fix |
|---|---|
| Sites said "None of the N reads has a problem" while the site was paused or its link down (a state is of the last time a read was asked) | A read not answered for three of its periods is a problem; while a site is not being asked the page says so and lists every read |
| Timeline could say "AUR · reading" for a minute after a pause or a failed link | "Reading" only while the site is up |
| Development could say "every service at master" when a service did not report whether it was built from uncommitted changes | Only when it reported that it was not |
| The desk total said "not read" when every site was read but old | "No fresh reading" |
| "Ack" could show on rows of a past moment for an instant after returning to now | Not on such rows |
| The skyline's new links sat inside a picture, unreachable for a screen reader | A group with a name |
| Access log: "N new reads" ignored the find box; a change of list kept the scroll | Counted by the find; a new list starts at its top |
| With the rail rolled up, the navigation under 820 px could not be scrolled | The rolled-up form only where the rail stands at the side |
| A step of an agent that failed or was refused could sit inside a folded turn; "Show the step" then did nothing | Such an agent is not folded; "Show the step" opens the turn first |
| Opening a fold near the bottom jumped the view to the end | The view stays |
| The line "this is a recorded fixture" had been removed although the top bar says it only while collection runs and the window is wide | The line is back, thin |
| A held Alt+N made several chats; Alt+Z and Alt+R were dead on a Hebrew layout | A held key counts once; keys go by their place |
| A choice did not hold when the browser's store was closed | It holds until the page is loaded again |
| A message queued during a turn split that turn in two | A turn runs to its result |
| Closing a panel or the drawer by Escape dropped the focus to the top of the page; `aria-controls` named panels that were not there | The focus returns to the opener; named only while open |

## Proven

| Check | Result |
|---|---|
| `npm run check` | Clean, 340 of 340 (one new test: a chat names itself) |
| `E2E_PORT=46140 npm run e2e` | 42 of 42. New: a step for the frame, the tour at 1920 px and in focus view (five passes of 27 pages), the share of the window |
| Pictures looked at | Ask chat, Estate, Seats and Settings at 1920; Sites in focus view |

## Not proven, and one thing found on the way

- **The real Claude Code check does not pass at the moment, and not because of this change.** Claude Code updated
  itself from 2.1.348 to 2.1.351 on 2026-12-17. With this change it gave 26 and then 24 of 27; the committed code
  of before, run the same hour, gave 26 of 27. What fails varies: the turn ends before "Stop" reaches it, and an
  Explore agent now sometimes runs in the background, so the turn ends before its report. The checks are
  timing-sensitive; whether the chat should show a turn as still open while a background agent runs is a question
  for a change of its own.
- The pictures are of the invented sample. The Remote Desktop screen was not looked at.
- Not every page was looked at in every form: the tour's rules ran on all of them, the eye on five.
- Things the tour cannot see: the held lists (Fills, Access) while new rows arrive, the drawer pinned, Incidents
  with a detail open, the login terminal beside the accounts, a queued message, an approval inside an agent.
- "Export this answer" of the plan (A10) was not built; the whole chat exports as before.
- The whole-desk reads on Sites still look alike: the view does not carry the book a read asks for.
