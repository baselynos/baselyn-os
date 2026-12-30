# The voice engines besides Kokoro, for voice-tts (app.py). Each sleeps until a request asks for one of its voices,
# wakes (loads) then, and goes back to sleep after a few idle minutes, so the graphics card stays free for Whisper and
# the image tools. Before waking one, the free graphics memory is checked: what's left after it loads must still cover
# the image tools' peak (TTS_KEEP_FREE_MB, measured 2026-11-07: a 2048 px cut-out takes 5.7 GB above idle). If it
# won't fit, another sleeping-ready engine is put to sleep first; if it still won't fit, the caller answers in Kokoro
# Heart and says so. Nothing here ever stops or slows Whisper or the image tools.
#   phonon               Gradium Phonon 31M English (Apache-2.0), on the CPU (no graphics memory), engines/phonon venv
#   orpheus-q4 / orpheus Canopy Labs Orpheus 3B (Apache-2.0 on Llama 3.2) through the laptop's Ollama, Q4_K_M / Q8_0
#                        GGUF, decoded with SNAC 24 kHz in this process
#   chatterbox-turbo /   Resemble AI Chatterbox Turbo (350M) and Chatterbox (500M), MIT, engines/chatterbox venv, the
#   chatterbox-original  language model in bf16
# Workers (phonon, chatterbox) are engines/worker.py in their own venv on 127.0.0.1; their logs go to logs/<engine>.log
# and never carry the words.
import http.client
import json
import logging
import os
import re
import subprocess
import threading
import time
import urllib.request

import numpy as np

log = logging.getLogger("voice-tts")
HERE = os.path.dirname(os.path.abspath(__file__))
KEEP_FREE_MB = int(os.environ.get("TTS_KEEP_FREE_MB", "6000"))
IDLE_S = int(os.environ.get("TTS_IDLE_S", "300"))
# engines that never sleep once awake (woken at start): Phonon by default, on the CPU, ~210 MB of RAM and no graphics memory
KEEP_AWAKE = {x for x in os.environ.get("TTS_KEEP_AWAKE", "phonon").split(",") if x}
OLLAMA = os.environ.get("TTS_OLLAMA", "http://127.0.0.1:11434")
SR = 24000
FRAME = 2048  # SNAC 24 kHz: samples per 7-token frame


def gpu_free_mb() -> int | None:
    try:
        out = subprocess.run(["nvidia-smi", "--query-gpu=memory.free", "--format=csv,noheader,nounits"],
                             capture_output=True, text=True, timeout=5).stdout.strip().splitlines()
        return int(out[0])
    except Exception:  # noqa: BLE001
        return None


class Engine:
    """One engine: asleep until asked for, then loaded until idle."""
    kind = "base"

    def __init__(self, id, label, license, device, need_mb, note=""):
        self.id, self.label, self.license, self.device, self.need_mb, self.note = id, label, license, device, need_mb, note
        self.loaded = False
        self.busy = 0
        self.last_used = 0.0
        self.last_wake_s: float | None = None
        self.error: str | None = None
        self.lock = threading.Lock()  # one synthesis at a time per engine

    # subclasses: installed(), _load(), _unload(), synth(text, voice, stream) -> iterator of float32 arrays at 24 kHz
    def installed(self) -> bool:
        return True

    def status(self, free: int | None, could_free: int) -> str:
        if not self.installed():
            return "off"
        if self.loaded:
            return "ready"
        if self.need_mb and (free is None or free + could_free - self.need_mb < KEEP_FREE_MB):
            return "no-room"
        return "asleep"

    def unload(self):
        if self.loaded:
            try:
                self._unload()
            finally:
                self.loaded = False
                log.info("%s asleep", self.id)


class Registry:
    def __init__(self, engines: list[Engine]):
        self.engines = {e.id: e for e in engines}
        self.wake_lock = threading.Lock()
        self._free_at = (0.0, None)
        threading.Thread(target=self._reaper, daemon=True).start()

    def free(self) -> int | None:
        at, v = self._free_at
        if time.time() - at > 2:
            v = gpu_free_mb()
            self._free_at = (time.time(), v)
        return v

    def _sleepers(self, but=None):
        """Loaded GPU engines nobody is using right now, longest idle first."""
        return sorted((e for e in self.engines.values() if e is not but and e.loaded and e.need_mb and not e.busy),
                      key=lambda e: e.last_used)

    def could_free(self, but=None) -> int:
        return sum(e.need_mb for e in self._sleepers(but))

    def statuses(self) -> dict:
        free = self.free()
        return {e.id: e.status(free, self.could_free(e)) for e in self.engines.values()}

    def wake(self, e: Engine) -> tuple[bool, str | None]:
        """Load `e` if it isn't, making room first. (ok, why not: "off" | "no-room" | "error")"""
        if e.loaded:
            e.last_used = time.time()
            return True, None
        if not e.installed():
            return False, "off"
        with self.wake_lock:
            if e.loaded:
                return True, None
            if e.need_mb:
                for other in [None, *self._sleepers(but=e)]:
                    if other:
                        log.info("putting %s to sleep to make room for %s", other.id, e.id)
                        other.unload()
                        time.sleep(1.5)
                    free = gpu_free_mb()
                    if free is not None and free - e.need_mb >= KEEP_FREE_MB:
                        break
                else:
                    log.info("%s: no room (free %s MB, needs %s, keeps %s free)", e.id, gpu_free_mb(), e.need_mb, KEEP_FREE_MB)
                    return False, "no-room"
            t = time.time()
            try:
                e._load()
            except Exception as x:  # noqa: BLE001
                e.error = f"{type(x).__name__}: {str(x)[:200]}"
                log.exception("%s failed to wake", e.id)
                try:
                    e._unload()
                except Exception:  # noqa: BLE001
                    pass
                return False, "error"
            e.loaded, e.error, e.last_wake_s, e.last_used = True, None, round(time.time() - t, 1), time.time()
            self._free_at = (0.0, None)
            log.info("%s awake in %.1f s", e.id, e.last_wake_s)
            return True, None

    def _reaper(self):
        while True:
            time.sleep(20)
            for e in list(self.engines.values()):
                if e.loaded and not e.busy and e.kind != "kokoro" and e.id not in KEEP_AWAKE and time.time() - e.last_used > IDLE_S:
                    with self.wake_lock:
                        if e.loaded and not e.busy and time.time() - e.last_used > IDLE_S:
                            e.unload()


# ── workers in their own venv (phonon, chatterbox) ─────────────────────────────────────────────────────────────────
class WorkerEngine(Engine):
    kind = "worker"

    def __init__(self, *a, venv, port, cap_mb=0, **k):
        super().__init__(*a, **k)
        self.python = os.path.join(HERE, "engines", venv, ".venv", "bin", "python")
        self.port, self.cap_mb, self.proc = port, cap_mb, None

    def installed(self):
        return os.path.exists(self.python)

    def _load(self):
        env = {**os.environ, "HF_HUB_OFFLINE": "1", "TQDM_DISABLE": "1", "PYTHONWARNINGS": "ignore",
               "PYTORCH_CUDA_ALLOC_CONF": "expandable_segments:True", "WORKER_GPU_MB": str(self.cap_mb)}
        os.makedirs(os.path.join(HERE, "logs"), exist_ok=True)
        out = open(os.path.join(HERE, "logs", f"{self.id}.log"), "ab")
        self.proc = subprocess.Popen([self.python, "-I", os.path.join(HERE, "engines", "worker.py"), self.id, str(self.port)],
                                     cwd=os.path.join(HERE, "engines"), env=env, stdout=out, stderr=out, stdin=subprocess.DEVNULL)
        until = time.time() + 240
        while time.time() < until:
            if self.proc.poll() is not None:
                raise RuntimeError(f"the {self.id} worker stopped while starting (logs/{self.id}.log)")
            try:
                c = http.client.HTTPConnection("127.0.0.1", self.port, timeout=2)
                c.request("GET", "/health")
                if c.getresponse().status == 200:
                    return
            except OSError:
                pass
            time.sleep(0.3)
        raise TimeoutError(f"the {self.id} worker didn't start in 240 s")

    def _unload(self):
        if self.proc and self.proc.poll() is None:
            self.proc.terminate()
            try:
                self.proc.wait(10)
            except subprocess.TimeoutExpired:
                self.proc.kill()
        self.proc = None

    def synth(self, text, voice, stream=False):
        if self.proc is None or self.proc.poll() is not None:
            self.loaded = False
            raise RuntimeError(f"the {self.id} worker isn't running")
        c = http.client.HTTPConnection("127.0.0.1", self.port, timeout=300)
        c.request("POST", "/synth", json.dumps({"text": text, "voice": voice}), {"content-type": "application/json"})
        r = c.getresponse()
        if r.status != 200:
            raise RuntimeError(json.loads(r.read() or b"{}").get("error", f"HTTP {r.status}"))
        rest = b""
        while True:
            b = r.read1(65536)
            if not b:
                break
            b = rest + b
            n = len(b) // 4 * 4
            rest = b[n:]
            if n:
                yield np.frombuffer(b[:n], dtype="<f4").copy()


# ── Orpheus through Ollama, decoded here with SNAC ──────────────────────────────────────────────────────────────────
_snac = {"model": None, "users": 0}
_snac_lock = threading.Lock()


def _snac_get():
    with _snac_lock:
        if _snac["model"] is None:
            from snac import SNAC
            _snac["model"] = SNAC.from_pretrained("hubertsiuzdak/snac_24khz").eval().to("cuda")
        return _snac["model"]


def _snac_drop():
    with _snac_lock:
        if _snac["model"] is not None:
            import torch
            _snac["model"] = None
            torch.cuda.empty_cache()


def _decode(codes: list[int]) -> np.ndarray:
    import torch
    n = len(codes) // 7
    if n == 0:
        return np.zeros(0, np.float32)
    f = np.array(codes[: n * 7]).reshape(n, 7)
    dev = "cuda"
    c0 = torch.tensor(f[:, 0]).unsqueeze(0).to(dev)
    c1 = torch.tensor(f[:, [1, 4]].reshape(-1)).unsqueeze(0).to(dev)
    c2 = torch.tensor(f[:, [2, 3, 5, 6]].reshape(-1)).unsqueeze(0).to(dev)
    with torch.inference_mode():
        return _snac_get().decode([c0, c1, c2]).squeeze().float().cpu().numpy().astype(np.float32)


class OrpheusEngine(Engine):
    kind = "ollama"
    VOICES = ["tara", "leah", "jess", "leo", "dan", "mia", "zac", "zoe"]

    def __init__(self, *a, model, **k):
        super().__init__(*a, **k)
        self.model = model
        self._installed = None

    def installed(self):
        if self._installed is None or time.time() - self._installed[0] > 60:
            try:
                with urllib.request.urlopen(f"{OLLAMA}/api/tags", timeout=3) as r:
                    names = {m["name"] for m in json.load(r).get("models", [])}
                self._installed = (time.time(), f"{self.model}:latest" in names or self.model in names)
            except Exception:  # noqa: BLE001
                self._installed = (time.time(), False)
        return self._installed[1]

    def _post(self, body, timeout=300):
        req = urllib.request.Request(f"{OLLAMA}/api/generate", json.dumps(body).encode(), {"content-type": "application/json"})
        return urllib.request.urlopen(req, timeout=timeout)

    def _load(self):
        with self._post({"model": self.model, "keep_alive": f"{IDLE_S + 120}s"}) as r:
            r.read()
        # a short line, so the first real request doesn't pay for the first generation and decode (~5 s on the 3080)
        for _ in self.synth("Ready when you are.", "tara", stream=True):
            pass

    def _unload(self):
        try:
            with self._post({"model": self.model, "keep_alive": 0}, timeout=30) as r:
                r.read()
        finally:
            others = any(isinstance(e, OrpheusEngine) and e is not self and e.loaded for e in REG.engines.values())
            if not others:
                _snac_drop()

    def _tokens(self, voice, text):
        prompt = f"<custom_token_3><|begin_of_text|>{voice}: {text}<|eot_id|><custom_token_4><custom_token_5><custom_token_1>"
        body = {"model": self.model, "prompt": prompt, "raw": True, "stream": True, "keep_alive": f"{IDLE_S + 120}s",
                "options": {"temperature": 0.6, "top_p": 0.9, "repeat_penalty": 1.1, "num_ctx": 4096,
                            "num_predict": min(3800, 9 * len(text) + 300)}}
        with self._post(body) as r:
            for line in r:
                d = json.loads(line)
                for m in re.finditer(r"<custom_token_(\d+)>", d.get("response", "")):
                    yield int(m.group(1))
                if d.get("done"):
                    return

    def synth(self, text, voice, stream=False):
        if voice not in self.VOICES:
            raise ValueError(f"unknown voice {voice!r}")
        codes, sent = [], 0
        for n in self._tokens(voice, text):
            code = n - 10 - ((len(codes) % 7) * 4096)
            if not 0 <= code < 4096:
                continue
            codes.append(code)
            if not stream:
                continue
            # streaming: each frame is decoded with one frame before it and two after it, so the joins don't click;
            # the first frame goes as soon as it can, later ones four at a time
            nf = len(codes) // 7
            ready = nf - 2
            if ready - sent >= (1 if sent == 0 else 4):
                yield self._frames(codes, sent, ready, nf)
                sent = ready
        nf = len(codes) // 7
        if nf > sent:
            yield self._frames(codes, sent, nf, nf) if stream else _decode(codes)

    @staticmethod
    def _frames(codes, a, b, nf):
        ws, we = max(0, a - 1), min(nf, b + 2)
        audio = _decode(codes[ws * 7: we * 7])
        return audio[(a - ws) * FRAME: (b - ws) * FRAME]


REG: Registry  # set by app.py
