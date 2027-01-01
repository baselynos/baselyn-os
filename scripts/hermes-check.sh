#!/usr/bin/env bash
# scripts/hermes-check.ts on a Hermes release, from nothing: gets that release and its Python packages, tries this OS
# against it and removes it all again. About a minute.
#
#   scripts/hermes-check.sh <release tag, like v1.1.2> [your own changes to Hermes, a .diff] [--json]
#
# Run it on a test computer (Linux or Mac; git, uv and this repo's node_modules), never on the one your live OS runs on.
# Exit 0: this OS works with it. 1: something broke. 2: couldn't try it (no such release, or the changes don't fit).
set -euo pipefail
os="$(cd "$(dirname "$0")/.." && pwd)"; tag=""; diff=""; json=()
for a in "$@"; do case "$a" in --json) json=(--json) ;; *.diff) diff="$(cd "$(dirname "$a")" && pwd)/$(basename "$a")" ;; *) tag="$a" ;; esac; done
no() { echo "hermes check: couldn't try it: $*" >&2; exit 2; }
[[ "$tag" =~ ^v[0-9]+(\.[0-9]+)+$ ]] || no "name a release, like v1.1.2"
for need in git uv node; do command -v "$need" >/dev/null || no "this computer has no $need"; done
base="${XDG_CACHE_HOME:-$HOME/.cache}/bwos-hermes-check"; mkdir -p "$base"
box="$(mktemp -d "$base/try-XXXXXX")"; trap 'rm -rf "${box:?}"' EXIT
git clone -q --depth 1 --branch "$tag" "${HERMES_REPO:-https://github.com/NousResearch/hermes-agent.git}" "$box/hermes" 2>"$box/log" || no "$(tail -1 "$box/log")"
if [ -n "$diff" ]; then git -C "$box/hermes" apply --whitespace=nowarn "$diff" 2>"$box/log" || no "your changes don't fit $tag: $(head -1 "$box/log")"; fi
(cd "$box/hermes" && UV_PROJECT_ENVIRONMENT="$box/venv" uv sync -q --frozen --all-packages --python 3.14) 2>"$box/log" || no "its Python packages: $(tail -1 "$box/log")"
cd "$os" && node scripts/hermes-check.ts "$box/hermes" "$box/venv/bin/python" ${json[@]+"${json[@]}"}
