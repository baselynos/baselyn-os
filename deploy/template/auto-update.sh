#!/usr/bin/env bash
# Keep an OS that pulls its own updates up to date by itself. Run it on a timer, as the OS's own user (docs/UPDATES.md,
# "Update by itself"). Safe to run by hand any time; no sudo.
#
#   ./auto-update.sh [--dir ~/bwos] [--name bwos] [--data <its data folder>] [--remote origin] [--branch nightly]
#
# It looks for something new on the track the owner chose in Settings → Updates (data/updates.json), or on --branch
# while they haven't chosen one. Nothing new: it stops there. Something new: it runs update.sh beside it, which checks,
# builds, restarts, and puts the old version back when any of that fails.
# A version that failed or collided isn't tried again: a bad build would otherwise take the OS down on every tick. The
# next version is. By hand, Settings → Updates and update.sh still try the same one.
# Every look that reached the remote writes ~/.cache/<name>-auto-update.seen (at, track, core, result), so whoever
# watches this install can tell "nothing new" from "stopped looking".
set -euo pipefail

HERE="$(cd "$(dirname "$0")" && pwd)"
DIR="$HOME/bwos" NAME="bwos" DATA="" REMOTE="origin" BRANCH="nightly"
while [ $# -gt 0 ]; do
  case "$1" in
    --dir) DIR="$2"; shift 2 ;;
    --name) NAME="$2"; shift 2 ;;
    --data) DATA="$2"; shift 2 ;;
    --remote) REMOTE="$2"; shift 2 ;;
    --branch) BRANCH="$2"; shift 2 ;;
    -h|--help) sed -n '2,14p' "$0" | sed 's/^# \{0,1\}//'; exit 0 ;;
    *) echo "auto-update.sh: unknown option $1 (try --help)" >&2; exit 2 ;;
  esac
done
[ -d "$DIR/.git" ] || { echo "auto-update.sh: $DIR isn't a clone of the core" >&2; exit 1; }
if [ -z "$DATA" ]; then
  DATA="${BWOS_DATA:-$HOME/.local/share/$NAME}"
  [ -d "$DATA" ] || DATA="$DIR/data"
fi
mkdir -p -m 700 "$HOME/.cache"
STATUS="$HOME/.cache/$NAME-update.status" SEEN="$HOME/.cache/$NAME-auto-update.seen"

chosen="$(grep -o '"track"[[:space:]]*:[[:space:]]*"[a-z]*"' "$DATA/updates.json" 2>/dev/null | head -n 1 | sed 's/.*"\([a-z]*\)"$/\1/' || true)"
case "$chosen" in stable|nightly) BRANCH="$chosen" ;; esac

# never wait for a password or a host key, and never hang on a dead line
export GIT_TERMINAL_PROMPT=0
limit=""; command -v timeout >/dev/null 2>&1 && limit="timeout 180"
if ! $limit git -C "$DIR" fetch -q --prune "$REMOTE" < /dev/null; then
  echo "auto-update.sh: couldn't reach $REMOTE; nothing was changed (the next look tries again)" >&2; exit 1
fi
CORE="$(git -C "$DIR" rev-parse --verify --quiet "$REMOTE/$BRANCH^{commit}" || true)"
[ -n "$CORE" ] || { echo "auto-update.sh: there's no $BRANCH on $REMOTE; nothing was changed" >&2; exit 1; }

seen() {
  local tmp; tmp="$(mktemp "$SEEN.XXXXXX")"
  printf '%s\n' "at=$(date -u +%Y-%m-%dT%H:%M:%SZ)" "track=$BRANCH" "core=${CORE:0:7}" "result=$1" > "$tmp" && mv -f "$tmp" "$SEEN"
}
if git -C "$DIR" merge-base --is-ancestor "$CORE" HEAD; then
  seen current; echo "== Up to date with $BRANCH (${CORE:0:7})"; exit 0
fi
last() { sed -n "s/^$1=//p" "$STATUS" 2>/dev/null | head -n 1 || true; } # no file yet: nothing was tried
tried="$(last core)" from="$(last head)"
case "$(last state)" in
  failed|broken|conflict)
    # the same version onto the same code; once someone has changed the code here (merged it by hand), it's tried again
    if [ -n "$tried" ] && [ -n "$from" ] && [[ "$CORE" == "$tried"* ]] && [[ "$(git -C "$DIR" rev-parse HEAD)" == "$from"* ]]; then
      seen held; echo "== $BRANCH is at ${CORE:0:7}, which was tried and didn't go in: $(last detail)"; exit 0
    fi ;;
esac
seen started
echo "== Something new on $BRANCH: ${CORE:0:7}"
exec "$HERE/update.sh" --dir "$DIR" --name "$NAME" --remote "$REMOTE" --branch "$BRANCH"
