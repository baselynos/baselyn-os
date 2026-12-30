#!/usr/bin/env python3
"""AI spend for Bruce Works OS (server/ai-spend.ts): the same numbers as Mira's 8 AM "Daily AI spend report"
(~/.hermes/scripts/daily_ai_usage_snapshot.py), as JSON, plus a day-by-day split for the charts.

It imports Hermes's own collectors and pricing — daily_usage_pricing.py (OpenRouter catalog rates, per-model counters
from each profile's session_model_usage, Codex CLI session logs), weekly_ai_spend_report.py (Codex quota, per-profile
context tokens, Claude Code logs) and codex_usage_probe.py — so the rolling 7-day totals match the Discord report. The
daily split groups the same rows by Pacific day. Two additions, both marked in the output: every Hermes profile the OS
knows (BWOS_PROFILES) is read, not only the four the report lists, and a model missing from the report's rate table is
priced by its catalog name when OpenRouter has it ("rateBy": "name").

It also hands server/usage-ledger.ts the rows for the forever ledger on the NAS (`ledger`): one per Pacific day,
machine, tool, agent, model and Hermes billing route, priced like everything else, and each of those models' rates
per 1M tokens right now (`ledgerRates`), so the ledger prices only a day's new tokens at today's rate. BWOS_LEDGER_SINCE (YYYY-MM-DD) reaches
those rows further back than the charts: the first run counts Hermes and Codex from the start, later runs ~45 days.

Read-only. Prints one JSON object. Never prints tokens, keys, account ids or prompts. Remote bots (the other Hermes
machines) are not probed here: the 8 AM report does that over SSH, and the OS reads its result. The report
also leaves each bot's token counts by model (BWOS_REMOTE_BOTS), which are priced here like everything else
(`remoteBots`), so the page can show what each one's week would cost.

Another person's OS has none of Mira's scripts. There the same three pieces come from scripts/ai_spend_own.py: this
machine's own Hermes profiles, OpenRouter's catalog by model name, and the plan its agent's sign-in is on (the plan,
whose account it is, its weekly limit). The output says which with "source": "report" (Mira's) or "own".
"""
from __future__ import annotations

import json
import os
import sqlite3
import sys
from collections import defaultdict
from concurrent.futures import ThreadPoolExecutor
from datetime import datetime, timedelta, timezone
from pathlib import Path
from urllib.parse import urlsplit
from zoneinfo import ZoneInfo

HOME = Path.home()
DIRS = [Path(p).expanduser() for p in (os.environ.get("BWOS_HERMES_SCRIPTS") or "~/.hermes/scripts:~/.hermes/profiles/otto/scripts").split(":") if p]
HERMES = Path(os.environ.get("BWOS_HERMES_HOME") or HOME / ".hermes").expanduser()
TZ = ZoneInfo(os.environ.get("BWOS_TZ") or "America/Los_Angeles")
DAYS = max(7, min(90, int(os.environ.get("BWOS_SPEND_DAYS") or 30)))
FIELDS = ("input", "output", "cache_read", "cache_write")
LEDGER_SINCE = os.environ.get("BWOS_LEDGER_SINCE") or ""
# another person's OS: what its agents are called ({profile id: name}) and what the machine is called in the ledger
try:
    NAMES = {str(k): str(v) for k, v in json.loads(os.environ.get("BWOS_AGENT_NAMES") or "{}").items()}
except (ValueError, AttributeError):
    NAMES = {}
MACHINE = os.environ.get("BWOS_MACHINE") or ""


def fail(message: str) -> int:
    print(json.dumps({"available": False, "error": message}))
    return 0


def main() -> int:
    for d in DIRS:
        sys.path.insert(0, str(d))
    # Mira's own usage scripts where they are (the owner's OS); none at all = another person's OS, which counts with the
    # OS's own collectors. Scripts that are there but don't load are an error, never a quiet switch to other numbers.
    own = not any((d / "daily_usage_pricing.py").exists() for d in DIRS)
    machine = MACHINE or ("This machine" if own else "Mira")
    try:
        if own:
            sys.dont_write_bytecode = True  # no __pycache__ beside the OS's code: a follower's update stops on stray files
            sys.path.insert(0, str(Path(__file__).resolve().parent))
            from ai_spend_own import pricing, report, quota_windows
        else:
            import daily_usage_pricing as pricing
            import weekly_ai_spend_report as report
            from codex_usage_probe import quota_windows
    except Exception as exc:  # Hermes moved its scripts
        return fail(f"Hermes usage scripts not found ({type(exc).__name__})")

    now = datetime.now(timezone.utc)
    cutoff = now - timedelta(days=7)
    first_day = (now.astimezone(TZ) - timedelta(days=DAYS - 1)).replace(hour=0, minute=0, second=0, microsecond=0)
    ledger_day = first_day
    try:
        ledger_day = min(first_day, datetime.fromisoformat(LEDGER_SINCE).replace(tzinfo=TZ))
    except ValueError:
        pass

    # every profile the OS knows, keyed the way the report labels them ("mira/default" for the default profile)
    dbs = dict(report.PROFILE_DBS)
    for p in filter(None, (os.environ.get("BWOS_PROFILES") or "").split(",")):
        if p != "default" and p not in dbs:
            dbs[p] = HERMES / "profiles" / p / "state.db"
    extra_profiles = [] if own else [p for p in dbs if p not in report.PROFILE_DBS]

    with ThreadPoolExecutor(max_workers=6) as pool:
        f_quota = pool.submit(report.fetch_codex_quota)
        f_local = pool.submit(report.local_token_usage, cutoff)
        f_claude = pool.submit(report.claude_code_usage, cutoff, now)
        f_cli = pool.submit(codex_cli_by_day, HOME / ".codex/sessions", ledger_day.astimezone(timezone.utc), cutoff)
        # A follower without a NAS still gets 90 calendar days. Longer retained
        # history comes from the ledger. Never prorate a daily count over hours.
        chart_start = (now.astimezone(TZ) - timedelta(days=89)).replace(hour=0, minute=0, second=0, microsecond=0)
        f_hermes = pool.submit(hermes_by_day, dbs, min(chart_start, ledger_day).astimezone(timezone.utc), cutoff)
        catalog_error = None
        try:
            catalog = pricing.fetch_catalog()
        except Exception as exc:
            catalog, catalog_error = {}, type(exc).__name__
        quota, local, claude, cli, hermes = f_quota.result(), f_local.result(), f_claude.result(), f_cli.result(), f_hermes.result()

    def rate_for(model: str):
        cid = pricing.MODEL_IDS.get(model)
        if cid and cid in catalog and pricing.rate_set(catalog[cid]):
            return cid, catalog[cid], "table"
        # a name that already is a catalog id ("google/gemini-…") counts as one only with the OS's own collectors
        for guess in ((model,) if own and "/" in model else ()) + (f"openai/{model}", f"anthropic/{model}", f"anthropic/{dotted(model)}"):
            if guess in catalog and pricing.rate_set(catalog[guess]):
                return guess, catalog[guess], "name"
        return None, None, None

    def priced(tokens: dict) -> dict:
        return {f: int(tokens.get(f) or 0) for f in FIELDS}

    def cost(model: str, tokens: dict):
        cid, data, how = rate_for(model)
        if not data:
            return None
        lo, hi = pricing.estimate(priced(tokens), data)
        return {"low": float(lo), "high": float(hi), "rateBy": how, "catalogId": cid}

    rates = {}

    def rate_row(model: str):
        if model in rates:
            return
        cid, data, how = rate_for(model)
        if data:
            r = pricing.rate_set(data)
            rates[model] = {"catalogId": cid, "by": how, **{f: float(r[f]) * 1_000_000 for f in FIELDS if f in r}}

    def lane(rows: list[dict]) -> dict:
        """rows: {model, tokens:{...}, profile?} → per-model and subtotal for the 7-day window."""
        by = defaultdict(lambda: {f: 0 for f in FIELDS})
        for r in rows:
            for f in FIELDS:
                by[r["model"]][f] += int(r["tokens"].get(f) or 0)
        models, lo, hi, complete = [], 0.0, 0.0, True
        for model, t in sorted(by.items(), key=lambda kv: -sum(kv[1].values())):
            c = cost(model, t)
            rate_row(model)
            models.append({"model": model, "tokens": t, "total": sum(t.values()), "cost": c})
            if c:
                lo += c["low"]
                hi += c["high"]
            else:
                complete = False
        return {"models": models, "tokens": sum(m["total"] for m in models), "low": lo, "high": hi, "complete": complete}

    # ── the 7-day window, exactly as the report computes it ──
    hermes7 = lane(hermes["window"])
    agents = defaultdict(lambda: {"tokens": 0, "low": 0.0, "high": 0.0})
    for r in hermes["window"]:
        c = cost(r["model"], r["tokens"])
        a = agents[r["profile"]]
        a["tokens"] += sum(r["tokens"].values())
        if c:
            a["low"] += c["low"]
            a["high"] += c["high"]
    sessions = {label: {"sessions": s, "contextTokens": total} for label, s, total, _ in local.get("rows", [])}
    claude_rows = []
    for row in claude.get("rows", []):
        for model, b in (row.get("by_model") or {}).items():
            t = {f: int((b or {}).get(f) or 0) for f in FIELDS}
            if sum(t.values()):
                claude_rows.append({"model": model, "tokens": t})
    claude7 = lane(claude_rows)
    cli7 = lane(cli["window"])

    # ── other machines (the MacBook): their own 7 days as they counted them, priced the same way ──
    machines = read_devices(Path(os.environ["BWOS_USAGE_DEVICES"]) if os.environ.get("BWOS_USAGE_DEVICES") else None)
    devices = []
    for dv in machines:
        counted = datetime.fromisoformat(dv["generatedAt"].replace("Z", "+00:00"))
        current = now - counted < timedelta(days=7)  # a machine off for a week has nothing in this window
        lanes = {tool: lane([{"model": m, "tokens": t} for m, t in ((dv.get("window") or {}).get(tool) or {}).items()] if current else [])
                 for tool in DEVICE_TOOLS}
        devices.append({"id": dv["id"], "label": dv.get("label") or dv["id"], "generatedAt": dv["generatedAt"],
                        "sessions": dv.get("sessions") or {}, **lanes})

    # ── the remote bots (other people's agents on the owner's plan): the 8 AM report's counts, priced the same way ──
    remote = None if own else remote_bots(Path(os.environ["BWOS_REMOTE_BOTS"]) if os.environ.get("BWOS_REMOTE_BOTS") else None)
    if remote:
        for bot in remote["rows"]:
            priced_lane = lane([{"model": m, "tokens": t} for m, t in bot.pop("models").items()])
            bot.update({"tokens": priced_lane["tokens"], "low": priced_lane["low"], "high": priced_lane["high"], "complete": priced_lane["complete"],
                        "priced": any(m["cost"] for m in priced_lane["models"])})

    # ── the daily split (Pacific days) ──
    days = []
    d = first_day
    while d.date() <= now.astimezone(TZ).date():
        key = d.date().isoformat()
        entry = {"date": key, "lanes": {}, "models": {}}
        sources = [("hermes", hermes["days"].get(key, [])), ("codexCli", cli["days"].get(key, []))]
        for dv in machines:
            day = (dv.get("days") or {}).get(key) or {}
            sources.append((f"device:{dv['id']}", [{"model": m, "tokens": t} for tool in DEVICE_TOOLS for m, t in (day.get(tool) or {}).items()]))
        for name, rows in sources:
            tot_t, lo, hi = 0, 0.0, 0.0
            for r in rows:
                t = sum(r["tokens"].values())
                c = cost(r["model"], r["tokens"])
                tot_t += t
                m = entry["models"].setdefault(r["model"], {"tokens": 0, "low": 0.0, "high": 0.0, "priced": True})
                m["tokens"] += t
                if c:
                    lo += c["low"]
                    hi += c["high"]
                    m["low"] += c["low"]
                    m["high"] += c["high"]
                else:
                    m["priced"] = False
            entry["lanes"][name] = {"tokens": tot_t, "low": lo, "high": hi}
        days.append(entry)
        d += timedelta(days=1)

    # ── the ledger rows: every day counted, by machine, tool, agent, model and how Hermes billed it ──
    totals = defaultdict(lambda: {f: 0 for f in FIELDS})

    def add(key: tuple, tokens: dict):
        for f in FIELDS:
            totals[key][f] += int(tokens.get(f) or 0)

    for day, rows in hermes["days"].items():
        if day < ledger_day.date().isoformat():
            continue
        for r in rows:
            add((day, machine, "Hermes", agent_label(r["profile"], own), r["model"], r.get("billed") or ""), r["tokens"])
    for day, rows in cli["days"].items():
        for r in rows:
            add((day, machine, "Codex CLI", "", r["model"], ""), r["tokens"])
    for dv in machines:
        for day, tools in (dv.get("days") or {}).items():
            for tool in DEVICE_TOOLS:
                for model, t in ((tools or {}).get(tool) or {}).items():
                    add((day, dv.get("label") or dv["id"], TOOL_NAMES[tool], "", model, ""), t)
    ledger, ledger_rates = [], {}
    for (day, machine, tool, agent, model, billed), t in sorted(totals.items()):
        if not sum(t.values()):
            continue
        c = cost(model, t)
        ledger.append({"day": day, "machine": machine, "tool": tool, "agent": agent, "model": model, "billed": billed, **t,
                       "low": c["low"] if c else None, "high": c["high"] if c else None, "pricedBy": c["rateBy"] if c else ""})
        if c and model not in ledger_rates:
            # dollars per 1M of each kind of token (the estimate is a rate per token for each kind, base and high tier)
            per = {f: cost(model, {g: 1_000_000 if g == f else 0 for g in FIELDS}) for f in FIELDS}
            ledger_rates[model] = {"catalogId": c["catalogId"], "by": c["rateBy"],
                                   "low": {f: per[f]["low"] for f in FIELDS}, "high": {f: per[f]["high"] for f in FIELDS}}

    # ── Codex subscription quota (official); with the OS's own collectors, the plan the agent's sign-in is on ──
    q = {"error": None}
    if own:
        q.update({"provider": quota.get("provider"), "account": quota.get("email")})
    if quota.get("error"):
        q["error"] = str(quota["error"]) if own else "Live quota unavailable"
    else:
        short, weekly = quota_windows(quota)
        def win(w):
            if not w:
                return None
            return {"usedPercent": w.get("used_percent"), "resetAt": w.get("reset_at"), "windowSeconds": w.get("limit_window_seconds")}
        rl = quota.get("rate_limit") or {}
        q.update({"plan": quota.get("plan_type"), "weekly": win(weekly), "short": win(short),
                  "limitReached": bool(rl.get("limit_reached") or quota.get("rate_limit_reached_type"))})

    def activity(buckets: dict, first: str) -> list:
        out = []
        for stamp, entries in buckets.items():
            if stamp < first:
                continue
            people = defaultdict(list)
            for entry in entries:
                people[agent_label(entry["profile"], own)].append(entry)
            for name, items in people.items():
                # A model with no known price must not be presented as free.
                aggregate = lane(items)
                out.append([stamp, name, aggregate["tokens"], aggregate["low"] if aggregate["complete"] else None])
        return out

    print(json.dumps({
        "available": True,
        "activityDays": activity(hermes["days"], chart_start.date().isoformat()),
        "activityHours": activity(hermes["hours"], ""),
        "source": "own" if own else "report",
        "generatedAt": now.isoformat(),
        "window": {"start": cutoff.isoformat(), "end": now.isoformat(), "days": 7},
        "tz": str(TZ),
        "quota": q,
        "hermes": {**hermes7, "errors": hermes["errors"], "extraProfiles": extra_profiles,
                   "agents": [{"profile": p, **v, **sessions.get(p, {})} for p, v in sorted(agents.items(), key=lambda kv: -kv[1]["tokens"])],
                   "contextTokens": [{"profile": p, **v} for p, v in sessions.items()]},
        "claudeCode": {**claude7, "available": bool(claude_rows)},
        "codexCli": {**cli7, "available": cli["available"]},
        "devices": devices,
        "remoteBots": remote,
        "rates": rates,
        "catalog": {"ok": catalog_error is None, "error": catalog_error, "source": origin(pricing.CATALOG_URL)},
        "daily": days,
        "ledger": ledger,
        "ledgerRates": ledger_rates,
    }))
    return 0


def origin(url: str) -> str:
    """Only where the price list is (scheme, host, port): never a path, query or login a configured address might carry."""
    try:
        u = urlsplit(str(url))
    except ValueError:
        return ""
    host = u.netloc.rpartition("@")[2]
    return f"{u.scheme}://{host}" if u.scheme and host else ""


DEVICE_TOOLS = ("claudeCode", "codexCli", "antigravity")
TOOL_NAMES = {"claudeCode": "Claude Code", "codexCli": "Codex CLI", "antigravity": "Antigravity"}


def agent_label(profile: str, own: bool = False) -> str:
    """The report's profile key as Crew names it: mira/default → Mira, jade → Jade (another person's OS: its own names)."""
    key = "default" if profile in ("mira/default", "default") else profile
    if key in NAMES:
        return NAMES[key]
    return ("Agent" if own else "Mira") if key == "default" else profile[:1].upper() + profile[1:]


def read_devices(root: Path | None) -> list[dict]:
    """The latest token counts each other machine sent (server/usage-devices.ts), oldest-named first; a file that
    doesn't read as one is skipped."""
    out = []
    if not root or not root.is_dir():
        return out
    for f in sorted(root.glob("*.json")):
        try:
            dv = json.loads(f.read_text())
            datetime.fromisoformat(str(dv["generatedAt"]).replace("Z", "+00:00"))
        except (OSError, ValueError, KeyError, TypeError):
            continue
        dv["id"] = f.stem
        out.append(dv)
    return out


def remote_bots(file: Path | None) -> dict | None:
    """What the 8 AM report counted on each remote bot (daily_ai_usage_snapshot.py writes it beside its Discord
    report): {generatedAt, rows: [{label, models: {model: token counts}}]}. Counts only. None when it isn't there or
    doesn't read as that; a row that doesn't is skipped."""
    try:
        data = json.loads(file.read_text()) if file else None
        at = datetime.fromisoformat(str(data["generatedAt"]).replace("Z", "+00:00"))
        if at.tzinfo is None:
            return None
        rows = []
        for r in data["rows"][:40]:
            label, models = str(r.get("label") or "")[:60], r.get("models")
            if not label or not isinstance(models, dict):
                continue
            rows.append({"label": label, "models": {str(m)[:100]: {f: max(0, int((t or {}).get(f) or 0)) for f in FIELDS}
                                                    for m, t in list(models.items())[:60]}})
        return {"asOf": at.astimezone(timezone.utc).isoformat(), "rows": rows}
    except (OSError, ValueError, KeyError, TypeError, AttributeError):
        return None


def dotted(model: str) -> str:
    """claude-opus-5-5 → claude-opus-5.5 (OpenRouter's spelling)."""
    head, _, tail = model.rpartition("-")
    return f"{head}.{tail}" if tail.isdigit() and head and head[-1].isdigit() else model


def hermes_by_day(dbs: dict, since: datetime, cutoff: datetime) -> dict:
    """The report's per-model counters (session_model_usage, rows first seen in the window), by profile, plus the
    same rows by Pacific day since `since`, each with how Hermes billed it (billing_provider, where Hermes records it)."""
    window, by_day, by_hour, errors = [], defaultdict(list), defaultdict(list), []
    first_hour = (cutoff + timedelta(days=7, hours=-23)).replace(minute=0, second=0, microsecond=0)
    for profile, db in dbs.items():
        db = Path(db)
        if not db.exists():
            errors.append(f"{profile}: database missing")
            continue
        try:
            with sqlite3.connect(f"file:{db}?mode=ro", uri=True) as conn:
                cols = {c[1] for c in conn.execute("PRAGMA table_info(session_model_usage)")}
                billed = "billing_provider" if "billing_provider" in cols else "''"
                q = (f"SELECT first_seen, model, input_tokens, output_tokens, cache_read_tokens, cache_write_tokens, {billed} "
                     "FROM session_model_usage WHERE first_seen >= ?")
                for first, model, i, o, cr, cw, via in conn.execute(q, (since.timestamp(),)):
                    t = dict(zip(FIELDS, (int(i or 0), int(o or 0), int(cr or 0), int(cw or 0))))
                    row = {"profile": profile, "model": model or "unknown", "tokens": t, "billed": via or ""}
                    if float(first) >= cutoff.timestamp():
                        window.append(row)
                    instant = datetime.fromtimestamp(float(first), timezone.utc)
                    if first_hour <= instant <= cutoff + timedelta(days=7):
                        by_hour[instant.strftime("%Y-%m-%dT%H:00:00.000Z")].append(row)
                    by_day[instant.astimezone(TZ).date().isoformat()].append(row)
        except (sqlite3.Error, OSError) as exc:
            errors.append(f"{profile}: {type(exc).__name__}")
    return {"window": window, "days": by_day, "hours": by_hour, "errors": errors}


def codex_cli_by_day(root: Path, since: datetime, cutoff: datetime) -> dict:
    """daily_usage_pricing.collect_codex_cli, bucketed by Pacific day as well (same delta rules, no prompts read)."""
    window = defaultdict(lambda: {f: 0 for f in FIELDS})
    days = defaultdict(lambda: defaultdict(lambda: {f: 0 for f in FIELDS}))
    if not root.exists():
        return {"available": False, "window": [], "days": {}}
    for path in root.rglob("*.jsonl"):
        previous = {f: 0 for f in FIELDS}
        model = "unknown"
        try:
            with path.open(errors="replace") as stream:
                for line in stream:
                    try:
                        entry = json.loads(line)
                    except (ValueError, TypeError):
                        continue
                    payload = entry.get("payload") or {}
                    if entry.get("type") == "turn_context" and payload.get("model"):
                        model = payload["model"]
                    if entry.get("type") != "event_msg" or payload.get("type") != "token_count":
                        continue
                    usage = (payload.get("info") or {}).get("total_token_usage") or {}
                    if not usage:
                        continue
                    current = {"input": int(usage.get("input_tokens") or 0), "output": int(usage.get("output_tokens") or 0),
                               "cache_read": int(usage.get("cached_input_tokens") or 0), "cache_write": 0}
                    delta = {f: max(0, current[f] - previous[f]) for f in FIELDS}
                    previous = current
                    ts = entry.get("timestamp")
                    if not ts:
                        continue
                    try:
                        when = datetime.fromisoformat(ts.replace("Z", "+00:00"))
                    except ValueError:
                        continue
                    if when < since:
                        continue
                    add = {"input": max(0, delta["input"] - delta["cache_read"]), "cache_read": delta["cache_read"], "output": delta["output"], "cache_write": 0}
                    bucket = days[when.astimezone(TZ).date().isoformat()][model]
                    for f in FIELDS:
                        bucket[f] += add[f]
                        if when >= cutoff:
                            window[model][f] += add[f]
        except OSError:
            continue
    return {"available": True,
            "window": [{"model": m, "tokens": t} for m, t in window.items()],
            "days": {d: [{"model": m, "tokens": t} for m, t in ms.items()] for d, ms in days.items()}}


if __name__ == "__main__":
    try:
        raise SystemExit(main())
    except Exception as exc:  # collector errors can carry connection data: never print details
        print(json.dumps({"available": False, "error": f"AI spend unavailable ({type(exc).__name__})"}))
        raise SystemExit(0)
