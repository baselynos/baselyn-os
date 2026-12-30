# Time to first audio against voice-tts: POST /speak stream=true, timing the first body byte (not the headers).
# usage: python3 ttfa.py http://127.0.0.1:8767 [runs]
import http.client
import json
import statistics
import sys
import time
from urllib.parse import urlparse

base = urlparse(sys.argv[1])
runs = int(sys.argv[2]) if len(sys.argv) > 2 else 5
TEXTS = {
    "short reply": "Sure, I can help with that.",
    "sample (2 sentences first)": "Hi Alex. This is a voice sample from the test laptop. Here is how a reply would sound: your three o'clock moved to Tuesday at 10:30, and the $1,500 quote is saved as a draft. Want me to keep reading?",
    "long paragraph": ("Thanks for calling Northwind Studio. Alex is on another line right now, but I can take a message or set up a time "
                       "for them to call you back this week. We build private AI workspaces for small businesses, and a "
                       "one-page website starts at five hundred dollars. What would you like to do?"),
}


def once(text, fmt, voice="af_heart"):
    c = http.client.HTTPConnection(base.hostname, base.port, timeout=60)
    body = json.dumps({"text": text, "voice": voice, "format": fmt, "stream": True})
    t0 = time.perf_counter()
    c.request("POST", "/speak", body, {"content-type": "application/json"})
    r = c.getresponse()
    first = None
    n = 0
    while True:
        chunk = r.read1(65536) if hasattr(r, "read1") else r.read(4096)
        if not chunk:
            break
        if first is None:
            first = time.perf_counter() - t0
        n += len(chunk)
    total = time.perf_counter() - t0
    c.close()
    return first * 1000, total * 1000, n


for fmt in ("pcm", "mp3", "mulaw"):
    for name, text in TEXTS.items():
        once(text, fmt)  # warm
        firsts, totals = [], []
        for _ in range(runs):
            f, t, n = once(text, fmt)
            firsts.append(f)
            totals.append(t)
        rate = {"pcm": 48000, "mulaw": 8000, "mp3": 12000}[fmt]
        print(f"{fmt:5s} {name:28s} first audio median {statistics.median(firsts):6.0f} ms (min {min(firsts):4.0f}, max {max(firsts):4.0f})"
              f"  whole {statistics.median(totals):6.0f} ms  ~{n / rate:4.1f} s of audio")
