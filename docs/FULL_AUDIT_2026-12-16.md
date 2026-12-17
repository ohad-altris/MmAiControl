# Full audit, 2026-12-16

The owner asked for a complete audit of the application: every service, module, component and endpoint, and
their integration, to the end. This is what was looked at, what was found, what was fixed and what was left.

## How it was done

- Four independent readings of the code, each of one area, each told to report only what it could trace:
  the Guard, the links and the collector; collection, the model, the history and the Watcher; the interface
  server, the chats, the accounts and the Ask engine; the interface against the server it talks to.
- The running application's own records on this PC (`var/app/control.db`, read-only): the incidents it opened
  and three hours of its access log.
- Every finding was read again in the code before it was changed. Each fix has a test where a test can reach it.

## The live application, from its own records

- 114 772 reads in three hours over 124 routes. 180 answers were not 200, all of one route: Pulse's Dealerweb
  health at NY51 answers 503 once a minute. That is the route's own way of saying the service is not up; the
  page shows it as such.
- 21 incidents since 2026-12-15. Eleven were `quoter-dark` on one card of a seat that quoted its other cards,
  most of them open for under two minutes. On a healthy day that is noise. The rule now holds for two minutes
  instead of thirty seconds. A card dark for fifteen minutes still opens it.
- The top bar said "19 not judged". Eleven of those were NY5, which this PC never reaches, counted for ever.
  They are now named apart ("NY5 not read"), and the count is of the sites that are read, as "n of m conditions".

## What held

No path was found by which a hard limit is broken: nothing but GET and the two login calls, loopback and lane
ports only, no redirect, the token only where it belongs, the never-list before the allow-list, the database
statements by exact text in a read-only transaction. Every route of the interface server asks for a session
except the page, the hello call and the login call. The terminal channel checks Host, Origin and the session.
Polling and terminal input do not keep a login alive. No market price or crude figure reaches a view, the
history or an incident through the readers. Every call the interface makes exists on the server with the same
method and names.

## Found and fixed

### The Guard, the links, the collector

| Finding | Fix |
|---|---|
| A changed rate, or a clock set back, released a ten-minute hold: a Sentinel route that answered an error could be asked again at once (L4), a refused plan too | A hold is kept apart from the rate (`holdUntil`); a new rate does not shorten it, a clock set back moves it and does not drop it |
| A link that came up and fell again was retried every five seconds for ever | The waits grow until the link has stayed up for a minute |
| A database connection that hung while connecting never ended, and blocked that site's database reads until a restart | The time limit ends the call itself |
| A box read that was out when "Pause" was pressed ran on for up to twenty seconds and its answer was used | A pause ends the running reads; an answer that was out during a pause is logged as sent and not kept |
| A refusal (paused, too soon, no login) counted as a good answer, and such a read was shown as "ok" | It is neither a failure nor a good answer, and is shown as "not asked" |
| A clock set back held the login and three rate-limited routes for as long as the clock was moved | Treated as "long ago" |
| A passwords file that was unreadable for a moment made the Guard forget a refused password | The refusal is remembered; it is recorded before the log is written |
| The folder of the passwords file was not checked | It must be this user's and not writable by others |
| Validators wider than meant: a time with month 19, any seat-group name, `book` optional on positions, P&L and fills (C7 rested on the plan alone) | Real months, days and hours; the five seat groups; `book` required |
| The crude scrub missed a vendor's generic ticker (`CL1 Comdty`), a root under `bloomberg_underlier`, the root as a map key or beside a number in a tuple | All four are withheld; two letters alone with no number are not taken for crude |

### Collection, the history, the Watcher

| Finding | Fix |
|---|---|
| A resting-orders list Meridian itself calls dead (`feed_alive` false) was judged as a fresh reading: with empty rows every enabled card became "dark" | Such a list is not a reading: the Watcher says unknown, the map draws no cards from it |
| A site with no password was "not tried" for ever, so `login-refused` was never judged there | Whether a password exists is asked of the Guard |
| A Guardian session that names no seat (the site's own) was invisible | It counts for every seat of its site |
| Fills were marked old when they were only asked less often | Their stamp follows the rate they are asked at |
| A watchdog that never sent a heartbeat was "0 s ago" | Not told |
| A site that is down is asked every 30 s; with a quick health rate its readings flipped between fresh and old, and "no service answers" could not open for minutes | The down-site schedule counts as its schedule |
| Old values shown as the present on the Sites page (Dealerweb, calendar, pins, uptime, session) | Each carries its stamp |
| Unhedged lots "0" when they were not read | Null, shown as "not read" |
| After the size cap cut the history, changes with no whole copy before them were kept and offered | They go with the cut |
| A minute of old samples averaged in two parts kept only its second part | The edge is on a whole minute |

### The interface server, the chats, the accounts

| Finding | Fix |
|---|---|
| A question, a diagnosis or a chat could be given to an account whose login ended | Left out everywhere; a chat on it is refused with "log in again" |
| A 5-hour refusal was erased by the next usage report without a session line, so the refused account was recommended again | A full reading with its reset ahead is kept |
| `changes` against now stripped the "old" marks and called itself fresh | The marks stay; the stamp is the worst of its readings |
| `fills`, `timeline` and `activity` answered "0 listed" for a moment the application was not looking at (K10) | Refused, in the words of the other readings |
| The Core's own deny check missed a forbidden command in quotes or over two lines (K3) | The tested copy has quotes, backslashes and line joins removed; any tool with a `command` is tested |
| Static files followed a link | Only plain files under the real root |
| A message sent while a chat's process was being ended was lost without a word | It waits and starts the process again |
| A person's refusal message, question answers and a new chat's title went on unscrubbed (K6) | Scrubbed |
| A check asked for one account joined a round that had passed it | It runs behind the round |
| A `CLAUDE.md` above the desk folder would have briefed every trading chat | Refused up to the accounts root |
| Figures nested under a crude name in a tool input were kept | Withheld down the whole object |
| A roll-over in flight at shutdown could start a process after the stop | Refused once stopping |
| Chat search changed the words ("P&L" became "pl") and showed a failure as "no chat" | Words as typed; an error is shown as an error |

### The interface

| Finding | Fix |
|---|---|
| The P&L skyline drew every bar ten pixels tall: a rule for usage gauges also caught the chart's bars (found on the tour pictures, not by the readings) | The rule is for gauges only |
| An old health reading was shown green; totals of zero for a site never read; "0 open", "running", "feeds alive" with no age | Each value carries its stamp or says "not read" |
| An account never read showed "0 %" | "no reading" |
| One error in a page blanked the whole application, the pause button included | The page area has its own boundary; the top bar and the scrubber stay |
| "Loading…" stayed beside an error | Gone when the load failed |
| The quote ribbon was drawn on fractions of a pixel with overlapping columns; the scrubber track was stretched | Whole pixels, real width |
| The skyline cut its last groups on a narrow window; the Accounts row overflowed between 821 and 1017 px | The chart grows and scrolls; four columns from 1040 px |
| A reason only in a tooltip (three places); a switch not read shown as "off" | Said in words; "not read" |
| Mono text asked in weights that were not bundled (synthetic bold, soft over Remote Desktop) | Weight 600 is bundled, 700 is not used |
| The map: sixteen dashed 3 px boxes per seat read as broken letters; canvas text softer than page text; no redraw when fonts or scale changed | Solid bars and a count in words; an opaque layer; redrawn on both |

## Implemented after the plan

The seven points this record first left open were implemented on the same day (`docs/FULL_AUDIT_PLAN_2026-12-16.md`, part C):

| Was left | Now |
|---|---|
| A forward under a box's alias in `~/.ssh/config` would ride along with a link | A link asks ssh for the settings it would use (`ssh -G`, which connects nowhere) and is not opened when they add a forward or a remote command, or cannot be asked (`settingsProblem` in `link/manager.ts`). The three aliases of this seat add none |
| `since` of the audit messages was checked by form only | The Guard refuses a time further back than 25 hours or ahead of this PC's clock (`recentMs`) |
| A failing read counted as on time while another read of its tier was slowed | "On time" is judged by the read's own schedule (`Piece.task`, `onTime` in `collect/live.ts`) |
| A reset time could be an hour off on the day the clocks change | `parseReset` takes the offset of the day found, in two passes |
| The Ask folder was not checked for instructions above it | A question and an account check do not start when the folder, or one above it up to the accounts' root, holds a `CLAUDE.md`, a `.claude` or an `.mcp.json` (`askFolderProblem`) |
| The hanging database connection had no test | The client takes a stand-in socket in tests; a connection that never answers ends at the limit |

## The review after the implementation

Two independent readers then read the whole change, the Core and the interface apart, for faults the fixes themselves
brought in. Fifteen findings, none a crash and none a weakened hard limit; all fixed:

| Found | Fix |
|---|---|
| A Guardian session that names no seat counted for every seat, also where each seat has its own: a seat whose watchdog left could look watched (`presence` clear), and one killed session could fire for all | It stands for a seat only where no session of the site names one, as Meridian itself judges (`seatSessions`); a session labelled with a seat that is not ours is left out when read |
| One message stamped ahead of this PC's clock would have stopped the messages read until a restart (the new recency check refused its own caller) | The cursor and `since` never pass this PC's clock |
| A refused login whose password was away for a moment showed "not tried" for ever, with no reason | It stays "refused", with the reason; still never sent again (R6) |
| A refused database plan was shown as "not asked" and fell out of the count of failing reads | "Not asked" is only a read the Guard would not send (`lastRefused`) |
| The generic ticker form matched ordinary words in small letters (`bz2`): one would have taken a whole answer | Capitals only, as a vendor writes it |
| A small step back of the clock shortened a login wait to 30 s (R6: 90 s after a 429) | The kept times move back with the clock; a wait lasts what it had left |
| The cut of orphaned history rows searched once per row: minutes of work on a full database, on the Core's thread | One pass, then one cut per view by the key |
| A waiting account check still started Claude Code after the Core began closing | Nothing is started once closing |
| In replay, Fills and Timeline said "not read" over lists that were read from the store | A past moment says what it is: the rows kept up to that moment |
| The map's hover gave "0 cards" where the cards were not sent | "Resting orders not read" |
| The "page could not be drawn" card stayed after going back to now | It resets with the moment |
| A long label over a seat's cards could cover its neighbour's bars | The short form when both do not fit; the hover says the rest |
| The moving layer was not sized again after a change of display scale, and its finer cap cost 2.25 times the pixels 30 times a second | Sized again; the moving layer stays at 2, the states go to 3 |
| The ribbon could be half the width of its card | The looks share the whole width, each on whole pixels |
| The database fault was read out twice | Once |

Also added: a last resort in `cli/serve.ts`. A promise nobody caught is said in the window and the Core goes on; an
exception nobody caught is said and the Core ends the ordinary way, links closed first.

## Found and left, with the reason

- **An account whose usage was never read sorts first for a recommendation.** Left as it is: five tests hold "never
  read counts as unused" as the decision it was, and since the account check reads every connected account at start
  and every fifteen minutes, "never read" lasts seconds.

## Proven

| Check | Result |
|---|---|
| `npm run check` (lint, every test, interface build) | Clean, 339 of 339 (323 before the audit) |
| `E2E_PORT=46140 npm run e2e` | 41 of 41, every page at 1440, 1024 and 390 px (run again after the review's fixes) |
| `node tools/chat/real-check.mjs` (the real Claude Code, own login, invented data) | 27 of 27 |
| `node tools/chat/eval.mjs`, ten questions on haiku and three on Fable | 13 of 13 |

One check of the real run was changed: "the thinking is shown" looked at one turn, and Fable does not think on
every turn (two of three in the evaluation). It now looks at the two chats before it.

## Not proven

- Nothing here ran against the live estate. The running Core was started before these changes: close its
  window and use the desktop launcher again.
- The interface was seen on the tour pictures of the invented sample, not on the Remote Desktop screen.
- The two-minute hold of `quoter-dark` is a judgement from one day of incidents.
- The check of the ssh settings ran in tests with a stand-in and by hand (`ssh -G` for the three aliases: no forward); a real link was not opened with it.
- That the messages read survives a message stamped ahead of the clock is by reading the two lines, not by a test of its own.
- Whether a site runs a Guardian session with no seat beside its seats' own could not be told from this PC.
