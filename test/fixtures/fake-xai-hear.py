"""Run the real recording helper, replacing only the STT transport's destination."""
import importlib.util
import os
import re
from pathlib import Path
from urllib.parse import urlsplit

spec = importlib.util.spec_from_file_location(
    "xai_hear", Path(__file__).resolve().parents[2] / "server" / "xai-hear.py",
)
hear = importlib.util.module_from_spec(spec)
spec.loader.exec_module(hear)

assert not {"XAI_API_KEY", "XAI_BASE_URL", "HERMES_XAI_BASE_URL", "BWOS_TOKEN"} & os.environ.keys()
test_url = os.environ["FAKE_XAI_HEAR_URL"]
assert urlsplit(test_url).hostname == "127.0.0.1"
open_request = hear.HTTP.open


def loopback(request, timeout):
    # The upload, or the sign-in check before it (a made-up clip id, as Settings → Sign-ins' Test asks).
    path = request.full_url.removeprefix("https://api.x.ai")
    assert path == "/v1/stt" or re.fullmatch(r"/v1/videos/[0-9a-f-]{36}", path), request.full_url
    request.full_url = test_url + path
    return open_request(request, timeout=0.25 if os.environ.get("FAKE_XAI_HEAR_TIMEOUT") else timeout)


hear.HTTP.open = loopback
hear.main()
