#!/bin/bash
# Installs the OS Signer for the Mac user running it: builds it, checks it, pairs it with the OS, and starts it at
# login as a LaunchAgent (in this user's session only; nothing system-wide, no admin password).
#   ./install.sh --server https://os.example.com --code ABCDE-FGHJK [--name "Bruce's MacBook"] [--dry-run]
# The code comes from the OS: Settings → Signing → Pair a Mac (it works once, for 10 minutes).
# --dry-run builds and checks everything and says what it would do, but installs, pairs and starts nothing.
# Running it again replaces the installed helper and pairs again (unpair the old entry in Settings → Signing).
set -euo pipefail
here="$(cd "$(dirname "$0")" && pwd)"
server="" code="" name="" dry=0 allow=""
while [ $# -gt 0 ]; do
  case "$1" in
    --server) server="${2:-}"; shift 2 ;;
    --code) code="${2:-}"; shift 2 ;;
    --name) name="${2:-}"; shift 2 ;;
    --allow-http) allow="--allow-http"; shift ;;
    --dry-run) dry=1; shift ;;
    -h|--help) sed -n '2,8p' "$0" | sed 's/^# \{0,1\}//'; exit 0 ;;
    *) echo "install.sh: unexpected: $1 (see --help)" >&2; exit 2 ;;
  esac
done
die() { echo "install.sh: $*" >&2; exit 1; }
[ "$(uname -s)" = Darwin ] || die "the OS Signer runs on a Mac."
[ -n "$server" ] || die "say which OS: --server https://os.example.com"
[[ "$server" =~ ^https?://[A-Za-z0-9.:-]+(:[0-9]+)?/?$ ]] || die "that address doesn't look like https://os.example.com"
server="${server%/}"
if [[ "$server" == http://* ]] && ! [[ "$server" =~ ^http://(127\.0\.0\.1|localhost)(:|$) ]] && [ -z "$allow" ]; then
  die "use the OS's https:// address. Plain http would send the pairing over the network unprotected (add --allow-http to do it anyway)."
fi
[ -n "$code" ] || [ "$dry" = 1 ] || die "give the pairing code from the OS: Settings → Signing → Pair a Mac."

label="net.bruceworks.os-signer"
dest="$HOME/Library/Application Support/OS Signer"
bin="$dest/os-signer"
plist="$HOME/Library/LaunchAgents/$label.plist"
logfile="$HOME/Library/Logs/OS Signer.log"
domain="gui/$(id -u)"
say() { printf '%s\n' "$*"; }
act() { if [ "$dry" = 1 ]; then say "   would run: $*"; else "$@"; fi; }

tmp="$(mktemp -d)"; trap 'rm -rf "$tmp"' EXIT
say "1. Building the OS Signer…"
"$here/build.sh" "$tmp" >/dev/null || die "the build failed (run ./build.sh to see why)."
"$tmp/os-signer" self-test >/dev/null || die "its self-test failed (run $tmp/os-signer self-test)."
say "   built and checked: $("$tmp/os-signer" version)"

say "2. Installing it to $bin"
act mkdir -p "$dest"
act install -m 755 "$tmp/os-signer" "$bin"

say "3. Pairing it with $server"
if [ "$dry" = 1 ]; then say "   would run: \"$bin\" pair --server $server --code <code>${name:+ --name \"$name\"} $allow"
else "$bin" pair --server "$server" --code "$code" ${name:+--name "$name"} $allow || die "pairing didn't work. Make a new code in Settings → Signing and run this again."
fi

say "4. Starting it at login (LaunchAgent $label)"
xml() { printf '%s' "$1" | sed -e 's/&/\&amp;/g' -e 's/</\&lt;/g' -e 's/>/\&gt;/g'; }
cat > "$tmp/agent.plist" <<EOF
<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
	<key>Label</key><string>$label</string>
	<key>ProgramArguments</key>
	<array>
		<string>$(xml "$bin")</string>
		<string>run</string>
		<string>--server</string>
		<string>$(xml "$server")</string>$( [ -n "$allow" ] && printf '\n\t\t<string>--allow-http</string>' )
	</array>
	<key>RunAtLoad</key><true/>
	<key>KeepAlive</key><true/>
	<key>ThrottleInterval</key><integer>10</integer>
	<key>ProcessType</key><string>Interactive</string>
	<key>LimitLoadToSessionType</key><string>Aqua</string>
	<key>StandardOutPath</key><string>$(xml "$logfile")</string>
	<key>StandardErrorPath</key><string>$(xml "$logfile")</string>
</dict>
</plist>
EOF
plutil -lint "$tmp/agent.plist" >/dev/null || die "the LaunchAgent file didn't come out right."
[ "$dry" = 1 ] && { say "   the LaunchAgent it would install:"; sed 's/^/     /' "$tmp/agent.plist"; }
act mkdir -p "$HOME/Library/LaunchAgents" "$HOME/Library/Logs"
act install -m 644 "$tmp/agent.plist" "$plist"
if [ "$dry" = 1 ]; then say "   would run: launchctl bootout $domain/$label (if it's running), then launchctl bootstrap $domain \"$plist\""
else
  launchctl bootout "$domain/$label" 2>/dev/null || true
  launchctl bootstrap "$domain" "$plist" || die "launchctl couldn't start it. Try: launchctl bootstrap $domain \"$plist\""
fi

say ""
if [ "$dry" = 1 ]; then say "Dry run: nothing was installed, paired or started."; exit 0; fi
say "Done. The OS Signer runs now and at every login. Its log: $logfile"
say "Next: put your CAC in the reader. Settings → Signing in the OS should show the card within a few seconds."
