# Iteration 1 results

Recorded 2026-12-14 on the project's seat on AUR-TRADER-01. Everything below was run on that day on
this PC. What was proved only with a stand-in for Claude Code, and not with a real account, is marked.

## What was built

The Core now serves an interface on `127.0.0.1:46100`, behind a login.

| Part | Where | What it does |
|---|---|---|
| Interface server | `core/src/local/server.ts` | The only listener. API, the built page, the terminal channel |
| Login | `core/src/local/auth.ts`, `npm run user -- set <name>` | Application users (scrypt), login throttle, logins that end after 30 idle minutes or 12 hours |
| Terminal channel | `core/src/local/ws.ts` | The browser's live link to a session, written here, no library |
| Accounts | `core/src/local/accounts.ts` | Five account folders `~/.claude-accounts/a1..a5` with one shared history, usage from the status line, a recommendation |
| Session host | `core/src/local/sessions.ts`, `pty.ts` | Claude Code in a pseudo-terminal: start, stop, resume, continue on another account |
| Site chips | `core/src/local/estate-feed.ts` | The iteration 0 status run, off, replayed, or live on a person's press |
| Page | `ui/` | Frame with 13 pages; Estate, Accounts and Workbench are built, the other ten say in which iteration they arrive |

One runtime dependency was added: `node-pty`. Everything the page needs is bundled at build time.

## Done when

| Criterion | Result |
|---|---|
| The interface opens on this PC behind a login | Met. Edge on Windows loaded the login page from the Core in WSL |
| A Workbench session runs Claude Code in the browser | Met with real Claude Code 2.1.346: it started in the pseudo-terminal and drew its first screen in the page. Not taken further, because no account is logged in |
| Five accounts connected | **Not met: needs the owner.** The Connect flow is proved with the stand-in only |
| Usage per account shown, best account proposed | Met with the stand-in's status line. **With a real account: unproven (probe U2)** |
| A session moves to another account in one click | Met with the stand-in (same session, memory intact, no login). **With real accounts: unproven (probe U1)** |
| Site chips from the estate | Met, live: AUR and NY51 up on `704fc7978`, 28 reads, 0 refused; a second press inside a minute was refused |

## Checks run

| Check | Result |
|---|---|
| `npm test` | 100 pass, 0 fail, 0 skipped. 58 are iteration 0's; 42 are new |
| `core/test/local-server.test.ts` | A real listener on 46151, a real pseudo-terminal, the stand-in. Every route tried without a login |
| `npm run e2e` | 12 of 12 steps in Chromium: login, wrong password, pages, connect two accounts, session, usage, continue, stop and resume, phone layout, lock, no page error and nothing asked outside this PC |
| Architecture fence, by mutation | Five forbidden changes were each added and each failed the test: a second `node:http` import, the pseudo-terminal used elsewhere, a second process call in the port check, `local/` importing the Guard, the estate side importing `local/` |
| `npm run status:replay` | Unchanged: 38 reads, 0 refused |
| Live site chips (`serve --live`) | One press: 28 reads sent, 0 refused, 28 access-log lines, no ssh forward left behind |
| Ports | 46100–46399 checked free machine-wide before every listening run, and after |

Measured memory: the Core while serving, about 52 MB. One real Claude Code at its first screen,
112–120 MB. A working session will be larger; the cap stays at two until that is measured.

## Independent audit

A separate reviewer attacked the finished iteration with its own scripts. It confirmed the twelve
rules I1–I12 held, and found the following. Each was fixed, has a regression test, and the reviewer's
own script was run again against the fix.

| # | Was | Finding | Fix | After the fix |
|---|---|---|---|---|
| 1 | High | Before any login, one connection could send endless empty pieces of a message and make the Core hold about 900 MB | At most 32 pieces; an empty piece that is not the last closes the channel; 4 KiB per message before login | 440,000 pieces offered: closed at once, memory 49 → 55 MB |
| 2 | High | A refused terminal request kept its connection; 128 of them shut everyone out | A refused connection is destroyed | 128 held: 0 left on the server, the page answers |
| 3 | Medium | The Connect terminal ran without the deny rules and outside the cap | It gets the same deny rules and takes a place under the cap | Refused when two sessions run; the rules are in its arguments |
| 4 | Medium | 100 wrong logins sent together were all checked; one wrong try every 15 minutes kept the owner out | A try is claimed before it is checked, 5 at most; closed 30 s, then 60 s, never longer | 100 together: 5 checked, 95 turned away |
| 5 | Medium | 16 callers that never logged in took every terminal place | They wait in 8 places of their own; the oldest is dropped | A person's terminal opens while 16 wait |
| 6 | Medium | A terminal answers some requests by itself; that counted as activity and kept the login alive | Terminal input no longer extends a login; the page reports key presses and clicks | 120 minutes of automatic answers: the login ended |
| 7 | Low | Session output reached the page for up to 15 s after logout | Logout closes that login's terminals; every piece of output checks the login | Closed 6 ms after logout, 0 lines after |
| 8 | Low | A session that failed to start, or a move that failed, left a wrong record; the list and a session's trail of accounts could grow without end | Failures leave things as they were; 200 sessions, 12 accounts in a trail | The session stays stopped on its first account |
| 9 | Low | A long message arriving in small reads was copied again for every read | The parser keeps a list of pieces | 1 MiB in 64-byte reads: 46 ms |
| 10 | Low | The fence missed a second `node:http` import, double-quoted imports and other uses of the pseudo-terminal | Rules tightened | The five mutations above all fail |
| – | Noted | `localhost` accepted as Host and Origin; ended logins never swept; a usage file that is a pipe or a link; C1 control characters in labels | `127.0.0.1` only; a sweep every tick; only a plain file under 1 MB is read; C1 removed | Each has a test |

Left as it is, on purpose: when a status run fails, its error text is shown on the Estate page. It
comes from the Guard and carries no address or price.

## Known limits

- **Real accounts.** No account folder is logged in on this PC, so nothing was proved with a real
  account: not the login through Connect, not the usage figures, not the move between accounts. The
  option the move relies on, `--allow-account-switch`, is documented for `--print` mode; with an
  interactive session it is accepted at start, and that is all that is known. If it does not carry a
  conversation over, `serve --continue-mode handover` starts a new session that reads the old history.
- **The login can be held closed.** The throttle is for the whole server, because every caller on
  this PC comes from the same address. A program on this PC that sends one wrong login a minute keeps
  the login closed for that minute, every minute. It gets 1,440 guesses a day against a password of 12
  characters or more. It cannot be told apart from the owner without a second factor.
- **Every Windows user of this PC can reach the port.** That is why the login exists. The seats' users
  see the login page if they open the address.
- **Sessions do not outlive the Core.** Stopping the Core stops its sessions; the list is kept and
  each can be resumed.
- **One developer user.** There is one mode, `developer`. Operator and viewer modes are later work.
- The page's script is 500 kB (138 kB compressed), served from this PC only.
- `docs/design/index.html` still describes the desktop shell and 3D scene that were dropped.

## To run it

```bash
npm run build && npm run build:ui
npm run user -- set <name>      # once: type a password of 12 characters or more, twice
npm run serve                   # then open http://127.0.0.1:46100/ in Edge on this PC
```

Then, on the Accounts page, press Connect on each of the five accounts and type `/login` in the
terminal that opens. After two are connected, `tools/probes/` holds the checks U1 and U2.
