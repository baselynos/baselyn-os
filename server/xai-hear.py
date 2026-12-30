#!/usr/bin/env python3
"""Transcribe one recording part on the owner's Hermes xAI sign-in.

python -I -B xai-hear.py <hermes root>
Reads {"file": "<absolute audio path>", "format": "aac"} on stdin.
Writes one JSON reply with timed, speaker-labelled lines or a short error.
"""
import contextlib
import importlib.util
import json
import math
import os
import stat
import sys
import urllib.error
import urllib.request
import uuid

_spec = importlib.util.spec_from_file_location("xai_video", os.path.join(os.path.dirname(__file__), "xai-video.py"))
xv = importlib.util.module_from_spec(_spec)
_spec.loader.exec_module(xv)
out = xv.out

MODEL = "grok-voice-transcribe-2.0"
MAX_BYTES = 500_000_000
MAX_REPLY_BYTES = 64 * 1024 * 1024
HTTP_TIMEOUT = 300
CHECK_TIMEOUT = 20
FORMATS = {
    "aac": ("aac", "audio/aac"),
    "flac": ("flac", "audio/flac"),
    "matroska": ("mkv", "audio/x-matroska"),
    "mov": ("m4a", "audio/mp4"),
    "mp3": ("mp3", "audio/mpeg"),
    "ogg": ("ogg", "audio/ogg"),
    "wav": ("wav", "audio/wav"),
}


class SignedOut(Exception):
    pass


class Refused(Exception):
    pass


class NoRedirect(urllib.request.HTTPRedirectHandler):
    def redirect_request(self, req, fp, code, msg, headers, newurl):
        return None


HTTP = urllib.request.build_opener(urllib.request.ProxyHandler({}), NoRedirect())


def credential_error(reply, _code):
    if reply.get("signedIn") is False:
        raise SignedOut
    raise ValueError("The xAI sign-in could not be opened.")


def quiet_call(function, *args):
    # Keep the credential library's output and errors out of the helper's reply.
    with open(os.devnull, "w") as silence:
        with contextlib.redirect_stdout(silence), contextlib.redirect_stderr(silence):
            return function(*args)


def upload(cred, path, size, extension, mime):
    boundary = uuid.uuid4().hex
    prefix = (
        f'--{boundary}\r\nContent-Disposition: form-data; name="model"\r\n\r\n{MODEL}\r\n'
        f'--{boundary}\r\nContent-Disposition: form-data; name="diarize"\r\n\r\ntrue\r\n'
        f'--{boundary}\r\nContent-Disposition: form-data; name="file"; filename="recording.{extension}"\r\n'
        f'Content-Type: {mime}\r\n\r\n'
    ).encode()
    suffix = f"\r\n--{boundary}--\r\n".encode()
    with open(path, "rb") as audio:
        def body():
            yield prefix
            yield from iter(lambda: audio.read(64 * 1024), b"")
            yield suffix

        headers = {
            "Authorization": f"Bearer {cred['token']}",
            "User-Agent": cred["ua"],
            "Content-Type": f"multipart/form-data; boundary={boundary}",
            "Content-Length": str(len(prefix) + size + len(suffix)),
            "Accept": "application/json",
        }
        request = urllib.request.Request(f"{cred['base']}/stt", data=body(), headers=headers, method="POST")
        with HTTP.open(request, timeout=HTTP_TIMEOUT) as response:
            raw = response.read(MAX_REPLY_BYTES + 1)
    if len(raw) > MAX_REPLY_BYTES:
        raise ValueError("The transcript is too large.")
    return json.loads(raw)


def check(cred):
    """Is the sign-in taken? Asks xAI about a made-up clip id, as Settings -> Sign-ins' Test does: xAI checks the
    sign-in first, so 401 means it wasn't, and anything else (404 for the made-up id) means it was or says nothing."""
    request = urllib.request.Request(f"{cred['base']}/videos/{uuid.uuid4()}", method="GET", headers={
        "Authorization": f"Bearer {cred['token']}", "User-Agent": cred["ua"], "Accept": "application/json"})
    try:
        with HTTP.open(request, timeout=CHECK_TIMEOUT) as response:
            response.read(64 * 1024)
    except urllib.error.HTTPError as error:
        status = error.code
        error.close()
        return status != 401
    except Exception:
        pass  # No answer: the upload itself will tell.
    return True


def transcribe(cred, *audio):
    # The audio goes up once per run, at most (build 10 review, 2026-12-02: a refresh after a 401 used to send it again).
    # So the sign-in is checked first, and refreshed once if xAI didn't take it; a 401 on the upload itself is the end.
    if not check(cred):
        try:
            fresh = quiet_call(cred["refresh"], cred["token"])
        except Exception:
            fresh = ""
        if not fresh:
            raise SignedOut
        cred["token"] = fresh
        if not check(cred):
            raise SignedOut
    try:
        return upload(cred, *audio)
    except urllib.error.HTTPError as error:
        status = error.code
        error.close()
    if status == 401:
        raise SignedOut
    raise Refused(status)


def timed_lines(reply):
    text = reply["text"]
    words = reply["words"]
    if not isinstance(text, str) or not isinstance(words, list) or (text.strip() and not words):
        raise ValueError("The transcript is missing timed words.")

    timed = []
    for word in words:
        start, end, speaker, token = (word[key] for key in ("start", "end", "speaker", "text"))
        if (type(start) not in (int, float) or type(end) not in (int, float)
                or not math.isfinite(start) or not math.isfinite(end) or not 0 <= start <= end
                or type(speaker) is not int or speaker < 0 or not isinstance(token, str) or not token.strip()):
            raise ValueError("The transcript has invalid word timings or speaker labels.")
        timed.append((start, end, speaker, token.strip()))

    lines = []
    # Keep turns usable for playback, editing and marks even when a person speaks for a long time.
    for start, end, speaker, token in sorted(timed, key=lambda word: word[0]):
        line = lines[-1] if lines else None
        if line is None or speaker != line["speaker"] or start - line["t1"] >= 1 or start - line["t0"] >= 15:
            lines.append({"t0": start, "t1": end, "speaker": speaker, "text": token})
        else:
            line["t1"] = max(line["t1"], end)
            line["text"] += " " + token
    return lines


def main():
    if len(sys.argv) != 2:
        out({"ok": False, "error": "Pass the Hermes code folder to the helper."}, 1)
    try:
        request = json.load(sys.stdin)
        path, audio_format = request["file"], request["format"]
        if not os.path.isabs(path) or audio_format not in FORMATS:
            raise ValueError
        info = os.stat(path)
        if not stat.S_ISREG(info.st_mode) or info.st_size == 0:
            raise ValueError
    except (OSError, TypeError, ValueError, KeyError):
        out({"ok": False, "error": "The audio file couldn't be opened."}, 1)
    if info.st_size > MAX_BYTES:
        out({"ok": False, "error": "The audio file is over xAI's size limit."}, 1)

    xv.out = credential_error
    try:
        cred = quiet_call(xv.credentials, sys.argv[1])
        result = timed_lines(transcribe(cred, path, info.st_size, *FORMATS[audio_format]))
    except SignedOut:
        out({"ok": False, "signedIn": False, "error": "Sign in again to xAI on Hermes."}, 2)
    except Refused as error:
        out({"ok": False, "status": error.args[0], "error": "xAI couldn't transcribe the audio."}, 1)
    except Exception:
        out({"ok": False, "error": "xAI didn't return a timed transcript."}, 1)
    out({"ok": True, "lines": result})


if __name__ == "__main__":
    main()
