#!/usr/bin/env python3
"""Music's ear (server/music-check.ts): asks Shazam what's playing in each clip it's given, through shazamio.

    listen.py clip-1.wav [clip-2.wav ...]   one JSON line per clip, in order:
        {"title", "artist", "isrc", "album"}   Shazam knew it
        {"title": null}                        it didn't
        {"error": "...", "busy": true|false}   it couldn't be asked (busy: Shazam asked us to slow down)
    listen.py --version                      shazamio's version (the OS checks it's set up this way)

Run in its own venv (install.sh). The OS spaces the calls out and sends 12-second clips; nothing is kept here.
"""
import asyncio
import json
import sys


def album_of(track):
    for section in track.get("sections") or []:
        for meta in section.get("metadata") or []:
            if meta.get("title") == "Album":
                return meta.get("text")
    return None


async def run(clips):
    from aiohttp_retry import ExponentialRetry
    from shazamio import Shazam
    from shazamio.client import HTTPClient

    # shazamio's own client retries a 429 twenty times, up to a minute apart, silently; this one gives up at once and
    # says "busy", so the OS decides how long to wait (server/music-check.ts). Server errors still get two quick retries.
    statuses = []

    async def on_end(_session, _ctx, params):
        statuses.append(params.response.status)

    client = HTTPClient(retry_options=ExponentialRetry(attempts=3, max_timeout=8, statuses={500, 502, 503, 504}))
    client.trace_config.on_request_end.append(on_end)
    shazam = Shazam(http_client=client)
    for clip in clips:
        statuses.clear()
        try:
            answer = await shazam.recognize(clip)
        except Exception as e:  # noqa: BLE001 - every failure is reported, never raised
            msg = f"{type(e).__name__}: {e}"[:300]
            busy = 429 in statuses or any(s in msg for s in ("429", "Too Many", "rate limit", "Rate limit"))
            print(json.dumps({"error": msg, "busy": busy}), flush=True)
            continue
        if 429 in statuses:
            print(json.dumps({"error": "Shazam answered 429 Too Many Requests", "busy": True}), flush=True)
            continue
        track = answer.get("track") or {}
        if not track.get("title"):
            print(json.dumps({"title": None}), flush=True)
            continue
        print(json.dumps({"title": track.get("title"), "artist": track.get("subtitle"), "isrc": track.get("isrc"), "album": album_of(track)}), flush=True)
    await client.close()


def main():
    args = sys.argv[1:]
    if args == ["--version"]:
        from importlib.metadata import version

        print(version("shazamio"))
        return
    if not args:
        print("usage: listen.py <clip> [<clip> ...]", file=sys.stderr)
        sys.exit(2)
    asyncio.run(run(args))


if __name__ == "__main__":
    main()
