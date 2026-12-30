# Stand-in for codex_usage_probe.quota_windows: (short, weekly).
def quota_windows(q):
    return (None, q["rate_limit"]["primary_window"])
