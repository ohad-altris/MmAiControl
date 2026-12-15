# Interface enhancement: results

2026-12-15. What was done of `UI_ENHANCEMENT_PLAN_2026-12-15.md`, what was checked, what was left out and
what was not proved. No feature, view, route or reading was added: the change is in the stylesheet, in how
the existing charts and the map are drawn, and in the tour that keeps the standard.

## What the owner's screen showed first (step 0)

The session is Remote Desktop at 1920 x 1080, 100 % scaling, font smoothing on. A capture of the screen
taken on this PC was sharp: the softness the owner sees is added afterwards by Remote Desktop's
compression, and it bites hardest on what the interface had most of: text of 10 to 12.5 px, thin weights,
fractional sizes, 9 % borders and lines drawn between pixels. The answer is therefore larger, heavier,
higher-contrast drawing on whole pixels, not a setting of this PC (S8: none was changed).

One more finding: Remote Desktop switches Windows animations off, so Edge asks for reduced motion and the
map does not move (the legend says "motion off: this browser asks for reduced motion"). That is hard limit
H10 working as written. It was **not** changed. Whether the map should move anyway under Remote Desktop is
the owner's decision.

## What changed

| Area | Before | After |
|---|---|---|
| Type | 75 sizes declared, 53 of them 12.5 px or less, 25 fractional | 12, 13, 14, 15, 16, 18, 24, 32 px only; body 15 px on a 22 px line; small mono text at weight 500; figures tabular |
| Colour | Borders at 9 % and 16 %; two surfaces hard to tell apart; grey text near the limit | Borders 14 % and 24 %; three surfaces; text colours at 5.6:1 or better on every surface (the audit's figures); red pill text lightened for a selected row |
| Cards, lists, tables | 9 px padding, 31 px rows, 86 px label column | 16 px padding and gaps, 46 px headers, rows of about 37 px with a faint zebra and hover, 120 px label column |
| Pills and chips | 11 px, outline only | 12 and 13 px, tinted fill, even spacing when they wrap |
| Controls | Browser selects and checkboxes, 1 transition in the whole sheet | Own selects and checkboxes (drawn with `data:` pictures, which the security policy allows), 34 px fields, 32 px buttons with hover, pressed and disabled states, 120 ms eases, thin scroll bars |
| Frame | Top bar two rows at 1440 px, rail 176 px | Top bar one row of 52 px at 1440 px (two rows at 1024 px), rail 200 px with 40 px entries, scrubber track 32 px; Workbench has its own icon |
| Map | Labels 10 to 11 px, lines of 1.2 to 1.6 px between pixels | Every label 12 px or more on a plate, lines 1 or 2 px, the states canvas snapped to the device's pixel grid (`snap`, also at 125 % and 150 %); the New York venue gate moved clear of the ny5 tower; incident marks larger |
| Charts | Sparklines, the timeline strip and the ribbon stretched by a `viewBox`; the skyline fixed at 1000 units | Each drawn at the width of its box, one unit for one pixel (`useWidth`): skyline, ribbon (220 px high), P&L, hunters and link sparklines, the timeline density strip, the access-log bars |
| Sites | The "checks" cell as grey text | The same checks as small tags, failures first |
| Terminal | 13 px, weight 400 | 14 px, weight 500 |
| Chats | 13 to 14 px, list 280 px | Text 15 px on a 24 px line in one 860 px column with the composer, list 320 px |
| Login | 360 px card | 420 px, 44 px fields |
| Movement | None | A figure of money lights its ground for 0.7 s when it changes (only while the page shows now, never on a step of the scrubber); a page fades in over 160 ms. Both are off under reduced motion |
| Phone width | 44 px bar | 60 px bottom bar, 12 px labels, larger rows |

The standard is kept by the tour of `npm run e2e`, which now also refuses text under 12 px and a fractional
font size on any of the 25 pages at three widths, and by the working rules in `CLAUDE.md`.

## Audit after the work

An independent reading of the whole change found nine faults. All were checked against the source and fixed:
login fields that had lost their size to a more specific rule; the current-page mark on the wrong edge at
phone width; disabled selects that looked enabled; the pixel snap wrong at any display ratio but 1; the
money flash firing on every scrubber step and when a tab was changed; red pill text under 4.5:1 on a
selected row; four map labels still under 12 px (the tour cannot see into a canvas); the width watch rebuilt
at every drawing; the chat column and its composer of different widths. It confirmed that H10 is not
weakened, that nothing is loaded from outside the page and that no price is shown.

The tour itself found, and these were fixed: pills touching in Hunters, VolBot and value lists; a row of
Accounts wider than its column at 1024 px; the empty half of the rates card in Settings. One rule of the
tour was corrected: a tag in a row that is scrolled out of its list is not on the page and is no longer
compared with what lies under the list.

## Checks

| Check | Result |
|---|---|
| `npm run check` (lint, every test, interface build) | Lint clean, 308 of 308 tests, interface built |
| `E2E_PORT=46140 npm run e2e` | 41 of 41 steps; the tour of 25 pages at 1440, 1024 and 390 px (75 views) with 0 findings, the two new type rules included |
| `node tools/bench/map.mjs` | Frame gap median 33.3 ms (30 a second), none over 50 ms; page task cost 10.5 / 14.8 / 19.7 % of one processor at the three settings (before: 11.8 / 16.1 / 20.3 %); Core 94 MB |
| `node tools/chat/real-check.mjs` | 20 of 20 against the real Claude Code |
| Ports | 46100 only (the running application) before each listening run, asked from Windows |

The estate was not read by any of this.

Found on the way, not part of the interface: two Timeline steps of `npm run e2e` began to fail at about
19:50 on 15 December, because the invented sample's events are dated 14 December and the page opens on a
span of 24 hours. The steps now widen the span first. One of them still needs an event younger than the
scrubber's seven days: **after 21 December 2026 it will fail until the sample is written again**
(`npm run sample`), which was not done here because it changes the fixture every test reads.

## Left out, and why

- **Would add an element or a behaviour** (the brief was to add none): the page description folded behind
  "more"; the fixture note as a band under the top bar; guards in Reference behind a count that opens; the
  "not seen" text of a Watcher rule behind a disclosure; the side panel's buttons regrouped by kind.
- **Not done**: the 192 inline styles were brought onto the 8 / 12 / 16 px rhythm where they stood, not
  moved into classes; table headers that stay while a list scrolls; empty cards held at their usual height;
  the three header figures of Positions and Access at 18 px; a contrast figure measured in a browser for
  every pair (the figures above are computed by hand from the colours).
- **Phone width**: tidy and passing the tour, but the top bar is still three short rows at 390 px.

## Not proved

- **Nobody has looked at the new interface in Edge under Remote Desktop.** Every picture is from headless
  Chromium at a display ratio of 1. Step 7 of the plan (the owner's look, page by page) is open.
- The pixel snap at 125 % and 150 % was reasoned from the code, not seen.
- What Remote Desktop's own compression still does to the page cannot be fixed from the page.

## For the owner

1. Reload the page (the running Core serves the new build from disk) and look.
2. Decide whether the map should move under Remote Desktop although the browser asks for reduced motion
   (H10 says no today).
3. Nothing is committed.
