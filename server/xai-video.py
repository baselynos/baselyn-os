#!/usr/bin/env python3
"""Studio → Video's xAI engine (server/video.ts): Grok Imagine clips on the owner's xAI sign-in (SuperGrok / X Premium+)
that Hermes holds. NEVER the xAI API key: the only credential is Hermes' xAI OAuth sign-in, either
its own (hermes_cli.auth_xai.resolve_xai_oauth_runtime_credentials, set by `hermes model`) or an entry in its xai-oauth
pool (`hermes auth add xai-oauth`), refreshed the way Hermes refreshes it.
Signed out → refused, never a fallback. The OS starts this with a bare environment (PATH, HOME, LANG: no key, no
base-URL override) and Python's -I -B; the token is never printed.

  python -I -B xai-video.py <hermes root> <command>     one JSON object in on stdin, one out on stdout
    status                                          → {ok, signedIn, lastRefresh?, error?}
    submit {prompt, seconds, aspect, resolution, audio, image?: absolute path}
                                                    → {ok, requestId, model}
    check  {requestId}                              → {ok, state: pending|done|failed|expired, videoUrl?, seconds?, moderated?, error?}
"""
import base64
import json
import mimetypes
import os
import sys
import urllib.error
import urllib.request
import uuid

TEXT_MODEL, IMAGE_MODEL = "grok-imagine-video", "grok-imagine-video-1.5"  # what Hermes' own xAI video plugin uses
SIGN_IN = "xAI isn't signed in on Hermes (sign in again with: hermes auth add xai-oauth). Video never falls back to the xAI API key."


def out(d, code=0):
    sys.stdout.write(json.dumps(d))
    sys.stdout.flush()
    sys.exit(code)


def credentials(root):
    """The xAI OAuth sign-in Hermes holds, and how to refresh it: Hermes' own xAI sign-in (providers.xai-oauth, set by
    `hermes model`), else a signed-in entry in Hermes' xai-oauth pool (`hermes auth add xai-oauth`). Both are OAuth; the
    API-key pool ("xai") and XAI_API_KEY are never looked at."""
    sys.path.insert(0, root)
    try:
        from hermes_cli.auth_xai import resolve_xai_oauth_runtime_credentials
    except Exception as e:  # Hermes moved or broke: say so, never guess another way in
        out({"ok": False, "signedIn": False, "error": f"Hermes' xAI sign-in code isn't at {root} ({type(e).__name__})"}, 3)
    found, why = None, ""
    try:
        c = resolve_xai_oauth_runtime_credentials()
        if c.get("provider") == "xai-oauth" and str(c.get("api_key") or "").strip():
            found = (str(c["api_key"]).strip(), str(c.get("base_url") or ""), c.get("last_refresh"),
                     lambda _old: str(resolve_xai_oauth_runtime_credentials(force_refresh=True).get("api_key") or "").strip())
    except Exception as e:
        why = str(e).split("\n")[0][:160]
    if not found:
        try:
            from agent.credential_pool import load_pool
            pool = load_pool("xai-oauth")
            entry = pool.select()
            token = str(getattr(entry, "runtime_api_key", "") or getattr(entry, "access_token", "") or "").strip() if entry else ""
            if entry is not None and getattr(entry, "auth_type", "") == "oauth" and token:
                def refresh(old, pool=pool):
                    e2 = pool.try_refresh_matching(old)
                    return str(getattr(e2, "runtime_api_key", "") or getattr(e2, "access_token", "") or "").strip() if e2 else ""
                found = (token, str(getattr(entry, "inference_base_url", None) or getattr(entry, "base_url", None) or ""), None, refresh)
        except Exception:
            pass
    if not found:
        out({"ok": False, "signedIn": False, "error": f"{SIGN_IN} ({why})" if why else SIGN_IN}, 2)
    token, base, last, refresh = found
    base = (base or "https://api.x.ai/v1").rstrip("/")
    if not base.startswith("https://api.x.ai/"):  # Hermes pins the origin too; twice is fine
        out({"ok": False, "signedIn": True, "error": f"Hermes' xAI address isn't api.x.ai ({base[:60]}); not sending the sign-in there"}, 3)
    try:
        from tools.xai_http import hermes_xai_default_headers
        ua = hermes_xai_default_headers().get("User-Agent", "Hermes-Agent/unknown")
    except Exception:
        ua = "Hermes-Agent/unknown"
    return {"token": token, "base": base, "ua": ua, "last": last, "refresh": refresh}


def call(method, url, cred, body=None, retried=False):
    data = json.dumps(body).encode() if body is not None else None
    headers = {"Authorization": f"Bearer {cred['token']}", "User-Agent": cred["ua"], "Accept": "application/json"}
    if data is not None:
        headers.update({"Content-Type": "application/json", "x-idempotency-key": cred.setdefault("idem", str(uuid.uuid4()))})
    req = urllib.request.Request(url, data=data, method=method, headers=headers)
    try:
        with urllib.request.urlopen(req, timeout=60) as r:
            return r.status, json.loads(r.read() or b"{}")
    except urllib.error.HTTPError as e:
        if e.code == 401 and not retried:  # an expired sign-in: refresh it the way Hermes does, once (same idempotency key)
            try:
                fresh = cred["refresh"](cred["token"])
            except Exception:
                fresh = ""
            if fresh:
                cred["token"] = fresh
                return call(method, url, cred, body, True)
            out({"ok": False, "signedIn": False, "error": SIGN_IN}, 2)
        try:
            d = json.loads(e.read() or b"{}")
        except Exception:
            d = {}
        return e.code, d
    except Exception as e:
        out({"ok": False, "error": f"xAI didn't answer ({type(e).__name__})"}, 4)


def reason(d, code):
    err = d.get("error") if isinstance(d, dict) else None
    msg = (err.get("message") if isinstance(err, dict) else err) or (d.get("message") if isinstance(d, dict) else None)
    return f"xAI said {code}: {str(msg)[:200]}" if msg else f"xAI said {code}"


def main():
    if len(sys.argv) != 3:
        out({"ok": False, "error": "usage: xai-video.py <hermes root> status|submit|check"}, 64)
    root, cmd = sys.argv[1], sys.argv[2]
    raw = sys.stdin.read() if cmd != "status" else ""
    try:
        req = json.loads(raw) if raw.strip() else {}
    except Exception:
        out({"ok": False, "error": "the request wasn't JSON"}, 64)
    cred = credentials(root)
    base = cred["base"]
    if cmd == "status":
        out({"ok": True, "signedIn": True, "lastRefresh": cred["last"]})
    if cmd == "submit":
        body = {"prompt": str(req.get("prompt", ""))[:4000], "duration": int(req.get("seconds", 8)), "resolution": str(req.get("resolution", "720p")),
                "generate_audio": bool(req.get("audio", True))}
        image = req.get("image")
        if image:
            mime = mimetypes.guess_type(image)[0] or ""
            if not mime.startswith("image/") or not os.path.isfile(image):
                out({"ok": False, "error": "the start image has to be a picture file"}, 64)
            with open(image, "rb") as f:
                body["image"] = {"url": f"data:{mime};base64,{base64.b64encode(f.read()).decode('ascii')}"}
            body["model"] = IMAGE_MODEL  # the clip follows the picture's shape
        else:
            body["model"] = TEXT_MODEL
            body["aspect_ratio"] = str(req.get("aspect", "16:9"))
        code, d = call("POST", f"{base}/videos/generations", cred, body)
        if code >= 300 or not d.get("request_id"):
            out({"ok": False, "error": reason(d, code)}, 5)
        out({"ok": True, "requestId": str(d["request_id"]), "model": body["model"]})
    if cmd == "check":
        rid = str(req.get("requestId", ""))
        if not rid or not all(ch.isalnum() or ch in "-_" for ch in rid):
            out({"ok": False, "error": "no request id"}, 64)
        code, d = call("GET", f"{base}/videos/{rid}", cred)
        if code >= 300:
            out({"ok": False, "error": reason(d, code)}, 5)
        state = str(d.get("status") or "").lower()
        if state in ("pending", "queued", "processing", "in_progress", "running", ""):
            out({"ok": True, "state": "pending"})
        if state == "done":
            v = d.get("video") or {}
            out({"ok": True, "state": "done", "videoUrl": v.get("url"), "seconds": v.get("duration"), "moderated": v.get("respect_moderation") is False})
        out({"ok": True, "state": "expired" if state == "expired" else "failed", "error": reason(d, state) if d.get("error") else f"xAI ended it: {state}"})
    out({"ok": False, "error": f"unknown command {cmd}"}, 64)


if __name__ == "__main__":
    main()
