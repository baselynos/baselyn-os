// Demo mode — Library, Studio (images, Motion, Voice, image tools) and the title-bar Spotify: made-up files with
// made-up prompts under a made-up root. Every picture is drawn by lib/demo-art.ts from its path; nothing is read from
// the NAS. Served by lib/demo-api.ts; checked by test/demo-guard.test.ts.
import type { Asset, Folder, Job, MotionJob, MotionNote, MotionRun, MotionState } from "./api";
import { artUrl } from "./demo-art.ts";
import { plain } from "./demo-plain.ts";
import { has, INSTANCE, STOCK } from "./instance.ts";

const ago = (mins: number) => new Date(Date.now() - mins * 60_000).toISOString();
const H = 60, D = 24 * 60;
const ROOT = "/demo/library";

type Spec = { path: string; type: Asset["type"]; mins: number; agent: string | null; meta?: Asset["meta"]; size?: number };
const img = (path: string, mins: number, agent: string, prompt: string, preset = "none", aspect = "1:1", extra: NonNullable<Asset["meta"]> = {}): Spec =>
  ({ path, type: "image", mins, agent, meta: { prompt, preset, aspect, agent, via: "codex", ...extra } });
const SPECS: Spec[] = [
  img("Inbox/Apollo/op01-thumb-a_bot-lineup__apollo.png", 50, "apollo", "Five friendly robot crew members shoulder to shoulder on a night background, one signal-yellow block on the right for the headline", "thumbnail", "16:9"),
  img("Inbox/Apollo/op01-thumb-b_org-chart__apollo.png", 55, "apollo", "Flat org chart with five boxes and one yellow box at the top, night ground, bold and readable small", "thumbnail", "16:9"),
  img("Inbox/Studio/field-manual-poster_sunrise.png", 3 * H, "bruce", "Flat Field Manual poster: a signal-yellow sun over olive hills, hazard stripe along the bottom", "poster"),
  img("Inbox/Studio/gear-shot_mini-server.png", 5 * H, "bruce", "Small fanless server on a matte black desk, one soft key light", "gear", "3:2"),
  img("Inbox/Mira/crew-portrait_mira__mira.png", 8 * H, "mira", "Anime-style portrait of a friendly robot with cyan eyes on white, matching the crew", "bot"),
  img("Inbox/Studio/landscape_dusk-ridge.png", 26 * H, "bruce", "Warm dusk over layered ridges, calm, lots of sky for a title", "none", "3:2"),
  img("Inbox/Apollo/op05-thumb-concept__apollo.png", 30 * H, "apollo", "Thumbnail concept: a paint brush and a prompt box, night ground, one yellow accent", "thumbnail", "16:9"),
  img("Inbox/Studio/field-manual-poster_checklist.png", 2 * D, "bruce", "Flat poster of a checklist with three ticks, square corners, brand palette", "poster", "4:5"),
  img("Inbox/Jade/digest-cover__jade.png", 3 * D, "jade", "Abstract cover for a morning reading list: a stack of cards, bone and olive", "poster"),
  img("Inbox/Studio/gear-shot_camera.png", 4 * D, "bruce", "Compact camera on a dark matte surface, soft single light, minimal", "gear", "3:2"),
  img("Projects/OP-02 Five Agents/thesis-slide-bg.png", 2 * D, "apollo", "Plain night background with a thin hazard stripe, room for one big line", "poster", "16:9"),
  img("Projects/OP-03 Self-Hosting/rack-closeup.png", 3 * D, "apollo", "Close-up of a small server rack, warm light, shallow depth of field", "gear", "3:2"),
  { path: "Inbox/Bruce/From Bruce/whiteboard-sketch.png", type: "image", mins: 6 * H, agent: "bruce", meta: { origin: "sent", to: "mira", note: "Turn this sketch into the crew diagram" } },
  { path: "Inbox/Studio/Motion/lower-third_op02.mp4", type: "video", mins: 95, agent: "bruce", size: 4_200_000, meta: { prompt: "Lower third for the intro: OP-02 in signal yellow, the title in bone, 6 seconds", engine: "remotion", jobId: "de000001/v2", poster: "Inbox/Studio/Motion/lower-third_op02.jpg", model: "demo-writer" } },
  { path: "Inbox/Studio/Motion/lower-third_op02.jpg", type: "image", mins: 95, agent: "bruce", meta: { engine: "remotion", prompt: "Lower third for the intro (poster frame)" } },
  { path: "Inbox/Studio/Voice/intro-take_eve.mp3", type: "audio", mins: 2 * H, agent: "bruce", size: 380_000, meta: { prompt: "Welcome back to Operation: Y.O.U. Today: five agents, one small business." } },
  { path: "Inbox/Studio/Voice/cta-take_rex.mp3", type: "audio", mins: 26 * H, agent: "bruce", size: 290_000, meta: { prompt: "If this helped, pick one job this week and hand it to an agent. [pause] Tell me which one." } },
  { path: "Brand/field-manual-palette.pdf", type: "doc", mins: 12 * D, agent: "bruce", size: 820_000, meta: null },
];

// On anyone else's OS (Kira's, Robin's) the sample files belong to its own agent and owner: Inbox/Alix, Inbox/Kira, never
// The owner's crew folders or his name.
const CREW = ["apollo", "jade", "mira", "otto", "vulcan"];
const OWN = { agent: INSTANCE.profiles[0]?.name ?? INSTANCE.agent, id: INSTANCE.agentId, owner: INSTANCE.owner };
const ownPath = (p: string) => (STOCK ? p : plain(p).split("/").map((seg) =>
  CREW.includes(seg.toLowerCase()) ? OWN.agent : seg === "Bruce" ? OWN.owner : seg === "From Bruce" ? `From ${OWN.owner}`
    : seg.replace(new RegExp(CREW.join("|"), "g"), OWN.id)).join("/")); // file names: crew-portrait_mira__mira.png → …_alix__alix.png
const ownWho = (a: unknown) => (STOCK || typeof a !== "string" ? a : CREW.includes(a) ? OWN.id : a === "bruce" ? OWN.owner.toLowerCase() : a);
const typeFrom = (s: Spec) => s.type;
export function demoAssets(): Asset[] {
  return SPECS.map((s) => {
    const path = ownPath(s.path), meta = s.meta ? { ...s.meta } : null;
    if (meta && !STOCK) for (const k of ["agent", "to"] as const) if (k in meta) (meta as any)[k] = ownWho((meta as any)[k]);
    if (meta && typeof meta.poster === "string") meta.poster = ownPath(meta.poster);
    return {
      path, abs: `${ROOT}/${path}`, name: path.split("/").pop()!, type: typeFrom(s), size: s.size ?? 900_000 + (s.path.length * 37_000) % 2_000_000,
      mtime: ago(s.mins), agent: ownWho(s.agent) as string | null, readOnly: false, meta,
    };
  });
}
export function demoLibraryList(folder: string, recursive: boolean, type: string, generated: boolean, limit: number) {
  const inside = (p: string) => !folder || (recursive ? p.startsWith(`${folder}/`) : p.slice(0, p.lastIndexOf("/")) === folder);
  return demoAssets().filter((a) => inside(a.path) && (type === "all" || !type || a.type === type) && (!generated || !!a.meta?.prompt))
    .sort((a, b) => b.mtime.localeCompare(a.mtime)).slice(0, limit || 1500);
}
export function demoLibraryTree(): { library: Folder; sources: Folder[] } {
  const all = demoAssets();
  const node = (path: string, name: string): Folder => ({ path, name, count: all.filter((a) => a.path.startsWith(`${path}/`)).length, children: [] });
  const dirs = new Set<string>();
  for (const a of all) { const parts = a.path.split("/"); for (let i = 1; i < parts.length; i++) dirs.add(parts.slice(0, i).join("/")); }
  for (const extra of ["Boards", "YouTube"]) dirs.add(extra);
  const byPath = new Map([...dirs].sort().map((p) => [p, node(p, p.split("/").pop()!)]));
  const library: Folder = { path: "", name: "Library", count: all.length, children: [] };
  for (const [p, f] of byPath) (p.includes("/") ? byPath.get(p.slice(0, p.lastIndexOf("/")))!.children : library.children).push(f);
  return { library, sources: [{ path: "@codex", name: "Codex images", count: 0, children: [], readOnly: true, agent: "codex" }] };
}

// ── Studio → Generate ──
export function demoStudio() {
  const job = (id: string, prompt: string, status: Job["status"], mins: number, count = 1, outputs: string[] = [], preset = "none", aspect = "1:1"): Job => ({
    id, engine: "codex", prompt, preset, aspect, count, refs: [], saveTo: "Inbox/Studio", status, queuedAt: ago(mins), startedAt: status === "queued" ? null : ago(mins - 0.2),
    endedAt: status === "done" || status === "failed" ? ago(Math.max(0, mins - 1.5)) : null, error: status === "failed" ? "The image service timed out (demo)" : null,
    outputs, note: null, made: outputs.length, parts: count, partsDone: outputs.length,
  });
  return {
    jobs: [
      job("de0000a1", "Thumbnail: a paint brush and a prompt box, night ground, one yellow accent — two options", "running", 0.7, 2, [], "thumbnail", "16:9"),
      job("de0000a2", "Flat Field Manual poster: a signal-yellow sun over olive hills", "done", 3 * H, 1, ["Inbox/Studio/field-manual-poster_sunrise.png"], "poster"),
      job("de0000a3", "Small fanless server on a matte black desk", "done", 5 * H, 1, ["Inbox/Studio/gear-shot_mini-server.png"], "gear", "3:2"),
      job("de0000a4", "Warm dusk over layered ridges", "done", 26 * H, 1, ["Inbox/Studio/landscape_dusk-ridge.png"], "none", "3:2"),
    ],
    presets: [{ id: "none", label: "No preset" }, { id: "thumbnail", label: "YouTube thumbnail" }, { id: "poster", label: "Field Manual poster" }, { id: "bot", label: "Bot portrait" }, { id: "gear", label: "Gear shot" }],
    aspects: ["1:1", "16:9", "9:16", "4:5", "3:2"], model: "demo image model", saveTo: "Inbox/Studio",
    // the engine picker shows on a recording only where this OS has Google too
    engines: [{ id: "codex", label: "ChatGPT", where: "Codex" }, ...(has("googleImages") ? [{ id: "google", label: "Google", where: "Antigravity" }] : [])],
    enhancers: [{ id: "codex", name: "Codex" }, ...(STOCK ? [{ id: "default", name: "Mira" }, { id: "apollo", name: "Apollo" }] : INSTANCE.profiles.map((p) => ({ id: p.id, name: p.name })))],
  };
}

// ── Studio → Motion ──
const run = (n: number, mins: number, o: Partial<MotionRun> = {}): MotionRun => ({
  n, feedback: null, via: "claude", model: "opus", by: null, status: "done", progress: null, activity: null, queuedAt: ago(mins), startedAt: ago(mins - 0.5), endedAt: ago(mins - 4),
  phase: "write", preview: `preview/v${n}`, comp: "Main", notes: [], renderError: null, buildMs: 9_000,
  error: null, fixed: false, note: "Kept the Field Manual motifs: hazard stripe wipe, signal-yellow code tag.", changed: ["src/Composition.tsx"], adjusted: [],
  file: `renders/v${n}.mp4`, posterFile: `renders/v${n}.jpg`, video: `Inbox/Studio/Motion/lower-third_op02.mp4`, poster: `Inbox/Studio/Motion/lower-third_op02.jpg`, saveError: null, writeMs: 150_000, renderMs: 38_000, ...o,
});
export function demoMotion(): MotionState {
  const job = (id: string, prompt: string, engine: MotionJob["engine"], aspect: string, seconds: number, runs: MotionRun[], mins: number, notes: MotionNote[] = []): MotionJob => {
    const [width, height] = aspect === "9:16" ? [1080, 1920] : aspect === "1:1" ? [1080, 1080] : [1920, 1080];
    return { id, prompt, engine, aspect, seconds, width, height, fps: 30, refs: [], saveTo: "Inbox/Studio/Motion", createdAt: ago(mins), runs, notes };
  };
  // the Edit Bay's notes on the lower third: one the writer fixed (waiting for a check), one still open
  const note = (id: string, n: number, frame: number, text: string, status: MotionNote["status"], o: Partial<MotionNote> = {}): MotionNote => ({
    id, n, frame, to: null, text, status, at: ago(80), sentIn: status === "open" ? null : n + 1, reply: null, again: 0, picture: `notes/${id}.png`, pictureError: null,
    marks: [{ kind: "circle", pts: [0.06, 0.62, 0.42, 0.86], color: "#FEB019" }], ...o,
  });
  return {
    jobs: [
      job("de000001", "Lower third for the intro: OP-02 in signal yellow, the title in bone, 6 seconds", "remotion", "16:9", 6,
        [run(1, 3 * H), run(2, 95, { feedback: "Hold the tag a beat longer", notes: ["de0a0001"] }), run(3, 40, { status: "ready", notes: ["de0a0002"], file: null, video: null, poster: null, renderMs: null })], 3 * H,
        [note("de0a0001", 1, 42, "The tag lands before the title — let it come in after", "done", { reply: "moved the tag in to frame 54" }),
          note("de0a0002", 2, 120, "The yellow line runs past the edge here", "fixed", { reply: "pinned the line to the 96 px gutter", marks: [{ kind: "arrow", pts: [0.8, 0.3, 0.95, 0.74], color: "#C7392B" }] }),
          note("de0a0003", 3, 150, "Hold the last frame a little longer before it cuts", "open", { marks: [] })]),
      job("de000002", "Animated checklist: three steps tick in one by one, Reel shape", "hyperframes", "9:16", 8, [run(1, 2, { status: "rendering", progress: 62, activity: "rendering frame 149 of 240", endedAt: null, file: null, posterFile: null, video: null, poster: null, writeMs: 120_000, renderMs: null, via: "codex", model: "demo-writer" })], 3),
      job("de000003", "Title card: OPERATION: Y.O.U. with a hazard stripe wipe", "remotion", "16:9", 5, [run(1, 2 * D)], 2 * D),
    ],
    engines: [{ id: "remotion", name: "Remotion", note: "React → MP4", ok: true, why: null }, { id: "hyperframes", name: "HyperFrames", note: "HTML + GSAP → MP4", ok: true, why: null }],
    helpers: [{ id: "claude", name: "Claude", note: "Claude Code · sees only what's sent" }, { id: "codex", name: "Codex", note: "ChatGPT plan · sees only what's sent" }],
    shapes: [{ id: "16:9", w: 1920, h: 1080, label: "YouTube, slides" }, { id: "9:16", w: 1080, h: 1920, label: "Shorts, Reels, Stories" }, { id: "1:1", w: 1080, h: 1080, label: "square feed post" }],
    maxSeconds: 60, maxText: 4000, maxRefs: 4, saveTo: "Inbox/Studio/Motion", queued: 0,
    remotion: { state: "ready", step: null, error: null, bytes: 512_000_000 },
    workers: [{ id: "demow1", label: "Sample MacBook", ready: true, why: null, online: true, busy: false, cpu: "Sample M-series", cores: 12, gpus: ["Sample M-series GPU"] }],
  };
}

// ── Studio → Voice / Image tools ──
export const demoTts = () => ({
  ok: true, error: null, maxChars: 20000, usdPerChar: 0.000015, langs: ["auto", "en", "es-MX", "fr", "de"],
  voices: [{ id: "eve", name: "Eve" }, { id: "ara", name: "Ara" }, { id: "rex", name: "Rex" }, { id: "sal", name: "Sal" }, { id: "leo", name: "Leo" }],
});
export const demoToolsStatus = () => ({ configured: true, ok: true, model: "birefnet-general", device: "GPU (demo)", loaded: ["birefnet-general"] });
// Studio → Songs: two made-up songs, one with two takes, one still being made
export const demoSongs = () => {
  const now = Date.now(), iso = (ago: number) => new Date(now - ago).toISOString();
  const base = { description: "", lyrics: "", instrumental: false, writer: null, bpm: null, key: "", timeSignature: "", language: "en", format: "mp3", seed: null, queuePosition: null, error: null, model: "acestep-v15-turbo", saveTo: "Inbox/Studio/Songs" };
  return {
    status: { configured: true, ok: true, error: null, models: ["acestep-v15-turbo"], queue: { queued: 0, running: 1, avgSeconds: 38 }, limits: { minSeconds: 10, maxSeconds: 600, maxTakes: 4, maxLyrics: 6000, maxText: 1200 }, langs: ["en", "es", "fr", "ja"], formats: ["mp3", "wav", "flac"], writers: [{ id: "codex", name: "Codex" }, { id: "claude", name: "Claude" }] },
    jobs: [
      { ...base, id: "de5000a2", by: "owner", title: "Open Late", mode: "describe", description: "Laid-back lo-fi hip hop about a corner shop that stays open late, warm Rhodes, vinyl crackle", style: "", seconds: 90, takes: 1, status: "running", createdAt: iso(25_000), startedAt: iso(18_000), endedAt: null, outputs: [] },
      { ...base, id: "de5000a1", by: "owner", title: "Food Truck Anthem", mode: "custom", style: "upbeat afrobeats, horns, warm female vocals, summer energy", lyrics: "[Verse]\nRolling up at noon with the windows down\n\n[Chorus]\nCome get it while it's hot", seconds: 60, takes: 2, status: "done", createdAt: iso(3_600_000), startedAt: iso(3_590_000), endedAt: iso(3_540_000),
        outputs: [1, 2].map((n) => ({ path: `Inbox/Studio/Songs/2026-10-01 food-truck-anthem take ${n}.mp3`, take: n, seconds: 60, bpm: 108, key: "G major", timeSignature: "4", seed: String(41000 + n), caption: "upbeat afrobeats, horns, warm female vocals, summer energy", lyrics: "[Verse]\nRolling up at noon with the windows down\n\n[Chorus]\nCome get it while it's hot" })) },
    ],
  };
};

// Studio → Video: the free and paid models, a made-up month of spend, one clip being made and one done
const DEMO_VIDEO_MODELS = [
  { id: "ltx-2.5", name: "LTX-2.5", engine: "local", note: "video and sound in one pass · about 3 min for 5 s", seconds: [3, 5, 8, 10], aspects: ["16:9", "9:16", "1:1"], resolutions: ["720p"], audio: "always", image: false },
  { id: "wan-2.2-5b", name: "Wan 2.2 5B", engine: "local", note: "a quick silent draft · about 5 min for 5 s", seconds: [2, 3, 4, 5], aspects: ["16:9", "9:16"], resolutions: ["720p"], audio: "never", image: true },
  { id: "hf-seedance-2.5", name: "Seedance 2.5", engine: "higgsfield", note: "the most cinematic, with sound · the priciest per second", seconds: [4, 5, 6, 8, 10, 12, 15], aspects: ["16:9", "9:16", "1:1"], resolutions: ["480p", "720p", "1080p"], audio: "optional", image: true, imageSetsShape: true },
  { id: "hf-kling-3.0-pro", name: "Kling 3.0 Pro", engine: "higgsfield", note: "strong motion, with sound", seconds: [3, 5, 8, 10, 15], aspects: ["16:9", "9:16", "1:1"], resolutions: ["1080p"], audio: "optional", image: true, imageSetsShape: true },
  { id: "hf-wan-3.0-prime", name: "Wan 3.0 Prime", engine: "higgsfield", note: "good value, with sound", seconds: [2, 3, 5, 8, 10, 15], aspects: ["16:9", "9:16", "1:1"], resolutions: ["480p", "720p", "1080p"], audio: "optional", image: true, imageSetsShape: false },
];
const DEMO_MONEY = () => ({ month: new Date().toISOString().slice(0, 7), spent: 3.4, cap: 20, left: 16.6 });
export const demoVideoPrice = () => ({ usd: 0.72, credits: 11.5, free: false, over: false, ...DEMO_MONEY() });
export const demoVideo = () => {
  const now = Date.now(), iso = (ago: number) => new Date(now - ago).toISOString();
  const base = { aspect: "16:9", resolution: "720p", audio: true, image: null, seed: 4242, queuePosition: null, credits: null, error: null, output: null };
  return {
    status: { models: DEMO_VIDEO_MODELS, local: { ok: true }, higgsfield: { ok: true }, money: DEMO_MONEY(), limits: { maxPrompt: 2500 } },
    jobs: [
      { ...base, id: "de7000a2", title: "Robot waving in the workshop", prompt: "A slow push-in on a small yellow robot waving in a sunny workshop", model: "ltx-2.5", engine: "local", seconds: 5, status: "running", usd: 0, createdAt: iso(70_000), startedAt: iso(60_000), endedAt: null },
      { ...base, id: "de7000a1", title: "Harbor at dawn", prompt: "A drone shot over a quiet harbor at dawn, mist on the water", model: "hf-seedance-2.5", engine: "higgsfield", seconds: 5, status: "done", usd: 0.72, credits: 11.5, createdAt: iso(3_600_000), startedAt: iso(3_590_000), endedAt: iso(3_480_000), output: "Inbox/Studio/Video/2026-10-01 harbor-at-dawn.mp4" },
    ],
  };
};

// ── Spotify (title bar): a made-up track on a made-up speaker ──
export const demoSpotifyStatus = () => ({ configured: true, connected: true, user: { name: "Demo listener", product: "premium" }, redirectUri: "", redirectOk: true });
export const demoSpotifyNow = () => ({
  idle: false, isPlaying: true, progressMs: (Date.now() / 1000 % 200) * 1000, shuffle: false, repeat: "off",
  device: { id: "demo-speaker", name: "Studio speaker", type: "Speaker", volume: 42, canVolume: true },
  item: { uri: "demo:track:1", name: "Signal Check (Demo Track)", artists: "The Placeholders", album: "Sample Sessions", image: artUrl("spotify-cover", { kind: "poster" }), durationMs: 200_000, url: null },
});
export const demoSpotifyDevices = () => [
  { id: "demo-speaker", name: "Studio speaker", type: "Speaker", active: true, volume: 42, restricted: false },
  { id: "demo-laptop", name: "Desk laptop", type: "Computer", active: false, volume: 60, restricted: false },
  { id: "demo-phone", name: "Pocket phone", type: "Smartphone", active: false, volume: 80, restricted: false },
];
const hit = (uri: string, name: string, sub: string) => ({ uri, name, sub, image: artUrl(uri, { kind: "poster" }) });
export const demoSpotifyPlaylists = () => [hit("demo:pl:1", "Deep Work (Demo)", "Playlist · 40 tracks"), hit("demo:pl:2", "Edit Session (Demo)", "Playlist · 25 tracks"), hit("demo:pl:3", "Night Shift (Demo)", "Playlist · 31 tracks")];
export const demoSpotifySearch = (q: string) => ({
  tracks: [hit("demo:track:2", `${q || "Sample"} (Demo Track)`, "The Placeholders"), hit("demo:track:3", "Placeholder Groove", "Sample Band")],
  playlists: demoSpotifyPlaylists().slice(0, 2), albums: [], artists: [],
});
