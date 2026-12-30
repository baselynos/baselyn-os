# Stand-in for Hermes's ~/.hermes/scripts/daily_usage_pricing.py in the AI spend tests: a two-model rate table and a
# fixed "catalog" (no network). gpt-new is in the catalog but not the table, so the OS prices it by name.
from decimal import Decimal
CATALOG_URL = "https://example.test/api/v1/models"
MODEL_IDS = {"gpt-test": "openai/gpt-test"}
FIELDS = ("input", "output", "cache_read", "cache_write")
RATE_FIELDS = {"input": "prompt", "output": "completion", "cache_read": "input_cache_read", "cache_write": "input_cache_write"}
RATES = {"prompt": "0.000001", "completion": "0.000002", "input_cache_read": "0.0000001", "input_cache_write": "0.000001"}
def fetch_catalog(timeout=20):
    return {"openai/gpt-test": dict(RATES), "openai/gpt-new": dict(RATES)}
def rate_set(pricing):
    return {k: Decimal(str(pricing[v])) for k, v in RATE_FIELDS.items() if pricing.get(v) is not None} or None
def estimate(tokens, pricing):
    r = rate_set(pricing)
    c = sum(Decimal(int(tokens.get(k) or 0)) * r[k] for k in FIELDS if k in r)
    return (c, c * 2)
