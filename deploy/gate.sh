#!/usr/bin/env bash
# The deploy gate. deploy/vm/post-receive runs this from the
# staging checkout after the typecheck and before the UI build, for every commit it builds (main alone, and main +
# bruce). A non-zero exit is a failed deploy: the live app, the followers and refs/deploy/* stay as they were.
# It lives in the repo, so the gate changes with the code it checks; a commit without this file builds as before.
#   1. Lint: oxlint's errors only (.oxlintrc.json). Warnings never stop a deploy.
#   2. Shared UI build: builds Vite once for this exact commit into a throwaway folder the gate owns and removes on exit
#      (BWOS_GATE_DIST), so browser tests reuse it in milliseconds instead of rebuilding Vite ~92 times per suite.
#      Any external BWOS_TEST_DIST or BWOS_GATE_DIST from the caller's environment is always discarded first.
#   3. Tests: the whole suite, the same files `npm test` runs. Every OS a test starts gets its own throwaway home
#      (test/helpers.ts `start`, test/sandbox-home.test.ts), so running them on the live VM reads and writes nothing real.
# Linux only (setsid); on a Mac run `npm run check && npm test`.
#      Given test files (`deploy/gate.sh test/a.test.ts …`) it runs those only: one machine's part of a suite
#      scripts/check-suite.sh split over several. The deploy hook gives none, so a deploy is always the whole suite.
# Emergency only: while ~/.config/bruce-works-os/gate-skip-tests exists the tests are skipped (lint still runs), unless
# BWOS_GATE_REQUIRE_TESTS=1 (set by scripts/check-suite.sh so a skip marker never looks like a green suite check).
#   BWOS_GATE_SCOPE         full (default) or addons: only the add-ons' tests when main's passed already
#   BWOS_GATE_JOBS          test files run at once (default 4)
#   BWOS_GATE_MINUTES       whole-run time limit in minutes (default 45; suite machines override via bruce-dev-env.sh)
#   BWOS_GATE_FILE_MINUTES  per-file time limit in minutes (default 10; 0 disables), enforced out-of-process too
#   BWOS_GATE_AGAIN         1: a test file that failed runs once more, by itself, and the gate fails only if it fails twice
#   BWOS_GATE_PASSED_FILE   append each passed test file path here after clean worker exit (for SHA-keyed resume)
#   BWOS_GATE_LIVE_FAIL     1: print failed test names to stderr the moment they fail (default 1 when BWOS_GATE_AGAIN=1)
#   BWOS_GATE_REUSE_DIST    0: disable the shared single Vite build (default 1)
#   BWOS_GATE_REQUIRE_TESTS 1: refuse to skip tests even if gate-skip-tests exists
set -uo pipefail
cd "$(dirname "$0")/.." || exit 1
# git runs the deploy hook with GIT_DIR (and friends) pointing at the bare repo; a test that makes a throwaway repo of
# its own would work on that instead (seen 2026-11-28 on Mira: every follower-update and snapshot test failed)
for v in $(compgen -e); do case "$v" in GIT_*) unset "$v" ;; esac; done
# Never accept a prebuilt UI from outside the gate: a deploy must never check an old bundle and ship new code.
unset BWOS_TEST_DIST BWOS_GATE_DIST
SKIP="$HOME/.config/bruce-works-os/gate-skip-tests"
JOBS="${BWOS_GATE_JOBS:-4}"
LIMIT="${BWOS_GATE_SECONDS:-$(( ${BWOS_GATE_MINUTES:-45} * 60 ))}"
FILE_LIMIT="${BWOS_GATE_FILE_SECONDS:-$(( ${BWOS_GATE_FILE_MINUTES:-10} * 60 ))}"
LIVE_FAIL="${BWOS_GATE_LIVE_FAIL:-${BWOS_GATE_AGAIN:-0}}"
if [ $# -gt 0 ]; then
  # node skips a file it can't find without a word, so a wrong list would pass with tests missing
  for f in "$@"; do [ -f "$f" ] || { echo "== gate: no such test file: $f; nothing ran"; exit 1; }; done
  FILES=("$@"); WHAT="$# files, one part of the suite"
elif [ "${BWOS_GATE_SCOPE:-full}" = addons ]; then
  FILES=("addons/*/test/*.test.ts" "test/addons*.test.ts"); WHAT="the add-ons' tests (main's passed already)"
else
  FILES=("test/*.test.ts" "addons/*/test/*.test.ts"); WHAT="the whole suite"
fi

echo "== gate: lint"
if ! npx oxlint --quiet src server scripts addons test; then
  echo "== gate: lint found errors (above); nothing deployed"
  exit 1
fi

if [ -e "$SKIP" ]; then
  if [ "${BWOS_GATE_REQUIRE_TESTS:-0}" = "1" ]; then
    echo "== gate: FAILED: $SKIP exists, but tests are required here (BWOS_GATE_REQUIRE_TESTS=1)"
    exit 1
  fi
  echo "== gate: TESTS SKIPPED ($SKIP exists). Delete it once the fix is in."
  exit 0
fi

late="$(mktemp)"; rm -f "$late"
fails="$(mktemp)"   # what failed (deploy/failed-tests.mjs)
gate_dist=""
active_suite=""
active_watchdog=""
cleanup() {
  if [ -n "$active_watchdog" ]; then
    kill -KILL -- "-$active_watchdog" 2>/dev/null || true
    wait "$active_watchdog" 2>/dev/null || true
    active_watchdog=""
  fi
  if [ -n "$active_suite" ]; then
    if kill -TERM -- "-$active_suite" 2>/dev/null; then
      sleep 2
      kill -KILL -- "-$active_suite" 2>/dev/null || true
    fi
    wait "$active_suite" 2>/dev/null || true
    active_suite=""
  fi
  rm -f "$fails" "$late"
  [ -n "$gate_dist" ] && rm -rf "$gate_dist"
}
trap cleanup EXIT
trap 'exit 130' INT TERM HUP

# Build the UI bundle once for this commit when any test in scope uses Vite's build().
needs_vite_dist() {
  [ "${BWOS_GATE_REUSE_DIST:-1}" = "0" ] && return 1
  [ -f deploy/build-test-dist.mjs ] && [ -f vite.config.ts ] && [ -d node_modules/vite ] || return 1
  local matched=() f
  shopt -s nullglob
  for f in "${FILES[@]}"; do
    if [ -f "$f" ]; then matched+=("$f")
    else
      local g
      for g in $f; do [ -f "$g" ] && matched+=("$g"); done
    fi
  done
  shopt -u nullglob
  [ "${#matched[@]}" -gt 0 ] || return 1
  grep -ql 'await build(' "${matched[@]}" 2>/dev/null
}

if needs_vite_dist; then
  gate_dist="$(mktemp -d "${TMPDIR:-/tmp}/bwos-gate-dist.XXXXXX")"
  b0=$(date +%s)
  echo "== gate: building UI once for browser tests"
  if ! node deploy/build-test-dist.mjs "$gate_dist"; then
    echo "== gate: UI build failed; nothing deployed"
    exit 1
  fi
  if [ -f "$gate_dist/index.html" ]; then
    export BWOS_GATE_DIST="$gate_dist"
    echo "== gate: UI ready in $(( $(date +%s) - b0 ))s"
  fi
fi

echo "== gate: $WHAT ($JOBS file(s) at a time; limit $(( LIMIT / 60 )) min${FILE_LIMIT:+, $(( FILE_LIMIT / 60 )) min/file})"
start=$(date +%s)
# The suite and its watchdog each run as their own process group, and both groups are stopped when the suite ends,
# however it ends: a test OS a stopped run started would otherwise keep running on this machine (seen 2026-11-27).
# The watchdog enforces BOTH the whole-run limit AND an out-of-process per-file worker deadline (so even a synchronous
# infinite loop inside a worker is killed and fails only that file instead of stalling the whole suite).
run_tests() {   # <files at a time> <seconds it may take> <file…>: the run's result in rc
  local jobs="$1" limit="$2"; shift 2
  local extra_args=() file_hard_ms=""
  if [ "${FILE_LIMIT:-0}" -gt 0 ]; then
    # Graceful node:test timeout slightly before hard exit so after() hooks close Chrome & servers cleanly.
    local soft_s="$FILE_LIMIT"
    [ "$FILE_LIMIT" -gt 30 ] && soft_s=$(( FILE_LIMIT - 30 ))
    extra_args+=("--test-timeout=$(( soft_s * 1000 ))")
    file_hard_ms=$(( FILE_LIMIT * 1000 ))
  fi
  : > "$fails"
  BWOS_GATE_LIVE_FAIL="$LIVE_FAIL" BWOS_GATE_FILE_TIMEOUT_MS="$file_hard_ms" \
    setsid node --import ./test/own-data.ts --test --test-concurrency="$jobs" ${extra_args[@]+"${extra_args[@]}"} \
      --test-reporter=dot --test-reporter-destination=stdout \
      --test-reporter=./deploy/failed-tests.mjs --test-reporter-destination="$fails" "$@" &
  active_suite=$!
  local etime_awk='$2 == p { n = split($3, a, /[-:]/); if (n == 2) s = a[1]*60 + a[2]; else if (n == 3) s = a[1]*3600 + a[2]*60 + a[3]; else if (n == 4) s = a[1]*86400 + a[2]*3600 + a[3]*60 + a[4]; else s = 0; print $1, s; }'
  setsid bash -c '
    limit="$1"; late="$2"; suite="$3"; flimit="$4"; awkprog="$5"
    t0=$(date +%s); step=2; [ "$flimit" -gt 0 ] && [ "$flimit" -le 4 ] && step=1
    while kill -0 "$suite" 2>/dev/null; do
      now=$(date +%s)
      if [ $(( now - t0 )) -ge "$limit" ]; then
        touch "$late"
        kill -TERM -- "-$suite" 2>/dev/null
        sleep 30
        kill -KILL -- "-$suite" 2>/dev/null
        exit 0
      fi
      if [ "$flimit" -gt 0 ]; then
        # Out-of-process per-worker hard timeout (portable ps etime= works on both Linux and macOS):
        # kills even a synchronous busy-loop in a single test file (and its direct children).
        while read -r pid et; do
          if [ "${et:-0}" -ge "$flimit" ]; then
            echo "" >&2
            echo "== gate: worker pid $pid exceeded ${flimit}s file limit; terminating" >&2
            kids="$(pgrep -P "$pid" 2>/dev/null || true)"
            kill -TERM "$pid" $kids 2>/dev/null
            ( sleep 2; kill -KILL "$pid" $kids 2>/dev/null ) &
          fi
        done < <(ps -eo pid=,ppid=,etime= 2>/dev/null | awk -v p="$suite" "$awkprog")
      fi
      sleep "$step"
    done
  ' _ "$limit" "$late" "$active_suite" "${FILE_LIMIT:-0}" "$etime_awk" &
  active_watchdog=$!
  wait "$active_suite"; rc=$?
  kill -KILL -- "-$active_watchdog" 2>/dev/null || true
  wait "$active_watchdog" 2>/dev/null || true
  active_watchdog=""
  if kill -TERM -- "-$active_suite" 2>/dev/null; then
    sleep 2
    kill -KILL -- "-$active_suite" 2>/dev/null || true
  fi
  active_suite=""
}
run_tests "$JOBS" "$LIMIT" "${FILES[@]}"

# The second try, only when the run got to its end (so every other file has passed) and every failure has its file.
twice=""
if [ "$rc" -eq 1 ] && [ "${BWOS_GATE_AGAIN:-}" = 1 ] && [ ! -e "$late" ] && [ "$(tail -n 1 "$fails")" = finished ]; then
  first="$(sed '$d' "$fails")"
  again="$(printf '%s\n' "$first" | cut -f 1 | sort -u)"
  count="$(printf '%s\n' "$again" | grep -c .)"
  known=1; while IFS= read -r f; do [ -n "$f" ] && [ -f "$f" ] || known=""; done <<< "$again"
  if [ -z "$known" ]; then echo "== gate: no second try: a failure doesn't say which file it's from"
  elif [ "$count" -gt 5 ]; then echo "== gate: no second try: $count files failed"
  else
    rc=0
    while IFS= read -r f; do
      names="$(printf '%s\n' "$first" | awk -F '\t' -v f="$f" '$1 == f && $2 != "" && !seen[$2]++ { printf "%s\"%s\"", n++ ? ", " : "", $2 }')"
      echo; echo "== gate: $f failed ($names). It runs once more, by itself."
      left=$(( LIMIT - $(date +%s) + start )); [ "$left" -lt 60 ] && left=60
      was="$rc"; run_tests 1 "$left" "$f" < /dev/null
      if [ "$rc" -eq 0 ]; then echo; echo "== gate: second try: $f passed by itself after it failed once ($names)"; rc="$was"
      else twice="$twice $f"; rc=1; fi
      [ -e "$late" ] && break
    done <<< "$again"
  fi
fi
took=$(( $(date +%s) - start ))

if [ -e "$late" ]; then
  echo "== gate: tests ran past $(( LIMIT / 60 )) min; nothing deployed"
  exit 1
elif [ "$rc" -ne 0 ]; then
  echo "== gate: tests failed (above) after ${took}s${twice:+, twice in:$twice}; nothing deployed"
  exit 1
fi
echo "== gate: passed in ${took}s"
