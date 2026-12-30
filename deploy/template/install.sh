#!/usr/bin/env bash
# Install (or re-run to repair) your own copy of the OS. Safe to read and to run by hand; never uses sudo.
#
#   ./install.sh --repo <git url or path to the core repo> [--dir ~/bwos] [--name bwos] [--port 4100] [--branch main]
#
# What it does, in order:
#   1. checks git, node (22.18 or newer) and npm
#   2. clones the core into --dir on your own local branch (<name>-main), or updates it if it's already there
#   3. npm ci, typecheck, build the UI
#   4. makes ~/.config/<name>/ with a config.json (from config.example.json) and an env file holding a fresh login
#      token — ONLY if they don't exist. An existing config or env is never touched.
#   5. writes the systemd user unit (Linux). It doesn't start anything: it prints what to do next.
# Your config, skin and data live outside --dir, so re-running this or update.sh never conflicts with them.
set -euo pipefail

REPO="" DIR="$HOME/bwos" NAME="bwos" PORT="4100" BRANCH="main"
while [ $# -gt 0 ]; do
  case "$1" in
    --repo) REPO="$2"; shift 2 ;;
    --dir) DIR="$2"; shift 2 ;;
    --name) NAME="$2"; shift 2 ;;
    --port) PORT="$2"; shift 2 ;;
    --branch) BRANCH="$2"; shift 2 ;;
    -h|--help) sed -n '2,15p' "$0" | sed 's/^# \{0,1\}//'; exit 0 ;;
    *) echo "install.sh: unknown option $1 (try --help)" >&2; exit 2 ;;
  esac
done
case "$NAME" in *[!a-z0-9-]*|"") echo "install.sh: --name must be lowercase letters, digits and dashes" >&2; exit 2 ;; esac
case "$PORT" in *[!0-9]*|"") echo "install.sh: --port must be a number" >&2; exit 2 ;; esac

say() { printf '\n== %s\n' "$*"; }
need() { command -v "$1" >/dev/null 2>&1 || { echo "install.sh: $1 isn't installed" >&2; exit 1; }; }

say "Checking tools"
need git; need node; need npm
node -e 'const [a, b] = process.versions.node.split(".").map(Number); if (a < 22 || (a === 22 && b < 18)) { console.error(`node ${process.versions.node} is too old: the server needs 22.18 or newer`); process.exit(1); }'
echo "node $(node --version), npm $(npm --version), git $(git --version | awk '{print $3}')"

say "Getting the core into $DIR"
LOCAL_BRANCH="${NAME}-main"
if [ -d "$DIR/.git" ]; then
  if [ -n "$(git -C "$DIR" status --porcelain --untracked-files=no)" ]; then echo "install.sh: $DIR has local changes to the core's files — commit or discard them first (your config and skin don't belong in there)" >&2; exit 1; fi
  git -C "$DIR" fetch --prune origin
  CUR="$(git -C "$DIR" branch --show-current 2>/dev/null || true)"
  if [ -z "$CUR" ] || [ "$CUR" = "$BRANCH" ]; then
    git -C "$DIR" merge --ff-only "origin/$BRANCH"
  elif ! git -C "$DIR" merge-base --is-ancestor "origin/$BRANCH" HEAD; then
    git -C "$DIR" -c user.name="OS update" -c user.email="os-update@localhost" merge --no-edit -m "Merge the core's $BRANCH into $CUR" "origin/$BRANCH"
  fi
elif [ -e "$DIR" ] && [ -n "$(ls -A "$DIR" 2>/dev/null)" ]; then
  echo "install.sh: $DIR exists and isn't a clone of the core — pick another --dir" >&2; exit 1
else
  [ -n "$REPO" ] || { echo "install.sh: --repo <git url or path> is needed for the first install" >&2; exit 2; }
  git clone --branch "$BRANCH" "$REPO" "$DIR"
  git -C "$DIR" checkout -B "$LOCAL_BRANCH" "origin/$BRANCH"
  echo "started on your own local branch $LOCAL_BRANCH (custom add-ons go here; Settings → Updates merges core $BRANCH cleanly)"
fi
cd "$DIR"

say "Installing and building"
npm ci --no-audit --no-fund
chmod +x node_modules/node-pty/prebuilds/*/spawn-helper 2>/dev/null || true
npx tsc --noEmit -p .
npx vite build --logLevel error

CONF="$HOME/.config/$NAME"
DATA="$HOME/.local/share/$NAME"
say "Config in $CONF (never overwritten)"
mkdir -p "$CONF"
chmod 700 "$CONF"
# the data folder private (700) when it's made: under a umask of 002 (Ubuntu's default) it would be writable by the
# group, and catalog add-on changes are never staged under a folder like that. One that's there is left as it is.
mkdir -p -m 700 "$DATA"
mkdir -p -m 700 "$HOME/.cache"
if [ -e "$CONF/config.json" ]; then
  echo "kept your config.json"
else
  HOSTNAME_NOW="$(hostname 2>/dev/null || echo localhost)"
  PORT="$PORT" HOST="$HOSTNAME_NOW" node -e '
    const fs = require("fs");
    const c = JSON.parse(fs.readFileSync("deploy/template/config.example.json", "utf8"));
    c.port = Number(process.env.PORT);
    c.allowedHosts = [`${process.env.HOST}:${c.port}`];
    fs.writeFileSync(process.argv[1], JSON.stringify(c, null, 2) + "\n", { flag: "wx" });
  ' "$CONF/config.json"
  echo "wrote config.json (from deploy/template/config.example.json)"
fi
if [ -e "$CONF/env" ]; then
  echo "kept your env file"
else
  ( umask 077
    { echo "NODE_ENV=production"
      echo "BWOS_CONFIG=$CONF/config.json"
      echo "BWOS_DATA=$DATA"
      echo "BWOS_UNIT=$NAME"
      echo "PATH=$HOME/.local/bin:$(dirname "$(command -v node)"):/usr/local/bin:/usr/bin:/bin"
      echo "BWOS_TOKEN=$(node -e 'console.log(require("crypto").randomBytes(24).toString("hex"))')"
    } > "$CONF/env" )
  echo "wrote env (mode 600) with a new login token — read it there; it's never printed"
fi

UNIT_DIR="$HOME/.config/systemd/user"
if command -v systemctl >/dev/null 2>&1; then
  say "systemd user unit"
  mkdir -p "$UNIT_DIR"
  NEW="$(sed -e "s|@NAME@|$NAME|g" -e "s|@DIR@|$DIR|g" -e "s|@ENV@|$CONF/env|g" deploy/template/bwos.service)"
  if [ -e "$UNIT_DIR/$NAME.service" ] && [ "$(cat "$UNIT_DIR/$NAME.service")" != "$NEW" ]; then
    printf '%s\n' "$NEW" > "$UNIT_DIR/$NAME.service.new"
    echo "your $NAME.service differs from the template: left it alone, wrote $NAME.service.new beside it"
  else
    printf '%s\n' "$NEW" > "$UNIT_DIR/$NAME.service"
    echo "wrote $UNIT_DIR/$NAME.service"
  fi
else
  say "No systemd here (macOS?) — no unit written"
fi

cat <<NEXT

== Done. Next:
  0. Setting it up for someone? Fill in their OS sheet (deploy/template/os-sheet.example.json) and run
       node $DIR/deploy/template/setup.mjs --sheet <their sheet> --dir $DIR --hermes-api
     It writes the config, their sites and their agents' notes for you (docs/NEW-OS.md). Otherwise:
  1. Edit $CONF/config.json
       instance      your OS's name and yours
       allowedHosts  every address you'll open it at, with the port ("$(hostname 2>/dev/null || echo host):$PORT")
       library.root  a folder for your files (it's created if missing)
       hermes        the Hermes API and your agent(s), if you have one: its key goes in $CONF/env as HERMES_KEY_DEFAULT
       skin          a skin folder, if you have one (docs/SKINS.md)
  2. Start it
       systemctl --user daemon-reload && systemctl --user enable --now $NAME
       loginctl enable-linger "\$USER"        # optional: keep it running when you're logged out
     or by hand:  cd $DIR && set -a && . $CONF/env && set +a && node server/start.ts
  3. Open http://<this machine>:$PORT and log in with the token in $CONF/env (BWOS_TOKEN)
  Later: $DIR/deploy/template/update.sh --dir $DIR --name $NAME
  The whole guide: $DIR/docs/INSTALL.md (building one for someone, start to finish: $DIR/docs/NEW-OS.md)
NEXT
