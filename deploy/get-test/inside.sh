#!/usr/bin/env bash
# This file must run only in run.sh's disposable guest.
set -euo pipefail
[ -f /.dockerenv ] && [ "$HOME" = /home/tester ] && [ "$HERMES_HOME" = /home/tester/.hermes ] || exit 2
export PATH="$HOME/.local/bin:$PATH" CI=1
repo="$HOME/release repo"
tests="$repo/deploy/get-test"
root="$HOME/.local/opt/baselyn-os"
conf="$HOME/.config/baselyn-os"
data="$HOME/.local/share/baselyn-os"
script="$repo/deploy/get.sh"
git -C "$repo" init -qb main
git -C "$repo" config user.name Tester
git -C "$repo" config user.email tester@example.test
git -C "$repo" add -A
git -C "$repo" commit -qm first
git -C "$repo" bundle create "$HOME/release.bundle" main
head -c 900 "$script" | bash 2>/dev/null || true
test ! -e "$root"
if cat "$script" | bash; then exit 1; fi
test ! -e "$root"
if [ "$EXPECT_PHONES" = off ]; then
  # A second, empty home exercises the official download and checksum without
  # moving the interpreter that the actual Hermes install supplies.
  (
    export HOME="$HOME/node check"
    export HERMES_HOME="$HOME/.hermes" PATH=/usr/bin:/bin
    mkdir -p "$HOME/.local/bin" "$HERMES_HOME"
    ln -s /bin/false "$HOME/.local/bin/hermes"
    if bash "$script" --repo "$HOME/absent" >"$HOME/log"; then exit 1; fi
    grep -q 'download Baselyn OS' "$HOME/log"
    "$HOME/.local/opt/baselyn-os/node/bin/node" --version
    bash "$script" --uninstall
    test ! -e "$HOME/.local/opt/baselyn-os"
    echo 'Private Node download and interrupted clone cleanup passed.'
  )
fi
echo 'Installing Hermes Agent from the official installer'
curl -fsSL --retry 3 https://hermes-agent.nousresearch.com/install.sh -o install-hermes
bash install-hermes --non-interactive --skip-browser --skip-computer-use --no-gateway-service >hermes-install.log 2>&1 || { tail -20 hermes-install.log; exit 1; }
hermes --version
# Hermes' actual installer supplies the tools and runtime. Point its model at this guest only.
python3 "$tests/model.py" >model.log 2>&1 &
cat > "$HERMES_HOME/config.yaml" <<'YAML'
model:
  default: local-test
  provider: custom
  base_url: http://127.0.0.1:18090/v1
  api_key: dummy-local-model
agent:
  name: Star
  max_turns: 3
YAML
printf 'OPENAI_API_KEY=dummy-local-model\n' > "$HERMES_HOME/.env"
# Let Hermes record its own default plugins before taking the baseline.
hermes -p default plugins list >plugins.log 2>&1
source_repo="$repo"
expected=1
if [ "$1" = debian:13 ]; then
  source_repo="$HOME/release.bundle"
  expected=3
  python3 -m http.server 4100 --bind 127.0.0.1 >port.log 2>&1 &
  python3 "$tests/model.py" 18091 >second-model.log 2>&1 &
  # Actual Hermes profiles, including a hyphenated one.
  for agent in alex sky-blue; do
    hermes profile create "$agent" >"profile-$agent.log" 2>&1
    # Profile creation can return while Hermes is still enabling its default
    # plugins in config.yaml. Finish that work before setting up the test model.
    if pgrep -f '[h]ermes_cli[.]default_plugins' >/dev/null; then
      echo "Waiting for Hermes to finish setting up $agent."
      timeout 600 bash -c 'while pgrep -f "[h]ermes_cli[.]default_plugins" >/dev/null; do sleep 1; done'
    fi
    sed "s/name: Star/name: $agent/" "$HERMES_HOME/config.yaml" > "$HERMES_HOME/profiles/$agent/config.yaml"
    cp "$HERMES_HOME/.env" "$HERMES_HOME/profiles/$agent/.env"
  done
  sed -i 's/:18090/:18091/' "$HERMES_HOME/profiles/alex/config.yaml"
  python3 -c 'import secrets;print("API_SERVER_ENABLED=true\nAPI_SERVER_HOST=127.0.0.1\nAPI_SERVER_PORT=18642\nAPI_SERVER_KEY="+secrets.token_hex(32))' >> "$HERMES_HOME/.env"
  # Hermes refuses to create a user unit in Docker. Provision an existing one
  # in this guest's private home, running the real CLI under its user manager.
  mkdir -p "$HOME/.config/systemd/user"
  cat > "$HOME/.config/systemd/user/hermes-gateway.service" <<EOF
[Service]
Environment=HERMES_HOME=$HERMES_HOME
Environment=PATH=$PATH
ExecStart=$(command -v hermes) gateway run
Restart=always
EOF
  systemctl --user daemon-reload
  systemctl --user start hermes-gateway
  for i in {1..60}; do curl -fsS http://127.0.0.1:18642/health >/dev/null 2>&1 && break; sleep 1; done
  curl -fsS http://127.0.0.1:18642/health >/dev/null
fi
cp "$HERMES_HOME/.env" before
line="$data/phone-line"
gateway=baselyn-hermes
if [ "$expected" = 3 ]; then gateway=hermes-gateway; fi
profiles=("$HERMES_HOME")
if [ "$expected" = 3 ]; then profiles+=("$HERMES_HOME/profiles/alex" "$HERMES_HOME/profiles/sky-blue"); fi
for profile in "${profiles[@]}"; do
  cp "$profile/config.yaml" "$HOME/$(basename "$profile").yaml.before"
  cp "$profile/.env" "$HOME/$(basename "$profile").env.before"
  test ! -e "$profile/plugins/bwapp"
done
units=(baselyn-os "$gateway")
if [ "$EXPECT_PHONES" = on ]; then units+=(baselyn-phones); fi
install_os() { cat "$script" | bash -s -- --repo "$source_repo" "$@"; }
start_ms=$(date +%s%3N)
if [ "$expected" = 3 ]; then
  # Break the user bus after the download/build, before changing any settings.
  if DBUS_SESSION_BUS_ADDRESS=unix:path=/missing XDG_RUNTIME_DIR=/missing install_os >failed.log; then exit 1; fi
  grep -q 'install.log' failed.log
  test -f "$root/built"
  cmp before "$HERMES_HOME/.env"
  echo "Interrupted run explained the failure. Resuming."
fi
start=$SECONDS
install_os
echo "Setup time for the successful attempt on $1: $((SECONDS-start)) seconds"
if [ -x /opt/chrome/chrome-headless-shell ]; then
  "$(cat "$root/node-bin")/node" "$root/core/deploy/get-test/browser.mjs" "$start_ms"
else
  echo "No Chrome headless shell. Checking the sign-in and reply over HTTP only."
  python3 "$tests/prove.py" "$expected"
fi
for unit in "${units[@]}"; do
  systemctl --user show "$unit" -p MainPID --value >>before.pids
done
if [ "$EXPECT_PHONES" = on ]; then
  for dir in "$line" "$line"/{state,bridge,os,admin,handoff}; do test "$(stat -c %a "$dir")" = 700; done
  for file in "$line"/{keys.env,config.json}; do test "$(stat -c %a "$file")" = 600; done
  cp "$line/keys.env" original-keys
  cp "$line/config.json" original-line
  for profile in "${profiles[@]}"; do
    cmp "$profile/plugins/bwapp/plugin.yaml" "$repo/deploy/phone-line/hermes-plugin/bwapp/plugin.yaml"
  done
else
  for profile in "${profiles[@]}"; do
    ! grep -q bwapp "$profile/config.yaml"
    test ! -e "$profile/plugins/bwapp"
    ! grep -q '^BWAPP_' "$profile/.env"
  done
fi
cp "$conf/config.json" original-config
cp "$conf/env" original-env
cp "$HERMES_HOME/.env" original-hermes
install_os
cmp original-config "$conf/config.json"
cmp original-env "$conf/env"
cmp original-hermes "$HERMES_HOME/.env"
for unit in "${units[@]}"; do
  systemctl --user show "$unit" -p MainPID --value >>after.pids
done
cmp before.pids after.pids
if [ "$EXPECT_PHONES" = on ]; then
  cmp original-keys "$line/keys.env"
  cmp original-line "$line/config.json"
fi
install_os --check | tee doctor.log
grep -q 'Baselyn’s tools' doctor.log
if [ "$EXPECT_PHONES" = on ]; then grep -q 'Phones can pair' doctor.log; else grep -q 'different Hermes version' doctor.log; fi
# The bundled test phone speaks to the first agent. Put the second profile
# first in this guest only. Its separate model endpoint marks its replies.
if [ "$expected" = 3 ] && [ "$EXPECT_PHONES" = on ]; then
  python3 - "$line/config.json" <<'PYTHON'
import json, sys
from pathlib import Path
path = Path(sys.argv[1])
cfg = json.loads(path.read_text())
cfg["profiles"].sort(key=lambda p: p["id"] != "alex")
path.write_text(json.dumps(cfg))
PYTHON
  systemctl --user restart baselyn-phones
  for i in {1..40}; do install_os --check >profile.log && break; sleep 1; done
  grep -q 'Phones can pair' profile.log
fi
python3 "$tests/prove.py" "$expected"
# Exercise a refresh with a stale installed copy on one guest, unchanged on the other.
if [ "$expected" = 3 ] && [ "$EXPECT_PHONES" = on ]; then
  touch "$HERMES_HOME/plugins/bwapp/old-release"
fi
git -C "$repo" commit --allow-empty -qm second
if [ "$expected" = 3 ]; then git -C "$repo" bundle create "$source_repo" main; fi
bash "$root/core/deploy/template/update.sh" --name baselyn-os --dir "$root/core" >update.log 2>&1
grep '== LIVE' update.log
test "$(git -C "$repo" rev-parse HEAD)" = "$(git -C "$root/core" rev-parse HEAD)"
install_os --check
if [ "$EXPECT_PHONES" = on ]; then
  cmp original-keys "$line/keys.env"
  test "$(systemctl --user show baselyn-phones -p MainPID --value)" != "$(tail -1 before.pids)"
  after=$(systemctl --user show "$gateway" -p MainPID --value)
  if [ "$expected" = 3 ]; then
    test "$after" != "$(sed -n '2p' before.pids)"
    test ! -e "$HERMES_HOME/plugins/bwapp/old-release"
  else
    test "$after" = "$(sed -n '2p' before.pids)"
  fi
  # The host gives this guest a different network without touching the host interfaces.
  touch change-network
  for i in {1..90}; do [ ! -f change-network ] && break; sleep 1; done
  test ! -f change-network
  # The line notices by itself that its address has gone, and starts again on the new one.
  for i in {1..90}; do install_os --check >network.log && break; sleep 1; done
  grep -q 'Phones can pair' network.log
  python3 -c 'import json,sys; old,new=[json.load(open(f)) for f in sys.argv[1:]]; assert old["direct"]["host"]!=new["direct"]["host"] and old["id"]==new["id"]' original-line "$line/config.json"
  cmp original-keys "$line/keys.env"
  echo "The line restarted on the new private address."
  install_os
  python3 "$tests/prove.py" "$expected"
fi
touch "$data/keep"
if [ "$expected" = 1 ]; then
  install_os --uninstall
  test -f "$data/keep"
else
  install_os --uninstall --delete-data
  test ! -e "$data"
  systemctl --user is-active --quiet hermes-gateway
fi
cmp before "$HERMES_HOME/.env"
for profile in "${profiles[@]}"; do
  cmp "$profile/config.yaml" "$HOME/$(basename "$profile").yaml.before"
  cmp "$profile/.env" "$HOME/$(basename "$profile").env.before"
  test ! -e "$profile/plugins/bwapp"
done
test ! -e "$HOME/.config/systemd/user/baselyn-phones.service"
test ! -e "$root"
test ! -e "$HOME/.config/systemd/user/baselyn-os.service"
test ! -e "$HOME/.config/systemd/user/baselyn-hermes.service"
if [ "$expected" = 1 ]; then
  # Someone who starts Hermes by hand: no service of theirs, and none of ours when it's already running.
  python3 -c 'import secrets;print("API_SERVER_ENABLED=true\nAPI_SERVER_HOST=127.0.0.1\nAPI_SERVER_PORT=8642\nAPI_SERVER_KEY="+secrets.token_hex(32))' >> "$HERMES_HOME/.env"
  cp "$HERMES_HOME/.env" by-hand.env
  cp "$HERMES_HOME/config.yaml" by-hand.yaml
  setsid hermes -p default gateway run >by-hand.log 2>&1 </dev/null &
  for i in {1..60}; do curl -fsS http://127.0.0.1:8642/health >/dev/null 2>&1 && break; sleep 1; done
  curl -fsS http://127.0.0.1:8642/health >/dev/null
  install_os
  test ! -e "$HOME/.config/systemd/user/baselyn-hermes.service"
  install_os --check
  python3 "$tests/prove.py" "$expected"
  install_os --uninstall
  cmp by-hand.env "$HERMES_HOME/.env"
  cmp by-hand.yaml "$HERMES_HOME/config.yaml"
  for i in {1..60}; do curl -fsS http://127.0.0.1:8642/health >/dev/null 2>&1 && break; sleep 1; done
  curl -fsS http://127.0.0.1:8642/health >/dev/null
  echo "A Hermes started by hand kept running before, during and after."
  timeout 120 hermes -p default chat -Q -q "Please say hello." </dev/null >after-uninstall.log 2>&1
  grep -Fq "Welcome from the local model." after-uninstall.log
  echo "Hermes answered through its own command after uninstall."
fi
echo "$1 passed"
