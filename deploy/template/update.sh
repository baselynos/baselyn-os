#!/usr/bin/env bash
# Update your OS to the core's latest: fetch, merge, rebuild, restart. Safe to read and run by hand; no sudo.
#
#   ./update.sh [--dir ~/bwos] [--name bwos] [--branch main] [--remote origin] [--no-restart]
#
# Your config (~/.config/<name>/), your skin and your data are outside the repo, so nothing here can conflict with
# them. A clone on the core's branch (main) only ever fast-forwards. A clone on a branch of its own (Robin's OS is on
# "atlas-main", where his agent builds) gets the core's main merged into it, so the core's updates still reach it and its
# own work stays. Changes not committed stop it with nothing touched (the next update tries again). The exact commit
# fetched is the one merged (never the branch name, which can move meanwhile); a merge is worked out first without
# touching anything, and one that collides, or that git can't work out, stops the update before anything changes. A
# failed build, or a server that doesn't come back, puts the code, the UI and the server back.
# Add-ons installed from the catalog (addons/.catalog.json) are kept: their lines in the add-on lists aren't counted as
# changes, the new core is checked with them in a throwaway copy (in a private folder, ~/.cache/<name>-catalog-stage)
# before anything here changes, and an update that ships an add-on under one's name or would break one is refused with
# its name in the status (addon=<id>, check=collision|addon); one whose check can't finish is refused too
# (check=inconclusive). If they can't be wired back in after the merge, the update is put back. Catalog add-on changes
# and updates take the same lock (<dir>/.bwos-change.lock, held by the operating system for the process that took it),
# and an update stops with nothing touched while a catalog change is being made, checked or put back (that includes the
# restart after a put-back: <dir>/.bwos-catalog-pending stays until it's done) instead of running over it
# (state=waiting, check=busy).
# The last result is in ~/.cache/<name>-update.status (state=ok|waiting|conflict|failed|broken).
# After a good update, Claude Code and Codex are brought up to date too where they're installed (agent-tools.sh).
set -euo pipefail

DIR="$HOME/bwos" NAME="bwos" BRANCH="main" REMOTE="origin" RESTART=1
while [ $# -gt 0 ]; do
  case "$1" in
    --dir) DIR="$2"; shift 2 ;;
    --name) NAME="$2"; shift 2 ;;
    --branch) BRANCH="$2"; shift 2 ;;
    --remote) REMOTE="$2"; shift 2 ;;
    --no-restart) RESTART=0; shift ;;
    -h|--help) sed -n '2,22p' "$0" | sed 's/^# \{0,1\}//'; exit 0 ;;
    *) echo "update.sh: unknown option $1 (try --help)" >&2; exit 2 ;;
  esac
done
[ -d "$DIR/.git" ] || { echo "update.sh: $DIR isn't a clone of the core (run install.sh first)" >&2; exit 1; }
# private when it's made here: under a umask of 002 (Ubuntu's default) it would be writable by the group, and the
# catalog add-ons' check is never staged under a folder like that (server/catalog-addons.ts ensurePrivateDir)
mkdir -p -m 700 "$HOME/.cache"
STATUS="$HOME/.cache/$NAME-update.status"
CUR="" CORE="" WAS="" WAS_SHA="" NOW_SHA="" ADDON="" CHECK=""
# The result for whoever checks on this install (the owner's followers check reads it over ssh). No secrets in it.
status() {
  local tmp
  tmp="$(mktemp "$STATUS.XXXXXX")"
  chmod 600 "$tmp"
  { echo "state=$1"; echo "at=$(date -u +%Y-%m-%dT%H:%M:%SZ)"; echo "branch=$CUR"; echo "head=$(git -C "$DIR" rev-parse --short HEAD 2>/dev/null || true)"
    echo "core=$CORE"; echo "was=$WAS"; [ -n "${3:-}" ] && echo "step=$3"; [ -n "${4:-}" ] && echo "pct=$4"; [ -n "$ADDON" ] && echo "addon=$ADDON"
    [ -n "$CHECK" ] && echo "check=$CHECK"; echo "detail=$2"; } > "$tmp" && mv -f "$tmp" "$STATUS"
}
progress() {
  status running "$3" "$1" "$2"
}
# One update at a time (2026-10-26): two deploys close together start two updates here. The second waits for the first,
# then finds the newer commit, or nothing to do. Where there's no flock (a Mac), the change lock below still keeps two
# apart (the second finds it held and stops with nothing touched).
if command -v flock >/dev/null 2>&1; then
  exec 9>"$HOME/.cache/$NAME-update.lock"
  if ! flock -n 9; then
    echo "== Another update is running; this one waits for it (one at a time)"
    flock -w 3600 9 || { status waiting "another update was still running after an hour"; echo "update.sh: the other update still wasn't done after an hour; run this again" >&2; exit 1; }
  fi
fi
cd "$DIR"
# A transient updater may have the service manager's PATH instead of the installer's.
if [ -f ../.installed-by-baselyn ] && [ -s ../node-bin ]; then
  export PATH="$(cat ../node-bin):$PATH"
fi
CUR="$(git branch --show-current 2>/dev/null || true)"
# The lock every change to this OS's code takes (server/catalog-txn.ts: catalog changes from their staged copy through
# their switch, their guard while it decides and through a put-back's restart). An exclusive lock the operating system
# keeps for the process that took it and drops when that process ends, however it ends, so two can never both have it
# and there's never a stale one to take over. A small helper (server/catalog-cli.ts hold-lock) takes it and holds it
# for as long as this script keeps its input (fd 7) open: to the end, or until this script is gone. A core from before
# catalog add-ons has no helper and nothing else that takes it.
HAVE_CHANGE_LOCK=0 LOCK_REPLY=""
take_change_lock() {
  [ -f server/catalog-cli.ts ] || return 0
  local ans="" start
  LOCK_REPLY="$(mktemp "$HOME/.cache/$NAME-change-lock.XXXXXX")" || return 1
  exec 7> >(exec node server/catalog-cli.ts hold-lock --dir "$DIR" --reply "$LOCK_REPLY" >/dev/null 2>&1)
  start=$SECONDS
  while [ $((SECONDS - start)) -lt 60 ]; do
    ans="$(cat "$LOCK_REPLY" 2>/dev/null || true)"
    [ -n "$ans" ] && break
    sleep 0.1
  done
  case "$ans" in
    "held "*) HAVE_CHANGE_LOCK=1; : > "$LOCK_REPLY"; return 0 ;;
  esac
  exec 7>&-
  rm -f "$LOCK_REPLY"
  return 1
}
drop_change_lock() {
  [ "$HAVE_CHANGE_LOCK" = 1 ] || return 0
  HAVE_CHANGE_LOCK=0
  exec 7>&-
  # the helper says "free" once it's let go
  local start=$SECONDS
  while [ $((SECONDS - start)) -lt 15 ] && [ "$(cat "$LOCK_REPLY" 2>/dev/null || true)" != free ]; do sleep 0.1; done
  rm -f "$LOCK_REPLY"
}
if ! take_change_lock; then
  CHECK=busy; status waiting "an add-on change was being made; nothing was touched"
  echo "update.sh: an add-on change is being made in $DIR right now; run this again in a minute" >&2; exit 1
fi
trap drop_change_lock EXIT
if [ -e .bwos-catalog-pending ]; then
  CHECK=busy; status waiting "an add-on change is still being checked or put back; nothing was touched"
  echo "update.sh: an add-on change in $DIR is still being checked or put back; run this again in a minute" >&2; exit 1
fi
# Catalog add-ons (server/catalog-addons.ts): their folders aren't in git, and their lines in the four add-on lists are
# the catalog's own, not someone's work in progress. For the git steps the lists go back to what's committed ("parked");
# they're wired again before the build, before any restart, and on the way out whatever happens. Wiring that fails
# after the merge puts the update back; wiring that fails on the way out is reported (state=broken), never passed over.
LISTS="addons/defs.ts addons/client.ts addons/ui.ts addons/server.ts"
CATALOG=0 WIRED=1
if [ -s addons/.catalog.json ] && [ -f server/catalog-cli.ts ] && node server/catalog-cli.ts changes --dir "$DIR" >/dev/null 2>&1; then
  # shellcheck disable=SC2086 # four fixed paths
  git checkout -q -- $LISTS && CATALOG=1 WIRED=0
fi
park() {
  # shellcheck disable=SC2086
  if [ "$CATALOG" = 1 ]; then git checkout -q -- $LISTS 2>/dev/null || true; WIRED=0; fi
}
rewire() {
  [ "$CATALOG" = 1 ] || return 0
  if [ -f scripts/sync-addons.mjs ] && node scripts/sync-addons.mjs >/dev/null 2>&1; then WIRED=1; return 0; fi
  echo "update.sh: the catalog add-ons couldn't be wired back into the add-on lists (run: node scripts/sync-addons.mjs)" >&2
  return 1
}
on_exit() {
  if [ "$WIRED" = 0 ] && ! rewire; then
    status broken "the catalog add-ons couldn't be wired back into the add-on lists; run: node scripts/sync-addons.mjs"
  fi
  drop_change_lock
}
trap on_exit EXIT
if [ -n "$(git status --porcelain --untracked-files=no)" ]; then
  status waiting "changes not committed in $DIR (someone is working there); nothing was touched"
  echo "update.sh: $DIR has local changes to the core's files — commit or discard them first" >&2; exit 1
fi

WAS_SHA="$(git rev-parse HEAD)"; WAS="${WAS_SHA:0:7}"
echo "== Fetching ($REMOTE/$BRANCH), now at $WAS${CUR:+ on $CUR}"
progress fetching 15 "Downloading the latest update"
git fetch --prune "$REMOTE"
# the exact commit fetched: everything below checks, merges and verifies this one, never the branch name again
CORE_SHA="$(git rev-parse --verify --quiet "$REMOTE/$BRANCH^{commit}" || true)"
if [ -z "$CORE_SHA" ]; then
  status failed "the core's $BRANCH couldn't be found on $REMOTE; nothing was changed, still $WAS"
  echo "== NOT UPDATED: the core's $BRANCH couldn't be found on $REMOTE. Still running $WAS." >&2; exit 1
fi
CORE="${CORE_SHA:0:7}"
OWN_BRANCH=0 BEHIND=0 CHECKED_TREE=""
if [ -n "$CUR" ] && [ "$CUR" != "$BRANCH" ]; then OWN_BRANCH=1; fi
git merge-base --is-ancestor "$CORE_SHA" HEAD || BEHIND=1
# A branch of its own: the merge is worked out first, touching nothing (git merge-tree). A collision stops the update
# here, named; a merge git can't work out (any other failure, or no tree) stops it too. The tree it gives is what's
# checked with the catalog add-ons, and what the real merge below has to come out as.
if [ "$OWN_BRANCH" = 1 ] && [ "$BEHIND" = 1 ]; then
  code=0; preview="$(git merge-tree --write-tree --name-only --no-messages HEAD "$CORE_SHA" 2>/dev/null)" || code=$?
  if [ "$code" = 1 ]; then
    files="$(printf '%s\n' "$preview" | sed -n '2,$p' | sed '/^$/d' | sort -u | tr '\n' ' ')"
    status conflict "the core's $CORE and $CUR change the same lines in: ${files% }; $CUR is still $WAS"
    echo "== NOT UPDATED: merging the core's $CORE into $CUR would collide (${files% }). Still running $WAS." >&2
    exit 3
  fi
  CHECKED_TREE="$(printf '%s\n' "$preview" | sed -n '1p')"
  if [ "$code" != 0 ] || ! printf '%s' "$CHECKED_TREE" | grep -Eq '^[0-9a-f]{40}([0-9a-f]{24})?$'; then
    CHECK=inconclusive
    status failed "git couldn't work out the merge of the core's $CORE into $CUR; nothing was changed, still $WAS" merging
    echo "== NOT UPDATED: git couldn't work out the merge of the core's $CORE into $CUR. Still running $WAS." >&2
    exit 1
  fi
fi
# The catalog add-ons against the new core, in a throwaway copy, before anything here changes. Anything but a clean
# pass stops the update with nothing changed: a release that ships an add-on under an installed one's name, or one an
# add-on doesn't work with (both named in the status), or a check that couldn't finish (an installed add-ons list that
# can't be read whole is one).
if [ -s addons/.catalog.json ] && [ "$BEHIND" = 1 ]; then
  if [ "$OWN_BRANCH" = 1 ]; then REF="$CHECKED_TREE"; else REF="$CORE_SHA"; fi
  echo "== Checking the catalog add-ons against $CORE"
  progress checking 25 "Checking your add-ons against the update"
  code=0; out="$(node server/catalog-cli.ts preflight --dir "$DIR" --ref "$REF" --stage-parent "$HOME/.cache/$NAME-catalog-stage")" || code=$?
  printf '%s\n' "$out" | sed 's/^/   /'
  if [ "$code" != 0 ]; then
    ADDON="$(printf '%s\n' "$out" | sed -n 's/^addon=\([a-z][a-z0-9-]*\)$/\1/p' | tail -n 1)"
    CHECK="$(printf '%s\n' "$out" | sed -n 's/^check=\([a-z]*\)$/\1/p' | tail -n 1)"
    if [ "$code" = 4 ] && [ -n "$ADDON" ] && [ "$CHECK" = collision ]; then
      status failed "the core's $CORE ships its own add-on named like the installed add-on $ADDON; nothing was changed, still $WAS" checking
      echo "== NOT UPDATED: the core's $CORE ships its own add-on named $ADDON, like an installed one. Still running $WAS." >&2
    elif [ "$code" = 4 ] && [ -n "$ADDON" ]; then
      CHECK=addon
      status failed "the core's $CORE doesn't work with the installed add-on $ADDON; nothing was changed, still $WAS" checking
      echo "== NOT UPDATED: the core's $CORE doesn't work with the add-on $ADDON. Still running $WAS." >&2
    else
      ADDON="" CHECK=inconclusive
      status failed "the catalog add-ons couldn't be checked against the core's $CORE; nothing was changed, still $WAS" checking
      echo "== NOT UPDATED: the catalog add-ons couldn't be checked against the core's $CORE (see above). Still running $WAS." >&2
    fi
    exit 1
  fi
fi

# Back to where this update started: the code (only the merge or fast-forward this run made: changes made meanwhile are
# kept, or the reset refuses), the catalog add-ons' wiring, and node_modules when the lockfile changed.
back() {
  local ok=0
  park
  git reset -q --keep "$WAS_SHA" || ok=1
  rewire || ok=1
  if [ -n "$NOW_SHA" ] && ! git diff --quiet "$WAS_SHA" "$NOW_SHA" -- package-lock.json; then npm ci --no-audit --no-fund --include=dev || ok=1; fi
  return $ok
}
progress merging 35 "Checking your custom add-ons"
if [ "$OWN_BRANCH" = 0 ]; then
  if ! git merge --ff-only "$CORE_SHA"; then
    status conflict "this clone's $BRANCH has commits the core's doesn't; work like that belongs on a branch of its own"
    exit 1
  fi
  if [ "$BEHIND" = 1 ] && [ "$(git rev-parse HEAD)" != "$CORE_SHA" ]; then
    NOW_SHA="$(git rev-parse HEAD)"
    if back; then status failed "the update didn't land on the core's $CORE as checked; back on $WAS"
    else status broken "the update didn't land on the core's $CORE as checked, and putting $WAS back didn't finish either"; fi
    echo "== NOT UPDATED: the update didn't land on the core's $CORE as checked. Still running $WAS." >&2; exit 1
  fi
elif [ "$BEHIND" = 1 ]; then
  # A branch of its own: the core's main comes in as a merge of the exact commit checked. A collision is undone and
  # reported, never guessed at; a merge that doesn't come out as the tree that was checked is put back.
  echo "== Merging the core's $BRANCH ($CORE) into $CUR"
  if ! out="$(git -c user.name="OS update" -c user.email="os-update@localhost" merge --no-edit -m "Merge the core's $BRANCH ($CORE) into $CUR" "$CORE_SHA" 2>&1)"; then
    echo "$out" >&2
    files="$(git diff --name-only --diff-filter=U | tr '\n' ' ')"
    git merge --abort 2>/dev/null || git reset -q --merge 2>/dev/null || true
    if [ -n "$files" ]; then status conflict "the core's $CORE and $CUR change the same lines in: ${files% }; $CUR is still $WAS"
    else status conflict "git wouldn't merge the core's $CORE into $CUR: $(echo "$out" | tail -n 1); $CUR is still $WAS"; fi
    echo "== NOT UPDATED: merging the core's $CORE into $CUR collided (${files:-see above}). Still running $WAS." >&2
    exit 3
  fi
  echo "$out" | tail -n 2
  if [ "$(git rev-parse 'HEAD^{tree}')" != "$CHECKED_TREE" ]; then
    NOW_SHA="$(git rev-parse HEAD)"
    if back; then status failed "merging the core's $CORE into $CUR didn't come out as checked; back on $WAS"
    else status broken "merging the core's $CORE into $CUR didn't come out as checked, and putting $WAS back didn't finish either"; fi
    echo "== NOT UPDATED: merging the core's $CORE into $CUR didn't come out as checked. Still running $WAS." >&2; exit 1
  fi
fi
NOW_SHA="$(git rev-parse HEAD)"; NOW="${NOW_SHA:0:7}"
if [ "$WAS" = "$NOW" ] && [ -d dist ]; then status ok "up to date"; echo "== Already up to date ($NOW). Nothing to do."; exit 0; fi

# Up and answering: the unit stays active, logs "server on http://…" (server/index.ts) and that address answers. Where
# the journal can't be read, active for a while is enough (as before).
# The address the server logged, as one curl can ask: an "any address" host on the matching loopback, and an IPv6 one
# in brackets (http://[::1]:4100).
health_url() {
  local addr="${1#http://}" host port
  addr="${addr%%/*}"
  port="${addr##*:}" host="${addr%:*}"
  host="${host#[}" host="${host%]}"
  case "$host" in
    ""|0.0.0.0) host=127.0.0.1 ;;
    ::) host=::1 ;;
  esac
  case "$host" in *:*) host="[$host]" ;; esac
  printf 'http://%s:%s' "$host" "$port"
}
launcher=""
target="gui/$(id -u)/app.baselynos.$NAME"
if [ "$RESTART" = 1 ]; then
  if [ -f "$HOME/Library/LaunchAgents/app.baselynos.$NAME.plist" ] && command -v launchctl >/dev/null; then
    launcher=launchd
  elif command -v systemctl >/dev/null 2>&1 && systemctl --user cat "$NAME" >/dev/null 2>&1; then
    launcher=systemd
  fi
fi
restart_os() {
  # The managed line must run the same release as the OS, including on rollback.
  if [ -f ../.installed-by-baselyn ] && [ -f deploy/get/main.mjs ]; then
    node deploy/get/main.mjs update 2>>../install.log || return 1
  fi
  if [ "$launcher" = launchd ]; then launchctl kickstart -k "$target"
  else systemctl --user restart "$NAME"; fi
}
healthy() {
  if [ "$launcher" = launchd ]; then
    local port attempt
    port="$(node -p 'JSON.parse(require("fs").readFileSync(process.argv[1])).port' "$HOME/.config/$NAME/config.json")" || return 1
    for attempt in {1..60}; do
      if launchctl print "$target" 2>/dev/null | grep 'state = running' >/dev/null &&
        [ "$(curl -s --max-time 3 -o /dev/null -w '%{http_code}' "http://127.0.0.1:$port/os/login")" = 200 ]; then return 0; fi
      sleep 1
    done
    return 1
  fi
  local since="$1" line="" url="" i
  for i in $(seq 1 45); do
    sleep 1
    [ "$(systemctl --user show -p ActiveState --value "$NAME")" = failed ] && return 1
    line="$(journalctl --user -u "$NAME" --since "@$since" -o cat 2>/dev/null | grep -m1 -o 'server on http://[^ ]*' || true)"
    [ -n "$line" ] && break
  done
  systemctl --user is-active --quiet "$NAME" || return 1
  if [ -n "$line" ] && command -v curl >/dev/null 2>&1; then
    url="$(health_url "${line#server on }")"
    # any answer below 500 is the server itself (a 403 is its own host check), only none or a 5xx isn't
    local code=000
    for i in $(seq 1 10); do
      code="$(curl -s -o /dev/null -w '%{http_code}' --max-time 5 "$url/os/login" || true)"
      [ "$code" != 000 ] && break; sleep 2
    done
    [ "$code" != 000 ] && [ "$code" -lt 500 ] || return 1
  fi
  sleep 5
  systemctl --user is-active --quiet "$NAME"
}

echo "== Building $NOW"
# the catalog add-ons are built, and started, with the new core; if they can't be wired into its lists, it's put back
if ! rewire; then
  if back; then status failed "the catalog add-ons couldn't be wired into $NOW; back on $WAS, still running"
  else status broken "the catalog add-ons couldn't be wired into $NOW, and putting $WAS back didn't finish either; the running server is untouched"; fi
  echo "== NOT UPDATED: the catalog add-ons couldn't be wired into $NOW. Still running $WAS." >&2; exit 1
fi
progress deps 55 "Updating packages"
if ! { npm ci --no-audit --no-fund --include=dev &&
       { chmod +x node_modules/node-pty/prebuilds/*/spawn-helper 2>/dev/null || true; } &&
       { progress building 80 "Building the new interface"; npx tsc --noEmit -p .; } &&
       rm -rf dist.next &&
       npx vite build --logLevel error --outDir dist.next; }; then
  rm -rf dist.next
  if back; then status failed "$NOW didn't build (the merge or the code); back on $WAS, still running"
  else status broken "$NOW didn't build, and putting $WAS back didn't finish either; the running server is untouched"; fi
  echo "== NOT UPDATED: $NOW didn't build. Still running $WAS." >&2; exit 1
fi
# swap the UI in only when it's whole
rm -rf dist.prev
[ -d dist ] && mv dist dist.prev
mv dist.next dist

if [ -n "$launcher" ]; then
  echo "== Restarting $NAME"
  progress restarting 95 "Restarting your OS"
  t0="$(date +%s)"
  if ! restart_os || ! healthy "$t0"; then
    echo "== $NAME didn't come back on $NOW: putting $WAS back" >&2
    put_back=1
    back || put_back=0
    if [ -d dist.prev ]; then rm -rf dist.failed; mv dist dist.failed; mv dist.prev dist; fi
    t0="$(date +%s)"
    restart_os || true
    if healthy "$t0" && [ "$put_back" = 1 ]; then status failed "$NOW didn't start; back on $WAS and running (its UI is in dist.failed)"
    elif [ "$put_back" = 1 ]; then status broken "$NOW didn't start, and $WAS didn't come back either: journalctl --user -u $NAME -n 50"
    else status broken "$NOW didn't start, and putting $WAS back didn't finish: journalctl --user -u $NAME -n 50"; fi
    exit 1
  fi
  status ok "LIVE $NOW" done 100
  echo "== LIVE $NOW"
else
  status ok "built $NOW; not restarted" done 100
  echo "== Built $NOW. Restart the server yourself to run it."
fi
echo "   The update before this was $WAS. The previous UI is kept in dist.prev."

# The agent tools (Claude Code, Codex) that are installed here, last, so nothing about them can hold back or undo an OS
# update: the OS is already live and its result written. Both locks are let go first, since this can wait for a working
# agent. The versions come from the main server that started this update, or the ones this release was run with.
TOOLS="${BWOS_AGENT_TOOLS:-$(sed -n '/^[a-z]*=/p' deploy/template/agent-tools.versions 2>/dev/null | tr '\n' ' ' || true)}"
if [ ! -f ../.installed-by-baselyn ] && [ -n "${TOOLS// /}" ] && [ -f deploy/template/agent-tools.sh ]; then
  drop_change_lock
  if command -v flock >/dev/null 2>&1; then exec 9>&-; fi
  echo "== Agent tools"
  bash deploy/template/agent-tools.sh update "$TOOLS" --wait 600 2>&1 | sed 's/^/   /' || true
fi
