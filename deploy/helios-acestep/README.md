# helios-acestep

Song generation for Studio → Songs: [ACE-Step 1.5](https://github.com/ACE-Step/ACE-Step-1.5) (MIT) on a GPU
machine (built on an RTX 3090 Ti). The project's own REST API (`acestep-api`), its own uv venv, a **user** systemd unit (no sudo). The OS
reaches it at `studio.songsUrl` (http://<gpu-box>:8001) with the bearer `ACESTEP_API_KEY` from its env file
(server/songs.ts). Installed 2026-10-11 from commit `ca1e85f`.

```
# on the GPU machine, as your own user
git clone --depth 1 https://github.com/ACE-Step/ACE-Step-1.5.git ~/services/helios-acestep
python3 -m venv ~/.local/share/uv-tool && ~/.local/share/uv-tool/bin/pip install -U uv
cd ~/services/helios-acestep && ~/.local/share/uv-tool/bin/uv sync          # ~7.6 GB: torch 2.10 + CUDA 12.8 wheels
install -m 600 /dev/null .env && cat env.example > .env                   # then put a long random value in ACESTEP_API_KEY
cp helios-acestep.service ~/.config/systemd/user/ && systemctl --user daemon-reload && systemctl --user enable --now helios-acestep
journalctl --user -u helios-acestep -f                                    # the first start downloads the models (several GB)
curl -s http://<gpu-box>:8001/health
```

- **Key:** the API has training and file-path endpoints, so it never runs open on the LAN. `ACESTEP_API_KEY` is set in
  Helios' `.env` and the same value is `ACESTEP_API_KEY` in Mira's `~/.config/bruce-works-os/env`. Never print it.
- **Models** download to `~/services/helios-acestep/checkpoints/` on first start: the turbo DiT (~4.7 GB), the 1.7B LM,
  the VAE and the text encoder. `HF_XET_HIGH_PERFORMANCE=1` matters: without it Hugging Face gave ~0.5 MB/s per file
  (hours); with it ~13 MB/s.
- **Shared GPU:** Whisper (~4 GB) and the image tools (~1.5 GB, peaks 10–14 GB for a second) live on the same card,
  and Ollama loads models on demand. `ACESTEP_OFFLOAD_TO_CPU` parks ACE-Step in system RAM between songs (a few
  seconds to bring back), and the LM uses plain PyTorch (`pt`) so nothing reserves a slice of the card up front.
- **Stock ACE-Step, no patches.** The OS never uses ACE-Step's own "describe a song" writer (`sample_query`): its small
  LM wrote off-topic lyrics in random languages, and it let its own guesses replace the length, tempo and key. A
  description is written out by a helper on the owner's plans (Codex by default) and sent as a style and lyrics.
- **Updating:** `git pull && uv sync` in the folder, then `systemctl --user restart helios-acestep`. Check
  `docs/en/API.md` for changes to `/release_task`, `/query_result` and `/v1/audio` before updating.
- **Rights:** the outputs are the owner's to use (MIT, no usage restriction), but a song can still come out close to
  an existing one. Don't ask it for a named artist's voice or a real song's melody.
