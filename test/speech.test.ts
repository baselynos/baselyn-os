// Voice mode: Crew replies read aloud through the local voice service (server/speech.ts against a stand-in for
// deploy/voice-tts, the real one being Kokoro, Phonon, Orpheus and Chatterbox on the test laptop), the words it's sent
// and the numbers each voice shows (src/lib/speech-text.ts), and each person's own pick.
import { after, before, test } from "node:test";
import assert from "node:assert/strict";
import { createServer, type Server } from "node:http";
import type { ChildProcess } from "node:child_process";
import { AGENT_KEY, client, configure, sandbox, start, stop, TOKEN, type Box } from "./helpers.ts";
import { pieceSizes, secs, sentences, speakable, speechPieces, statLines, summary, VOICE_DEFAULTS, voiceGroups, type VoiceRow } from "../src/lib/speech-text.ts";
import { demoRoute } from "../src/lib/demo-api.ts";

// ── the words ─────────────────────────────────────────────────────────────────────────────────────────────────────
test("voice mode starts off, and only the switch is kept in the browser", () => {
  assert.deepEqual(VOICE_DEFAULTS, { voiceMode: "off", readAmount: "main" });
});

test("a reply is read as words: no code, addresses, markdown marks, media lines or emoji", () => {
  const md = [
    "## Backup checked", "", "I checked the **backup** and it's _fine_. Here's the [report](https://example.com/r?x=1) and the file `~/x/y.md`.", "",
    "- First thing", "- Second thing: done", "1. Step one", "", "```bash", "rm -rf /tmp/x", "```", "",
    "| Name | Score |", "|---|---|", "| Robin | 9 |", "", "MEDIA:/home/someone/pic.png", "", "> a quoted line", "See https://foo.example/baz 🚀 → next. ✅ Done ~~old~~.",
  ].join("\n");
  const t = speakable(md);
  for (const gone of ["**", "##", "`", "https://", "example.com", "MEDIA", "/home/someone", "rm -rf", "|", "🚀", "✅", "~~", "~/x/y.md"]) assert.ok(!t.includes(gone), `"${gone}" is said: ${JSON.stringify(t)}`);
  for (const kept of ["Backup checked.", "I checked the backup and it's fine.", "Here's the report and the file y.", "First thing.", "Second thing: done.", "Step one.",
    "There's code on your screen.", "There's a table on your screen: Name and Score.", "a quoted line", "See a link to next.", "Done old."]) assert.ok(t.includes(kept), `"${kept}" missing: ${JSON.stringify(t)}`);
  assert.deepEqual(speechPieces(speakable("Here:\n```\nnpm run build\nmore")), ["Here: There's code on your screen."]);
  assert.equal(speakable(""), "");
});

test("sentences: abbreviations and initials don't end one; lines do", () => {
  assert.deepEqual(sentences("Mr. Smith went to St. Croix with the U.S. Army. He said \"go.\" Then left!\n\nNew line"),
    ["Mr. Smith went to St. Croix with the U.S. Army.", "He said \"go.\"", "Then left!", "New line"]);
  assert.deepEqual(sentences("It's $3.50 at 10:30. Done."), ["It's $3.50 at 10:30.", "Done."]);
});

test("pieces: the first one short, every word once and in order, none too long; slow voices get smaller ones", () => {
  const text = "Hi Bruce. This is a voice sample from the test laptop. " + "Here is a longer sentence that goes on for a while, with a comma or two, and keeps going. ".repeat(20);
  const p = speechPieces(text);
  assert.ok(p[0].length <= 220 && p[0].startsWith("Hi Bruce. This is a voice sample"), p[0]);
  assert.ok(p.every((x) => x.length <= 600), p.map((x) => x.length).join());
  assert.equal(p.join(" ").replace(/\s+/g, " "), text.trim().replace(/\s+/g, " "));
  const run = Array.from({ length: 300 }, (_, i) => `word${i}`).join(" ");
  const q = speechPieces(run);
  assert.ok(q.length > 2 && q.every((x) => x.length <= 600 && !/^\S*\d\S*$/.test(x)));
  assert.equal(q.join(" "), `${run}.`, "every word, in order (the end gets its full stop)");
  assert.deepEqual(speechPieces("Short\nAlso short"), ["Short. Also short."]);
  assert.deepEqual(speechPieces("   "), []);
  const slow = speechPieces(text, ...pieceSizes(voice({ stats: { ...STATS, x_realtime: 1.4 } })));
  assert.ok(slow[0].length <= 80 && slow.every((x) => x.length <= 200), slow.map((x) => x.length).join());
  assert.deepEqual(pieceSizes(voice({ stats: { ...STATS, x_realtime: 2.4 } })), [130, 250], "the second piece is ready before the first has played");
  assert.deepEqual(pieceSizes(undefined), [220, 600]);
});

// ── the numbers, in plain words ─────────────────────────────────────────────────────────────────────────────────────
const STATS = { wake_s: null, first_s: 0.1, x_realtime: 48, vram_mb: 850, device: "cuda", measured: "2026-11-07T08:01-08:00" };
function voice(o: Partial<VoiceRow> = {}): VoiceRow {
  return { id: "af_heart", name: "Heart", engine: "kokoro", engineLabel: "Kokoro 82M", accent: "American", gender: "female", grade: "A", note: "",
    license: "Apache-2.0", status: "ready", speedOk: true, sample: true, stats: STATS, ...o };
}
test("each voice's one line and its stats say what to expect, in plain words", () => {
  assert.equal(secs(0.04), "0.1 s");
  assert.equal(secs(2.59), "2.6 s");
  assert.equal(secs(13.5), "14 s");
  assert.equal(summary(voice()), "fast");
  assert.equal(summary(voice({ engine: "chatterbox-turbo", status: "asleep", stats: { ...STATS, wake_s: 13.5, first_s: 1.7 } })), "wakes in ~14 s");
  assert.equal(summary(voice({ engine: "chatterbox-turbo", status: "ready", stats: { ...STATS, wake_s: 13.5, first_s: 1.7 } })), "starts in 1.7 s");
  assert.equal(summary(voice({ engine: "phonon", status: "asleep", stats: { ...STATS, wake_s: 0.6, first_s: 0.07, device: "cpu" } })), "fast");
  assert.equal(summary(voice({ engine: "orpheus", status: "no-room" })), "no room on the card right now");
  assert.equal(summary(voice({ status: "off" })), "not installed");
  const lines = Object.fromEntries(statLines(voice()).map((l) => [l.label, l.value]));
  assert.deepEqual(Object.keys(lines), ["Right now", "Wake-up", "First sound", "Speed", "Graphics memory", "License", "Measured"]);
  assert.equal(lines["Right now"], "Ready");
  assert.equal(lines["Wake-up"], "Never sleeps");
  assert.equal(lines["First sound"], "Starts talking in 0.1 s");
  assert.equal(lines["Speed"], "48× real time: a minute of speech in 1.3 s");
  assert.equal(lines["Graphics memory"], "0.8 GB of the card's 16 GB (always loaded)");
  assert.equal(lines["License"], "Apache-2.0");
  assert.equal(lines["Measured"], "2026-11-07 08:01");
  const tara = Object.fromEntries(statLines(voice({ engine: "orpheus-q4", status: "asleep", license: "Apache-2.0, built on Llama 3.2", stats: { ...STATS, wake_s: 8.2, first_s: 0.34, x_realtime: 1.4, vram_mb: 3079 } })).map((l) => [l.label, l.value]));
  assert.match(tara["Right now"], /^Asleep/);
  assert.equal(tara["Wake-up"], "About 8.2 s, the first time after a few idle minutes");
  assert.equal(tara["First sound"], "Starts talking in 0.3 s once it's awake");
  assert.equal(tara["Speed"], "1.4× real time: a minute of speech in 43 s");
  assert.equal(tara["Graphics memory"], "3.0 GB of the card's 16 GB while it's awake");
  const ph = Object.fromEntries(statLines(voice({ engine: "phonon", stats: { ...STATS, device: "cpu", vram_mb: 0 } })).map((l) => [l.label, l.value]));
  assert.equal(ph["Graphics memory"], "None: it runs on the processor");
  assert.match(Object.fromEntries(statLines(voice({ engine: "orpheus", status: "no-room" })).map((l) => [l.label, l.value]))["Right now"], /Heart reads instead/);
});

test("the voice list: by engine, fastest first (waking counted), the ones that can't run last", () => {
  const vs = [
    voice({ id: "cbt_own", name: "Own", engine: "chatterbox-turbo", engineLabel: "Chatterbox Turbo", status: "asleep", stats: { ...STATS, wake_s: 13.5, first_s: 1.7, x_realtime: 2.6 } }),
    voice({ id: "or_tara", name: "Tara (full)", engine: "orpheus", engineLabel: "Orpheus full", status: "no-room", stats: { ...STATS, wake_s: 32, first_s: 0.25, vram_mb: 4350 } }),
    voice({ id: "ph_harper", name: "Harper", engine: "phonon", engineLabel: "Phonon 31M", status: "asleep", stats: { ...STATS, wake_s: 0.6, first_s: 0.07, device: "cpu" } }),
    voice(),
    voice({ id: "or4_tara", name: "Tara", engine: "orpheus-q4", engineLabel: "Orpheus Q4", status: "asleep", stats: { ...STATS, wake_s: 8, first_s: 0.34, x_realtime: 1.4 } }),
    voice({ id: "am_michael", name: "Michael" }),
  ];
  const g = voiceGroups(vs);
  assert.deepEqual(g.map((x) => x.engine), ["kokoro", "phonon", "orpheus-q4", "chatterbox-turbo", "orpheus"]);
  assert.deepEqual(g[0].voices.map((v) => v.id), ["af_heart", "am_michael"], "as the service lists them");
  assert.equal(g[0].line, "always ready, starts talking in 0.1 s");
  assert.equal(g[1].line, "wakes in about 0.6 s on first use, then starts talking in 0.1 s");
  assert.equal(g[4].line, "needs 4.2 GB of the card, which isn't free right now");
});

test("the shortlist: only its voices, in its order, the engines as they first come; the pick stays on screen", () => {
  const vs = [
    voice(), voice({ id: "am_adam", name: "Adam" }), voice({ id: "bm_george", name: "George" }),
    voice({ id: "ph_alfie", name: "Alfie", engine: "phonon", engineLabel: "Phonon 31M", alwaysOn: true, stats: { ...STATS, wake_s: 0.6, first_s: 0.07, device: "cpu" } }),
    voice({ id: "ph_zoey", name: "Zoey", engine: "phonon", engineLabel: "Phonon 31M", alwaysOn: true, stats: { ...STATS, wake_s: 0.6, first_s: 0.07, device: "cpu" } }),
    voice({ id: "ph_harper", name: "Harper", engine: "phonon", engineLabel: "Phonon 31M", alwaysOn: true, stats: { ...STATS, wake_s: 0.6, first_s: 0.07, device: "cpu" } }),
    voice({ id: "or4_tara", name: "Tara", engine: "orpheus-q4", engineLabel: "Orpheus Q4", status: "asleep", stats: { ...STATS, wake_s: 4, first_s: 0.33 } }),
  ];
  const g = voiceGroups(vs, ["ph_zoey", "ph_alfie", "af_heart", "am_adam", "or4_tara", "nope_gone"]);
  assert.deepEqual(g.map((x) => [x.engine, x.voices.map((v) => v.id)]), [["phonon", ["ph_zoey", "ph_alfie"]], ["kokoro", ["af_heart", "am_adam"]], ["orpheus-q4", ["or4_tara"]]]);
  assert.equal(g[0].line, "always ready, starts talking in 0.1 s", "Phonon never sleeps now");
  assert.equal(summary(vs[3]), "fast");
  assert.equal(Object.fromEntries(statLines(vs[3]).map((l) => [l.label, l.value]))["Wake-up"], "Never sleeps");
  // a pick that isn't on the list is still shown, last in its engine; with no list, every voice, fastest first
  assert.deepEqual(voiceGroups(vs, ["ph_zoey", "af_heart"], "bm_george").map((x) => x.voices.map((v) => v.id)), [["ph_zoey"], ["af_heart", "bm_george"]]);
  assert.equal(voiceGroups(vs).reduce((n, x) => n + x.voices.length, 0), vs.length);
});

test("demo mode: a sample voice service; picking, samples and reading aloud are refused", () => {
  const g = demoRoute("GET", "/os/api/speech");
  assert.equal(g.status, 200);
  const j = g.json as any;
  assert.equal(j.on, true);
  assert.ok(new Set(j.voices.map((v: any) => v.engine)).size >= 4, "every kind of engine");
  assert.equal(demoRoute("POST", "/os/api/speech", { text: "hello" }).status, 423);
  assert.equal(demoRoute("PUT", "/os/api/speech/pick", { voice: "af_heart" }).status, 423);
  assert.notEqual(demoRoute("GET", "/os/api/speech/sample/af_heart").status, 200, "no real sample in demo mode");
});

// ── the server ────────────────────────────────────────────────────────────────────────────────────────────────────
const MP3 = Buffer.concat([Buffer.from([0xff, 0xf3, 0x44, 0xc4]), Buffer.alloc(400, 1)]); // what the stand-in "speaks"
const SAMPLE = Buffer.concat([Buffer.from([0xff, 0xf3, 0x44, 0xc4]), Buffer.alloc(900, 2)]);
const KIRA = "kira-token-" + "q".repeat(24);
const S = { calls: [] as any[], down: false, status: 200 };
const VOICES = {
  default: "af_heart",
  engines: [{ id: "kokoro", label: "Kokoro 82M", license: "Apache-2.0", device: "cuda", need_mb: 0, status: "ready", note: "" },
    { id: "orpheus", label: "Orpheus 3B, full (Q8)", license: "Apache-2.0", device: "cuda", need_mb: 4700, status: "no-room", note: "" }],
  featured: ["or_tara", "af_heart", "no_such"],
  voices: [
    { id: "af_heart", name: "Heart", engine: "kokoro", engine_label: "Kokoro 82M", accent: "American", gender: "female", grade: "A", note: "", license: "Apache-2.0", status: "ready", speed_ok: true, sample: "/samples/af_heart.mp3",
      stats: { wake_s: null, first_s: 0.1, x_realtime: 48, vram_mb: 850, device: "cuda", measured: "2026-11-07T08:01-08:00" } },
    { id: "bm_george", name: "George", engine: "kokoro", engine_label: "Kokoro 82M", accent: "British", gender: "male", grade: "C", note: "", license: "Apache-2.0", status: "ready", speed_ok: true, sample: "/samples/bm_george.mp3",
      stats: { wake_s: null, first_s: 0.1, x_realtime: 52, vram_mb: 850, device: "cuda", measured: null } },
    { id: "or_tara", name: "Tara (full)", engine: "orpheus", engine_label: "Orpheus 3B, full (Q8)", accent: "American", gender: "female", grade: "", note: "", license: "Apache-2.0", status: "no-room", speed_ok: false, sample: null,
      stats: { wake_s: 32, first_s: 0.25, x_realtime: 1.06, vram_mb: 4350, device: "cuda", measured: "trial" } },
    { id: "../etc", name: "bad id is dropped", engine: "x" },
  ],
};
let tts: Server, box: Box, srv: ChildProcess, bare: Box, bareSrv: ChildProcess;
before(async () => {
  tts = createServer(async (req, res) => {
    if (req.url === "/health") return void res.end(JSON.stringify({ ok: !S.down, model: "kokoro-82m", device: "cuda", loaded: true, error: S.down ? "warming up" : null }));
    if (req.url === "/voices") return void res.end(JSON.stringify(VOICES));
    if (req.url?.startsWith("/samples/")) {
      S.calls.push({ method: req.method, url: req.url });
      if (req.url !== "/samples/af_heart.mp3") { res.writeHead(404, { "content-type": "application/json" }); return void res.end(JSON.stringify({ error: "no sample for that voice" })); }
      res.writeHead(200, { "content-type": "audio/mpeg" });
      return void res.end(SAMPLE);
    }
    let b = "";
    for await (const c of req) b += c;
    const body = JSON.parse(b);
    S.calls.push({ method: req.method, url: req.url, body });
    if (S.status !== 200) { res.writeHead(S.status, { "content-type": "application/json" }); return void res.end(JSON.stringify({ error: "unknown voice 'zz_nobody'" })); }
    // the full Orpheus has no room: the stand-in answers in Heart and says so, as voice-tts does
    const fell = body.voice === "or_tara";
    res.writeHead(200, { "content-type": "audio/mpeg", "x-voice": fell ? "af_heart" : body.voice ?? "af_heart", "x-synth-ms": "42", ...(fell ? { "x-fallback": "no-room", "x-voice-asked": "or_tara" } : {}) });
    res.end(MP3);
  });
  await new Promise<void>((r) => tts.listen(0, "127.0.0.1", () => r()));
  box = await sandbox();
  configure(box, (c) => { c.speech = { voice: "bm_george" }; }); // the default voice from the config; the address from the env
  bare = await sandbox();
  [srv, bareSrv] = await Promise.all([
    start(box, { BWOS_SPEECH_URL: `http://127.0.0.1:${(tts.address() as any).port}/`, BWOS_USERS: `bruce:owner:${TOKEN},kira:owner:${KIRA}` }),
    start(bare),
  ]);
});
after(async () => { await Promise.all([srv && stop(srv), bareSrv && stop(bareSrv)]); if (tts?.listening) tts.close(); });
const as = (token: string) => (method: string, path: string, body?: unknown) =>
  fetch(box.base + path, { method, headers: { cookie: `bwos=${token}`, ...(body !== undefined ? { "content-type": "application/json" } : {}) }, body: body === undefined ? undefined : JSON.stringify(body) })
    .then(async (r) => ({ status: r.status, headers: r.headers, buf: Buffer.from(await r.arrayBuffer()) }));
const json = (r: { buf: Buffer }) => JSON.parse(r.buf.toString());

test("no voice service on this OS: Settings is told so, and nothing is spoken or picked", async () => {
  const api = client(bare);
  const g = await api.get("/os/api/speech");
  assert.equal(g.status, 200);
  assert.deepEqual([g.data.on, g.data.ok, g.data.voices, g.data.pick], [false, false, [], null]);
  assert.equal((await api.post("/os/api/speech", { text: "hello" })).status, 503);
  assert.equal((await api.put("/os/api/speech/pick", { voice: "af_heart" })).status, 503);
  assert.equal((await api.get("/os/api/speech/sample/af_heart")).status, 503);
  assert.equal((await api.get("/os/api/config")).data.speech, false);
});

test("status: up, every voice with its numbers (bad ids dropped), the config's default voice, no pick yet", async () => {
  const g = await client(box).get("/os/api/speech");
  assert.equal(g.status, 200);
  assert.deepEqual([g.data.on, g.data.ok, g.data.voice, g.data.defaultVoice, g.data.pick, g.data.error], [true, true, "bm_george", "bm_george", null, null]);
  assert.deepEqual(g.data.voices.map((v: any) => v.id), ["af_heart", "bm_george", "or_tara"]);
  const tara = g.data.voices[2];
  assert.deepEqual([tara.engineLabel, tara.status, tara.speedOk, tara.sample, tara.stats.wake_s, tara.stats.vram_mb], ["Orpheus 3B, full (Q8)", "no-room", false, false, 32, 4350]);
  assert.equal(g.data.voices[0].sample, true);
  assert.deepEqual(g.data.engines.map((e: any) => [e.id, e.status, e.needMb]), [["kokoro", "ready", 0], ["orpheus", "no-room", 4700]]);
  assert.deepEqual(g.data.featured, ["or_tara", "af_heart"], "the shortlist in its order, only voices the service has");
  assert.equal((await client(box).get("/os/api/config")).data.speech, true);
});

test("a piece of a reply comes back as MP3, sent as JSON with the right voice and speed", async () => {
  const bruce = as(TOKEN);
  S.calls = [];
  const r = await bruce("POST", "/os/api/speech", { text: "  Hello there.  " });
  assert.equal(r.status, 200);
  assert.equal(r.headers.get("content-type"), "audio/mpeg");
  assert.equal(r.headers.get("x-voice"), "bm_george");
  assert.equal(r.headers.get("cache-control"), "no-store");
  assert.equal(r.headers.get("x-fallback"), null);
  assert.ok(r.buf.equals(MP3), "the audio passes through untouched");
  assert.deepEqual(S.calls, [{ method: "POST", url: "/speak", body: { text: "Hello there.", voice: "bm_george", speed: 1, format: "mp3" } }]);
  await bruce("POST", "/os/api/speech", { text: "Again.", voice: "af_heart", speed: 1.25 });
  assert.deepEqual(S.calls[1].body, { text: "Again.", voice: "af_heart", speed: 1.25, format: "mp3" });
});

test("each person's pick is their own, kept on the server, and read-aloud uses it", async () => {
  const bruce = as(TOKEN), kira = as(KIRA);
  const p = await bruce("PUT", "/os/api/speech/pick", { voice: "af_heart", speed: 1.1 });
  assert.equal(p.status, 200, p.buf.toString());
  assert.deepEqual(json(p).pick, { voice: "af_heart", speed: 1.1 });
  assert.deepEqual([json(await bruce("GET", "/os/api/speech")).voice, json(await bruce("GET", "/os/api/speech")).pick], ["af_heart", { voice: "af_heart", speed: 1.1 }]);
  assert.deepEqual([json(await kira("GET", "/os/api/speech")).voice, json(await kira("GET", "/os/api/speech")).pick], ["bm_george", null], "Kira still has the default");
  assert.equal((await kira("PUT", "/os/api/speech/pick", { voice: "or_tara" })).status, 200);
  S.calls = [];
  const b = await bruce("POST", "/os/api/speech", { text: "From Bruce." });
  assert.equal(b.headers.get("x-voice"), "af_heart");
  assert.deepEqual(S.calls[0].body, { text: "From Bruce.", voice: "af_heart", speed: 1.1, format: "mp3" });
  // Kira's pick has no room on the card: the service reads it in Heart and says so, and so does the OS
  const k = await kira("POST", "/os/api/speech", { text: "From Kira." });
  assert.equal(k.status, 200);
  assert.deepEqual([k.headers.get("x-voice"), k.headers.get("x-fallback"), k.headers.get("x-voice-asked")], ["af_heart", "no-room", "or_tara"]);
  assert.deepEqual(S.calls[1].body, { text: "From Kira.", voice: "or_tara", speed: 1, format: "mp3" });
  // a speed change alone keeps the voice; refusals change nothing
  assert.deepEqual(json(await bruce("PUT", "/os/api/speech/pick", { voice: "af_heart", speed: 0.9 })).pick, { voice: "af_heart", speed: 0.9 });
  assert.equal((await bruce("PUT", "/os/api/speech/pick", { voice: "zz_nobody" })).status, 400, "a voice the service doesn't have");
  assert.equal((await bruce("PUT", "/os/api/speech/pick", { voice: "../../etc" })).status, 400);
  assert.equal((await bruce("PUT", "/os/api/speech/pick", { voice: "af_heart", speed: 3 })).status, 400);
  assert.deepEqual(json(await bruce("GET", "/os/api/speech")).pick, { voice: "af_heart", speed: 0.9 });
});

test("a voice's sample comes through the OS; one without a sample is a 404", async () => {
  const r = await as(TOKEN)("GET", "/os/api/speech/sample/af_heart");
  assert.equal(r.status, 200);
  assert.equal(r.headers.get("content-type"), "audio/mpeg");
  assert.ok(r.buf.equals(SAMPLE));
  assert.equal((await as(TOKEN)("GET", "/os/api/speech/sample/bm_george")).status, 404);
  assert.equal((await as(TOKEN)("GET", "/os/api/speech/sample/..%2Fetc")).status, 400);
});

test("refused before the service is asked: an agent key, no text, too long, not a voice, a wild speed", async () => {
  const api = client(box);
  S.calls = [];
  for (const [method, path] of [["GET", "/os/api/speech"], ["POST", "/os/api/speech"], ["PUT", "/os/api/speech/pick"], ["GET", "/os/api/speech/sample/af_heart"]]) {
    const a = await api.raw(method, path, method === "GET" ? undefined : { text: "hi", voice: "af_heart" }, { authorization: `Bearer ${AGENT_KEY}` });
    assert.equal(a.status, 403, `${method} ${path}`);
    assert.match(a.data.error, /Only .* can/);
  }
  assert.equal((await api.post("/os/api/speech", { text: "   " })).status, 400);
  assert.equal((await api.post("/os/api/speech", {})).status, 400);
  const long = await api.post("/os/api/speech", { text: "a".repeat(2001) });
  assert.equal(long.status, 413);
  assert.match(long.data.error, /a few sentences at a time/);
  assert.equal((await api.post("/os/api/speech", { text: "hi", voice: "../../etc" })).status, 400);
  assert.equal((await api.post("/os/api/speech", { text: "hi", voice: 7 })).status, 400);
  assert.equal((await api.post("/os/api/speech", { text: "hi", speed: 3 })).status, 400);
  assert.equal((await api.post("/os/api/speech", { text: "hi", speed: "fast" })).status, 400);
  assert.equal(S.calls.length, 0, "none of those reached the voice service");
});

test("the service's own refusal is the asker's; a service that's gone is a 502 in plain words", async () => {
  const api = client(box);
  S.status = 400;
  const bad = await api.post("/os/api/speech", { text: "hi", voice: "zz_nobody" });
  assert.equal(bad.status, 400);
  assert.match(bad.data.error, /The voice service: unknown voice/);
  S.status = 500;
  assert.equal((await api.post("/os/api/speech", { text: "hi" })).status, 502);
  S.status = 200;
  S.down = true;
  await new Promise((r) => setTimeout(r, 10));
  S.down = false;
  const closed = new Promise<void>((r) => tts.close(() => r()));
  tts.closeAllConnections();
  await closed;
  const gone = await api.post("/os/api/speech", { text: "hi" });
  assert.equal(gone.status, 502);
  assert.match(gone.data.error, /The voice service didn't answer/);
  const g = await api.get("/os/api/speech");
  assert.deepEqual([g.data.on, g.data.ok], [true, false]);
  assert.match(g.data.error, /didn't answer/);
  assert.equal(g.data.voices.length, 3, "the voices it last listed stay on screen");
});
