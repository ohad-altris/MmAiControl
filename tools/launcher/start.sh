#!/usr/bin/env bash
# The desktop launcher of the MM AI Control Center, the Linux half.
#
# The shortcut on the Windows desktop of this seat (tools/launcher/install.sh puts it there) runs this file in this
# seat's own WSL distro. It starts the Core if it is not running and opens the interface in the browser.
#
#   - It starts one program: this application's Core, as this seat's user (and this application's own build, when
#     the source is newer than what was built). It stops nothing and touches no other user, distro, port or setting
#     of this PC.
#   - The Core is started with --live. Collection keeps the state a person left it in: paused stays paused, and
#     only a person's click on "Resume" in the page starts reading the estate.
#   - The Core checks by itself, from Windows, that its port and the lane ports are free on the whole PC, and does
#     not start otherwise. Nothing here goes around that check.
#   - The Core runs in this window. Closing the window stops the application (and nothing else).
#
#   start.sh            start if needed, open the browser, stay with the Core
#   start.sh --no-browser   the same without opening the browser (used by the check of the launcher)
set -u

ROOT="$(cd "$(dirname "$(readlink -f "$0")")/../.." && pwd)"
PORT=46100
URL="http://127.0.0.1:${PORT}/"
BROWSER=1
[ "${1:-}" = "--no-browser" ] && BROWSER=0

say() { printf '%s\n' "$*"; }
hold() { say ""; read -r -n 1 -s -p "Press a key to close this window." _ || true; say ""; }

# Is it this application that answers on the port? The hello call needs no login and says its name.
ours() { curl -s --max-time 2 "${URL}api/hello" 2>/dev/null | grep -q '"name":"MM AI Control Center"'; }

open_page() {
  [ "$BROWSER" = 1 ] || return 0
  # The default browser of this Windows user. Started from a Windows folder, so that cmd does not complain about the path.
  (cd /mnt/c/Windows && /mnt/c/Windows/System32/cmd.exe /c start "" "$URL" >/dev/null 2>&1) || say "The browser could not be opened. Open ${URL} by hand."
}

say "MM AI Control Center"
say "===================="

# Was the source changed after this moment (seconds)? Then what was built or started before it is not the latest.
changed_since() { [ -n "$(find "$ROOT/core/src" "$ROOT/ui/src" "$ROOT/ui/index.html" -type f -newermt "@$1" -print -quit 2>/dev/null)" ]; }

if ours; then
  say "The application is already running. Opening ${URL}"
  # Is the running Core older than the code? It is only looked at, never stopped: its window is a person's to close.
  PID="$(pgrep -u "$(id -u)" -f '^node core/dist/src/cli/serve.js' | head -n 1)"
  if [ -n "$PID" ] && changed_since "$(stat -c %Y "/proc/$PID" 2>/dev/null || echo 0)"; then
    say ""
    say "NOTE: the application that is running was started before the latest change to its code."
    say "To run the latest version: close the window it runs in, then use this launcher again."
    open_page
    hold
    exit 0
  fi
  open_page
  sleep 3
  exit 0
fi

# shellcheck disable=SC1090
[ -f "$HOME/.dev_env.sh" ] && . "$HOME/.dev_env.sh"
cd "$ROOT" || { say "The application's folder was not found: $ROOT"; hold; exit 1; }
command -v node >/dev/null 2>&1 || { say "Node was not found. Open a terminal in $ROOT and see the README."; hold; exit 1; }

# The built files. They are made by 'npm run build' and 'npm run build:ui'; a first start makes them here.
# They are built again when the source is newer than they are, so that the launcher always runs the code as it stands.
newer() { [ -n "$(find "$@" -type f -newer "$BUILT" -print -quit 2>/dev/null)" ]; }
BUILT=core/dist/src/cli/serve.js
if [ ! -f "$BUILT" ] || newer core/src; then say "Building the Core…"; npm run build || { say "The build failed."; hold; exit 1; }; fi
BUILT=ui/dist/index.html
if [ ! -f "$BUILT" ] || newer ui/src ui/index.html; then say "Building the interface…"; npm run build:ui || { say "The build of the interface failed."; hold; exit 1; }; fi
say "Version: $(cut -c1-9 "$(sed -n 's#^ref: #.git/#p' .git/HEAD 2>/dev/null || echo /dev/null)" 2>/dev/null || echo unknown) (the commit this folder stands on)"

mkdir -p var/app
say "Starting the Core. It asks Windows first whether its ports are free on this PC."
say "Collection stays as it was left: paused until a person presses Resume in the page."
say ""

# Open the page when the Core answers; give up quietly if it never does (the Core says why below).
(
  for _ in $(seq 1 60); do
    if ours; then open_page; exit 0; fi
    sleep 0.5
  done
) &
WAIT=$!

node core/dist/src/cli/serve.js --live 2>&1 | tee var/app/serve.out
CODE=${PIPESTATUS[0]}
kill "$WAIT" 2>/dev/null

say ""
if [ "$CODE" = 0 ]; then say "The application has stopped."; else say "The application stopped (code $CODE). The lines above say why; they are also in var/app/serve.out."; fi
hold
exit "$CODE"
