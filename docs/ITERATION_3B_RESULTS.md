# Iteration 3b results: the chats (Claude Code in the page)

Recorded 2026-12-15 on the project's seat on AUR-TRADER-01. Everything below was run on that day on
this PC. What was not run, and what waits for the owner, is listed at the end.

## Why this iteration exists

Iteration 3 built Ask as one headless run of Claude Code with no tool. On 2026-12-15 the owner ruled
that this is not the product: the AI of this application is Claude Code itself, with everything it has
(tools, agents, skills, commands), on the five subscription accounts, default model Fable, shown step
by step as its own editor window shows it, for development and for the operator's trading questions,
moving between the accounts by itself, and reachable from a phone. This iteration rebuilds the AI
component to that. The one-shot engine of iteration 3 stays in the Core, tested, for an answer nobody
is there to approve (the Watcher of iteration 6); no page uses it.

## What was built

| Part | Where | What it does |
|---|---|---|
| Chat host | `core/src/local/chat.ts` | One Claude Code process per chat, in the streaming form its editor window uses. Reduces the stream to a transcript (text, thinking, tool steps, agents with their own steps, approvals, questions, plans, notes, turn results), keeps it in `var/app/chat/`, serves it to the page by what changed |
| The pipe | `core/src/local/proc.ts` | Starts the one program by absolute path with plain pipes, no shell |
| Estate tools | `core/src/local/mcp.ts`, `reading` in `core/src/ask/engine.ts` | The nine readings of the menu, served to Claude Code as tools `mcp__estate__*` at `/mcp` of the interface server. Each is made from the views the Core already holds, cleaned like an evidence card, marked old when it is, and logged (`var/app/estate-tools.jsonl`). Nothing reaches a box for a chat |
| Two kinds of chat | `PERMISSIONS`, `BRIEF` in `chat.ts` | Trading (the Ask page): stands in the empty desk folder, only the estate tools are configured, asks a person before it runs or writes anything. Development (the Workbench page): stands in a repository, may also accept edits or use auto mode |
| Approval | `asked`, `permit` in `chat.ts` | A step that needs approval waits for a person's button. "Always" is kept for the chat only. A command that matches a deny rule of this seat is refused by the Core without being put to anyone |
| Accounts | `send`, `rollOver`, `move` in `chat.ts`; `noteLimits`, `fit` in `accounts.ts` | A chat set to "automatic" starts on the account with the most room and moves when a limit is reached, before a turn or after a refused one; the refused message is given again; each move is written into the chat. A chat whose account a person chose is never moved. Usage is read from the stream itself |
| Remote Control | `sessions.ts`, Terminal page | A terminal session starts with `--remote-control` unless unticked, so the Claude app of the same account can follow and drive it |
| Pages | `ui/src/Chat.tsx`, `Markdown.tsx`, `pages/ChatPage.tsx` | Chat list, transcript with formatted text, step cards (command, diff, to-do list, agent with nested steps), approval, question and plan boxes, slash-command suggestions, model, approval and account pickers, Stop and End process. Text is never rendered as HTML |
| Real check | `tools/chat/real-check.mjs` | 20 checks of the chat host against the real Claude Code, on this seat's own login, with invented estate data |

No runtime dependency was added. The cap is six Claude Code processes (terminal sessions and running
chats together); a chat unused for 20 minutes gives its place back and reopens at the next message.

## Checks run

| Check | Result |
|---|---|
| `npm test` (offline) | 197 of 197 pass |
| `npm run build:ui` | clean |
| `npm run e2e` (browser, stand-in for Claude Code) | 23 of 23 steps |
| `node tools/chat/real-check.mjs` (real Claude Code 2.1.346, this seat's login) | 20 of 20. Fable answered a desk question in 5.8 s using the estate tools; streaming; 39 tools, 6 agents, 37 skills, 73 commands reported; usage read from the stream; a write waits for approval, a refusal is respected, an allowed write happens; a forbidden command is denied; interrupt; stop frees the place; a reopened chat remembers; an Explore agent with its nested step; mode and model changed in place |
| Memory of a real chat process | about 150 MB after two turns |
| Mutation run | 30 deliberate faults in the chat code. 27 caught at once. 2 real survivors (text still arriving and tool results were not covered by a crude-price test): tests added, both now caught. 1 was not a fault (an extra route placed behind the login) |
| Independent audit (a separate agent, reading every file) | Findings below |

## Audit findings and what was done

Fixed, each with a test or a fence:

- A chat whose first turn was refused or cut could fail every later start (`--session-id` given twice,
  or `--resume` with no history). Now the session counts as started when Claude Code reports it; a
  start that finds no history, or finds one where none was expected, is retried once the other way
  with the message sent again; a message refused at the limit is given again in full on the next account.
- Crude-price gaps: a tool input while it is being written; an agent's description; a figure beside a
  crude name in the same input; a chat title; the query in the tools log; a value on the line under its
  name and the rows of a table that names it. And what a person writes is now cleaned before it goes to
  Claude Code, not only in the page's copy.
- A roll-over could move a chat back and forth for ever when a refusal did not mark the account as
  full. A message is now tried on each account once at most; a refusal with no reset time is believed
  for an hour, not for ever.
- The Core refused any command containing "prod" (a fragment of one rule). Rules are now matched as a
  whole, their fixed parts in order.
- "Always" also added folders to what a chat reaches; that is dropped. The approval mode shown on the
  page now follows an approved plan and an accepted "accept edits".
- A development chat that may edit files could edit the deny rules file itself. Every chat and session
  now gets a private copy outside both repositories, and no chat starts when the copy differs from
  what the Core read at its start. A trading chat does not start when the desk folder holds anything
  that would configure it.
- The last lines of a process that ends were sometimes lost (now read before its end is reported). A
  chat forgotten during a move could leave a process behind. A turn from Claude Code's own queue was
  shown as "ready". The cost shown fell after each restart of a process. Token files of a Core that
  crashed are removed at the next start. The tools log is kept to two files of 20 MB.
- A question of the one-shot engine could run on an account a chat is using; it now counts chats.
- Page: a second press of Stop ends the process (a hung chat had no way out but Forget); very long
  lines are not formatted (a hostile line could freeze the page); `rm *.log and *.tmp` is no longer
  shown in italics; text typed while a message is being sent is kept; a starter cannot be sent twice;
  rename has a button (double-click does not exist on a phone); a turn a person stopped is not shown
  as a failure.

Found already fixed when the audit reported it: a terminal session's title could be read by Claude
Code as an option (`--remote-control` takes an optional name). The name is now prefixed and stripped.

Known and left, by decision of this iteration:

- While text is arriving, a figure can be shown for a moment before the word that makes its line a
  crude line arrives; the line is withheld as soon as both are there, and nothing of it is kept.
- The cleaning is a pattern match over what the Core stores and shows. What Claude Code reads by its
  own tools (a file in a clone, a command's output) goes to Anthropic through the account's login
  without passing through the Core. The estate tools hold no market or crude price at all.
- Claude Code runs as this seat's user. Once a person approves a command (or in a development chat's
  auto mode) it runs. The deny rules and the approval are the restraint, not the Guard.
- Against the editor window, the page has no rewind or checkpoints, no file or image attachment, no
  context-usage figure, no list of the "always" rules of a chat, no syntax colouring, and steps of an
  agent started by an agent are not shown under it.
- A loaded transcript stays in memory until the Core restarts (at most 200 chats of 3,000 parts).

## Not proved

- Anything on the five account folders: none of `~/.claude-accounts/a1..a5` is logged in. A real move
  between two accounts, the usage of the 5-hour window, and Remote Control on a phone need them
  connected (Accounts page, "Connect", once per account). The moves are proved with the stand-in, and
  the stream of a real account was read on this seat's own login.
- The exact words Claude Code prints when a session id already exists. The recovery matches
  "already in use", which is in the program's text, but the case was not provoked on the real program.
- The page against the real Claude Code in a browser. The real check drives the chat host; the browser
  proof uses the stand-in.

## State left

- Nothing is committed or pushed.
- The Core runs with `--live`, collection paused as it was.
- `~/.claude-accounts/seat-rules.json` is the private copy of the deny rules, rewritten at every start
  of the Core.
