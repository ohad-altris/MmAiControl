#!/usr/bin/env bash
# The desktop launcher of the MM AI Control Center, the Linux half.
#
# The shortcut on the Windows desktop of this seat (tools/launcher/install.sh puts it there) runs this file in this
# seat's own WSL distro. It starts the Core if it is not running and opens the interface in the browser.
#
#   - It starts one program: this application's Core, as this seat's user. It stops nothing and touches no other
#     user, distro, port or setting of this PC.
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

if ours; then
  say "The application is already running. Opening ${URL}"
  open_page
  sleep 3
  exit 0
fi

# shellcheck disable=SC1090
[ -f "$HOME/.dev_env.sh" ] && . "$HOME/.dev_env.sh"
cd "$ROOT" || { say "The application's folder was not found: $ROOT"; hold; exit 1; }
command -v node >/dev/null 2>&1 || { say "Node was not found. Open a terminal in $ROOT and see the README."; hold; exit 1; }

# The built files. They are made by 'npm run build' and 'npm run build:ui'; a first start makes them here.
if [ ! -f core/dist/src/cli/serve.js ]; then say "Building the Core (first start)…"; npm run build || { say "The build failed."; hold; exit 1; }; fi
if [ ! -f ui/dist/index.html ]; then say "Building the interface (first start)…"; npm run build:ui || { say "The build of the interface failed."; hold; exit 1; }; fi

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
