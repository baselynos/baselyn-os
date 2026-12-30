#!/usr/bin/env bash
# Standalone Docker proof. No host folders, sockets, credentials or host network in the guest.
set -euo pipefail
cd "$(dirname "$0")/../.."
id="baselyn-get-$$"
dir="$(mktemp -d)"
base="" owned=no
network=""
expect="${EXPECT_PHONES:-on}"
[[ "$expect" == on || "$expect" == off ]] || exit 2
cleanup() {
  docker rm -f "$id" >/dev/null 2>&1 || true
  if [ -n "$network" ]; then docker network rm "$network" >/dev/null 2>&1 || true; fi
  docker image rm "$id" >/dev/null 2>&1 || true
  if [ "$owned" = yes ]; then docker image rm "$base" >/dev/null 2>&1 || true; fi
  rm -rf "${dir:?}"
}
trap cleanup EXIT
git archive HEAD > "$dir/core.tar"
for base in ${BASES:-ubuntu:24.04 debian:13}; do
  echo "Testing $base"
  owned=no
  docker image inspect "$base" &>/dev/null || owned=yes
  docker build --quiet -t "$id" --build-arg "BASE=$base" deploy/get-test
  # Systemd needs its own writable cgroup subtree. Never mount the host's tree.
  docker run -d --name "$id" --cgroupns=private --tmpfs /run --tmpfs /run/lock --tmpfs /tmp \
    --cap-add SYS_ADMIN --security-opt seccomp=unconfined --security-opt apparmor=unconfined \
    --cpus=4 --memory=10g "$id" bash -ec 'mount -o remount,rw /sys/fs/cgroup; exec /sbin/init'
  uid="$(docker exec "$id" id -u tester)"
  for n in {1..40}; do docker exec "$id" test -S "/run/user/$uid/bus" && break; sleep 1; done
  docker exec "$id" test -S "/run/user/$uid/bus" || { docker logs "$id" | tail; exit 1; }
  guest() {
    docker exec -i -u tester -w /home/tester -e HOME=/home/tester -e HERMES_HOME=/home/tester/.hermes \
      -e USER=tester -e EXPECT_PHONES="$expect" -e XDG_RUNTIME_DIR="/run/user/$uid" -e DBUS_SESSION_BUS_ADDRESS="unix:path=/run/user/$uid/bus" "$id" "$@"
  }
  chrome="${HEADLESS_SHELL_DIR:-$(ls -d "$HOME"/.cache/ms-playwright/chromium_headless_shell-*/chrome-headless-shell-linux64 2>/dev/null | sort -V | tail -1 || true)}"
  if [ -x "$chrome/chrome-headless-shell" ]; then docker cp "$chrome" "$id:/opt/chrome"; fi
  guest bash -ec 'mkdir "release repo"; tar xf - -C "release repo"' < "$dir/core.tar"
  guest bash 'release repo/deploy/get-test/inside.sh' "$base" </dev/null &
  runner=$!
  if [ "$expect" = on ]; then
    while kill -0 "$runner" 2>/dev/null; do
      if guest test -f change-network; then
        network=$(docker network create --internal "$id-readdress")
        docker network connect "$network" "$id"
        docker network disconnect bridge "$id"
        guest rm change-network
        break
      fi
      sleep 3
    done
  fi
  if ! wait "$runner"; then
    # Guest logs stay private. No generated credentials in test output.
    logs="$(mktemp -d)"
    for path in .local/opt/baselyn-os/install.log update.log model.log hermes-install.log gateway-install.log; do
      docker cp "$id:/home/tester/$path" "$logs/" 2>/dev/null || true
    done
    docker exec "$id" journalctl --no-pager -n 200 > "$logs/journal.log" || true
    echo "Check the disposable guest's logs in $logs."
    exit 1
  fi
  docker rm -f "$id" >/dev/null
  if [ -n "$network" ]; then docker network rm "$network" >/dev/null; network=""; fi
  docker image rm "$id" >/dev/null
  if [ "$owned" = yes ]; then docker image rm "$base" >/dev/null 2>&1 || true; owned=no; fi
done
