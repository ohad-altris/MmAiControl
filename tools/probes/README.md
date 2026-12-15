# Account and seat probes

These settle the assumptions that need a person: an account login, or the owner at a seat PC.
None of them has been run yet (2026-12-14): no account folder has been logged in on this PC. Each
prints PASS or FAIL.

| Probe | Question | Needs | How |
|---|---|---|---|
| U1 | Can a session move from one account to another with no login? | Two account folders, each logged in once | `tools/probes/u1_session_move.sh ~/.claude-accounts/a1 ~/.claude-accounts/a2` |
| U2 | Does the status line carry the 5-hour and 7-day usage figures? | One logged-in account folder | `tools/probes/u2_usage_capture.sh ~/.claude-accounts/a1`, send one message, then the same command with `check` |
| U5 | Does a one-year token draw on the same weekly limits as a normal login? | One account | Run `claude setup-token`, start a session with `CLAUDE_CODE_OAUTH_TOKEN` set, and compare `/usage` before and after against the same account's normal login |
| U4 | Can Claude Code on a seat PC be driven over ssh from here? | The owner, at AUR-TRADER-01, outside trading hours | With the owner watching: `ssh aur-trader-01` as the admin login (never a seat user), start Claude Code in a scratch folder, send one message. Nothing in a seat's clone is touched. |

To log an account folder in once: open the interface (`npm run serve`), go to Accounts and press
"Connect" on the account; it opens Claude Code in that account's own folder, where `/login` is typed.
The interface creates the folders and their shared history, so do this before running a probe by hand.

What is already known for U1: Claude Code 2.1.346 has an option made for exactly this,
`--allow-account-switch` ("let your claude.ai account continue a session that was started with
another account"). Its help says it works with `--print` only, so the probe uses that mode. The
interface's "Continue on another account" gives the same option to an interactive session; Claude
Code started with it and drew its first screen, but whether it then continues the conversation can
only be seen with two logged-in accounts. If it does not, start the Core with
`--continue-mode handover`: the move then starts a new session that is told where the old history is.
