#!/usr/bin/env bash
# U1: can a session started under one account be continued under another, with no new login?
# Usage: u1_session_move.sh <account-folder-A> <account-folder-B>      (both already logged in)
# Costs two very small requests, one on each account.
source "$(dirname "$0")/lib.sh"
A=${1:?account folder A}; B=${2:?account folder B}
CLAUDE=$(find_claude); need_login "$A"; need_login "$B"
WORK=$(mktemp -d); cd "$WORK"
SID=$(cat /proc/sys/kernel/random/uuid)
echo "1/3 starting session $SID on account A"
CLAUDE_CONFIG_DIR="$A" "$CLAUDE" -p --session-id "$SID" "Reply with exactly the word HERON and nothing else." | tail -n 1
# Session history is kept per account folder; give B the same history file.
SRC=$(find "$A/projects" -name "$SID.jsonl" | head -n 1)
[ -n "$SRC" ] || { echo "FAIL: no session file was written under $A/projects"; exit 1; }
DST="$B/projects/$(basename "$(dirname "$SRC")")"; mkdir -p "$DST"; cp "$SRC" "$DST/"
echo "2/3 continuing on account B"
OUT=$(CLAUDE_CONFIG_DIR="$B" "$CLAUDE" -p --resume "$SID" --allow-account-switch "Which single word did you reply with in your previous message? Answer with that word only." 2>&1 | tail -n 3)
echo "$OUT"
echo "3/3 verdict"
if echo "$OUT" | grep -q HERON; then echo "PASS: account B continued account A's session and kept its memory"; else echo "FAIL: account B did not continue the session (see output above)"; exit 1; fi
