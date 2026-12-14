#!/usr/bin/env bash
# U2: does the status line carry the 5-hour and 7-day usage figures for an account?
# Usage: u2_usage_capture.sh <account-folder>
# Step 1 installs a status line in that account folder that saves what Claude Code hands it.
# Step 2 (you): start Claude Code in that folder, send one message, quit.
# Step 3: run this script again with "check" to read the figures.
source "$(dirname "$0")/lib.sh"
DIR=${1:?account folder}; MODE=${2:-install}
DUMP="$DIR/statusline-last.json"
if [ "$MODE" = install ]; then
  need_login "$DIR"
  [ -f "$DIR/settings.json" ] && cp "$DIR/settings.json" "$DIR/settings.json.bak-u2"
  cat > "$DIR/statusline-capture.sh" <<SH
#!/usr/bin/env bash
cat > "$DUMP"
echo "usage capture on"
SH
  chmod +x "$DIR/statusline-capture.sh"
  python3 - "$DIR" <<'PY'
import json,os,sys
d=sys.argv[1];p=os.path.join(d,'settings.json')
s=json.load(open(p)) if os.path.exists(p) else {}
s['statusLine']={'type':'command','command':os.path.join(d,'statusline-capture.sh')}
json.dump(s,open(p,'w'),indent=1)
PY
  echo "Installed. Now run:  CLAUDE_CONFIG_DIR=$DIR $(find_claude)   send one message, quit, then:  $0 $DIR check"
else
  [ -f "$DUMP" ] || { echo "FAIL: the status line never ran (no $DUMP)"; exit 1; }
  python3 - "$DUMP" <<'PY'
import json,sys
j=json.load(open(sys.argv[1]));r=j.get('rate_limits')
if not r: print('FAIL: the status line ran but carries no rate_limits. Keys:',sorted(j)); sys.exit(1)
for k in ('five_hour','seven_day'):
    v=r.get(k) or {}
    print(k,'used %:',v.get('used_percentage'),'resets:',v.get('resets_at'))
print('PASS' if all((r.get(k) or {}).get('used_percentage') is not None for k in ('five_hour','seven_day')) else 'PARTIAL: some figures are missing')
PY
fi
