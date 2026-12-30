#!/usr/bin/env bash
# The deploy gate. deploy/vm/post-receive runs this from the
# staging checkout after the typecheck and before the UI build, for every commit it builds (main alone, and main +
# bruce). A non-zero exit is a failed deploy: the live app, the followers and refs/deploy/* stay as they were.
# It lives in the repo, so the gate changes with the code it checks; a commit without this file builds as before.
#   1. Lint: oxlint's errors only (.oxlintrc.json). Warnings never stop a deploy.
#   2. Tests: the whole suite, the same files `npm test` runs. Every OS a test starts gets its own throwaway home
#      (test/helpers.ts `start`, test/sandbox-home.test.ts), so running them on the live VM reads and writes nothing real.
# Linux only (setsid); on a Mac run `npm run check && npm test`.
#      Given test files (`deploy/gate.sh test/a.test.ts …`) it runs those only: one machine's part of a suite
#      scripts/check-suite.sh split over several. The deploy hook gives none, so a deploy is always the whole suite.
# Emergency only: while ~/.config/bruce-works-os/gate-skip-tests exists the tests are skipped (lint still runs), and the
# push output says so on every deploy. Delete the file once the fix is in.
#   BWOS_GATE_SCOPE    full (default) or addons: the hook says addons for main + bruce when main-ok already passed this
#                      gate and the merge differs from it only in addons/ (then only the add-ons' tests run)
#   BWOS_GATE_JOBS     test files run at once (default 4: the whole suite one at a time is ~45 min on the test laptop,
#                      4 at a time ~13 min, and 8 no faster)
#   BWOS_GATE_MINUTES  the tests' time limit (default 45); past it the deploy fails
set -uo pipefail
cd "$(dirname "$0")/.." || exit 1
# git runs the deploy hook with GIT_DIR (and friends) pointing at the bare repo; a test that makes a throwaway repo of
# its own would work on that instead (seen 2026-11-28 on Mira: every follower-update and snapshot test failed)
for v in $(compgen -e); do case "$v" in GIT_*) unset "$v" ;; esac; done
# BWOS_TEST_DIST tells a browser test to use a UI build made earlier instead of building this commit's (an agent's
# rerun on a busy Mac). Left set where the hook runs, the gate would check an old bundle and then ship the new code.
unset BWOS_TEST_DIST
SKIP="$HOME/.config/bruce-works-os/gate-skip-tests"
JOBS="${BWOS_GATE_JOBS:-4}"
LIMIT="${BWOS_GATE_SECONDS:-$(( ${BWOS_GATE_MINUTES:-45} * 60 ))}"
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
  echo "== gate: TESTS SKIPPED ($SKIP exists). Delete it once the fix is in."
  exit 0
fi

echo "== gate: $WHAT ($JOBS file(s) at a time; limit $(( LIMIT / 60 )) min)"
start=$(date +%s)
late="$(mktemp)"; rm -f "$late"
# The suite and its watchdog each run as their own process group, and both groups are stopped when the suite ends,
# however it ends: a test OS a stopped run started would otherwise keep running on this machine (seen 2026-11-27).
setsid node --import ./test/own-data.ts --test --test-concurrency="$JOBS" --test-reporter=dot "${FILES[@]}" &
suite=$!
setsid bash -c 'sleep "$1"; touch "$2"; kill -TERM -- "-$3" 2>/dev/null; sleep 30; kill -KILL -- "-$3" 2>/dev/null' \
  _ "$LIMIT" "$late" "$suite" &
watchdog=$!
wait "$suite"; rc=$?
kill -KILL -- "-$watchdog" 2>/dev/null; wait "$watchdog" 2>/dev/null
if kill -TERM -- "-$suite" 2>/dev/null; then sleep 2; kill -KILL -- "-$suite" 2>/dev/null; fi
took=$(( $(date +%s) - start ))

if [ -e "$late" ]; then
  rm -f "$late"
  echo "== gate: tests ran past $(( LIMIT / 60 )) min; nothing deployed"
  exit 1
elif [ "$rc" -ne 0 ]; then
  echo "== gate: tests failed (above) after ${took}s; nothing deployed"
  exit 1
fi
echo "== gate: passed in ${took}s"
