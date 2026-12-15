# Interface enhancement plan

2026-12-15. An audit of the interface as it is, page by page and element by element, and a plan to raise
its finish. **No feature is added and no element is added**: every item below is an existing element made
sharper, larger, smoother or more consistent. **Status: carried out on 2026-12-15**; what was done, what was
checked and what was left is in `UI_ENHANCEMENT_RESULTS_2026-12-15.md`.

What the audit rests on: the stylesheet and components (`ui/src/`), whole-page pictures of all 25 pages at
1440, 1024 and 390 px (`var/e2e/tour/`), and this PC's display settings. The pictures are from headless
Chromium. **I did not see the application the way the owner sees it, in Edge inside a Remote Desktop
window**; section 1 says what that changes and step 0 of the plan closes the gap first.

## 1. Why it looks blurry, small and rough

The owner's verdict is right, and it has measurable causes. In order of weight:

| # | Cause | Evidence | Effect |
|---|---|---|---|
| 1 | **Text is too small.** Most of the interface is 10 to 12.5 px | The stylesheet uses 14 sizes; 53 of its 75 font declarations are 12.5 px or smaller, and labels are 10 px capitals. The display is 1920×1080 at 100 % | Small glyphs have 6 to 7 pixels of height; they cannot be sharp on this screen at any setting |
| 2 | **Fractional sizes.** 10.5, 11.5, 12.5 and 14.5 px | 25 declarations | Glyph stems fall between pixels and are drawn grey on both sides: soft text |
| 3 | **Remote Desktop removes sub-pixel smoothing.** ClearType is on for this user, but a Remote Desktop session commonly delivers greyscale smoothing and compresses the picture | Font smoothing type 2 in the registry; viewing is by Remote Desktop | Thin strokes (weight 400) of small text on a dark ground lose contrast and smear. Small, thin, low-contrast text is the worst case, and it is most of the page |
| 4 | **Low-contrast hairlines.** Card and table borders are white at 9 % | `--line` | Borders dissolve into the background; cards do not read as surfaces, the page looks flat and unfinished |
| 5 | **The map is drawn off the pixel grid.** | Line widths of 1.2, 1.3, 1.4 and 1.6 px; coordinates are rounded in 7 places only; labels at 9.5 to 11 px | Every line is anti-aliased across two pixels: the towers, the floor and the links look fuzzy, the labels tiny |
| 6 | **Charts are stretched pictures.** The skyline and the ribbon scale a fixed drawing to the card (`viewBox`, one with `preserveAspectRatio="none"`) | `TradingVisual.tsx` | Text and bars are scaled by a non-whole factor: soft edges, text of a size nobody chose |
| 7 | **Nothing eases.** One transition in the whole stylesheet; 13 hover rules; values are replaced in place every 2 to 3 s | `styles.css` | Hover, selection, page change and new readings all snap. That is the "not smooth" |
| 8 | **No system.** 192 inline styles, 14 font sizes, 6 radii, native checkboxes and selects | counted | Spacing and alignment differ from card to card; controls look like the browser's, not the application's |
| 9 | **The top bar takes two rows** at 1440 px since the wrap fix | pictures | The frame looks improvised; 24 px of every page are lost |

Two things outside the page can blur everything and must be ruled out first (step 0): the Remote Desktop
client scaling the session to its window ("smart sizing"), and a browser zoom other than 100 %.

## 2. The standard to reach

One sentence: **an instrument panel that reads at arm's length on this screen through Remote Desktop:
nothing under 12 px, whole-pixel sizes and lines, surfaces that separate, one set of controls, and change
that eases instead of snapping.**

### 2.1 Type

| Role | Now | Plan |
|---|---|---|
| Body, table cells | 13 to 14 px, weight 400 | 15 px, weight 400; numbers 14 px mono, weight 500 |
| Secondary text, notes | 11.5 to 12.5 px, grey | 13 px; the grey raised one step (section 2.2) |
| Labels (capitals) | 10 to 11 px, weight 600, wide spacing | 12 px, weight 600, spacing reduced from .1em to .06em |
| Pills and chips | 11 to 12 px mono | 12 px mono, weight 500, 22 px high |
| Card titles | 13 px capitals | 14 px capitals, weight 600 |
| Page title | 20 px | 24 px |
| Headline figures (P&L) | 26 px | 32 px, tabular |

Rules: six sizes only (12, 13, 14, 15, 18/24, 32), all whole numbers; no text under 12 px anywhere, the map
and charts included; weight 500 for any mono text under 14 px (thin mono is what smears first); tabular
figures on every number so that columns do not shimmer when a value changes; line height in whole pixels.
Fonts stay the three built-in families (nothing is loaded from outside, I12); the 500 weight of each is
already bundled.

### 2.2 Colour and surfaces

- **Three surface steps that can be told apart**: page `#05070b`, card `#0d121b` (now `#0a0e15`, about 1.04 : 1
  against the page, which is why cards do not read), raised `#161e2c`.
- **Borders**: card and table rules from white 9 % to 14 %; control borders stay at 40 %.
- **Secondary text** `--mut` from `#8b97ad` to `#9aa6bb`; labels use it instead of the dimmer grey.
- **State colours stay** (green, amber, red, the three site colours). Pills get a tinted fill of their own
  colour at 12 % so that a state reads as a block, not as a thin outline of 1 px.
- A card gets a 1 px top highlight (white 4 %) and no shadow: shadows are costly under software rendering
  and smear in Remote Desktop's compression.

### 2.3 Shape, spacing, alignment

- One spacing scale (4, 8, 12, 16, 24, 32). Card padding 16 px (now 9 to 14, differing per card); 16 px
  between cards (now 14); table rows 36 px high (now 31 to 33), 44 px on a phone.
- Two radii: 6 px for controls and pills-as-tags, 10 px for cards. Pills stay fully round.
- Every table column of numbers right-aligned on its digits, header included; the NET column (number and
  unit) splits its unit into a fixed slot so that the numbers line up.
- The 192 inline styles go into named classes; a page no longer sets its own gaps.

### 2.4 Controls

- Buttons: three kinds only (primary, plain, danger), 32 px high (now about 26), 14 px text, a visible
  hover, pressed and focus state each.
- Selects, checkboxes and the range slider drawn in the application's style (`appearance: none`, own
  arrow, own check): they are the browser's grey controls now and are the most visibly "unfinished" items.
- Inputs 36 px high, 14 px text.
- Tabs: 34 px high, the chosen one filled, not only underlined.

### 2.5 Movement

- 120 ms ease on hover, focus, selection and tab change; 160 ms fade when a page or a card's content is
  replaced; a number that changes flashes its ground for 600 ms (so a new reading is seen, not missed).
- Bars and gauges ease to their new length (one already does).
- All of it off under "reduce motion", and none of it on the canvas: the map keeps its own clock (H10).

### 2.6 The map and the charts

- The map's fixed parts snapped to the pixel grid: whole-pixel line widths (1 and 2), coordinates rounded
  to half pixels for 1 px lines, towers and pods drawn from rounded corners.
- Map labels 12 to 13 px, weight 500, on their plates; fewer words per label, the detail stays in the
  hover and the side panel.
- The canvas already draws at the screen's pixel ratio; kept.
- The skyline, the ribbon, the sparklines and the density strips are drawn at the card's real pixel width
  (measured, redrawn on resize) instead of stretched: text is then real 12 px text and bars have whole-pixel
  edges. `shape-rendering: crispEdges` on bars and axes.
- The heat-map's cells from 9×15 to 12×18 px with a 1 px gap, drawn on whole pixels.

## 3. The frame, element by element

| Element | Now | Plan |
|---|---|---|
| Top bar | Two rows at 1440 px; chips 12 px with a 1 px outline; clocks in grey mono | One row of 52 px at 1280 px and wider: site chips and the incident chip left, clocks centre, collection state and user right; the "next account" chip moves under 1600 px into the Accounts rail entry's title. Chips 24 px high with tinted fill |
| Brand | 15 px, wide spacing | 16 px, same face; the mark drawn on whole pixels (it is a rotated square with a 2 px stroke and is soft now) |
| Rail | 176 px, 14 px entries, 16 px icons with a 1.6 px stroke | 200 px, 15 px entries, 40 px high; icons 18 px with a 1.5 px stroke aligned to the pixel grid; Workbench and Terminal get different icons; the chosen entry filled with a 3 px accent bar |
| Incident badge in the rail | 10 px | 12 px, 20 px high |
| Page header | Title, a grey paragraph of up to three lines, then the fixture note in a box | Title 24 px; the paragraph one line at 13 px with the rest behind "more"; the fixture or pause note becomes a slim band under the top bar, the same on every page |
| Card header | 13 px capitals, note right, 9 px padding | 14 px capitals, 44 px high, the age of the reading always in the same place at the right |
| Value lists (label over value) | 10 px label column of 86 px, mono 12.5 px value | 12 px label, 120 px column, value 14 px; one row height |
| Tables | 13 px, 11 px headers, 31 px rows, borders at 9 % | 14 to 15 px, 12 px headers, 36 px rows, zebra tint of 2 % instead of relying on the rule alone, sticky header that really sticks (the scroll box gets a height) |
| Pills | 11 px, outline only | 12 px, tinted fill, mark and word |
| Scrubber | 24 px track with a 10 px thumb, native selects, grey buttons | 32 px track, 14 px thumb, the application's own selects and buttons, the moment shown at 14 px |
| Empty and loading states | A grey sentence | The same sentence at 14 px in the card's centre with the card kept at its usual height, so pages do not jump when data arrives |
| Scroll bars | The browser's default | Thin, in the panel's colours |

## 4. Page by page

Each line is an existing element. "Frame" items of section 3 apply to every page and are not repeated.

**Login.** The card is 360 px with 10 px labels: 420 px, 12 px labels, 44 px fields, a filled primary
button; the mark and name at 18 px.

**Estate.** The map: section 2.6 (crisp lines, 12 px labels); the legend from two cramped rows of 12 px to
one row of 13 px with larger swatches. The side panel: its seven grey buttons become one row of chips
grouped by kind. Open incidents: rows 36 px, the title 15 px. The three site cards: value lists per 3;
the services as tinted pills in an even grid instead of a ragged wrap; equal card heights.

**Sites.** Services table: the "checks" cell is free grey text of 12 px wrapped to three lines; it becomes
small tinted tags, one per check, failures first. Sparklines drawn at real size with a 1.5 px line and a
faint ground. Box card: value list per 3; "engine flags" as an even row. The link chart 96 px high with
an axis label that can be read. The 68-row list of reads: 36 px rows, the tier as a tag, a real sticky
header, the "ok" pill smaller than the text it sits beside so the column is calm.

**Seats.** Six cards of ten rows of pills: the header shows the seat name at 16 px and its state; the rows
keep their order but align on one label column of 120 px; P&L figures 15 px; the "not quoting" reason box
gets the warning tint and 14 px text. Equal heights per row of cards.

**Trading / Positions.** Table per 3; symbol 15 px bold with its type as a small tag; P&L columns 14 px
mono 500 with tabular figures; the totals in the header become three figures of 18 px. **P&L**: headline
figure 32 px; the sparkline drawn at the card's width (it is a 300 px picture in a 400 px card now); the
seat table per 3. **Fills**: filters in one row with the application's selects; side as a tinted tag;
time column fixed width. **Books**: card headline 24 px; the four small tables aligned on shared columns.
**Hunters, Rolls, VolBot**: the same table and tag treatment; the lone unlabelled sparkline in Hunters
gets its axis and value like the others. **Skyline, Depth, Ribbon**: section 2.6; legends at 13 px with
16 px swatches; the ribbon 220 px high.

**Reference.** Quoter rows wrap guards and hunters to three lines at 1024 px: guards become compact tags
with a count ("5 guards") that open on hover or focus; version and "saved" state as tags.

**Timeline.** The density strip drawn at real size, 40 px high; rows 36 px; kind and severity as tags; the
time column fixed; "Show older" becomes a real button.

**Incidents.** Filters: the application's selects, one row. Table: severity tag 24 px, title 15 px, the
rule name on the second line at 13 px. The detail: a header band with severity, title and state; evidence
as a list with 14 px text; notes and diagnosis in cards of their own instead of sibling headings.

**Ask and Workbench (chats).** List column 320 px; the model and account selects in the application's
style and wide enough for their text; chat entries 15 px title, tags 12 px. Transcript: 15 px text, a
column of 820 px, tool steps as cards with a 13 px mono body, code at 13 px on the raised surface; the
composer 44 px minimum with a filled send button.

**Terminal.** The session list like the chat list. The terminal font from 13 to 14 px with the 500 weight
(the thin 400 is what smears in Remote Desktop); padding of 12 px around it.

**Development.** Clone cards and build matrix per 3; build ids as mono 14 px with the state tag beside,
"built …" on a second line at 13 px; branch and record lists 36 px rows; month filters as tabs.

**Accounts.** Row height 72 px; account name 16 px; gauges 10 px high (now 7) with the figure at 14 px
above the bar and the reset time at 13 px; the action button the same in every row.

**Knowledge.** Search field 44 px; result title 15 px, passage 14 px with the match marked by tint, not
only by weight; the document view at 15 px with a 760 px column.

**Access log.** The per-minute bars 48 px high drawn at real size; the totals as three figures of 18 px;
table per 3; status as a tag.

**Settings.** Number fields 36 px in the application's style; the rates table per 3. The Watcher's rules
are 18 rows of long grey text: the rule name 15 px, severity tag, the condition one line at 13 px with "not
seen" behind a disclosure; the limit field and its bounds on one line; the state pills in one column of
fixed width. Checkboxes in the application's style. The stretched empty half of the rates card closes.

**Phone width (390 px).** Row height 44 px, 15 px text, the bottom bar 60 px with 12 px labels; tables
keep their columns and scroll; the top bar two tidy rows (sites, then actions).

## 5. Order of work and proof

| Step | What | Proof |
|---|---|---|
| 0 | **Measure what the owner sees.** Screenshots of Edge in the Remote Desktop session at 100 % zoom, of three pages; check the Remote Desktop client is not scaling the session; compare with headless pictures | Side-by-side pictures; a written note of zoom, scaling and smoothing found |
| 1 | **Foundation**: type scale, colours, surfaces, borders, spacing and radius tokens in `styles.css`; inline styles moved to classes | Tour passes; before/after pictures of every page; contrast figures for every text colour |
| 2 | **Controls**: buttons, selects, checkboxes, slider, inputs, tabs, pills, scroll bars | Tour; keyboard and focus check |
| 3 | **Frame**: top bar, rail, page header, cards, tables, value lists, scrubber, empty states | Tour at three widths; one row of top bar at 1280 px |
| 4 | **Map and charts**: pixel-snapped map, real-size charts, larger labels | `tools/bench/map.mjs`: still 30 frames a second and under the same cost; zoomed pictures of lines and text |
| 5 | **Pages**, in the order of section 4 | Before/after picture of each; the owner looks at each in Edge |
| 6 | **Movement** | Off under reduced motion; page cost measured again |
| 7 | **Final look by the owner in Edge under Remote Desktop**, page by page | The owner's yes per page |

Step 1 alone removes most of the blur (causes 1 to 4). Steps 1 to 3 change the stylesheet and class names
only; no view, route or reading changes, so the 308 tests and the 41 end-to-end steps keep their meaning.
The tour gains two rules so that the standard holds afterwards: no text under 12 px, and no fractional
font size.

## 6. Limits and decisions for the owner

- **Larger text shows fewer rows per screen**: about 15 % fewer table rows at 1080 px. That is the trade
  for legibility; a "compact" density could be kept as a setting, but that is an addition and is not in
  this plan unless asked for.
- **The map stays at 30 frames a second, 2D, no WebGL** (H10, and the decision on this PC's resources).
  "Smooth" in this plan means crisp lines and eased interface changes, not a higher frame rate. Whether
  60 frames a second is worth it under Remote Desktop is a measurement and then the owner's decision.
- **What the page cannot fix**: compression and greyscale smoothing by Remote Desktop itself. The plan
  makes the interface robust to them (larger, heavier, higher contrast); the client's own settings (font
  smoothing allowed, no smart sizing, best quality) are on the owner's viewing PC.
- **Not looked at as the owner sees it**: everything above is from the code and from headless pictures.
  Step 0 comes first for that reason; if it shows a cause outside the page, the order changes.
