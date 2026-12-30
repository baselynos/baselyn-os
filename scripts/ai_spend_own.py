"""AI spend on an OS that isn't the owner's (scripts/ai-spend.py falls back to this): the same three pieces his collector
takes from Mira's own usage scripts, built from what every Hermes install has.

  • pricing: OpenRouter's public rate catalog. No rate table of its own, so every model is priced by its catalog name.
  • report: this machine's Hermes profiles (their state.db), its Claude Code logs when it has any, and the plan the
    agent's own sign-in is on: the plan's name, the account it belongs to and its limits, read through Hermes's own
    account-usage reader in Hermes's own Python (no model call; read-only, so a failed read never touches the sign-in).
  • quota_windows: which of the plan's windows is the week.

Read-only. Never prints tokens, keys or prompts. The account's email is the only identity it reads, so the page can
say whose subscription the agent runs on.
"""
from __future__ import annotations

import json
import os
import re
import sqlite3
import subprocess
import urllib.request
from collections import defaultdict
from datetime import datetime
from decimal import Decimal, InvalidOperation
from pathlib import Path
from types import SimpleNamespace

HOME = Path.home()
HERMES = Path(os.environ.get("BWOS_HERMES_HOME") or HOME / ".hermes").expanduser()
FIELDS = ("input", "output", "cache_read", "cache_write")
RATE_FIELDS = {"input": "prompt", "output": "completion", "cache_read": "input_cache_read", "cache_write": "input_cache_write"}
CATALOG_URL = os.environ.get("BWOS_SPEND_CATALOG") or "https://openrouter.ai/api/v1/models"


# ── pricing ──────────────────────────────────────────────
def fetch_catalog(timeout=20):
    request = urllib.request.Request(CATALOG_URL, headers={"User-Agent": "OSUsage/1.0"})
    with urllib.request.urlopen(request, timeout=timeout) as response:
        data = json.load(response)
    return {item["id"]: item["pricing"] for item in data["data"] if item.get("id") and item.get("pricing")}


def rate_set(pricing):
    """Dollars per token for each kind. A model with no cache rates is priced at its input rate for them."""
    try:
        base = {"input": Decimal(str(pricing["prompt"])), "output": Decimal(str(pricing["completion"]))}
    except (KeyError, ValueError, TypeError, InvalidOperation):
        return None
    for key in ("cache_read", "cache_write"):
        try:
            base[key] = Decimal(str(pricing[RATE_FIELDS[key]]))
        except (KeyError, ValueError, TypeError, InvalidOperation):
            base[key] = base["input"]
    return base


def estimate(tokens, pricing):
    """(base, long-context) dollars. The long-context rates replace the base ones for a whole request over the
    threshold; request sizes aren't kept, so the two are the ends of a range."""
    base = rate_set(pricing)
    if base is None:
        return None
    high = dict(base)
    tier = next((x for x in (pricing.get("overrides") or []) if x.get("min_prompt_tokens")), None)
    if tier:
        for field in FIELDS:
            if RATE_FIELDS[field] in tier:
                try:
                    high[field] = Decimal(str(tier[RATE_FIELDS[field]]))
                except (ValueError, TypeError, InvalidOperation):
                    pass
    calc = lambda rates: sum(Decimal(int(tokens.get(key) or 0)) * rates[key] for key in FIELDS)
    return calc(base), calc(high)


pricing = SimpleNamespace(CATALOG_URL=CATALOG_URL, MODEL_IDS={}, fetch_catalog=fetch_catalog, rate_set=rate_set, estimate=estimate)


# ── the plan the agent's sign-in is on ───────────────────
# Runs inside Hermes's own Python (the launcher says which, and where Hermes is installed). ROOT is filled in below.
PROBE = r'''
import inspect, json, os, re, sys
for k in ("PYTHONHOME", "PYTHONPATH", "VIRTUAL_ENV"):
    os.environ.pop(k, None)
sys.path.insert(0, ROOT)
sys._hermes_pin_default_home = True
home = os.environ.get("HERMES_HOME") or ""
if not home:
    try:
        home = str(__import__("hermes_constants").get_default_hermes_root())
        os.environ["HERMES_HOME"] = home
    except Exception:
        home = os.path.expanduser("~/.hermes")
provider, base_url = "", None
try:
    block = re.search(r"^model:\n((?:[ \t]+.*\n?)+)", open(os.path.join(home, "config.yaml")).read(), re.M)
    for line in (block.group(1) if block else "").splitlines():
        m = re.match(r"\s+(provider|base_url):\s*[\"']?([^\"'#\s]+)", line)
        if m and m.group(1) == "provider":
            provider = m.group(2)
        elif m:
            base_url = m.group(2)
except OSError:
    pass
out = {"provider": provider}
if provider:
    # Only with a sign-in to ask about: loading Hermes sets up whichever Hermes home it's given. In an empty one that was a
    # whole new install (1.5 GB, every time) and the machine's own `hermes` command left pointing into it (2026-12-27).
    try:
        import hermes_bootstrap  # noqa: F401
    except Exception:
        pass
    from agent.account_usage import fetch_account_usage
    kw = {"base_url": base_url}
    if "read_only" in inspect.signature(fetch_account_usage).parameters:
        kw["read_only"] = True
    s = fetch_account_usage(provider, **kw)
    if s is not None and not getattr(s, "unavailable_reason", None):
        raw = getattr(s, "raw", None) or {}
        out.update({
            "plan": raw.get("plan_type") or getattr(s, "plan", None),
            "email": raw.get("email") if isinstance(raw.get("email"), str) else None,
            "rate_limit": raw.get("rate_limit") if isinstance(raw.get("rate_limit"), dict) else None,
            "rate_limit_reached_type": raw.get("rate_limit_reached_type"),
            "windows": [{"label": w.label, "used_percent": w.used_percent,
                         "reset_at": w.reset_at.timestamp() if w.reset_at else None} for w in (s.windows or ())],
        })
print("BWOS_QUOTA " + json.dumps(out))
'''


def hermes_runtime():
    """(python, where Hermes is installed), from the Hermes launcher; the usual folders when the launcher can't say."""
    cli = os.environ.get("BWOS_HERMES_CLI") or (str(HOME / ".local/bin/hermes") if (HOME / ".local/bin/hermes").exists() else "hermes")
    try:
        cmd = json.loads(subprocess.run([cli, "--print-runtime-command"], capture_output=True, text=True, timeout=30).stdout)
        root = re.search(r"sys\.path\.insert\(0, '([^']+)'\)", " ".join(str(x) for x in cmd))
        if cmd and root and Path(str(cmd[0])).exists():
            return str(cmd[0]), root.group(1)
    except (OSError, ValueError, subprocess.SubprocessError):
        pass
    root = HERMES / "hermes-agent"
    python = root / "venv" / "bin" / "python"
    return (str(python), str(root)) if python.exists() else (None, None)


def fetch_codex_quota() -> dict:
    """The plan's limits in the shape OpenAI's usage answer has (plan_type, rate_limit), plus the account's email and
    the provider. {"error": …} when Hermes can't say."""
    python, root = hermes_runtime()
    if not python:
        return {"error": "Hermes isn't installed here"}
    try:
        # a Hermes home named for the OS (tests, dev) is the one Hermes reads; otherwise Hermes finds its own
        env = {**os.environ, "HERMES_HOME": str(HERMES)} if os.environ.get("BWOS_HERMES_HOME") else None
        run = subprocess.run([python, "-I", "-c", PROBE.replace("ROOT", repr(root))], capture_output=True, text=True, timeout=90, env=env)
        line = next((l for l in reversed(run.stdout.splitlines()) if l.startswith("BWOS_QUOTA ")), "")
        got = json.loads(line[len("BWOS_QUOTA "):])
    except (OSError, ValueError, subprocess.SubprocessError):
        return {"error": "Hermes didn't answer"}
    if not got.get("provider"):
        return {"error": "No sign-in set as the agent's model"}
    if not got.get("plan") and not got.get("rate_limit") and not got.get("windows"):
        return {"error": "The sign-in didn't report its plan", "provider": got["provider"]}
    rate = got.get("rate_limit")
    if not rate:  # a provider that reports windows by name only: the one called weekly is the week
        rate = {}
        for w in got.get("windows") or []:
            weekly = "week" in str(w.get("label") or "").lower()
            rate["secondary_window" if weekly else "primary_window"] = {
                "used_percent": w.get("used_percent"), "reset_at": w.get("reset_at"), "limit_window_seconds": 604800 if weekly else None}
    return {"plan_type": str(got.get("plan") or "").lower() or None, "email": got.get("email"), "provider": got["provider"],
            "rate_limit": rate, "rate_limit_reached_type": got.get("rate_limit_reached_type")}


def quota_windows(payload: dict):
    """(short, weekly): a seven-day window is the week, whichever slot it came in."""
    rate = payload.get("rate_limit") or {}
    short, weekly = {}, {}
    for name in ("primary_window", "secondary_window"):
        window = rate.get(name) or {}
        if not window:
            continue
        seconds = window.get("limit_window_seconds")
        if isinstance(seconds, (int, float)):
            if seconds >= 604800:
                weekly = window
            elif seconds > 0:
                short = window
        elif name == "secondary_window":
            weekly = window
    return short, weekly


# ── this machine's Hermes profiles and Claude Code ───────
PROFILE_DBS = {"default": HERMES / "state.db"}


def local_token_usage(cutoff: datetime) -> dict:
    """Sessions started in the window, per profile: (profile, sessions, context tokens, {})."""
    rows = []
    dbs = dict(PROFILE_DBS)
    for p in filter(None, (os.environ.get("BWOS_PROFILES") or "").split(",")):
        if p != "default":
            dbs.setdefault(p, HERMES / "profiles" / p / "state.db")
    for profile, db in dbs.items():
        if not Path(db).exists():
            continue
        try:
            with sqlite3.connect(f"file:{Path(db)}?mode=ro", uri=True) as conn:
                n, total = conn.execute(
                    "SELECT COUNT(*), COALESCE(SUM(COALESCE(input_tokens,0) + COALESCE(output_tokens,0) + COALESCE(cache_read_tokens,0)"
                    " + COALESCE(cache_write_tokens,0)), 0) FROM sessions WHERE COALESCE(started_at,0) >= ?", (cutoff.timestamp(),)).fetchone()
                rows.append((profile, int(n or 0), int(total or 0), {}))
        except (sqlite3.Error, OSError):
            continue
    return {"rows": rows}


def claude_code_usage(cutoff: datetime, now: datetime) -> dict:
    """Claude Code's own logs on this machine (~/.claude/projects), per model, for the window. No prompts read."""
    root = HOME / ".claude" / "projects"
    by = defaultdict(lambda: {f: 0 for f in FIELDS})
    if root.is_dir():
        lo, hi = cutoff.isoformat(), now.isoformat()
        for path in root.rglob("*.jsonl"):
            try:
                if path.stat().st_mtime < cutoff.timestamp():
                    continue
                with path.open(errors="replace") as stream:
                    for line in stream:
                        if '"usage"' not in line:
                            continue
                        try:
                            entry = json.loads(line)
                        except (ValueError, TypeError):
                            continue
                        ts = str(entry.get("timestamp") or "")
                        msg = entry.get("message")
                        if not ts or not (lo <= ts.replace("Z", "+00:00") <= hi) or not isinstance(msg, dict):
                            continue
                        usage = msg.get("usage") or {}
                        b = by[str(msg.get("model") or "unknown")]
                        b["input"] += int(usage.get("input_tokens") or 0)
                        b["output"] += int(usage.get("output_tokens") or 0)
                        b["cache_read"] += int(usage.get("cache_read_input_tokens") or 0)
                        b["cache_write"] += int(usage.get("cache_creation_input_tokens") or 0)
            except OSError:
                continue
    return {"rows": [{"by_model": {m: t for m, t in by.items() if sum(t.values())}}]}


report = SimpleNamespace(PROFILE_DBS=PROFILE_DBS, fetch_codex_quota=fetch_codex_quota, local_token_usage=local_token_usage,
                         claude_code_usage=claude_code_usage)
