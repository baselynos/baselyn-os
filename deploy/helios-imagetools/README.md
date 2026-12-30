# helios-imagetools

Background removal (BiRefNet via rembg) on a GPU machine (built on an RTX 3090 Ti), for Studio → Image tools. Same shape as
helios-whisper: one FastAPI app, its own venv, a **user** systemd unit (no sudo). LAN-only, stores nothing.
Installed 2026-09-28. The OS reaches it at `studio.imageToolsUrl` (http://<gpu-box>:8766).

```
# on the GPU machine (ssh in as your own user)
mkdir -p ~/services/helios-imagetools && cp app.py ~/services/helios-imagetools/
cd ~/services/helios-imagetools && python3 -m venv .venv
.venv/bin/pip install fastapi "uvicorn[standard]" python-multipart pillow "rembg[gpu]" "onnxruntime-gpu==1.22.0" \
  nvidia-cudnn-cu12 nvidia-cublas-cu12 nvidia-cuda-runtime-cu12 nvidia-cufft-cu12 nvidia-curand-cu12 nvidia-cuda-nvrtc-cu12
cp helios-imagetools.service ~/.config/systemd/user/ && systemctl --user daemon-reload && systemctl --user enable --now helios-imagetools
curl -s http://<gpu-box>:8766/health
```

- `onnxruntime-gpu` is pinned to **1.22** (built for CUDA 12, matching the pip CUDA/cuDNN libraries). 1.30+ wants CUDA 13
  libraries and silently falls back to CPU without them.
- The model (~1 GB) downloads to `~/.rembg/models/` on first start.
- GPU memory: BiRefNet peaks around 10–14 GB for about a second. `GPU_MEM_GB=16` caps the pool, and every run
  returns it (`memory.enable_memory_arena_shrinkage`), so between jobs it holds ~1.5 GB (Whisper holds ~4 GB).
  A 5–8 GB cap is too small for BiRefNet at full resolution.
- **A card shared with other services: use the half-precision models** (2026-12-25). Full BiRefNet fails with an `AllocateRaw`
  error once less than about 10 GB is free. The fp16 files need about 5.4 GB at the peak and hold about 0.8 GB between jobs; the
  cutouts matched the full model's on 99.9% of pixels. No code change: put them in a models folder of their own and point the
  service at it. Both are MIT, from onnx-community on Hugging Face (`onnx/model_fp16.onnx` of each):
  ```
  ~/.rembg-half/models/birefnet-general/birefnet-general.onnx             # BiRefNet-ONNX, sha256 3654c741… (490 MB)
  ~/.rembg-half/models/birefnet-general-lite/birefnet-general-lite.onnx   # BiRefNet_lite-ONNX, sha256 d39b897c… (115 MB)
  Environment=REMBG_HOME=%h/.rembg-half
  Environment=GPU_MEM_GB=6
  ```
  Undo: take `REMBG_HOME` out and put `GPU_MEM_GB` back; the full model is still in `~/.rembg/models/`.
- Measured: 0.7–1.5 s per image (1800 px) on CUDA; 0.8–1.4 s with the half-precision model.
