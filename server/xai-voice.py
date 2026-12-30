#!/usr/bin/env python3
"""Studio → Voice on the owner's xAI sign-in that Hermes holds (server/tts.ts), NEVER the xAI API key. The credential is server/xai-video.py's: Hermes' own xAI OAuth sign-in, else a
signed-in entry in its xai-oauth pool, refreshed the way Hermes refreshes it. Signed out → refused, never a fallback.
Started the same way: a bare environment (PATH, HOME, LANG: no key, no base-URL override) and Python's -I -B; the token
is never printed. xAI's /v1/tts took this sign-in on 2026-10-22 (a 22-character take: 200, audio/mpeg).

  python -I -B xai-voice.py <hermes root> <command>     one JSON object in on stdin, one out on stdout
    voices                                          → {ok, voices: [{id, name}]}
    speak {text, voice, language, speed, format: {codec, …}, out: an absolute path that doesn't exist yet}
                                                    → {ok, bytes}; the audio is written to `out` (mode 600)
  A failure says whether xAI refused it outright (refused: true: nothing was spoken) or may have spoken it anyway
  (refused: false: a timeout, a cut connection, an empty answer, or a 200 whose body is JSON or text, not audio; nothing
  is written then). Signed out: {ok: false, signedIn: false}, exit 2.
"""
import importlib.util
import json
import os
import sys
import urllib.error
import urllib.request

# the sign-in itself is server/xai-video.py's credentials(): one way in for every xAI helper the OS runs
_spec = importlib.util.spec_from_file_location("xai_video", os.path.join(os.path.dirname(os.path.abspath(__file__)), "xai-video.py"))
xv = importlib.util.module_from_spec(_spec)
_spec.loader.exec_module(xv)
xv.SIGN_IN = "xAI isn't signed in on Hermes (sign in again with: hermes auth add xai-oauth). Voice never falls back to the xAI API key."
out = xv.out


def request(method, url, cred, body=None, timeout=60, retried=False):
    data = json.dumps(body).encode() if body is not None else None
    headers = {"Authorization": f"Bearer {cred['token']}", "User-Agent": cred["ua"]}
    if data is not None:
        headers["Content-Type"] = "application/json"
    req = urllib.request.Request(url, data=data, method=method, headers=headers)
    try:
        with urllib.request.urlopen(req, timeout=timeout) as r:
            return r.status, r.read(), str(r.headers.get("Content-Type") or "")
    except urllib.error.HTTPError as e:
        if e.code == 401 and not retried:  # an expired sign-in: refresh it the way Hermes does, once
            try:
                fresh = cred["refresh"](cred["token"])
            except Exception:
                fresh = ""
            if fresh:
                cred["token"] = fresh
                return request(method, url, cred, body, timeout, True)
            out({"ok": False, "signedIn": False, "refused": True, "error": xv.SIGN_IN}, 2)
        try:
            raw = e.read()
        except Exception:
            raw = b""
        return e.code, raw, ""
    except urllib.error.URLError as e:  # the connection never opened: nothing was sent, so nothing was spoken
        out({"ok": False, "refused": True, "error": f"couldn't reach xAI ({type(e.reason).__name__})"}, 4)
    except TimeoutError:  # sent, and no answer in time: xAI may have spoken it
        out({"ok": False, "refused": False, "error": f"xAI didn't answer in {timeout // 60} minutes"}, 4)
    except Exception as e:
        out({"ok": False, "refused": False, "error": f"xAI didn't answer ({type(e).__name__})"}, 4)


def answer(raw):
    try:
        d = json.loads(raw or b"{}")
        return d if isinstance(d, dict) else {}
    except Exception:
        return {}


def main():
    if len(sys.argv) != 3:
        out({"ok": False, "refused": True, "error": "usage: xai-voice.py <hermes root> voices|speak"}, 64)
    root, cmd = sys.argv[1], sys.argv[2]
    raw = sys.stdin.read() if cmd == "speak" else ""
    try:
        req = json.loads(raw) if raw.strip() else {}
    except Exception:
        out({"ok": False, "refused": True, "error": "the request wasn't JSON"}, 64)
    if cmd not in ("voices", "speak"):
        out({"ok": False, "refused": True, "error": f"unknown command {cmd}"}, 64)
    cred = xv.credentials(root)
    base = cred["base"]
    if cmd == "voices":
        code, body, _ = request("GET", f"{base}/tts/voices", cred)
        d = answer(body)
        if code >= 300:
            out({"ok": False, "refused": True, "error": xv.reason(d, code)}, 5)
        voices = [{"id": str(v["voice_id"]), "name": str(v.get("name") or v["voice_id"])} for v in d.get("voices", []) if isinstance(v, dict) and isinstance(v.get("voice_id"), str)]
        out({"ok": True, "voices": voices})
    text, dest = str(req.get("text") or ""), str(req.get("out") or "")
    if not text or not os.path.isabs(dest) or os.path.lexists(dest):
        out({"ok": False, "refused": True, "error": "speak needs text and a new file to write the audio to"}, 64)
    fmt = req.get("format") if isinstance(req.get("format"), dict) else {"codec": "mp3"}
    body = {"text": text, "voice_id": str(req.get("voice") or "eve"), "language": str(req.get("language") or "en"), "speed": float(req.get("speed") or 1), "output_format": fmt}
    code, audio, ctype = request("POST", f"{base}/tts", cred, body, timeout=180)
    if code >= 300:
        out({"ok": False, "refused": True, "status": code, "error": xv.reason(answer(audio), code)}, 5)
    # a 200 that isn't audio (an error as JSON or text, or nothing): nothing is written, and xAI may have spoken it
    kind = ctype.split(";")[0].strip().lower()
    if kind == "application/json" or kind.endswith("+json") or kind.startswith("text/") or len(audio) < 64:
        out({"ok": False, "refused": False, "error": "xAI sent back no audio"}, 5)
    fd = os.open(dest, os.O_WRONLY | os.O_CREAT | os.O_EXCL, 0o600)
    with os.fdopen(fd, "wb") as f:
        f.write(audio)
    out({"ok": True, "bytes": len(audio)})


if __name__ == "__main__":
    main()
