// A made-up Studio for the Studio, Songs, Video, Motion and Voice phone pages: what Studio would have filed in the
// Library, with the words each was made from (data/library-meta.json), and the Songs screen's own list
// (data/songs/jobs.json). The pictures are flat colour squares made on the spot; the clips and sounds are a few
// made-up bytes. The two engine addresses are a closed port: they only make the areas exist, and nothing calls them.
import "../clock-on.ts"; // (first: its made-up times are on the test clock, test/clock.ts)
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import sharp from "sharp";
import type { Demo } from "./demo.ts";
import { put, square } from "./library.ts";

const NOW = Date.now(), H = 3_600_000, DAY = 24 * H;
const at = (ago: number) => new Date(NOW - ago).toISOString();
export const FAKE_KEY = "sk-ant-api03-MADEUPmadeupMADEUPmadeup0000";
export const PLATE = "Inbox/Studio/2026-11-26_honey-loaf-plate-1024x1024__studio.png";
export const BOARD = "~harbor-street-bakery/Images/2026-11-24_menu-board__studio.png";
const song = (id: string, more: object) => ({ id, by: "owner", title: "", mode: "custom", description: "", style: "", lyrics: "", instrumental: false, seconds: 60, bpm: null, key: "",
  timeSignature: "4", language: "en", takes: 1, format: "mp3", seed: null, think: true, saveTo: "Inbox/Studio/Songs", status: "done", writer: null, taskId: null, queuePosition: null,
  createdAt: at(DAY), startedAt: at(DAY), endedAt: at(DAY), error: null, outputs: [], model: null, lm: null, ...more });

export const demo: Demo = {
  config(cfg, box) {
    cfg.hermes = { api: "", profiles: [{ id: "default", name: "Juno" }, { id: "tomas", name: "Tomas" }] };
    cfg.library.inboxes = ["Alex"];
    cfg.projects = { roots: [{ path: join(box.dir, "clients"), kind: "client" }] };
  },
  env: () => ({ BWOS_SONGS_URL: "http://127.0.0.1:9", BWOS_COMFY_URL: "http://127.0.0.1:9", BWOS_PREVIEWS: "off" }),
  async seed(box) {
    const lib = (path: string) => join(box.library, path), meta: Record<string, object> = {};
    const filed = (path: string, body: string | Buffer, ago: number, about: object) => { put(lib(path), body, ago); meta[path] = { agent: "studio", createdAt: at(ago), ...about }; };
    // pictures
    filed(PLATE, await square("#f5b301"), 2 * H, { prompt: `A honey loaf on a bone-white plate by a front window, morning light. Never print ${FAKE_KEY}.`, preset: "none", aspect: "1:1", jobId: "a1" });
    filed("Inbox/Tomas/2026-11-25_window-sign__tomas.png", await square("#c0392b"), 26 * H, { prompt: "A hand-painted sign for a bakery window", aspect: "16:9", agent: "tomas", tool: "google (antigravity)", tags: ["sign"] });
    for (let n = 1; n <= 62; n++) filed(`Inbox/Studio/Studies/2026-11-10_loaf-study-${String(n).padStart(2, "0")}__studio.png`, await square(`hsl(${n * 5}, 60%, 50%)`, 16), 15 * DAY + n * H, { prompt: `Loaf study ${n}, flat colour`, aspect: "1:1" });
    put(lib("Inbox/Alex/Counter photo.png"), await square("#555555"), H); // a photo, not made from a prompt: the Library's, not Studio's
    put(join(box.dir, "clients", "Harbor Street Bakery", "Assets", "Images", "2026-11-24_menu-board__studio.png"), await square("#2e86c1"), 50 * H);
    meta[BOARD] = { prompt: "A chalk menu board with three plates", aspect: "9:16", agent: "studio", createdAt: at(50 * H) };
    // a motion film and its poster, filed together
    const film = { prompt: "An opening hours card that slides in from the left", aspect: "16:9", jobId: "ab12cd34/v2", engine: "remotion", note: "make the yellow bar thinner" };
    filed("Inbox/Studio/Motion/2026-11-23_opening-hours-card-v2__motion.mp4", Buffer.from("made-up film"), 3 * DAY, film);
    filed("Inbox/Studio/Motion/2026-11-23_opening-hours-card-v2__motion.jpg", await sharp(await square("#111111")).jpeg().toBuffer(), 3 * DAY, film);
    // clips
    filed("Inbox/Studio/Video/2026-11-22_steam-rising-from-a-loaf__video.mp4", Buffer.from("made-up clip one"), 4 * DAY,
      { prompt: "Steam rising from a fresh loaf, slow push in", preset: "video:ltx", jobId: "video-1", model: "Sample Local", video: { model: "Sample Local", seconds: 5, audio: true, usd: 0 } });
    filed("Inbox/Studio/Video/2026-11-12_door-opens-at-seven__video.mp4", Buffer.from("made-up clip two"), 14 * DAY,
      { prompt: "The bakery door opens at seven, first light", preset: "video:sample", jobId: "video-2", model: "Sample Paid", video: { model: "Sample Paid", seconds: 8, audio: false, usd: 0.6 } });
    // voice takes
    filed("Inbox/Studio/Voice/2026-11-21_welcome-line__voice.mp3", Buffer.from("made-up take one"), 5 * DAY,
      { prompt: "Welcome to Harbor Street Bakery. The honey loaf is out at seven.", preset: "voice:eve", jobId: "tts-1" });
    filed("Inbox/Tomas/2026-11-20_closing-line__voice.mp3", Buffer.from("made-up take two"), 6 * DAY,
      { prompt: "We close at three today. See you tomorrow.", preset: "voice:af_heart", agent: "tomas", jobId: "tts-2" });
    for (let n = 1; n <= 41; n++) filed(`Inbox/Studio/Voice/Lines/2026-11-05_line-${String(n).padStart(2, "0")}__voice.mp3`, Buffer.from("made-up line"), 20 * DAY + n * H, { prompt: `Order number ${n} is ready.`, preset: "voice:eve" });
    // a key-shaped file with a prompt beside it: never listed, never opened
    filed("Inbox/Studio/Voice/owner.key", "not for a phone", H, { prompt: "A private take", preset: "voice:eve" });
    // songs: one with two takes, one instrumental whose take is gone, one that failed
    const take = (n: number, more: object = {}) => ({ path: `Inbox/Studio/Songs/2026-11-19 Morning Oven take ${n}.mp3`, take: n, seconds: 92, bpm: 96, key: "G major", ...more });
    for (const n of [1, 2]) filed(take(n).path, Buffer.from(`made-up song take ${n}`), 7 * DAY, { prompt: "Warm folk, acoustic guitar, soft male voice", preset: "song", jobId: "song-s1" });
    mkdirSync(join(box.dir, "data", "songs"), { recursive: true });
    writeFileSync(join(box.dir, "data", "songs", "jobs.json"), JSON.stringify([
      song("s3", { title: "Closing Time Waltz", style: "Slow waltz, piano", status: "failed", error: `ACE-Step: CUDA out of memory, key ${FAKE_KEY}`, createdAt: at(DAY) }),
      song("s2", { title: "Proofing Hour", style: "Calm piano, no drums", instrumental: true, seconds: 45, by: "tomas", createdAt: at(3 * DAY),
        outputs: [{ path: "Inbox/Studio/Songs/2026-11-23 Proofing Hour take 1.mp3", take: 1, seconds: 45 }] }),
      song("s1", { title: "Morning Oven", mode: "describe", description: "A warm song about opening the bakery before sunrise.", style: "Warm folk, acoustic guitar, soft male voice",
        lyrics: "[Verse]\nThe oven hums before the light\n\n[Chorus]\nMorning oven, bring the day", seconds: 90, bpm: 96, key: "G major", takes: 2, createdAt: at(7 * DAY),
        outputs: [take(1, { lyrics: "[Verse]\nThe oven hums before the light\n\n[Chorus]\nMorning oven, bring the day", caption: "Warm folk, acoustic guitar, soft male voice" }), take(2)] }),
    ]));
    writeFileSync(join(box.dir, "data", "library-meta.json"), JSON.stringify(meta));
  },
};
