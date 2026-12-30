# voice-tts: local text to speech for Bruce Works OS (and anything else on the LAN), next to whisper-stt (:8765) and
# image-tools (:8766) on the test laptop. One service, several engines (engines.py):
#   kokoro               Kokoro-82M (hexgrad, Apache-2.0): always loaded, ~1 GB of the card, first sound in ~0.1 s
#   phonon               Phonon 31M English (Gradium, Apache-2.0): on the CPU, wakes in ~1 s
#   orpheus-q4 / orpheus Orpheus 3B through Ollama (Apache-2.0 on Llama 3.2): Q4 ~3 GB, Q8 ~4.4 GB
#   chatterbox-turbo /   Chatterbox Turbo and Chatterbox (Resemble AI, MIT): ~2.7 / ~3.2 GB
#   chatterbox-original
# Every engine but Kokoro sleeps until one of its voices is asked for, wakes then (the "wake" time), and sleeps again
# after TTS_IDLE_S (default 300 s) unused. One that wouldn't leave room for the image tools' peak answers in Kokoro
# Heart instead, and says so (X-Fallback). All voices are 24 kHz mono.
#
# API (port 8767; no key, local/LAN only, like the other two):
#   GET  /health               {"ok", "model", "device", "loaded", "sample_rate", "voices", "default_voice", "vram_mb",
#                               "engines": {id: ready|asleep|no-room|off}, "recent"}
#   GET  /voices               {"default", "engines": [...], "voices": [{"id", "name", "engine", "accent", "gender",
#                               "grade", "note", "sample", "status", "speed_ok", "stats": {"wake_s", "first_s",
#                               "x_realtime", "vram_mb", "device", "measured"}}]}   (stats from stats.json, measure.py)
#   GET  /samples/<voice>.mp3  that voice reading the same ~25 s sample script
#   POST /speak                JSON {"text", "voice"?, "speed"? 0.5-2.0 (Kokoro only), "format"? mp3|wav|pcm|mulaw|flac,
#                               "stream"? bool}. Headers: X-Voice (the voice used), X-Voice-Asked + X-Fallback
#                               (no-room | error | off) when it answered in Heart instead, X-Synth-Ms, X-Audio-Seconds.
#                               pcm = raw s16le 24 kHz; mulaw = raw G.711 8 kHz (a Twilio Media Stream); mp3 = 96 kbps.
#   POST /v1/audio/speech      OpenAI-compatible: {"model", "input", "voice", "response_format", "speed"}; streamed.
#   POST /engines/<id>/wake    load an engine now (as a request for one of its voices would): {"ok", "why", "wake_s"}
#   POST /engines/<id>/sleep   unload it now
#
# Callers with rules (clients.json, read again when it changes, no restart): a voice can be kept for someone ("reserved":
# Heart and its two Chatterbox copies are Mira's), and a caller, known by its address, can be barred from those. Such a
# caller never hears a kept voice: /voices leaves them out, asking for one (or for none) is read in that caller's own
# default, and so is the no-room fallback (X-Fallback: reserved). "show": "all" lists every voice it may use on its
# picker, the owner's shortlist first. Callers not named there get exactly what they always got.
#
# Kokoro: one synthesis at a time under a lock, taken per sentence so two streams take turns; PyTorch's share of the
# card is capped (TTS_GPU_MEM_GB, default 2; SNAC for Orpheus shares it); a CUDA out-of-memory makes that piece on the
# CPU. With no usable GPU (a driver/kernel mismatch after an update) Kokoro runs on the CPU. Logs carry lengths,
# timings and voice ids, never the words.
import io
import logging
import os
import re
import statistics
import threading
import time
from collections import deque
from contextlib import asynccontextmanager

import numpy as np
import soundfile as sf
import torch
from fastapi import FastAPI, HTTPException, Request
from fastapi.responses import JSONResponse, Response, StreamingResponse
from pydantic import BaseModel

import saying

REPO = os.environ.get("TTS_REPO", "hexgrad/Kokoro-82M")
DEFAULT_VOICE = os.environ.get("TTS_DEFAULT_VOICE", "af_heart")
MAX_CHARS = int(os.environ.get("TTS_MAX_CHARS", "10000"))
GPU_MEM_GB = float(os.environ.get("TTS_GPU_MEM_GB", "2"))
WANT_DEVICE = os.environ.get("TTS_DEVICE", "auto")  # auto | cuda | cpu
PRELOAD = [v for v in os.environ.get("TTS_PRELOAD_VOICES", "af_heart,am_michael,bf_emma").split(",") if v]
SR = 24000
GAP = np.zeros(int(SR * 0.10), dtype=np.float32)  # between sentences sent as separate pieces

log = logging.getLogger("voice-tts")
logging.basicConfig(level=logging.INFO, format="%(asctime)s %(levelname)s %(message)s")
torch.set_num_threads(int(os.environ.get("TTS_CPU_THREADS", "4")))

# The English voices of Kokoro v1.0 (VOICES.md; grade = how much and how clean its training audio was), plus Spanish.
VOICES = {
    "af_heart": ("Heart", "American", "female", "A"), "af_bella": ("Bella", "American", "female", "A-"),
    "af_nicole": ("Nicole", "American", "female", "B-"), "af_aoede": ("Aoede", "American", "female", "C+"),
    "af_kore": ("Kore", "American", "female", "C+"), "af_sarah": ("Sarah", "American", "female", "C+"),
    "af_alloy": ("Alloy", "American", "female", "C"), "af_nova": ("Nova", "American", "female", "C"),
    "af_sky": ("Sky", "American", "female", "C-"), "af_jessica": ("Jessica", "American", "female", "D"),
    "af_river": ("River", "American", "female", "D"),
    "am_michael": ("Michael", "American", "male", "C+"), "am_fenrir": ("Fenrir", "American", "male", "C+"),
    "am_puck": ("Puck", "American", "male", "C+"), "am_echo": ("Echo", "American", "male", "D"),
    "am_eric": ("Eric", "American", "male", "D"), "am_liam": ("Liam", "American", "male", "D"),
    "am_onyx": ("Onyx", "American", "male", "D"), "am_santa": ("Santa", "American", "male", "D-"),
    "am_adam": ("Adam", "American", "male", "F+"),
    "bf_emma": ("Emma", "British", "female", "B-"), "bf_isabella": ("Isabella", "British", "female", "C"),
    "bf_alice": ("Alice", "British", "female", "D"), "bf_lily": ("Lily", "British", "female", "D"),
    "bm_george": ("George", "British", "male", "C"), "bm_fable": ("Fable", "British", "male", "C"),
    "bm_lewis": ("Lewis", "British", "male", "D+"), "bm_daniel": ("Daniel", "British", "male", "D"),
    "ef_dora": ("Dora", "Spanish", "female", "-"), "em_alex": ("Alex", "Spanish", "male", "-"),
    "em_santa": ("Santa (es)", "Spanish", "male", "-"),
}
OPENAI = {"alloy": "af_alloy", "nova": "af_nova", "echo": "am_echo", "onyx": "am_onyx", "fable": "bm_fable",
          "shimmer": "af_bella", "ash": "am_michael", "coral": "af_heart", "sage": "af_sarah", "ballad": "bm_george",
          "verse": "am_puck"}

# ── the model ───────────────────────────────────────────────────────────────────────────────────────────────────────
STATE = {"device": None, "loaded": False, "error": None}
_lock = threading.Lock()
_models: dict = {}
_pipes: dict = {}
_recent: deque = deque(maxlen=200)  # (ttfa_ms, total_ms, chars, audio_s, device)


def _device() -> str:
    if WANT_DEVICE == "cpu":
        return "cpu"
    try:
        if torch.cuda.is_available():
            torch.zeros(1, device="cuda")  # a driver/library mismatch shows up here, not in is_available()
            return "cuda"
    except Exception as e:  # noqa: BLE001
        log.warning("CUDA not usable (%s); running on the CPU", e)
    if WANT_DEVICE == "cuda":
        log.warning("TTS_DEVICE=cuda but no usable GPU; running on the CPU")
    return "cpu"


def _model(device: str):
    from kokoro import KModel
    if device not in _models:
        t = time.time()
        _models[device] = KModel(repo_id=REPO).to(device).eval()
        log.info("model on %s in %.1f s", device, time.time() - t)
    return _models[device]


def _pipe(lang: str, device: str):
    from kokoro import KPipeline
    key = (lang, device)
    if key not in _pipes:
        _pipes[key] = KPipeline(lang_code=lang, repo_id=REPO, model=_model(device))
    return _pipes[key]


def load():
    dev = _device()
    if dev == "cuda" and GPU_MEM_GB > 0:
        total = torch.cuda.get_device_properties(0).total_memory
        torch.cuda.set_per_process_memory_fraction(min(1.0, GPU_MEM_GB * 1024**3 / total))
    STATE["device"] = dev
    for v in PRELOAD:
        _pipe(v[0], dev).load_voice(v)
    with _lock:
        for _ in _synth("Ready.", DEFAULT_VOICE, 1.0, dev):  # warm-up: the first run builds CUDA kernels
            pass
    STATE["loaded"] = True
    _tidy()
    log.info("ready on %s", dev)


def _synth(text: str, voice: str, speed: float, device: str):
    """Kokoro's own pieces for one chunk of text, as float32 arrays (the caller holds the lock)."""
    pipe = _pipe(voice[0], device)
    for r in pipe(text, voice=voice, speed=speed, split_pattern=None):
        if r.audio is not None:
            yield r.audio.detach().cpu().numpy().astype(np.float32)


# ── how words are said ────────────────────────────────────────────────────────────────────────────────────────────
# pronounce.json beside app.py: {"kokoro": {"Mira": "/mˈɪɹə/", …}} — words an engine says wrong, with the phonemes it should
# use (Kokoro/misaki's inline form "[word](/phonemes/)"). An engine that takes no phonemes gets the word spelled the way it
# sounds: {"chatterbox-turbo": {"Baselyn": "Base Line"}}. Only the audio changes: the text a caller sent, and anything shown
# on a screen, stays as it was. Read again whenever the file changes, so a new word needs no restart.
PRONOUNCE_FILE = os.path.join(os.path.dirname(os.path.abspath(__file__)), "pronounce.json")
_pron: dict = {"mtime": None, "rules": {}}


def _rules(engine: str) -> list:
    try:
        mtime = os.path.getmtime(PRONOUNCE_FILE)
    except OSError:
        return []
    if mtime != _pron["mtime"]:
        rules: dict = {}
        try:
            import json as _json
            for eng, words in (_json.load(open(PRONOUNCE_FILE)) or {}).items():
                if eng.startswith("_") or not isinstance(words, dict):
                    continue
                pairs = [(w, p) for w, p in words.items() if isinstance(w, str) and isinstance(p, str) and w.strip()
                         and re.fullmatch(r"/[^/\]\[]+/" if eng == "kokoro" else r"[A-Za-z][A-Za-z' -]*", p)]
                pairs.sort(key=lambda x: -len(x[0]))  # "Mira's" before "Mira"
                rules[eng] = [(re.compile(rf"(?<![\w\[]){re.escape(w)}(?![\w\]])"), f"[{w}]({p})" if eng == "kokoro" else p) for w, p in pairs]
        except (OSError, ValueError) as e:
            log.warning("pronounce.json not read (%s)", e)
        _pron.update(mtime=mtime, rules=rules)
    return _pron["rules"].get(engine, [])


def respell(text: str, engine: str) -> str:
    for pat, rep in _rules(engine):
        text = pat.sub(rep, text)
    return text


def synth_piece(text: str, voice: str, speed: float) -> np.ndarray:
    """One sentence-sized piece, on the GPU when it can be, else the CPU."""
    if voice[:1] in ("a", "b"):  # the inline phonemes are the English reader's (misaki); Spanish would read them out
        text = respell(text, "kokoro")
    dev = STATE["device"]
    with _lock:
        try:
            return np.concatenate(list(_synth(text, voice, speed, dev)) or [np.zeros(0, np.float32)])
        except torch.cuda.OutOfMemoryError:
            torch.cuda.empty_cache()
            log.warning("GPU out of memory (the card is busy); this piece on the CPU")
            return np.concatenate(list(_synth(text, voice, speed, "cpu")) or [np.zeros(0, np.float32)])


# ── text into pieces ────────────────────────────────────────────────────────────────────────────────────────────────
_SENT = re.compile(r"(?<=[.!?…])\s+|(?<=[.!?…][\"')\]”’])\s+|\n+")
# a "sentence" that ends in one of these isn't one ("Mr. Smith", "St. Croix", "U.S. Army"): it joins the next
_ABBR = re.compile(r"(?:\b(?:Mr|Mrs|Ms|Dr|St|Jr|Sr|Mt|Ft|vs|etc|e\.g|i\.e|Inc|Co|Corp|Ltd|No|Ave|Blvd|Rd|approx|Sgt|Cpl|Pvt|Capt|Lt|Col|Gen)\.|\b[A-Z]\.)$")


def sentences(text: str) -> list[str]:
    out: list[str] = []
    for s in (x.strip() for x in _SENT.split(text)):
        if not s:
            continue
        if out and _ABBR.search(out[-1]):
            out[-1] = f"{out[-1]} {s}"
        else:
            out.append(s)
    return out


def pieces(text: str, first_max: int = 160, rest_max: int = 420, soon: int = 40) -> list[str]:
    """Sentences, grouped: the first piece short (so the first sound comes fast), later ones longer (better flow)."""
    out: list[str] = []
    cur = ""
    for s in sentences(text):
        while len(s) > (first_max if not out and not cur else rest_max):  # one long sentence: cut at a comma or a space
            lim = first_max if not out and not cur else rest_max
            cut = max(s.rfind(", ", 0, lim), s.rfind("; ", 0, lim))
            if cut > 40:
                cut += 1
            else:
                sp = s.rfind(" ", 0, lim)
                cut = sp if sp > 40 else lim
            if cur:
                out.append(cur)
                cur = ""
            out.append(s[:cut].strip())
            s = s[cut:].strip()
        if not s:
            continue
        limit = first_max if not out else rest_max
        if cur and len(cur) + 1 + len(s) > limit:
            out.append(cur)
            cur = s
        else:
            cur = f"{cur} {s}".strip()
        if not out and len(cur) >= soon:  # the first piece goes as soon as it's a real sentence
            out.append(cur)
            cur = ""
    if cur:
        out.append(cur)
    return out


# ── audio formats ───────────────────────────────────────────────────────────────────────────────────────────────────
STREAMABLE = {"mp3", "wav", "pcm", "mulaw"}  # flac is only made whole
TYPES = {"mp3": "audio/mpeg", "wav": "audio/wav", "pcm": "audio/L16;rate=24000;channels=1",
         "mulaw": "audio/basic", "flac": "audio/flac"}


def _s16(a: np.ndarray) -> bytes:
    return (np.clip(a, -1.0, 1.0) * 32767.0).astype("<i2").tobytes()


def _mulaw(a: np.ndarray) -> bytes:
    """24 kHz float → 8 kHz G.711 mu-law (Twilio Media Streams)."""
    import soxr
    x = np.clip(soxr.resample(a, SR, 8000), -1.0, 1.0)
    mu = 255.0
    y = np.sign(x) * np.log1p(mu * np.abs(x)) / np.log1p(mu)
    q = ((y + 1.0) / 2.0 * 255.0 + 0.5).astype(np.int32)
    return (255 - np.clip(q, 0, 255)).astype(np.uint8).tobytes()  # G.711 stores the bits inverted


class Mp3:
    def __init__(self):
        import lameenc
        self.e = lameenc.Encoder()
        self.e.set_bit_rate(96)
        self.e.set_in_sample_rate(SR)
        self.e.set_channels(1)
        self.e.set_quality(2)

    def add(self, a: np.ndarray) -> bytes:
        return bytes(self.e.encode(_s16(a)))

    def end(self) -> bytes:
        return bytes(self.e.flush())


def _wav_header(n_bytes: int = 0xFFFFFFFF - 36) -> bytes:
    import struct
    return (b"RIFF" + struct.pack("<I", min(0xFFFFFFFF, 36 + n_bytes)) + b"WAVEfmt " +
            struct.pack("<IHHIIHH", 16, 1, 1, SR, SR * 2, 2, 16) + b"data" + struct.pack("<I", min(0xFFFFFFFF, n_bytes)))


def whole(a: np.ndarray, fmt: str) -> bytes:
    if fmt == "mp3":
        m = Mp3()
        return m.add(a) + m.end()
    if fmt == "pcm":
        return _s16(a)
    if fmt == "mulaw":
        return _mulaw(a)
    buf = io.BytesIO()
    sf.write(buf, a, SR, format="WAV" if fmt == "wav" else "FLAC", subtype="PCM_16")
    return buf.getvalue()



# ── engines and the voice catalog ───────────────────────────────────────────────────────────────────────────────────
import json  # noqa: E402

import engines as E  # noqa: E402
from fastapi.responses import FileResponse  # noqa: E402

SAMPLES = os.path.join(os.path.dirname(os.path.abspath(__file__)), "samples", "voices")
STATS_FILE = os.path.join(os.path.dirname(os.path.abspath(__file__)), "stats.json")


class KokoroEngine(E.Engine):
    kind = "kokoro"

    @property
    def loaded(self):
        return STATE["loaded"]

    @loaded.setter
    def loaded(self, _v):
        pass

    def status(self, free, could_free):
        return "ready" if STATE["loaded"] else "asleep"


KOKORO = KokoroEngine("kokoro", "Kokoro 82M", "Apache-2.0", "cuda", 0, "always loaded")
E.REG = REG = E.Registry([
    KOKORO,
    E.WorkerEngine("phonon", "Phonon 31M (Gradium)", "Apache-2.0", "cpu", 0, "runs on the processor", venv="phonon", port=18771),
    E.OrpheusEngine("orpheus-q4", "Orpheus 3B, smaller (Q4)", "Apache-2.0, built on Llama 3.2 (Meta's terms apply)", "cuda", 3300,
                    model="hf.co/isaiahbjork/orpheus-3b-0.1-ft-Q4_K_M-GGUF"),
    E.OrpheusEngine("orpheus", "Orpheus 3B, full (Q8)", "Apache-2.0, built on Llama 3.2 (Meta's terms apply)", "cuda", 4700,
                    model="hf.co/PkmX/orpheus-3b-0.1-ft-Q8_0-GGUF"),
    E.WorkerEngine("chatterbox-turbo", "Chatterbox Turbo", "MIT (adds an inaudible watermark)", "cuda", 3200, venv="chatterbox", port=18772, cap_mb=2700),
    E.WorkerEngine("chatterbox-original", "Chatterbox", "MIT (adds an inaudible watermark)", "cuda", 3600, venv="chatterbox", port=18773, cap_mb=3000),
])

ORPHEUS_GENDER = {"tara": "female", "leah": "female", "jess": "female", "leo": "male", "dan": "male", "mia": "female", "zac": "male", "zoe": "female"}


def _catalog() -> dict:
    cat: dict = {}

    def add(vid, name, engine, voice, accent, gender, grade="", note=""):
        cat[vid] = {"id": vid, "name": name, "engine": engine, "voice": voice, "accent": accent, "gender": gender, "grade": grade, "note": note}

    for k, (n, a, g, gr) in VOICES.items():
        add(k, n, "kokoro", k, a, g, gr)
    try:
        for v in json.load(open(os.path.join(E.HERE, "engines", "phonon", "voices.json"))):
            add(f"ph_{v['slug']}", v["name"], "phonon", v["slug"], v["accent"], v["gender"], note=v.get("note", ""))
    except OSError:
        pass
    for v, g in ORPHEUS_GENDER.items():
        add(f"or4_{v}", v.title(), "orpheus-q4", v, "American", g)
    for v in ("tara", "leah", "dan"):
        add(f"or_{v}", f"{v.title()} (full)", "orpheus", v, "American", ORPHEUS_GENDER[v])
    add("cbt_own", "Turbo's own voice", "chatterbox-turbo", "own", "American", "female")
    add("cbt_heart", "Heart With Feeling", "chatterbox-turbo", "heart", "American", "female", note="Heart, read with pauses, laughs and sighs")
    add("cbt_michael", "Michael, copied", "chatterbox-turbo", "michael", "American", "male", note="Kokoro's Michael voice, read by Chatterbox")
    add("cbt_george", "George, copied", "chatterbox-turbo", "george", "British", "male", note="Kokoro's George voice, read by Chatterbox")
    add("cbo_own", "Chatterbox's own voice", "chatterbox-original", "own", "American", "male", note="deep")
    add("cbo_heart", "Heart, copied", "chatterbox-original", "heart", "American", "female", note="Kokoro's Heart voice, read by Chatterbox")
    return cat


CAT = _catalog()


FEATURED_FILE = os.path.join(os.path.dirname(os.path.abspath(__file__)), "featured.json")


def _featured() -> list[str]:
    """The voices a picker shows, in its order (featured.json: {"voices": [ids]}; the owner's 21 of 2026-11-07). The rest stay
    installed and reachable by id; adding one back is one line in that file, no restart. No file: every voice."""
    try:
        ids = json.load(open(FEATURED_FILE)).get("voices", [])
        return [v for v in ids if isinstance(v, str) and v in CAT]
    except (OSError, ValueError, AttributeError):
        return []


def _stats() -> dict:
    try:
        return json.load(open(STATS_FILE))
    except (OSError, ValueError):
        return {"engines": {}, "voices": {}}


CLIENTS_FILE = os.path.join(os.path.dirname(os.path.abspath(__file__)), "clients.json")
_rules_seen: dict = {"mtime": None, "data": {}}


def _client_rules() -> dict:
    """clients.json: {"reserved": {voice id: who it's kept for}, "clients": {address: {"name", "reserved": false,
    "default": a Kokoro voice id, "show": "all"}}}. Read again when the file changes. No file: no rules. A file that
    doesn't parse keeps the last good rules (a typo must not hand a kept voice out)."""
    try:
        m = os.stat(CLIENTS_FILE).st_mtime
    except OSError:
        _rules_seen.update(mtime=None, data={})
        return {}
    if m != _rules_seen["mtime"]:
        try:
            d = json.load(open(CLIENTS_FILE))
            _rules_seen.update(mtime=m, data=d if isinstance(d, dict) else {})
        except (OSError, ValueError):
            log.warning("clients.json doesn't parse; keeping the rules read before it")
            _rules_seen["mtime"] = m
    return _rules_seen["data"]


def _kept() -> dict:
    """Voice id -> who it's kept for."""
    r = _client_rules().get("reserved")
    return {k: str(v) for k, v in r.items() if k in CAT} if isinstance(r, dict) else {}


def _caller(request: Request | None) -> dict | None:
    """The rules for whoever is asking, by address; None for everyone clients.json doesn't name."""
    ip = request.client.host if request is not None and request.client else ""
    cs = _client_rules().get("clients")
    c = cs.get(ip) if isinstance(cs, dict) else None
    return c if isinstance(c, dict) else None


def _barred(c: dict | None) -> dict:
    """The kept voices this caller may not use (empty for everyone without rules)."""
    return _kept() if c is not None and c.get("reserved") is False else {}


def _default_for(c: dict | None) -> str:
    """The voice read when none is asked for, and the stand-in for a kept one or an engine with no room. Always a Kokoro
    voice (the engine that's always loaded): the caller's own "default", else the first Kokoro voice on the shortlist
    it may use, else any Kokoro voice it may use."""
    barred = _barred(c)
    if c is None or (not barred and not c.get("default")):
        return DEFAULT_VOICE
    ok = lambda v: isinstance(v, str) and v in CAT and CAT[v]["engine"] == "kokoro" and v not in barred  # noqa: E731
    for v in [c.get("default"), DEFAULT_VOICE, *_featured(), *CAT]:
        if ok(v):
            return v
    return DEFAULT_VOICE


def _voice(v: str | None, c: dict | None = None) -> str:
    v = (v or _default_for(c)).strip()
    v = OPENAI.get(v.lower(), v)
    if v not in CAT:
        raise HTTPException(400, f"unknown voice {v!r}; GET /voices lists them")
    return v


def plan(vid: str, c: dict | None = None):
    """(engine, its voice name, the voice id used, why it isn't the voice asked for or None). Wakes the engine if it's
    asleep. A voice kept for someone else is read in the caller's default ("reserved"); an engine with no room in
    Heart, or in the caller's default when Heart isn't theirs to use."""
    held = vid in _barred(c)
    if held:
        log.info("%s asked for %s, kept for %s: answering in %s", c.get("name", "a caller"), vid, _barred(c)[vid], _default_for(c))
        vid = _default_for(c)
    v = CAT[vid]
    e = REG.engines[v["engine"]]
    if e is KOKORO:
        return e, vid, vid, "reserved" if held else None
    ok, why = REG.wake(e)
    if ok:
        return e, v["voice"], vid, None
    d = _default_for(c)
    return KOKORO, d, d, why


# ── how loud a voice is ─────────────────────────────────────────────────────────────────────────────────────────────
# Kokoro's Heart comes out near -26 LUFS, about 7 dB under spoken audio's usual -19 (mono), and waits 0.3 s before the
# first word. A voice named here is turned up by that many dB, its rare peaks held under CEILING, and starts at once. A fixed amount, not one worked out per piece, so the pieces of
# one reply match. Voices not named here sound as they always did.
LEVEL_DB = {"af_heart": 7.0, "chatterbox-turbo:heart": 7.0}  # a Kokoro voice, or "<engine>:<voice>"
CEILING = 10 ** (-1.5 / 20)


def level(a: np.ndarray, voice: str) -> np.ndarray:
    db = LEVEL_DB.get(voice)
    if not db or not len(a):
        return a
    loud = np.flatnonzero(np.abs(a) > 0.0056)  # -45 dB: where she starts talking; 0.05 s of quiet is kept before it
    if len(loud):
        a = a[max(0, loud[0] - int(SR * 0.05)):]
    a = a * np.float32(10 ** (db / 20))
    if np.abs(a).max() <= CEILING:
        return a
    hop, half = 24, 6  # a peak limiter in 1 ms steps: the volume dips smoothly for the few ms around a peak
    n = -(-len(a) // hop)
    peak = np.abs(np.pad(a, (0, n * hop - len(a)))).reshape(n, hop).max(1)
    need = np.minimum(1.0, CEILING / np.maximum(peak, 1e-9))
    low = np.lib.stride_tricks.sliding_window_view(np.pad(need, half + 1, constant_values=1.0), 2 * half + 3).min(1)
    g = np.convolve(np.pad(low, half, mode="edge"), np.ones(2 * half + 1) / (2 * half + 1), "valid")
    g = np.interp(np.arange(len(a)), np.arange(n) * hop + hop / 2, g)
    return np.clip(a * g, -CEILING, CEILING).astype(np.float32)


def audio(e, ev: str, text: str, speed: float, stream: bool):
    """The voice's audio, piece by piece (float32, 24 kHz), with a short gap between pieces."""
    if e is not KOKORO or ev[:1] in ("a", "b"):  # Kokoro's Spanish voices would say the English words
        text = saying.plain(text)
    if e.id == "chatterbox-turbo":
        # Turbo hears a passage as a whole and picks its own pauses, breaths and laughs, so it gets whole thoughts: cut into
        # single sentences it loses the spacing that makes it sound like a person. A streamed answer still starts on its first ~100 characters, so nobody waits for it all.
        text = saying.cues(respell(text, e.id))
        parts = pieces(text, 170, 400, 100) if stream else pieces(text, 400, 400, 400)
    else:
        small = e.kind != "kokoro" and e.id != "phonon"  # the slower engines get shorter first pieces
        parts = pieces(text, 90 if small else 160, 300 if small else 420)
    for i, p in enumerate(parts):
        lead = i > 0
        if e is KOKORO:
            a = level(synth_piece(p, ev, speed), ev)
            yield np.concatenate([GAP, a]) if lead else a
            continue
        e.busy += 1
        try:
            with e.lock:
                for a in e.synth(p, ev, stream):
                    a = level(a, f"{e.id}:{ev}")  # Turbo gives a piece whole, so its start is only trimmed once
                    if len(a):
                        yield np.concatenate([GAP, a]) if lead else a
                        lead = False
        finally:
            e.busy -= 1
            e.last_used = time.time()


def stream_out(e, ev, vid, text, speed, fmt):
    t0, first, samples = time.time(), None, 0
    mp3 = Mp3() if fmt == "mp3" else None
    if fmt == "wav":
        yield _wav_header()
    try:
        for a in audio(e, ev, text, speed, True):
            samples += len(a)
            out = mp3.add(a) if mp3 else _mulaw(a) if fmt == "mulaw" else _s16(a)
            if out:
                if first is None:
                    first = time.time()
                yield out
        if mp3:
            yield mp3.end()
    except Exception:  # noqa: BLE001
        log.exception("stream failed (voice=%s)", vid)
    finally:
        _note(t0, first, len(text), samples, vid, "stream")


def _headers(vid, asked, why, fmt):
    h = {"X-Voice": vid, "X-Sample-Rate": "8000" if fmt == "mulaw" else str(SR), "Cache-Control": "no-store"}
    if why:
        h.update({"X-Voice-Asked": asked, "X-Fallback": why})
    return h


# ── requests ────────────────────────────────────────────────────────────────────────────────────────────────────────
def _check(text: str, speed: float, fmt: str):
    if not STATE["loaded"]:
        raise HTTPException(503, "still loading")
    if not text or not text.strip():
        raise HTTPException(400, "no text")
    if len(text) > MAX_CHARS:
        raise HTTPException(413, f"over {MAX_CHARS} characters; split it")
    if not 0.5 <= speed <= 2.0:
        raise HTTPException(400, "speed is 0.5 to 2.0")
    if fmt not in TYPES:
        raise HTTPException(400, f"format is one of {', '.join(TYPES)}")


def _tidy():
    """Hand the GPU memory a Kokoro request used back to the card (Whisper and the image tools share it), unless
    another request is in the middle of one."""
    if STATE["device"] == "cuda" and _lock.acquire(blocking=False):
        try:
            torch.cuda.empty_cache()
        finally:
            _lock.release()


def _note(t0: float, first: float | None, chars: int, samples: int, voice: str, how: str):
    _tidy()
    total = (time.time() - t0) * 1000
    ttfa = ((first or time.time()) - t0) * 1000
    _recent.append((ttfa, total, chars, samples / SR))
    log.info("%s voice=%s chars=%d audio=%.1fs first=%.0fms total=%.0fms", how, voice, chars, samples / SR, ttfa, total)


@asynccontextmanager
async def lifespan(_app):
    def run():
        try:
            load()
        except Exception as e:  # noqa: BLE001
            STATE["error"] = str(e)
            log.exception("load failed")
        for eid in sorted(E.KEEP_AWAKE):  # the engines that never sleep wake now, so their first answer is quick too
            if eid in REG.engines:
                REG.wake(REG.engines[eid])
    threading.Thread(target=run, daemon=True).start()  # /health answers (loaded: false) while the model loads
    yield
    for e in REG.engines.values():  # stopping: the workers and Ollama's models go too
        if e is not KOKORO:
            try:
                e.unload()
            except Exception:  # noqa: BLE001
                pass


app = FastAPI(title="voice-tts", version="2.0", lifespan=lifespan)


@app.get("/health")
def health(request: Request):
    r = list(_recent)
    c = _caller(request)
    vram = round(torch.cuda.memory_reserved() / 1024**2) if STATE["device"] == "cuda" else None
    return {"ok": STATE["loaded"] and not STATE["error"], "model": "kokoro-82m", "device": STATE["device"],
            "loaded": STATE["loaded"], "error": STATE["error"], "sample_rate": SR, "voices": len(CAT) - len(_barred(c)),
            "default_voice": _default_for(c), "vram_mb": vram, "gpu_cap_gb": GPU_MEM_GB if STATE["device"] == "cuda" else None,
            "engines": REG.statuses(), "keep_free_mb": E.KEEP_FREE_MB, "idle_s": E.IDLE_S, "keep_awake": sorted(E.KEEP_AWAKE),
            "recent": {"requests": len(r), "first_audio_ms_median": round(statistics.median(x[0] for x in r)) if r else None}}


@app.get("/voices")
def voices(request: Request):
    who = _caller(request)
    barred = _barred(who)
    st, stats = REG.statuses(), _stats()
    es, vs = stats.get("engines", {}), stats.get("voices", {})
    engines = [{"id": e.id, "label": e.label, "license": e.license, "device": e.device, "need_mb": e.need_mb, "note": e.note,
                "status": st[e.id], "last_wake_s": e.last_wake_s, "error": e.error,
                "always_on": e is KOKORO or e.id in E.KEEP_AWAKE} for e in REG.engines.values()]
    out = []
    for c in CAT.values():
        if c["id"] in barred:
            continue
        e = REG.engines[c["engine"]]
        s = {**es.get(e.id, {}), **vs.get(c["id"], {})}
        out.append({k: c[k] for k in ("id", "name", "engine", "accent", "gender", "grade", "note")} | {
            "engine_label": e.label, "license": e.license, "status": st[e.id], "speed_ok": e is KOKORO,
            "always_on": e is KOKORO or e.id in E.KEEP_AWAKE,
            "sample": f"/samples/{c['id']}.mp3" if os.path.exists(os.path.join(SAMPLES, f"{c['id']}.mp3")) else None,
            "stats": {"wake_s": s.get("wake_s"), "first_s": s.get("first_s"), "x_realtime": s.get("x_realtime"),
                      "vram_mb": s.get("vram_mb", e.need_mb), "device": e.device, "measured": s.get("measured")}})
    shortlist = [v for v in _featured() if v not in barred]
    featured = shortlist
    if who is not None and who.get("show") == "all":  # this caller's picker lists every voice it may use, the shortlist first
        featured = shortlist + [v["id"] for v in out if v["id"] not in shortlist]
        for v in out:
            if v["id"] in shortlist:
                v["note"] = ("Featured pick. " + v["note"]).strip()
    for v in out:
        v["featured"] = v["id"] in featured
        v["bruce_pick"] = v["id"] in shortlist
    return {"default": _default_for(who), "keep_free_mb": E.KEEP_FREE_MB, "featured": featured, "engines": engines, "voices": out}


@app.get("/samples/{name}")
def sample(name: str, request: Request):
    vid = name[:-4] if name.endswith(".mp3") else ""
    path = os.path.join(SAMPLES, f"{vid}.mp3")
    if vid not in CAT or vid in _barred(_caller(request)) or not os.path.exists(path):
        raise HTTPException(404, "no sample for that voice")
    return FileResponse(path, media_type="audio/mpeg", headers={"Cache-Control": "public, max-age=86400"})


@app.post("/engines/{eid}/wake")
def engine_wake(eid: str):
    e = REG.engines.get(eid)
    if not e:
        raise HTTPException(404, "no such engine")
    t = time.time()
    ok, why = REG.wake(e)
    return {"ok": ok, "why": why, "wake_s": round(time.time() - t, 2), "status": REG.statuses()[eid]}


@app.post("/engines/{eid}/sleep")
def engine_sleep(eid: str):
    e = REG.engines.get(eid)
    if not e or e is KOKORO:
        raise HTTPException(404, "no such engine (Kokoro is always loaded)")
    with REG.wake_lock:
        if e.busy:
            raise HTTPException(409, "it's speaking right now")
        e.unload()
    return {"ok": True, "status": REG.statuses()[eid]}


class Speak(BaseModel):
    text: str
    voice: str | None = None
    speed: float = 1.0
    format: str = "mp3"
    stream: bool = False


@app.post("/speak")
def speak(b: Speak, request: Request):
    c = _caller(request)
    asked = _voice(b.voice, c)
    fmt = b.format.lower()
    _check(b.text, b.speed, fmt)
    e, ev, vid, why = plan(asked, c)
    if why:
        log.info("asked for %s, %s: answering in %s", asked, why, vid)
    if b.stream and fmt in STREAMABLE:
        return StreamingResponse(stream_out(e, ev, vid, b.text, b.speed, fmt), media_type=TYPES[fmt], headers=_headers(vid, asked, why, fmt))
    t0 = time.time()
    try:
        parts = list(audio(e, ev, b.text, b.speed, False))
    except ValueError as x:
        raise HTTPException(400, str(x))
    except Exception as x:  # noqa: BLE001
        log.exception("synthesis failed (voice=%s)", vid)
        raise HTTPException(502, f"the {e.label} engine failed: {type(x).__name__}")
    a = np.concatenate(parts) if parts else np.zeros(0, np.float32)
    data = whole(a, fmt)
    _note(t0, time.time(), len(b.text), len(a), vid, "whole")
    return Response(data, media_type=TYPES[fmt], headers=_headers(vid, asked, why, fmt) | {
        "X-Synth-Ms": str(round((time.time() - t0) * 1000)), "X-Audio-Seconds": f"{len(a) / SR:.2f}"})


class OpenAISpeech(BaseModel):
    input: str
    model: str | None = None
    voice: str | None = None
    response_format: str = "mp3"
    speed: float = 1.0


@app.post("/v1/audio/speech")
def openai_speech(b: OpenAISpeech, request: Request):
    fmt = b.response_format.lower()
    if fmt in ("opus", "aac"):
        raise HTTPException(400, "opus and aac aren't made here; use mp3, wav, pcm or flac")
    if fmt not in STREAMABLE:
        return speak(Speak(text=b.input, voice=b.voice, speed=b.speed, format=fmt), request)
    c = _caller(request)
    asked = _voice(b.voice, c)
    _check(b.input, b.speed, fmt)
    e, ev, vid, why = plan(asked, c)
    return StreamingResponse(stream_out(e, ev, vid, b.input, b.speed, fmt), media_type=TYPES[fmt], headers=_headers(vid, asked, why, fmt))


@app.exception_handler(HTTPException)
def _err(_req, e: HTTPException):
    return JSONResponse({"error": e.detail}, status_code=e.status_code)
