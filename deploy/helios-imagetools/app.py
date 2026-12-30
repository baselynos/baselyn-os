#!/usr/bin/env python3
"""Small LAN-only image service for Helios (GPU): background removal with BiRefNet via rembg.

Used by Bruce Works OS (Studio -> Image tools). Same shape as helios-whisper: one FastAPI app, a user systemd
unit, its own venv. Nothing is stored: the image comes in, the cut-out PNG goes back.
"""
import io
import logging
import os
import threading
import time
from typing import Optional

from fastapi import FastAPI, File, Form, HTTPException, UploadFile
from fastapi.responses import JSONResponse, Response
from PIL import Image, ImageOps

try:  # onnxruntime-gpu >= 1.21 can load the CUDA/cuDNN libraries shipped as pip packages (nvidia-*-cu12)
    import onnxruntime as ort
    if hasattr(ort, "preload_dlls"):
        ort.preload_dlls()
except Exception:  # pragma: no cover
    ort = None

from rembg import new_session, remove

logging.basicConfig(level=os.getenv("LOG_LEVEL", "INFO"), format="%(asctime)s %(levelname)s %(message)s")
log = logging.getLogger("helios-imagetools")

MODEL = os.getenv("IMAGETOOLS_MODEL", "birefnet-general")
MODELS = {"birefnet-general", "birefnet-general-lite", "isnet-general-use", "u2net"}
MAX_UPLOAD_BYTES = int(float(os.getenv("MAX_UPLOAD_MB", "40")) * 1024 * 1024)
MAX_SIDE = int(os.getenv("MAX_SIDE", "4096"))
PRELOAD = os.getenv("IMAGETOOLS_PRELOAD", "true").strip().lower() in {"1", "true", "yes", "on"}

app = FastAPI(title="Baselyn GPU image tools", version="1.0")
_sessions: dict = {}
_lock = threading.Lock()


GPU_MEM_GB = float(os.getenv("GPU_MEM_GB", "16"))


def providers():
    have = ort.get_available_providers() if ort else []
    return [p for p in ("CUDAExecutionProvider", "CPUExecutionProvider") if p in have] or ["CPUExecutionProvider"]


def provider_config():
    # Helios is shared (Whisper, ComfyUI): cap onnxruntime's CUDA memory pool and grow it only as needed.
    # BiRefNet peaks around 10-14 GB for a second; every run hands that back afterwards (see session()).
    cuda = {"device_id": 0, "gpu_mem_limit": int(GPU_MEM_GB * 1024 ** 3), "arena_extend_strategy": "kSameAsRequested", "cudnn_conv_algo_search": "HEURISTIC"}
    return [("CUDAExecutionProvider", cuda) if p == "CUDAExecutionProvider" else p for p in providers()]


def session(name: str):
    with _lock:
        if name not in _sessions:
            t = time.time()
            log.info("loading %s on %s", name, providers())
            sess = new_session(name, providers=provider_config())
            if ort and hasattr(sess, "inner_session"):
                # give the GPU memory back after each image instead of holding the peak between jobs
                ro = ort.RunOptions()
                ro.add_run_config_entry("memory.enable_memory_arena_shrinkage", "gpu:0")
                run = sess.inner_session.run
                sess.inner_session.run = lambda names, feed, run_options=None: run(names, feed, ro)
            _sessions[name] = sess
            log.info("loaded %s in %.1fs", name, time.time() - t)
        return _sessions[name]


@app.on_event("startup")
def preload() -> None:
    if PRELOAD:
        threading.Thread(target=lambda: session(MODEL), daemon=True).start()


@app.get("/health")
def health():
    return {"ok": True, "model": MODEL, "providers": providers(), "loaded": sorted(_sessions), "gpu_mem_limit_gb": GPU_MEM_GB}


@app.post("/remove-bg")
async def remove_bg(file: UploadFile = File(...), model: str = Form(""), mask: str = Form("false")):
    data = await file.read(MAX_UPLOAD_BYTES + 1)
    if len(data) > MAX_UPLOAD_BYTES:
        raise HTTPException(413, f"image is over {MAX_UPLOAD_BYTES // (1024 * 1024)} MB")
    name = model if model in MODELS else MODEL
    try:
        img = ImageOps.exif_transpose(Image.open(io.BytesIO(data)))
    except Exception:
        raise HTTPException(400, "that isn't an image this service can read")
    if max(img.size) > MAX_SIDE:
        img.thumbnail((MAX_SIDE, MAX_SIDE))
    t = time.time()
    out = remove(img.convert("RGB"), session=session(name), only_mask=mask.lower() in {"1", "true", "yes"}, post_process_mask=True)
    buf = io.BytesIO()
    out.save(buf, format="PNG", optimize=False)
    ms = int((time.time() - t) * 1000)
    log.info("remove-bg %s %sx%s in %dms", name, img.width, img.height, ms)
    return Response(buf.getvalue(), media_type="image/png", headers={"x-model": name, "x-ms": str(ms), "x-device": providers()[0]})


@app.exception_handler(Exception)
async def boom(_req, exc):  # pragma: no cover
    log.exception("failed")
    return JSONResponse({"detail": str(exc)[:300]}, status_code=500)
