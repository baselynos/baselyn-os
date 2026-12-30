# Stand-in for Otto's weekly_ai_spend_report.py: the profile databases under the fake Hermes home, a fixed Codex quota.
import os
from pathlib import Path
H = Path(os.environ["BWOS_HERMES_HOME"])
PROFILE_DBS = {"mira/default": H / "state.db", "apollo": H / "profiles" / "apollo" / "state.db"}
def fetch_codex_quota():
    return {"plan_type": "pro", "rate_limit": {"limit_reached": False, "primary_window": {"used_percent": 42, "limit_window_seconds": 604800, "reset_at": 2000000000}}}
def local_token_usage(cutoff):
    return {"rows": [("mira/default", 3, 1100000, {}), ("apollo", 1, 500000, {})]}
def claude_code_usage(cutoff, now):
    return {"rows": []}
