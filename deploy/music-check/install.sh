#!/usr/bin/env bash
# Sets up Music's Shazam check on this machine (AGENTS.md §6p): a venv of its own with shazamio, at
# ~/.local/share/bwos-shazam (or $1), which the OS finds by itself. Safe to run again: it only adds or updates that venv.
#   bash deploy/music-check/install.sh            # then Music shows "Check with Shazam"
# Uses uv when it's there (no python3-venv package needed), else python3 -m venv.
set -euo pipefail
here="$(cd "$(dirname "$0")" && pwd)"
venv="${1:-$HOME/.local/share/bwos-shazam}"
uv="$(command -v uv || true)"; [ -z "$uv" ] && [ -x "$HOME/.local/bin/uv" ] && uv="$HOME/.local/bin/uv"
if [ -n "$uv" ]; then
  [ -x "$venv/bin/python" ] || "$uv" venv --quiet --python 3.12 "$venv"
  "$uv" pip install --quiet --python "$venv/bin/python" -r "$here/requirements.txt"
else
  [ -x "$venv/bin/python" ] || python3 -m venv "$venv"
  "$venv/bin/pip" install --quiet --disable-pip-version-check -r "$here/requirements.txt"
fi
echo "shazamio $("$venv/bin/python" -I "$here/listen.py" --version) in $venv"
echo "Music → Check with Shazam turns on within 5 minutes (or restart the OS)."
