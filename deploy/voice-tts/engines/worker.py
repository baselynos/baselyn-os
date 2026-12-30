# One voice engine in its own process and its own venv, for voice-tts (app.py starts it when a voice of its is asked
# for, and stops it after a few idle minutes). Listens on 127.0.0.1 only.
#   GET  /health  {"ok", "engine", "sr", "device", "vram_mb"}
#   POST /synth   {"text", "voice"} -> chunked raw float32 little-endian mono PCM at `sr` (X-Sample-Rate header)
# Engines: phonon (Gradium Phonon 31M English, Apache-2.0, CPU), chatterbox-turbo / chatterbox-original (Resemble AI,
# MIT, GPU; the language model in bf16 under autocast, which keeps the original under ~3 GB). Prints nothing about the
# words it's given.
# usage: <engine venv>/bin/python -I worker.py ENGINE PORT
import json
import os
import sys
import time
from http.server import BaseHTTPRequestHandler, HTTPServer

os.environ.setdefault("TQDM_DISABLE", "1")
os.environ.setdefault("HF_HUB_DISABLE_TELEMETRY", "1")
import numpy as np  # noqa: E402

ENGINE, PORT = sys.argv[1], int(sys.argv[2])
HERE = os.path.dirname(os.path.abspath(__file__))
t0 = time.time()

if ENGINE == "phonon":
    import ptts
    ptts.set_num_threads(int(os.environ.get("PHONON_THREADS", "4")))
    tts = ptts.TTS("hf://gradium/phonon-31m-en", lang="en", quant=os.environ.get("PHONON_QUANT", "q8"))
    SR, DEVICE = tts.sample_rate, "cpu"
    NAMES = {}  # slug -> catalog name
    for v in json.load(open(os.path.join(HERE, "phonon", "voices.json"))):
        NAMES[v["slug"]] = v["name"]

    def synth(text, voice):
        name = NAMES.get(voice)
        if not name:
            raise ValueError(f"unknown voice {voice!r}")
        for ch in tts.stream(text, voice=name):
            yield np.asarray(ch, dtype=np.float32).reshape(-1)

    def vram():
        return 0

    for _ in synth("Ready.", "harper" if "harper" in NAMES else next(iter(NAMES))):  # warm-up
        pass

elif ENGINE in ("chatterbox-turbo", "chatterbox-original"):
    import torch
    if ENGINE == "chatterbox-turbo":
        from chatterbox.tts_turbo import ChatterboxTurboTTS as Model
    else:
        from chatterbox.tts import ChatterboxTTS as Model
    model = Model.from_pretrained(device="cuda")
    model.t3.to(torch.bfloat16)
    torch.cuda.empty_cache()
    # loading is fp32 (its peak is in the engine's need_mb); from here on PyTorch may hold no more than WORKER_GPU_MB
    cap = float(os.environ.get("WORKER_GPU_MB", "0"))
    if cap:
        torch.cuda.set_per_process_memory_fraction(min(1.0, cap * 2**20 / torch.cuda.get_device_properties(0).total_memory))
    SR, DEVICE = model.sr, "cuda"
    REFS = {"heart": "ref-af_heart.wav", "george": "ref-bm_george.wav", "michael": "ref-am_michael.wav"}
    CONDS = {"own": model.conds}  # the model's own voice; a copied one is worked out once, on first use

    def conds(voice):
        if voice not in CONDS:
            if voice not in REFS:
                raise ValueError(f"unknown voice {voice!r}")
            with torch.inference_mode(), torch.autocast("cuda", dtype=torch.bfloat16):
                model.prepare_conditionals(os.path.join(HERE, "chatterbox", "refs", REFS[voice]))
            CONDS[voice] = model.conds
        return CONDS[voice]

    def synth(text, voice):
        model.conds = conds(voice)
        with torch.inference_mode(), torch.autocast("cuda", dtype=torch.bfloat16):
            w = model.generate(text)
        yield w.squeeze().float().cpu().numpy().astype(np.float32)

    def vram():
        return round(torch.cuda.memory_reserved() / 2**20)

    for _ in synth("Ready.", "own"):  # warm-up: the first run builds the CUDA kernels
        pass
    torch.cuda.empty_cache()
else:
    sys.exit(f"unknown engine {ENGINE}")

LOAD_S = round(time.time() - t0, 2)


class H(BaseHTTPRequestHandler):
    def log_message(self, *a):  # no request lines in the log
        pass

    def _json(self, code, obj):
        b = json.dumps(obj).encode()
        self.send_response(code)
        self.send_header("content-type", "application/json")
        self.send_header("content-length", str(len(b)))
        self.end_headers()
        self.wfile.write(b)

    def do_GET(self):
        if self.path == "/health":
            return self._json(200, {"ok": True, "engine": ENGINE, "sr": SR, "device": DEVICE, "vram_mb": vram(), "load_s": LOAD_S})
        self._json(404, {"error": "not found"})

    def do_POST(self):
        if self.path != "/synth":
            return self._json(404, {"error": "not found"})
        try:
            b = json.loads(self.rfile.read(int(self.headers.get("content-length", "0"))) or b"{}")
            text, voice = str(b.get("text", "")).strip(), str(b.get("voice", ""))
            if not text:
                return self._json(400, {"error": "no text"})
            gen = synth(text, voice)
            first = next(gen)  # an unknown voice or a failure shows up here, before any audio is sent
        except ValueError as e:
            return self._json(400, {"error": str(e)})
        except Exception as e:  # noqa: BLE001
            return self._json(500, {"error": f"{type(e).__name__}: {str(e)[:200]}"})
        self.send_response(200)
        self.send_header("content-type", "application/octet-stream")
        self.send_header("x-sample-rate", str(SR))
        self.send_header("transfer-encoding", "chunked")
        self.end_headers()
        try:
            for a in _chain(first, gen):
                data = a.astype("<f4").tobytes()
                if data:
                    self.wfile.write(f"{len(data):x}\r\n".encode() + data + b"\r\n")
            self.wfile.write(b"0\r\n\r\n")
        except (BrokenPipeError, ConnectionResetError):
            pass


def _chain(first, rest):
    yield first
    yield from rest


print(json.dumps({"engine": ENGINE, "ready": True, "load_s": LOAD_S, "sr": SR}), flush=True)
HTTPServer(("127.0.0.1", PORT), H).serve_forever()
