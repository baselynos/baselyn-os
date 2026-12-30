# voice-tts

Local text to speech on a GPU machine on the home network (built on an RTX 3080 Laptop 16 GB, 31 GB RAM), next to `whisper-stt`
(:8765) and `image-tools` (:8766). One service, several engines, 85 voices. Voice mode in the OS reads Crew replies with
it (config `speech.url`, `server/speech.ts`), and another agent or a phone agent can use it instead of Microsoft Edge's
online voice.

## Engines and what they cost (measured 2026-11-07 by `measure.py`, beside Whisper and the image tools)

| Engine | Voices | License | Graphics memory | Wake-up | First sound (awake) | Speed |
|---|---|---|---|---|---|---|
| Kokoro-82M (hexgrad) | 31 (American, British, Spanish) | Apache-2.0 | ~0.85 GB, always loaded | never sleeps | 0.1 s | ~50× real time |
| Phonon 31M English (Gradium) | 37 (American, British, 12 characters) | Apache-2.0 | none: runs on the CPU | 0.6 s | 0.07 s | ~13× |
| Orpheus 3B, Q4 (Canopy Labs, through Ollama) | 8 | Apache-2.0, built on Llama 3.2 (Meta's terms) | 3.1 GB | 4 s | 0.33 s | 1.4× |
| Chatterbox Turbo (Resemble AI) | 4 (its own, Heart / Michael / George copied from Kokoro) | MIT, adds an inaudible watermark | 2.1 GB | 14 s | 1.7 s | 2.7× |
| Chatterbox (Resemble AI) | 2 (its own, Heart copied) | MIT, adds an inaudible watermark | 2.3 GB | 14 s | 2.3 s | 1.6× |
| Orpheus 3B, Q8 | 3 | as Q4 | 4.35 GB | 32 s cold (trial) | 0.25 s | 1.05× |

- Kokoro is always loaded, and so are Phonon (~210 MB of RAM, no graphics memory) and, since 2026-12-25, Chatterbox Turbo
  (for Heart With Feeling, below): `TTS_KEEP_AWAKE` in the unit, default `phonon`, names the engines woken at start and not
  put to sleep for being idle. A kept-awake engine still gives its room up when another one is asked for. Every other engine **sleeps until one of its voices is asked for**, wakes then (the
  wake-up time is added to that first answer), and sleeps again after `TTS_IDLE_S` (300 s) unused.
- **The picker's shortlist is `featured.json`**. It shows 22 voices, Phonon's 12
  first, then Kokoro's 6 (Heart the default) with Heart With Feeling beside Heart, Orpheus Tara (Q4), Chatterbox Turbo's and Chatterbox's own voices. `/voices`
  marks them `featured` and lists them in order; the OS shows only those (and a person's pick if it's another). Every other
  voice stays installed, with its sample, and works by id. To add one back, put its id in the file; no restart.
- **The graphics card stays free for Whisper and the image tools.** Before an engine wakes, the free memory is checked:
  what's left after it loads must still cover the image tools' peak, `TTS_KEEP_FREE_MB` (6000: a 2048 px cut-out takes
  5.7 GB above idle, measured 2026-11-07). If it won't fit, another awake engine that isn't speaking is put to sleep first;
  if it still won't fit, the answer is read in Kokoro Heart and says so (`X-Fallback: no-room`). With Whisper and the image
  tools loaded, that's always the case for the full Orpheus (4.35 GB): it shows as "no room" and reads in Heart. The others fit one at a time.
- **Heart With Feeling** (`cbt_heart`) is Chatterbox Turbo reading in a copy of Heart. Turbo hears a passage as a whole and picks its own pauses,
  breaths and laughs, so app.py gives it whole thoughts: up to 400 characters, a streamed answer's first piece 100 to 170.
  A written laugh or sigh ("haha", "lol", "*sighs*", 😂) becomes the cue it acts on (`saying.cues`), and names it says
  wrong are respelled (`pronounce.json`, `chatterbox-turbo`). It speaks about 2 to 2.7 times faster than real time, so the
  first words come after 2 to 3 seconds. Any voice with ~12 s of clean sound can be copied the same way; copy a real person
  only with their OK.
- Chatterbox runs its language model in bf16 (under autocast), which keeps the original under ~2.4 GB (3.1 GB in fp32).
  Its workers cap PyTorch at `WORKER_GPU_MB` once loaded.
- **Heart is turned up** (`LEVEL_DB` in `app.py`, 2026-12-24): she came out near -26 LUFS with 0.3 s of quiet first; now about -19, peaks held under -1.5 dB, and she starts in 0.05 s. A fixed amount, so the pieces of one reply match. Other voices are as they were.
- Speed (0.5–2×) works on Kokoro voices; the others read at their own pace.

## API (port 8767; no key; 127.0.0.1 by default)

```
GET  /health               {"ok", "device", "loaded", "voices", "default_voice", "vram_mb", "engines": {id: ready|asleep|no-room|off},
                            "keep_free_mb", "idle_s", "recent"}
GET  /voices               {"default", "featured": [ids in order], "engines": [{"id","label","license","device","need_mb","status",
                            "last_wake_s","error","always_on"}], "voices": [{"id","name","engine","engine_label","accent","gender",
                            "grade","note","license","status","speed_ok","always_on","featured","sample",
                            "stats": {"wake_s","first_s","x_realtime","vram_mb","device","measured"}}]}
GET  /samples/<voice>.mp3  that voice reading the ~25 s sample script (samples-script.txt; Spanish voices samples-script-es.txt)
POST /speak                {"text", "voice"?, "speed"?, "format"? mp3|wav|pcm|mulaw|flac, "stream"? bool}
                           headers: X-Voice (the voice used), X-Voice-Asked + X-Fallback (no-room|error|off) when Heart stood in,
                           X-Synth-Ms, X-Audio-Seconds (whole answers)
POST /v1/audio/speech      OpenAI-compatible {"model","input","voice","response_format","speed"}; streamed
POST /engines/<id>/wake    load an engine now: {"ok","why","wake_s","status"}
POST /engines/<id>/sleep   unload it now (409 while it's speaking)
```

- Voice ids: Kokoro's own (`af_heart`, `bm_george`…), `ph_<name>` (Phonon), `or4_<name>` / `or_<name>` (Orpheus Q4 / Q8:
  tara, leah, jess, leo, dan, mia, zac, zoe), `cbt_<own|heart|michael|george>` (Chatterbox Turbo), `cbo_<own|heart>` (Chatterbox).
- Formats: `mp3` 24 kHz mono 96 kbps; `wav`/`flac` 24 kHz 16-bit; `pcm` raw s16le 24 kHz (OpenAI's `pcm`); **`mulaw` raw
  G.711 8 kHz: what a Twilio Media Stream takes**, so a phone relay can forward the chunks as they come. `stream: true` sends
  audio sentence by sentence (Orpheus a few frames at a time). For a phone, Kokoro or Phonon: first sound in ~0.1 s.
- OpenAI voice names map to Kokoro ones (alloy, nova, echo, onyx, fable, shimmer…); any voice id above works there too.
- Logs carry lengths, timings and voice ids, never the words. Each worker's own log is `logs/<engine>.log`.

## Files on the laptop (`~/services/voice-tts`)

| | |
|---|---|
| `app.py` | the service: Kokoro, the text pieces, the audio formats, the routes |
| `saying.py` | shorthand and symbols as a person says them (`~3 min`, `$25K`, `9:30 PM`, `12-26`, `25% → 40%`, an email address), before any English voice reads them; `python3 saying.py` runs its own checks |
| `pronounce.json` | words an engine says wrong, with their phonemes; read again on each request, so names of a house's own go in its live file and need no restart |
| `engines.py` | the sleeping engines: room check, wake / sleep, the idle reaper, Orpheus through Ollama + SNAC |
| `engines/worker.py` | one Phonon or Chatterbox worker in its own venv on 127.0.0.1 (ports 18771–18773) |
| `engines/phonon/` | Phonon's venv (`ptts` 0.6.0, CPU) and `voices.json` (accent and gender of each catalog voice) |
| `engines/chatterbox/` | Chatterbox's venv (chatterbox-tts 0.1.7, torch 2.6, `setuptools<81` for the watermarker) and `refs/` (Kokoro's own Heart, Michael and George, 12–13 s each: what the copies are copied from) |
| `samples/voices/<id>.mp3` | every voice's sample; `samples/script.txt`, `script-es.txt` |
| `stats.json` | the numbers `/voices` shows, written by `measure.py` |
| `featured.json` | the picker's shortlist, in order (`{"voices": [ids]}`); no file = every voice |
| `measure.py` | `python3 measure.py [engine…] [--samples] [--force]`: wakes each engine that fits, times its wake-up, first sound and speed per voice, and writes `stats.json`; `--samples` renders missing samples (`--force` all) |
| `ttfa.py` | time to first audio for three lengths and three formats |

Orpheus' models live in the laptop's Ollama (`hf.co/isaiahbjork/orpheus-3b-0.1-ft-Q4_K_M-GGUF`, `hf.co/PkmX/orpheus-3b-0.1-ft-Q8_0-GGUF`, 6.4 GB).
`app.py.bak-20261107-before-engines` is the Kokoro-only service.

## Install (as user bruce, no sudo)

```bash
cd ~/services/voice-tts
uv venv --python /usr/bin/python3.12 .venv
uv pip install --python .venv/bin/python torch --index-url https://download.pytorch.org/whl/cu128
uv pip install --python .venv/bin/python "kokoro>=0.9.4" "misaki[en]>=0.9.4" soundfile fastapi "uvicorn[standard]" lameenc soxr numpy snac \
  https://github.com/explosion/spacy-models/releases/download/en_core_web_sm-3.8.0/en_core_web_sm-3.8.0-py3-none-any.whl
HF_XET_HIGH_PERFORMANCE=1 .venv/bin/python -c 'from huggingface_hub import snapshot_download as s; s("hexgrad/Kokoro-82M", allow_patterns=["config.json","kokoro-v1_0.pth","voices/a*.pt","voices/b*.pt","voices/e*.pt"]); s("hubertsiuzdak/snac_24khz")'
(cd engines/phonon && uv venv --python /usr/bin/python3.12 .venv && uv pip install --python .venv/bin/python ptts)
(cd engines/chatterbox && uv venv --python /usr/bin/python3.12 .venv && uv pip install --python .venv/bin/python chatterbox-tts "setuptools<81")
ollama pull hf.co/isaiahbjork/orpheus-3b-0.1-ft-Q4_K_M-GGUF && ollama pull hf.co/PkmX/orpheus-3b-0.1-ft-Q8_0-GGUF
cp voice-tts.service ~/.config/systemd/user/ && systemctl --user daemon-reload && systemctl --user enable --now voice-tts
python3 measure.py --samples
```

The unit runs with `HF_HUB_OFFLINE=1`, so the models must be downloaded first (the commands above, and one wake of each
engine with the hub online for Phonon's and Chatterbox's own downloads). Disk: Kokoro venv 6.5 GB, Chatterbox venv 5.9 GB,
Phonon venv < 0.1 GB, models ~8 GB.

## Using another computer

This service has no authentication. Keep it on loopback unless you have restricted access to the intended clients. If you use a private network, check the firewall first. Bind the service to the private interface and set `"speech": { "url": "http://<gpu-box>:8767" }` in the OS configuration. Restart the services and check Settings → Voice.
