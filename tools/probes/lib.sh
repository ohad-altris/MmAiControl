#!/usr/bin/env bash
# Shared by the account probes: finds the Claude Code program.
set -euo pipefail
find_claude() {
  if command -v claude >/dev/null 2>&1; then command -v claude; return; fi
  local f
  f=$(ls -d "$HOME"/.vscode-server/extensions/anthropic.claude-code-*/resources/native-binary/claude 2>/dev/null | sort -V | tail -n 1)
  [ -n "$f" ] && [ -x "$f" ] && { echo "$f"; return; }
  echo "Claude Code was not found" >&2; exit 2
}
need_login() {  # $1 = account folder
  [ -f "$1/.credentials.json" ] || { echo "No login in $1. Run:  CLAUDE_CONFIG_DIR=$1 $(find_claude)  and log in once." >&2; exit 2; }
}
