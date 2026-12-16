# First real login, 2026-12-16

Both sites were launched with the read-only login `control.center` (MarketMaking pull requests 120 and 122) and the
application logged in for the first time: AUR at 07:52:09 UTC, NY51 at 07:53:54 UTC. Until then every login read had
only run on the invented sample.

## What was checked

From the application's own access log and the history of its views, a few minutes after each login:

| | AUR | NY51 |
|---|---|---|
| Routes read | 60, all 200 | 60; one 503 (Pulse's Dealerweb check: Dealerweb is off there) |
| Reads ok of asked | 64 of 65 | 63 of 63 |
| Not asked | 3: the two database reads, one seat book of a seat that is not at AUR | 5: the two database reads, three seat books |
| Open incidents | none | none |

The views of the login (seats, hunters, rolls, VolBot, reference, books) were filled and fresh at both sites.
Not done: a comparison of single values with Nexus's panels, and a look at the pages in a browser.

## Found and fixed

1. **AUR's seat groups were unreadable.** Sentinel's `/seat-groups` carries `shared`, the keys (ids and symbols) of the
   instruments no seat owns. At AUR that list names the crude reference contracts. The non-display scrub drops a whole
   list for one crude name in it, and the object around the list with it, so the whole answer was dropped and the
   reader had nothing. Now a route can declare a top-level field to be a list of instrument keys (`keyLists`); the
   crude keys alone are taken out of such a list, and a list that holds anything but plain keys is still dropped
   whole. Only `/seat-groups` declares one. No price can pass: a key is a decimal id or starts with a letter.
2. **A seat PC's name was in the seats view.** A Guardian session names its controller, and that name holds the name
   of the PC it runs on. No page showed it and no card of Ask used it, but the view and its history carried it. The
   view no longer does. Rows of the history written between the first login and the restart with this fix still hold
   it; they leave with the seven days of the history.

## Not settled

- The link to ny5 reports "a lane is held by another program". No ny5 lane port is held on this PC. ny5 is not needed
  now and this was not followed up.
- The two database reads are off at both sites: the role `control_read` has no password yet. NY51's database listens
  on every address; a password there waits for the owner's decision.
- Both login passwords passed through a chat with the assistant. They open a read-only login; they should be replaced
  at a later launch.
