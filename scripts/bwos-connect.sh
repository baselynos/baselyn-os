#!/bin/sh
# Connect this computer's Claude to __BWOS_PRODUCT__ (Settings → Sign-ins → Connect a computer; server/connect.ts).
# The OS sends this script for a setup code that works once, for ten minutes. It holds no key. What it does, in order:
#   1. checks this computer has Node (the connector is a small Node program),
#   2. puts the OS's CLI and connector in ~/.local/share/bwos (small files, no dependencies),
#   3. asks the OS for this computer's own key, once, and keeps it in the Keychain (macOS) or in a file only you can
#      read (anything else). The key is never shown and never written to a shell history,
#   4. tells Claude Code and the Claude desktop app about the connector, where they're installed,
#   5. checks the OS answers,
#   6. on a Mac, starts sending this computer's own Claude Code and Codex use to the OS every 30 minutes: token counts
#      per day and model only, never prompts, file names or paths (the OS's AI usage page shows them beside its agent),
#   7. makes this computer one the OS can render on (Studio → Edit Bay → Render on): it gets its render kit by itself in
#      the background (Remotion and its headless Chrome, about 600 MB, once) and then waits for a job the owner gives it
#      (scripts/bwos-worker.mjs, server/workers.ts). Skip it with BWOS_SKIP_WORKER=1.
# Take this computer off again in the OS: Settings → Sign-ins → Connect a computer → Remove.
set -eu
URL='__BWOS_URL__'
CODE='__BWOS_CODE__'
NAME='__BWOS_NAME__'
SERVICE='__BWOS_SERVICE__'
AGENT='__BWOS_AGENT__'
PRODUCT='__BWOS_PRODUCT__'

say() { printf '%s\n' "$*"; }
fail() { printf '\nNot connected: %s\n' "$*" >&2; exit 1; }

NODE=$(command -v node 2>/dev/null || true)
[ -n "$NODE" ] || fail "this computer needs Node.js first (nodejs.org, the LTS installer). Install it, then run the same command again; it still works until its ten minutes are up."
"$NODE" -e 'process.exit(parseInt(process.versions.node, 10) >= 18 ? 0 : 1)' || fail "this computer's Node.js is too old ($("$NODE" --version)). Install the current LTS from nodejs.org, then run the same command again."
command -v curl >/dev/null 2>&1 || fail "this computer has no curl."

DIR="$HOME/.local/share/bwos"
mkdir -p "$DIR" "$HOME/.local/bin"
# __BWOS_FILES__
chmod 644 "$DIR/bwos-lib.mjs"
chmod 755 "$DIR/bwos.mjs" "$DIR/bwos-mcp.mjs" "$DIR/bwos-usage.mjs" "$DIR/bwos-worker.mjs"
say "✓ The connector's files are in ~/.local/share/bwos"

# The CLI as a command of its own, pointed at this OS. One that's there already (another OS's) is left alone.
BIN="$HOME/.local/bin/bwos"
if [ ! -e "$BIN" ] || grep -q "bwos-connect: $NAME\$" "$BIN" 2>/dev/null; then
  rm -f "$BIN"
  {
    printf '#!/bin/sh\n# bwos-connect: %s\n' "$NAME"
    printf 'BWOS_URL="${BWOS_URL:-%s}" BWOS_KEYCHAIN="${BWOS_KEYCHAIN:-%s}" BWOS_AGENT="${BWOS_AGENT:-%s}" exec "%s" "%s/bwos.mjs" "$@"\n' "$URL" "$SERVICE" "$AGENT" "$NODE" "$DIR"
  } > "$BIN"
  chmod 755 "$BIN"
fi

# This computer's own key: asked for once, kept where only you can read it, never printed.
COMPUTER=$( (scutil --get ComputerName 2>/dev/null || hostname 2>/dev/null || echo "A computer") | tr -cd 'A-Za-z0-9 ._-' | cut -c1-60)
KEY=$(curl -fsS -X POST --data-urlencode "name=$COMPUTER" "$URL/os/connect/$CODE/claim") || fail "the setup command has run out or was already used. Make a new one in $PRODUCT: Settings → Sign-ins → Connect a computer."
[ "${#KEY}" -ge 48 ] || fail "the OS didn't hand over a key. Make a new setup command and try again."
if [ "$(uname)" = Darwin ] && [ "${BWOS_KEY_STORE:-}" != file ]; then
  # through security's own prompt, so the key never sits in a process list
  printf 'add-generic-password -U -s %s -a %s -w %s\n' "$SERVICE" "$AGENT" "$KEY" | security -i >/dev/null || fail "the Keychain didn't take the key."
  say "✓ This computer's key is in your Keychain ($SERVICE)"
else
  mkdir -p "$HOME/.config/bwos"
  ( umask 077; printf '%s\n' "$KEY" > "$HOME/.config/bwos/$SERVICE.key" )
  chmod 600 "$HOME/.config/bwos/$SERVICE.key"
  say "✓ This computer's key is in ~/.config/bwos/$SERVICE.key (readable by you only)"
fi
unset KEY

# Claude Code (the terminal, and the Code tab of the Claude desktop app)
if command -v claude >/dev/null 2>&1; then
  claude mcp remove -s user "$NAME" >/dev/null 2>&1 || true
  if claude mcp add -s user "$NAME" -e "BWOS_AGENT=$AGENT" -e "BWOS_URL=$URL" -e "BWOS_KEYCHAIN=$SERVICE" -- "$NODE" "$DIR/bwos-mcp.mjs" >/dev/null 2>&1; then
    say "✓ Claude Code has the $NAME connector (start a new session to see it)"
  else
    say "! Claude Code didn't take the connector. Add it by hand: claude mcp add -s user $NAME -e BWOS_AGENT=$AGENT -e BWOS_URL=$URL -e BWOS_KEYCHAIN=$SERVICE -- $NODE $DIR/bwos-mcp.mjs"
  fi
else
  say "- Claude Code isn't installed here, so nothing was added to it. Install it, then run a new setup command."
fi

# The Claude desktop app's chats read their connectors from this file. Only this connector's entry is added or replaced.
CFG="$HOME/Library/Application Support/Claude/claude_desktop_config.json"
if [ -d "$HOME/Library/Application Support/Claude" ]; then
  if "$NODE" -e '
    const fs = require("fs"), [file, name, node, mcp, url, service, agent] = process.argv.slice(1);
    let j = {};
    if (fs.existsSync(file)) { j = JSON.parse(fs.readFileSync(file, "utf8")); fs.copyFileSync(file, file + ".before-bwos-connect"); }
    if (!j || typeof j !== "object" || Array.isArray(j)) throw new Error("not a settings file");
    j.mcpServers = { ...(j.mcpServers || {}), [name]: { command: node, args: [mcp], env: { BWOS_AGENT: agent, BWOS_URL: url, BWOS_KEYCHAIN: service } } };
    fs.writeFileSync(file, JSON.stringify(j, null, 2) + "\n");
  ' "$CFG" "$NAME" "$NODE" "$DIR/bwos-mcp.mjs" "$URL" "$SERVICE" "$AGENT" 2>/dev/null; then
    say "✓ The Claude desktop app has the $NAME connector (quit and reopen it to see it)"
  else
    say "! The Claude desktop app's settings file couldn't be read, so it was left alone."
  fi
fi

# Does the OS answer for this computer?
if WHO=$(BWOS_AGENT="$AGENT" BWOS_URL="$URL" BWOS_KEYCHAIN="$SERVICE" "$NODE" "$DIR/bwos.mjs" whoami 2>&1); then
  say ""
  say "Connected: $PRODUCT answers this computer as \"$AGENT\"."
  say "In Claude, its tools are named bwos_… (add a task, file something, make a post). It can add and edit; it can't delete, publish, pay or change settings."
else
  fail "the key is stored, but $PRODUCT didn't answer at $URL ($WHO). Is this computer on the same network or Tailscale as the OS?"
fi

# This computer's own AI use, for the OS's AI usage page: counted here from Claude Code's and Codex's logs, sent as
# counts only. Stop it any time: node ~/.local/share/bwos/bwos-usage.mjs --uninstall  (with BWOS_KEYCHAIN=$SERVICE set)
if [ "$(uname)" = Darwin ] && [ "${BWOS_SKIP_USAGE:-}" != 1 ]; then
  DEVICE=$(printf '%s' "$COMPUTER" | tr 'A-Z' 'a-z' | tr -c 'a-z0-9' '-' | sed 's/--*/-/g; s/^-//; s/-$//' | cut -c1-32)
  if BWOS_AGENT="$AGENT" BWOS_URL="$URL" BWOS_KEYCHAIN="$SERVICE" "$NODE" "$DIR/bwos-usage.mjs" --install --device "${DEVICE:-computer}" --label "${COMPUTER:-Computer}" >/dev/null 2>&1; then
    say "✓ This computer's Claude Code and Codex use goes to $PRODUCT every 30 minutes (token counts only), under Crew → AI usage"
  else
    say "- This computer's AI use isn't being sent yet (the sender couldn't be started). The connector itself works."
  fi
fi

# Renders for the OS (Studio → Edit Bay → Render on): its kit comes down by itself, once, in the background. Stop it any
# time: node ~/.local/share/bwos/bwos-worker.mjs --uninstall  (with BWOS_KEYCHAIN=$SERVICE set; --purge deletes the kit)
if [ "${BWOS_SKIP_WORKER:-}" != 1 ]; then
  if BWOS_AGENT="$AGENT" BWOS_URL="$URL" BWOS_KEYCHAIN="$SERVICE" "$NODE" "$DIR/bwos-worker.mjs" --install >/dev/null 2>&1; then
    say "✓ $PRODUCT can render videos on this computer: it's getting its render kit now (about 600 MB, once). Pick it under Render in Studio → Edit Bay."
  else
    say "- $PRODUCT can't render on this computer yet (its renderer couldn't be started). The connector itself works."
  fi
fi
