#!/bin/bash
# Takes the OS Signer off this Mac: stops it, tells the OS to forget this Mac, removes the pairing from the Keychain,
# the LaunchAgent and the program. The log stays (~/Library/Logs/OS Signer.log). --dry-run says what it would do.
set -euo pipefail
dry=0; [ "${1:-}" = "--dry-run" ] && dry=1
label="net.bruceworks.os-signer"
dest="$HOME/Library/Application Support/OS Signer"
bin="$dest/os-signer"
plist="$HOME/Library/LaunchAgents/$label.plist"
act() { if [ "$dry" = 1 ]; then echo "would run: $*"; else "$@"; fi; }

server=""
[ -f "$plist" ] && server="$(plutil -extract ProgramArguments.3 raw -o - "$plist" 2>/dev/null || true)"
act launchctl bootout "gui/$(id -u)/$label" 2>/dev/null || true
if [ -x "$bin" ] && [ -n "$server" ]; then act "$bin" unpair --server "$server" $(plutil -extract ProgramArguments.4 raw -o - "$plist" 2>/dev/null | grep -x -- --allow-http || true)
else echo "No installed OS Signer pairing found here; if the OS still lists this Mac, unpair it in Settings → Signing."
fi
act rm -f "$plist"
act rm -rf "$dest"
[ "$dry" = 1 ] && echo "Dry run: nothing was changed." || echo "The OS Signer is off this Mac."
