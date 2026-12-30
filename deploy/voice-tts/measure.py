# Measure every voice of voice-tts and write stats.json (GET /voices shows it), and make any missing samples.
#   python3 measure.py                    every engine that can wake now; the rest keep their last numbers
#   python3 measure.py kokoro phonon      only these engines
#   python3 measure.py --samples          also render a sample for each voice that has none (samples/voices/<id>.mp3)
#   python3 measure.py --samples --force  re-render every sample of the engines named (or all)
# Per engine: wake_s (asleep -> ready, via POST /engines/<id>/wake after a sleep) and vram_mb (how much free graphics
# memory waking it took). Per voice: first_s (time to the first audio byte of a short reply, streamed) and x_realtime
# (seconds of speech made per second, over the ~25 s sample script). Engines go back to sleep afterwards.
# Uses only the standard library, so it runs with the system python3.
import datetime
import http.client
import json
import os
import subprocess
import sys
import time

HOST, PORT = "127.0.0.1", int(os.environ.get("TTS_PORT", "8767"))
HERE = os.path.dirname(os.path.abspath(__file__))
STATS = os.path.join(HERE, "stats.json")
SAMPLES = os.path.join(HERE, "samples", "voices")
SCRIPT = open(os.path.join(HERE, "samples", "script.txt")).read().strip()
SCRIPT_ES = open(os.path.join(HERE, "samples", "script-es.txt")).read().strip()
FIRST = "Hey Alex, it's Nova. Quick update on the Harbor Street Bakery site."
args = [a for a in sys.argv[1:] if not a.startswith("--")]
SAMPLE, FORCE = "--samples" in sys.argv, "--force" in sys.argv


def req(method, path, body=None, timeout=600):
    c = http.client.HTTPConnection(HOST, PORT, timeout=timeout)
    c.request(method, path, json.dumps(body) if body is not None else None, {"content-type": "application/json"} if body is not None else {})
    return c, c.getresponse()


def get(path):
    _, r = req("GET", path)
    return json.loads(r.read())


def post(path, body=None):
    _, r = req("POST", path, body if body is not None else {})
    return r.status, json.loads(r.read() or b"{}")


def gpu_free():
    try:
        return int(subprocess.run(["nvidia-smi", "--query-gpu=memory.free", "--format=csv,noheader,nounits"], capture_output=True, text=True, timeout=5).stdout.split()[0])
    except Exception:  # noqa: BLE001
        return None


def first_audio(vid, text):
    t = time.time()
    _, r = req("POST", "/speak", {"text": text, "voice": vid, "format": "pcm", "stream": True})
    used = r.getheader("x-voice")
    first = None
    while True:
        b = r.read1(65536)
        if not b:
            break
        if first is None:
            first = time.time() - t
    return used, first


def whole(vid, text, fmt="mp3"):
    t = time.time()
    _, r = req("POST", "/speak", {"text": text, "voice": vid, "format": fmt})
    data = r.read()
    return r.status, r.getheader("x-voice"), data, time.time() - t, float(r.getheader("x-audio-seconds") or 0)


now = datetime.datetime.now().astimezone().isoformat(timespec="minutes")
stats = json.load(open(STATS)) if os.path.exists(STATS) else {"engines": {}, "voices": {}}
info = get("/voices")
KEEP_AWAKE = set(get("/health").get("keep_awake", []))
engines = [e for e in info["engines"] if not args or e["id"] in args]
os.makedirs(SAMPLES, exist_ok=True)
for e in engines:
    eid = e["id"]
    voices = [v for v in info["voices"] if v["engine"] == eid]
    if eid != "kokoro":
        post(f"/engines/{eid}/sleep")
        time.sleep(2)
    free0 = gpu_free()
    code, w = post(f"/engines/{eid}/wake")
    if not w.get("ok"):
        print(f"{eid}: can't wake now ({w.get('why')}); its numbers stay as they were", flush=True)
        continue
    time.sleep(1)
    free1 = gpu_free()
    es = stats["engines"].setdefault(eid, {})
    if eid != "kokoro":
        es["wake_s"] = w["wake_s"]
    if e["device"] == "cpu":
        es["vram_mb"] = 0
    elif eid == "kokoro":
        es["vram_mb"] = es.get("vram_mb", 850)  # always loaded: what nvidia-smi shows for the service (~0.85-1.05 GB)
    elif free0 and free1:
        es["vram_mb"] = max(0, free0 - free1)
    es["measured"] = now
    print(f"{eid}: wake {w['wake_s']} s, {es['vram_mb']} MB", flush=True)
    for v in voices:
        vid = v["id"]
        es_text = SCRIPT_ES if vid[:1] == "e" and v["engine"] == "kokoro" else SCRIPT
        used, f = first_audio(vid, "Hola, soy Nova. Te cuento algo rápido sobre la panadería." if es_text is SCRIPT_ES else FIRST)
        if used != vid:
            print(f"  {vid}: answered in {used}, skipped", flush=True)
            continue
        code, used, data, secs, audio_s = whole(vid, es_text)
        if code != 200 or used != vid:
            print(f"  {vid}: {code} {used}, skipped", flush=True)
            continue
        stats["voices"][vid] = {"first_s": round(f, 2), "x_realtime": round(audio_s / secs, 1) if secs else None, "measured": now}
        path = os.path.join(SAMPLES, f"{vid}.mp3")
        save = SAMPLE and (FORCE or not os.path.exists(path))
        if save:
            open(path, "wb").write(data)
        print(f"  {vid}: first {f:.2f} s, {audio_s / secs:.1f}x real time{' (sample saved)' if save else ''}", flush=True)
        json.dump(stats, open(STATS, "w"), indent=1)
    if eid != "kokoro":
        post(f"/engines/{eid}/sleep")
        if eid in KEEP_AWAKE:
            post(f"/engines/{eid}/wake")  # it never sleeps: back to work
    json.dump(stats, open(STATS, "w"), indent=1)
print("stats.json written", flush=True)
