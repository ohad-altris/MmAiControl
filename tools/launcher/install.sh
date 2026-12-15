#!/usr/bin/env bash
# Puts the shortcut "MM AI Control Center" on the Windows desktop of this seat's user.
#
# It writes two files, both this user's own: the shortcut on the desktop and its icon under %LOCALAPPDATA%\MmAiControl.
# It changes no Windows setting, registers nothing, needs no administrator and starts nothing. Run it again after the
# repository was moved; remove the shortcut by deleting it.
#
#   bash tools/launcher/install.sh            write the shortcut
#   bash tools/launcher/install.sh --remove   take the shortcut and the icon away
set -eu

HERE="$(cd "$(dirname "$(readlink -f "$0")")" && pwd)"
PS=/mnt/c/Windows/System32/WindowsPowerShell/v1.0/powershell.exe
NAME="MM AI Control Center"
DISTRO="${WSL_DISTRO_NAME:?run this inside the WSL distro of the seat}"

win() { (cd /mnt/c/Windows && "$PS" -NoProfile -NonInteractive -Command "$1") | tr -d '\r'; }

DESKTOP="$(win '[Environment]::GetFolderPath("Desktop")')"
LOCAL="$(win '[Environment]::GetFolderPath("LocalApplicationData")')"
[ -n "$DESKTOP" ] && [ -n "$LOCAL" ] || { echo "Windows did not say where the desktop is."; exit 1; }
LNK="$DESKTOP\\$NAME.lnk"
ICONDIR="$LOCAL\\MmAiControl"

if [ "${1:-}" = "--remove" ]; then
  rm -f "$(wslpath -u "$LNK")" "$(wslpath -u "$ICONDIR")/icon.ico"
  rmdir "$(wslpath -u "$ICONDIR")" 2>/dev/null || true
  echo "Removed: $LNK"
  exit 0
fi

mkdir -p "$(wslpath -u "$ICONDIR")"
cp "$HERE/icon.ico" "$(wslpath -u "$ICONDIR")/icon.ico"

# The shortcut runs wsl.exe for this distro only, with one fixed program: the launcher of this repository.
export MMCTL_LNK="$LNK" MMCTL_ICON="$ICONDIR\\icon.ico" MMCTL_ARGS="-d $DISTRO --cd ~ -e bash $HERE/start.sh"
export WSLENV="${WSLENV:+$WSLENV:}MMCTL_LNK:MMCTL_ICON:MMCTL_ARGS"
win '
  $s = (New-Object -ComObject WScript.Shell).CreateShortcut($env:MMCTL_LNK)
  $s.TargetPath = "$env:SystemRoot\System32\wsl.exe"
  $s.Arguments = $env:MMCTL_ARGS
  $s.WorkingDirectory = $env:USERPROFILE
  $s.IconLocation = "$env:MMCTL_ICON,0"
  $s.Description = "Starts the MM AI Control Center on this PC and opens it in the browser. Read-only towards the estate."
  $s.WindowStyle = 1
  $s.Save()
'
[ -f "$(wslpath -u "$LNK")" ] || { echo "The shortcut was not written."; exit 1; }
echo "Written: $LNK"
echo "It runs: wsl.exe $MMCTL_ARGS"
