#!/usr/bin/env bash
# Keep the agent command-line tools on this machine (Claude Code, Codex) at the version the OS asks for.
#
#   agent-tools.sh versions                                   what's installed: "claude=2.1.357 codex=0.180.0"
#   agent-tools.sh update "claude=2.1.357 codex=0.180.0"      bring them up to these ("latest" works too)
#                         [--wait 600] [--dry-run]
#
# update.sh runs it after a good OS update, and it can be run by hand or over ssh (bash -s < agent-tools.sh). No sudo.
#   - Only a tool that's already installed is updated; it never installs one, and never touches a sign-in.
#   - Never goes back a version: one that's newer here stays.
#   - Each tool is updated the way it was installed: npm (any prefix this user can write), Claude Code's own installer
#     (~/.local/share/claude/versions), or a Codex release folder (<share>/codex/<version>, checksum checked). One
#     installed another way (Homebrew, a system package) is left alone and named.
#   - An npm update swaps files in place, so it waits (--wait seconds) for an agent that's working and otherwise leaves
#     the tool for next time. The other two keep versions side by side: a running agent never notices.
#   - The new version has to start and say its own number, or the old one is put back.
# One line per tool: "claude: updated 2.1.296 -> 2.1.357". Exit 0 done or nothing to do, 1 a tool failed, 75 left for
# next time because an agent was working.
set -uo pipefail
export PATH="$HOME/.local/bin:$HOME/.npm-global/bin:$HOME/.hermes/node/bin:$PATH"
unset CLAUDECODE CLAUDE_CODE_ENTRYPOINT
KEEP="$HOME/.cache/agent-tools"
NUMBER='^[0-9]+\.[0-9]+\.[0-9]+$'

pkg() { case "$1" in claude) echo "@anthropic-ai/claude-code" ;; codex) echo "@openai/codex" ;; esac; }
limit() { local s="$1"; shift; if command -v timeout >/dev/null 2>&1; then timeout "$s" "$@"; else "$@"; fi; }
version_of() { limit 60 "$1" --version </dev/null 2>/dev/null | grep -oE '[0-9]+\.[0-9]+\.[0-9]+' | head -n 1; }
newer() { # is $1 newer than $2?
  [ "$1" != "$2" ] && [ "$(printf '%s\n%s\n' "$1" "$2" | sort -t. -k1,1n -k2,2n -k3,3n | tail -n 1)" = "$1" ]
}
sha256() { if command -v sha256sum >/dev/null 2>&1; then sha256sum "$1"; else shasum -a 256 "$1"; fi | cut -d' ' -f1; }

# CPU ticks used so far by the interactive sessions among these processes (an idle one uses next to none)
ticks() {
  local p sum=0 t
  for p in "$@"; do
    t="$(sed 's/^.*) //' "/proc/$p/stat" 2>/dev/null | awk '{print $12 + $13}')"
    sum=$((sum + ${t:-0}))
  done
  echo "$sum"
}
# Is an agent working? A headless run (codex exec, claude -p, an app's own session) always counts, since it uses no CPU
# while it waits for an answer. A session open in a terminal counts only while it's using the CPU.
working() {
  local p args open="" before after
  for p in $(pgrep -u "$(id -u)" -f '(^|/)(claude|codex)(\.exe|\.js)?( |$)' 2>/dev/null); do
    [ "$p" = "$$" ] && continue
    args="$(ps -o args= -p "$p" 2>/dev/null)" || continue
    case " $args " in
      *" exec "*|*" app-server "*|*" mcp-server "*|*" -p "*|*" --print "*|*stream-json*) return 0 ;;
    esac
    [ -r "/proc/$p/stat" ] || return 0
    open="$open $p"
  done
  [ -n "$open" ] || return 1
  # shellcheck disable=SC2086
  before="$(ticks $open)"; sleep 3
  # shellcheck disable=SC2086
  after="$(ticks $open)"
  [ $((after - before)) -ge 3 ]
}
wait_idle() {
  local start=$SECONDS
  while working; do
    [ $((SECONDS - start)) -ge "$WAIT" ] && return 1
    sleep 15
  done
}

latest_of() {
  curl -fsSL --max-time 30 "https://registry.npmjs.org/$(pkg "$1")/latest" 2>/dev/null |
    grep -oE '"version":"[0-9]+\.[0-9]+\.[0-9]+"' | head -n 1 | cut -d'"' -f4
}

# Each way of installing: do it, and say whether the new version runs. On failure the old one is put back.
by_npm() { # tool want was real
  local tool="$1" want="$2" was="$3" prefix dir saved link
  prefix="${4%%/lib/node_modules/*}"; dir="$prefix/lib/node_modules/$(pkg "$tool")"; saved="$KEEP/$tool-$was"
  if [ ! -w "$prefix/lib/node_modules" ] || [ ! -w "$dir" ]; then echo "$tool: left at $was (this user can't write $prefix)"; return 0; fi
  command -v npm >/dev/null 2>&1 || { echo "$tool: FAILED, npm isn't here; still $was"; return 1; }
  wait_idle || { echo "$tool: left at $was for next time, an agent is working"; return 75; }
  link="$(readlink "$prefix/bin/$tool" 2>/dev/null || true)"
  rm -rf "$saved"; mkdir -p "$KEEP"
  if ! cp -a "$dir" "$saved"; then rm -rf "$saved"; echo "$tool: FAILED, no room to keep $was while updating; nothing changed"; return 1; fi
  if limit 900 npm install -g --prefix "$prefix" "$(pkg "$tool")@$want" --no-audit --no-fund --no-update-notifier >"$KEEP/$tool.log" 2>&1 &&
     [ "$(version_of "$prefix/bin/$tool")" = "$want" ]; then
    rm -rf "$saved"; return 0
  fi
  rm -rf "$dir"
  if mv "$saved" "$dir" && { [ -z "$link" ] || ln -sfn "$link" "$prefix/bin/$tool"; } && [ "$(version_of "$prefix/bin/$tool")" = "$was" ]; then
    echo "$tool: FAILED, $want didn't install or start; back on $was (log: $KEEP/$tool.log)"
  else
    echo "$tool: BROKEN, $want didn't install or start and $was couldn't be put back (log: $KEEP/$tool.log)"
  fi
  return 1
}
relink() { ln -s "$1" "$2.new" && mv -f "$2.new" "$2"; } # target, link: swapped in one step
by_installer() { # tool want was real link
  local tool="$1" want="$2" was="$3" real="$4" link="$5"
  mkdir -p "$KEEP"
  if limit 900 "$real" install "$want" </dev/null >"$KEEP/$tool.log" 2>&1 && [ "$(version_of "$link")" = "$want" ]; then return 0; fi
  if [ "$(version_of "$link")" != "$was" ]; then rm -f "$link.new"; relink "$real" "$link"; fi
  if [ "$(version_of "$link")" = "$was" ]; then echo "$tool: FAILED, $want didn't install or start; still $was (log: $KEEP/$tool.log)"
  else echo "$tool: BROKEN, $want didn't install or start and $was couldn't be put back (log: $KEEP/$tool.log)"; fi
  return 1
}
by_release() { # tool want was real link
  local tool="$1" want="$2" was="$3" real="$4" link="$5" root tmp file sum base d ok=0
  root="${real%/*/bin/codex}"
  case "$(uname -sm)" in
    "Linux x86_64") file=codex-package-x86_64-unknown-linux-musl.tar.gz ;;
    "Linux aarch64") file=codex-package-aarch64-unknown-linux-musl.tar.gz ;;
    *) echo "$tool: left at $was (no release folder for this kind of machine)"; return 0 ;;
  esac
  base="https://github.com/openai/codex/releases/download/rust-v$want"
  if [ ! -x "$root/$want/bin/codex" ]; then
    tmp="$(mktemp -d "$root/.new.XXXXXX")" || { echo "$tool: FAILED, can't write $root; still $was"; return 1; }
    sum="$(curl -fsSL --max-time 60 "$base/codex-package_SHA256SUMS" 2>/dev/null | awk -v f="$file" '$2 == f {print $1}')"
    if [ -n "$sum" ] && curl -fsSL --retry 2 --max-time 900 -o "$tmp/package" "$base/$file" 2>/dev/null &&
       [ "$(sha256 "$tmp/package")" = "$sum" ] && mkdir "$tmp/$want" && tar -xzf "$tmp/package" -C "$tmp/$want" --no-same-owner &&
       [ "$(version_of "$tmp/$want/bin/codex")" = "$want" ] && touch "$tmp/$want/.agent-tools" && [ ! -e "$root/$want" ] &&
       mv "$tmp/$want" "$root/$want"; then ok=1; fi
    rm -rf "$tmp"
    [ "$ok" = 1 ] || { echo "$tool: FAILED, $want didn't download, match its checksum or start; still $was"; return 1; }
  fi
  rm -f "$link.new"
  relink "$root/$want/bin/codex" "$link"
  if [ "$(version_of "$link")" != "$want" ]; then
    rm -f "$link.new"; relink "$real" "$link"
    echo "$tool: FAILED, $want didn't start; back on $was"; return 1
  fi
  # Only folders this script made are tidied: not the one before this, and not one a running agent is using
  for d in "$root"/*/; do
    d="${d%/}"
    [ -e "$d/.agent-tools" ] && [ "$d" != "$root/$want" ] && [ "$d" != "$root/$was" ] || continue
    if ls -l /proc/[0-9]*/exe 2>/dev/null | grep -qF -- "-> $d/"; then continue; fi
    rm -rf "$d"
  done
}

update_one() { # tool want
  local tool="$1" want="$2" cmd link real was rc=0
  cmd="$(command -v "$tool" 2>/dev/null || true)"
  [ -n "$cmd" ] || { echo "$tool: not installed here"; return 0; }
  if [ "$want" = latest ]; then want="$(latest_of "$tool")"; fi
  [[ "$want" =~ $NUMBER ]] || { echo "$tool: FAILED, no version to update to"; return 1; }
  was="$(version_of "$cmd")"
  [ -n "$was" ] || { echo "$tool: FAILED, the one installed doesn't start; left alone"; return 1; }
  if [ "$was" = "$want" ]; then echo "$tool: already $was"; return 0; fi
  if ! newer "$want" "$was"; then echo "$tool: left at $was (newer than $want)"; return 0; fi
  if [ "$DRY" = 1 ]; then echo "$tool: would update $was -> $want"; return 0; fi
  real="$(readlink -f "$cmd")"
  case "$tool:$real" in
    *"/lib/node_modules/$(pkg "$tool")/"*) by_npm "$tool" "$want" "$was" "$real" || rc=$? ;;
    claude:*/share/claude/versions/*) by_installer "$tool" "$want" "$was" "$real" "$cmd" || rc=$? ;;
    codex:*/codex/"$was"/bin/codex) by_release "$tool" "$want" "$was" "$real" "$cmd" || rc=$? ;;
    *) echo "$tool: left at $was (installed another way: $real)"; return 0 ;;
  esac
  [ "$rc" = 0 ] || return "$rc"
  [ "$(version_of "$cmd")" = "$want" ] && echo "$tool: updated $was -> $want"
  return 0
}

MODE="${1:-}"; [ $# -gt 0 ] && shift
case "$MODE" in
  versions)
    out=""
    for t in claude codex; do
      command -v "$t" >/dev/null 2>&1 || continue
      v="$(version_of "$t")"; [ -n "$v" ] && out="$out $t=$v"
    done
    echo "${out# }" ;;
  update)
    WANT="${1:-}"; [ $# -gt 0 ] && shift
    WAIT=0 DRY=0
    while [ $# -gt 0 ]; do
      case "$1" in
        --wait) WAIT="$2"; shift 2 ;;
        --dry-run) DRY=1; shift ;;
        *) echo "agent-tools.sh: unknown option $1" >&2; exit 2 ;;
      esac
    done
    mkdir -p "$HOME/.cache"
    if command -v flock >/dev/null 2>&1; then
      exec 8>"$HOME/.cache/agent-tools.lock"
      flock -w 1800 8 || { echo "agent tools: another update of them is still running"; exit 75; }
    fi
    rc=0
    for pair in $WANT; do
      case "$pair" in
        claude=*|codex=*) one=0; update_one "${pair%%=*}" "${pair#*=}" 8>&- || one=$? ;;
        *) echo "agent-tools.sh: don't know \"$pair\"" >&2; one=1 ;;
      esac
      if [ "$one" = 75 ]; then [ "$rc" = 0 ] && rc=75; elif [ "$one" != 0 ]; then rc=1; fi
    done
    exit "$rc" ;;
  *) sed -n '2,7p' "$0" 2>/dev/null | sed 's/^# \{0,1\}//'; exit 2 ;;
esac
