#!/usr/bin/env bash
# Keep every operation inside this function. A partial download must do nothing.
baselyn_install() (
  set -eu
  set -o pipefail
  umask 077
  repo=${BASELYN_REPO:-https://github.com/baselynos/baselyn-os.git}
  root="$HOME/.local/opt/baselyn-os"
  core="$root/core"
  conf="$HOME/.config/baselyn-os"
  mode=install delete=no
  while [ "$#" -gt 0 ]; do
    case "$1" in
      --repo) repo=${2:-}; [ -n "$repo" ] || { echo 'Give the address after --repo.'; exit 2; }; shift ;;
      --check|--uninstall) [ "$mode" = install ] || { echo 'Choose either check or uninstall.'; exit 2; }; mode=${1#--} ;;
      --delete-data) delete=yes ;;
      --help) echo 'Baselyn OS  [--repo address] [--check | --uninstall [--delete-data]]'; exit ;;
      *) echo 'I don’t know that option. Try --help.'; exit 2 ;;
    esac
    shift
  done
  if [ "$delete" = yes ] && [ "$mode" != uninstall ]; then echo 'Use --delete-data only with --uninstall.'; exit 2; fi
  export HERMES_HOME="${HERMES_HOME:-$HOME/.hermes${HERMES_DATA_DIR_SUFFIX:-}}"
  # An interactive Hermes profile can export its own subfolder. Crew needs the shared root.
  case "$HERMES_HOME" in */profiles/*) if [ "$(basename "$(dirname "$HERMES_HOME")")" = profiles ]; then
    HERMES_HOME="$(dirname "$(dirname "$HERMES_HOME")")"
  fi ;; esac
  export PATH="$HOME/.local/bin:$HERMES_HOME/hermes-agent/.hermes/bin:$HERMES_HOME/hermes-agent/venv/bin:$PATH"
  if [ "$mode" != uninstall ] && { ! command -v hermes >/dev/null || [ ! -d "$HERMES_HOME" ]; }; then
    echo 'Install Hermes Agent first at https://hermes-agent.nousresearch.com/ and try again.'
    exit 1
  fi
  # Check before making even the download folder. WSL can run Ubuntu without systemd.
  if [ -n "${WSL_DISTRO_NAME:-}" ] || [[ "$(uname -r)" == *[Mm]icrosoft* ]]; then
    if ! systemctl --user show -p SystemState >/dev/null 2>&1; then
      echo 'Baselyn OS needs Ubuntu’s systemd services. In Ubuntu, run sudo nano /etc/wsl.conf.'
      echo 'Under [boot], set systemd=true on its own line. Add [boot] if it is missing.'
      echo 'Save your work in all Linux windows. In PowerShell, run wsl --shutdown, then reopen Ubuntu and try again.'
      exit 1
    fi
  fi
  # The terminal (node-pty) is built from source on Linux. A fresh Ubuntu has no make or C++ compiler.
  if [ "$(uname -s)" = Linux ] && [ "$mode" = install ] && [ ! -e "$root/built" ] &&
    ! { command -v make && { [ -n "${CXX:-}" ] || command -v g++; } && command -v python3; } >/dev/null; then
    echo 'Setup needs make, a C++ compiler and Python 3 on this computer.'
    echo 'On Ubuntu or Debian, run sudo apt update && sudo apt install build-essential python3, then try again.'
    exit 1
  fi
  # Setup restarts Hermes. Started by an agent, from a chat, it would stop itself halfway.
  if [ "$mode" != check ]; then
    inside=${_HERMES_GATEWAY:-0}
    gatewaypid="$(sed -n 's/.*"pid": *\([0-9][0-9]*\).*/\1/p' "$HERMES_HOME/gateway.pid" 2>/dev/null | head -1 || true)"
    p=$$
    while [ -n "$gatewaypid" ] && [ "${p:-0}" -gt 1 ]; do
      if [ "$p" = "$gatewaypid" ]; then inside=1; break; fi
      p="$(ps -o ppid= -p "$p" 2>/dev/null | tr -d ' ' || true)"
    done
    if [ "$inside" = 1 ]; then
      echo 'Run this yourself, in a Terminal window on this computer. Hermes restarts during setup, so an agent can’t finish it from a chat.'
      exit 1
    fi
  fi
  if [ "$mode" = check ]; then echo 'Hermes Agent is installed.'; fi
  if [ ! -f "$root/.installed-by-baselyn" ]; then
    if [ "$mode" != install ]; then echo 'Baselyn OS isn’t installed here.'; exit 1; fi
    if [ -e "$root" ] || [ -L "$root" ] || { [ -e "$conf" ] && [ ! -f "$conf/install.json" ]; } || [ -L "$conf" ]; then
      echo 'Another installation is using the Baselyn OS folder. I left it alone.'; exit 1
    fi
    mkdir -p "$HOME/.local/opt" && mkdir "$root" && touch "$root/.installed-by-baselyn" || exit 1
  fi
  if [ -L "$root" ] || [ -L "$core" ] || [ -L "$conf" ]; then echo 'The installation folder has moved. I left it alone.'; exit 1; fi
  if [ "$mode" = check ]; then
    if [ ! -e "$root/built" ]; then echo 'Run the install command again to finish the download.'; exit 1; fi
    exec 2>/dev/null
  else
    log="$root/install.log"
    exec 2>>"$log"
    # Serialize changes even on a Mac without flock. A dead install never blocks a retry.
    lock="$root/installer.pid"
    if [ -f "$lock" ]; then
      pid="$(cat "$lock")"
      if [[ "$pid" =~ ^[0-9]+$ ]] && kill -0 "$pid" 2>/dev/null; then
        echo 'Setup is already running. Please let it finish.'; exit 1
      fi
      rm -f "$lock"
    fi
    (set -C; echo "$$" > "$lock") || { echo 'Please try again in a moment.'; exit 1; }
    stage='prepare the installation'
    trap 'rc=$?; rm -f "$lock"; if [ "$rc" != 0 ]; then printf "I couldn’t %s. You can run this again. Details are in %s.\n" "$stage" "$log"; fi' EXIT
    if [ "$mode" = uninstall ] && [ ! -e "$root/built" ] && [ ! -e "$conf/install.json" ]; then
      rm -rf "${root:?}"; echo 'Removed the unfinished download.'; exit 0
    fi
  fi

  good_node() {
    [ -x "$1/node" ] && [ -x "$1/npm" ] && "$1/node" -e '
      const [a,b]=process.versions.node.split(".").map(Number);
      process.exit(a > 22 || (a === 22 && b >= 18) ? 0 : 1)' >/dev/null 2>&1
  }
  nodebin=""
  for dir in "$root/node/bin" "$(dirname "$(command -v node || echo /missing/node)")" "$HERMES_HOME/node/bin" "$HERMES_HOME"/tools/node*/bin "$HOME/.hermes/node/bin" /opt/homebrew/bin /usr/local/bin /usr/bin; do
    if good_node "$dir"; then nodebin="$dir"; break; fi
  done
  if [ -z "$nodebin" ]; then
    if [ "$mode" = check ]; then echo 'Run the install command again to get a working copy of Node.'; exit 1; fi
    stage='download and verify Node'
    echo 'Getting a private copy of Node for Baselyn OS…'
    # Pinned to the official nodejs.org/dist/v24.24.0/SHASUMS256.txt. No package manager changes.
    case "$(uname -s)-$(uname -m)" in
      Linux-x86_64) build=linux-x64; sum=dde10a3a9dc4b3a942ecd0aef322dd9ed3ad869eebe7988cfba8101efd6ea937 ;;
      Linux-aarch64|Linux-arm64) build=linux-arm64; sum=b6f6681e3560e4d61ffbcd6686e25640624276f4b6b28015647bbeee0fb9a5a8 ;;
      Darwin-arm64) build=darwin-arm64; sum=a729e07b7a04780eaf657544ab0a6d6c25a64a06f835cbc4caf50d9fe4126e14 ;;
      Darwin-x86_64) build=darwin-x64; sum=584e8ea7a28ae61bd74d550c23883026b6febf7c0def35588a0ff62128875272 ;;
      *) echo 'This computer needs Node 22.18 or newer with npm.'; exit 1 ;;
    esac
    tmp="$(mktemp -d "$root/node.XXXXXX")"
    curl --proto '=https' --retry 2 -fsSL "https://nodejs.org/dist/v24.24.0/node-v24.24.0-$build.tar.gz" -o "$tmp/node.tgz"
    if command -v sha256sum >/dev/null; then actual=$(sha256sum < "$tmp/node.tgz"); else actual=$(shasum -a 256 < "$tmp/node.tgz"); fi
    [ "${actual%% *}" = "$sum" ] || exit 1
    tar xzf "$tmp/node.tgz" --strip-components=1 -C "$tmp"
    rm "$tmp/node.tgz"
    good_node "$tmp/bin" || exit 1
    [ ! -e "$root/node" ] || mv "$root/node" "$tmp.old"
    mv "$tmp" "$root/node"
    nodebin="$root/node/bin"
  fi
  # Keep a package manager's stable symlink. Node resolves its own executable
  # into a version-specific folder which can disappear after an upgrade.
  nodebin="$(cd "$nodebin" && pwd -L)"
  export BASELYN_NODE_BIN="$nodebin" PATH="$nodebin:$PATH"
  if [ "$mode" = check ]; then echo 'Node is ready.'; fi
  if [ "$mode" = install ]; then
    if [ ! -d "$core/.git" ]; then
      stage='download Baselyn OS. Check your internet connection'
      echo 'Getting Baselyn OS…'
      tmp="$(mktemp -d "$root/download.XXXXXX")"
      GIT_TERMINAL_PROMPT=0 GIT_SSH_COMMAND='ssh -o BatchMode=yes' git clone --branch main -- "$repo" "$tmp" >&2
      mv "$tmp" "$core"
    fi
    if [ ! -f "$core/dist/index.html" ] || [ ! -x "$core/node_modules/.bin/vite" ] || [ ! -e "$root/built" ]; then
      stage='build Baselyn OS'
      echo 'Building Baselyn OS. This takes a few minutes…'
      ( cd "$core"
        npm ci --include=dev --no-audit --no-fund
        chmod +x node_modules/node-pty/prebuilds/*/spawn-helper 2>/dev/null || true
        node_modules/.bin/vite build --logLevel error
      ) >&2
      touch "$root/built"
    fi
    if [ ! -f "$conf/config.json" ]; then
      first="${BASELYN_FIRST:-}"
      if [ -z "$first" ]; then
        first="$(node -p 'const user = process.env.USER || require("node:os").userInfo().username; user.charAt(0).toUpperCase() + user.slice(1)')"
      fi
      if ( : </dev/tty ) 2>/dev/null; then
        printf 'What should we call your OS? [Baselyn OS] '
        IFS= read -r BASELYN_TITLE </dev/tty || true
        printf 'What’s your first name? [%s] ' "$first"
        IFS= read -r first_answer </dev/tty || true
        first="${first_answer:-$first}"
        export BASELYN_TITLE
      fi
      export BASELYN_FIRST="$first"
    fi
  fi
  if [ ! -f "$core/deploy/get/main.mjs" ]; then
    echo 'The download is incomplete. Run the install command again.'; exit 1
  fi
  stage='finish setting up Baselyn OS'
  export BASELYN_CLI="$(command -v hermes || true)"
  node "$core/deploy/get/main.mjs" "$mode" "$delete" </dev/null || {
    code=$?
    if [ "$mode" != check ] && [ "$code" = 10 ]; then trap - EXIT; rm -f "$lock"; fi
    exit "$code"
  }
)
baselyn_install "$@"
