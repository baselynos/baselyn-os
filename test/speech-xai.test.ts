// Voice mode's xAI voices (server/speech-xai.ts through server/speech.ts): xAI's voices beside the home ones where the OS
// has the owner's xAI sign-in through Hermes, read on that sign-in (never the API key), falling back to the home default
// voice when xAI is signed out, down, too slow or refuses, and an OS without the sign-in exactly as before. "Hermes'
// Python" is test/fixtures/fake-xai-voice.mjs (steered by FAKE_XAI_CTRL), the home voice service a stand-in here, and the
// xAI API address a server that fails the test if anything reaches it. No real xAI, no real sign-in.
import { after, before, test } from "node:test";
import assert from "node:assert/strict";
import { createServer, type Server } from "node:http";
import { existsSync, mkdirSync, readdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { ChildProcess } from "node:child_process";
import { connectLocal } from "../server/app-line/local.ts";
import { configure, logOf, sandbox, start, stop, TOKEN, type Box } from "./helpers.ts";
import { fallbackNotice, pieceSizes, statLines, summary, voiceGroups, XAI_NOTE, type VoiceRow } from "../src/lib/speech-text.ts";

const MP3 = Buffer.concat([Buffer.from([0xff, 0xf3, 0x44, 0xc4]), Buffer.alloc(400, 1)]); // what the home stand-in "speaks"
const XAI_AUDIO = Buffer.concat([Buffer.from([0xff, 0xf3, 0x44, 0xc4]), Buffer.alloc(2044, 7)]); // what the xAI stand-in "speaks"
const HOME = { calls: [] as any[], down: false };
const VOICES = {
  default: "af_heart", featured: ["af_heart"],
  engines: [{ id: "kokoro", label: "Kokoro 82M", license: "Apache-2.0", device: "cuda", need_mb: 0, status: "ready", note: "" }],
  voices: [
    { id: "af_heart", name: "Heart", engine: "kokoro", engine_label: "Kokoro 82M", accent: "American", gender: "female", status: "ready", speed_ok: true, sample: "/samples/af_heart.mp3", stats: { first_s: 0.1 } },
    { id: "bm_george", name: "George", engine: "kokoro", engine_label: "Kokoro 82M", accent: "British", gender: "male", status: "ready", speed_ok: true, sample: null, stats: { first_s: 0.1 } },
  ],
};
let home: Server, apiTrap: Server, apiHits = 0;
let box: Box, srv: ChildProcess, bare: Box, bareSrv: ChildProcess, away: Box, awaySrv: ChildProcess;
let common: Record<string, string> = {};
let PY = "", HERMES = "", LOG = "", CTRL = "", AWAY_LOG = "", AWAY_CTRL = "", BARE_LOG = "", osSocket = "";
const SLOW_MS = 3000;
const LIMIT_BASE = 1200; // BWOS_SPEECH_XAI_MS: one piece's limit is this + 10 ms a character (25 s at most)
const REST = 2500; // BWOS_SPEECH_XAI_REST_MS
const ctrl = (mood: string, file = CTRL) => writeFileSync(file, mood);
const runs = (file = LOG) => (existsSync(file) ? readFileSync(file, "utf8").trim().split("\n").filter(Boolean).map((l) => JSON.parse(l)) : []);
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

before(async () => {
  home = createServer(async (req, res) => {
    if (req.url === "/health") return void res.end(JSON.stringify({ ok: true, device: "cuda", loaded: true }));
    if (req.url === "/voices") return void res.end(JSON.stringify(VOICES));
    if (req.url?.startsWith("/samples/")) { res.writeHead(200, { "content-type": "audio/mpeg" }); return void res.end(MP3); }
    let b = "";
    for await (const c of req) b += c;
    HOME.calls.push(JSON.parse(b));
    // (a real service's error can repeat what it was sent: the words must not travel on from there)
    if (HOME.down) { res.writeHead(500, { "content-type": "application/json" }); return void res.end(JSON.stringify({ error: `the card fell over saying: ${JSON.parse(b).text}` })); }
    const body = JSON.parse(b);
    res.writeHead(200, { "content-type": "audio/mpeg", "x-voice": body.voice ?? "af_heart", "x-synth-ms": "42" });
    res.end(MP3);
  });
  apiTrap = createServer((_q, res) => { apiHits++; res.writeHead(500); res.end(); });
  await Promise.all([new Promise<void>((r) => home.listen(0, "127.0.0.1", () => r())), new Promise<void>((r) => apiTrap.listen(0, "127.0.0.1", () => r()))]);
  const speechUrl = `http://127.0.0.1:${(home.address() as any).port}`;
  [box, bare, away] = await Promise.all([sandbox(), sandbox(), sandbox()]);
  PY = join(box.dir, "hermes-python");
  writeFileSync(PY, `#!/bin/sh\nexec "${process.execPath}" "${join(import.meta.dirname, "fixtures", "fake-xai-voice.mjs")}" "$@"\n`, { mode: 0o755 });
  HERMES = join(box.dir, "hermes-agent");
  mkdirSync(HERMES);
  [LOG, CTRL, AWAY_LOG, AWAY_CTRL, BARE_LOG] = ["xai.log", "xai.ctrl", "away.log", "away.ctrl", "bare.log"].map((f) => join(box.dir, f));
  ctrl("");
  ctrl("down", AWAY_CTRL);
  osSocket = join(box.dir, "sock", "os.sock");
  const xaiCfg = (c: any) => { c.speech = { voice: "bm_george" }; c.studio.video = { xai: { python: PY, hermes: HERMES } }; };
  configure(box, (c) => {
    xaiCfg(c);
    c.instance = { product: "Sample OS", owner: "Rowan" };
    c.features = { appLine: true, crew: true, files: false };
    c.appLine = { osSocket };
    c.hermes = { profiles: [{ id: "default", name: "Fern" }, { id: "juno", name: "Juno" }] };
  });
  configure(away, xaiCfg);
  configure(bare, (c) => { c.speech = { voice: "bm_george" }; }); // a home voice service and no xAI sign-in (Kira's, Robin's, a fresh one)
  common = { BWOS_SPEECH_URL: speechUrl, XAI_API_KEY: "xai-must-never-be-used", BWOS_XAI_API: `http://127.0.0.1:${(apiTrap.address() as any).port}`,
    FAKE_XAI_SLOW_MS: String(SLOW_MS), BWOS_SPEECH_XAI_MS: String(LIMIT_BASE), BWOS_SPEECH_XAI_REST_MS: String(REST) };
  [srv, awaySrv, bareSrv] = await Promise.all([
    start(box, { ...common, FAKE_XAI_LOG: LOG, FAKE_XAI_CTRL: CTRL, BWOS_APP_LINE_LOCAL_KEY: "47".repeat(32) }),
    start(away, { ...common, FAKE_XAI_LOG: AWAY_LOG, FAKE_XAI_CTRL: AWAY_CTRL }),
    start(bare, { ...common, FAKE_XAI_LOG: BARE_LOG }),
  ]);
});
after(async () => {
  await Promise.all([srv && stop(srv), awaySrv && stop(awaySrv), bareSrv && stop(bareSrv)]);
  home?.close(); apiTrap?.close();
});
const as = (b: Box) => (method: string, path: string, body?: unknown, signal?: AbortSignal) =>
  fetch(b.base + path, { method, signal, headers: { cookie: `bwos=${TOKEN}`, ...(body !== undefined ? { "content-type": "application/json" } : {}) }, body: body === undefined ? undefined : JSON.stringify(body) })
    .then(async (r) => ({ status: r.status, headers: r.headers, buf: Buffer.from(await r.arrayBuffer()) }));
const json = (r: { buf: Buffer }) => JSON.parse(r.buf.toString());

// ── the words on screen ────────────────────────────────────────────────────────────────────────────────────────────
const xrow = (o: Partial<VoiceRow> = {}): VoiceRow => ({ id: "xai_eve", name: "Eve", engine: "xai", engineLabel: "xAI (Grok)", accent: "", gender: "", grade: "", note: "",
  license: "xAI's terms", status: "ready", speedOk: true, sample: true, stats: { wake_s: null, first_s: null, x_realtime: null, vram_mb: null, device: "xai", measured: null }, ...o });
const hrow = (o: Partial<VoiceRow> = {}): VoiceRow => ({ ...xrow(), id: "af_heart", name: "Heart", engine: "kokoro", engineLabel: "Kokoro 82M", license: "Apache-2.0",
  stats: { wake_s: null, first_s: 0.1, x_realtime: 48, vram_mb: 850, device: "cuda", measured: null }, ...o });

test("Settings: xAI's voices are their own group under the home ones, never cut by the shortlist, in plain words", () => {
  const g = voiceGroups([xrow(), hrow(), xrow({ id: "xai_rex", name: "Rex" }), hrow({ id: "bm_george", name: "George" })], ["af_heart"]);
  assert.deepEqual(g.map((x) => [x.engine, x.voices.map((v) => v.id)]), [["kokoro", ["af_heart"]], ["xai", ["xai_eve", "xai_rex"]]]);
  assert.equal(g[1].label, "xAI (Grok)");
  assert.equal(g[1].line, "on your Grok sign-in");
  assert.equal(voiceGroups([xrow({ stats: { ...xrow().stats, first_s: 2.4 } })])[0].line, "on your Grok sign-in, starts talking in about 2.4 s");
  assert.equal(voiceGroups([xrow({ status: "off" })])[0].line, "xAI isn't signed in right now");
  assert.equal(summary(xrow({ status: "off" })), "xAI isn't signed in");
  assert.equal(summary(xrow()), "ready");
  const lines = Object.fromEntries(statLines(xrow()).map((l) => [l.label, l.value]));
  assert.match(lines["Where it runs"], /words of each reply go to xAI/);
  assert.ok(!("Graphics memory" in lines), "no graphics card numbers for a voice that isn't on the card");
  assert.deepEqual(pieceSizes(xrow()), [120, 320], "a short first piece: each is a round trip to xAI");
  assert.match(XAI_NOTE, /send the words to xAI on your Grok sign-in/);
  assert.match(XAI_NOTE, /home voices stay in the house/);
  assert.equal(fallbackNotice("xai-away", "Eve", "George"), "xAI didn't answer, so George is reading");
  assert.match(fallbackNotice("xai-signin", "Eve", "George"), /^xAI isn't signed in right now, so George is reading\. Sign in again in Settings → Sign-ins\.$/);
  assert.equal(fallbackNotice("no-room", "Tara", "Heart"), "Tara has no room on the graphics card right now, so Heart is reading", "the home notice is as before");
  for (const words of [XAI_NOTE, ...statLines(xrow()).map((l) => l.value), fallbackNotice("xai-signin", "Eve", "George"), fallbackNotice("xai-away", "Eve", "George")])
    assert.doesNotMatch(words, /oauth|xai_|\b4\d\d\b|\b5\d\d\b|api key/i, words);
});

// ── an OS without the sign-in ──────────────────────────────────────────────────────────────────────────────────────
test("an OS without the xAI sign-in: no xAI voices, no helper started, nothing new in the log; an xai_ pick is refused", async () => {
  const b = as(bare);
  const t = Date.now();
  const s = json(await b("GET", "/os/api/speech"));
  assert.ok(Date.now() - t < 1500, "no extra wait");
  assert.deepEqual(s.voices.map((v: any) => v.id), ["af_heart", "bm_george"]);
  assert.deepEqual(s.engines.map((e: any) => e.id), ["kokoro"]);
  const p = await b("PUT", "/os/api/speech/pick", { voice: "xai_eve" });
  assert.equal(p.status, 400);
  assert.match(json(p).error, /xAI voices aren't set up on this OS/);
  HOME.calls = [];
  const r = await b("POST", "/os/api/speech", { text: "Hello." });
  assert.equal(r.status, 200);
  assert.equal(r.headers.get("x-fallback"), null);
  assert.deepEqual(HOME.calls, [{ text: "Hello.", voice: "bm_george", speed: 1, format: "mp3" }]);
  assert.deepEqual(runs(BARE_LOG), [], "the xAI helper never ran");
  assert.equal((await b("GET", "/os/api/speech/sample/xai_eve")).status, 404);
});

// ── the list ─────────────────────────────────────────────────────────────────────────────────────────────────────
test("status lists xAI's voices beside the home ones (their own engine), asking the helper once, never on the API key", async () => {
  const b = as(box);
  const s = json(await b("GET", "/os/api/speech"));
  assert.deepEqual(s.voices.map((v: any) => v.id), ["af_heart", "bm_george", "xai_eve", "xai_rex"]);
  const eve = s.voices[2];
  assert.deepEqual([eve.name, eve.engine, eve.engineLabel, eve.status, eve.speedOk, eve.sample, eve.featured], ["Eve", "xai", "xAI (Grok)", "ready", true, true, false]);
  assert.deepEqual(s.engines.map((e: any) => e.id), ["kokoro", "xai"]);
  assert.deepEqual(s.featured, ["af_heart"], "the home shortlist is untouched");
  await b("GET", "/os/api/speech");
  await b("GET", "/os/api/speech");
  const asked = runs().filter((r) => r.cmd === "voices");
  assert.equal(asked.length, 1, "kept, not asked on every status");
  assert.equal(asked[0].keyReached, false, "no xAI key or base-URL override reached the helper");
  assert.deepEqual(asked[0].args.slice(0, 2), ["-I", "-B"], "run like Studio → Voice");
  assert.match(asked[0].args[2], /server\/xai-voice\.py$/, "the same helper as Studio → Voice");
  assert.equal(asked[0].args.at(-2), HERMES);
  assert.equal(apiHits, 0, "nothing went to the xAI API on a key");
});

// ── speaking ─────────────────────────────────────────────────────────────────────────────────────────────────────
test("an xAI voice reads through the sign-in helper: MP3 back, speed held to xAI's 0.7 to 1.5, nothing in the Library, no caps", async () => {
  const b = as(box);
  HOME.calls = [];
  const before = runs().length;
  const r = await b("POST", "/os/api/speech", { text: "Hello there.", voice: "xai_eve", speed: 1.25 });
  assert.equal(r.status, 200, r.buf.toString());
  assert.ok(r.buf.equals(XAI_AUDIO));
  assert.deepEqual([r.headers.get("content-type"), r.headers.get("x-voice"), r.headers.get("x-fallback")], ["audio/mpeg", "xai_eve", null]);
  assert.deepEqual(HOME.calls, [], "the home service wasn't asked");
  const sp = runs().slice(before).filter((x) => x.cmd === "speak");
  assert.equal(sp.length, 1);
  const { out, ...sent } = sp[0].input;
  assert.deepEqual(sent, { text: "Hello there.", voice: "eve", language: "en", speed: 1.25, format: { codec: "mp3", sample_rate: 24000, bit_rate: 64000 } });
  assert.ok(!existsSync(out), "the helper's temp file is gone");
  await b("POST", "/os/api/speech", { text: "Fast.", voice: "xai_eve", speed: 2 });
  await b("POST", "/os/api/speech", { text: "Slow.", voice: "xai_eve", speed: 0.5 });
  assert.deepEqual(runs().filter((x) => x.cmd === "speak").slice(-2).map((x) => x.input.speed), [1.5, 0.7]);
  assert.ok(!existsSync(join(box.dir, "data", "studio-crew-voice.json")), "nothing counted against the crew's Studio → Voice caps");
  assert.deepEqual(statSync(join(box.dir, "library", "Inbox")).isDirectory() && !existsSync(join(box.dir, "library", "Inbox", "Studio")), true, "nothing saved to the Library");
});

test("the pick: an xAI voice on xAI's list is kept and read in; one xAI doesn't list is refused; the browser and the phone pick alike", async () => {
  const b = as(box);
  const p = await b("PUT", "/os/api/speech/pick", { voice: "xai_rex", speed: 1.1 });
  assert.equal(p.status, 200, p.buf.toString());
  assert.deepEqual(json(p).pick, { voice: "xai_rex", speed: 1.1 });
  assert.equal(json(await b("GET", "/os/api/speech")).voice, "xai_rex");
  const n = await b("PUT", "/os/api/speech/pick", { voice: "xai_nobody" });
  assert.equal(n.status, 400);
  assert.match(json(n).error, /xAI doesn't have that voice/);
  const r = await b("POST", "/os/api/speech", { text: "In my pick." });
  assert.equal(r.headers.get("x-voice"), "xai_rex");
  assert.deepEqual([runs().at(-1)!.input.voice, runs().at(-1)!.input.speed], ["rex", 1.1]);
  // back to a home voice any time
  assert.equal((await b("PUT", "/os/api/speech/pick", { voice: "af_heart", speed: 1 })).status, 200);
  HOME.calls = [];
  await b("POST", "/os/api/speech", { text: "Home again." });
  assert.equal(HOME.calls[0].voice, "af_heart");
});

test("xAI signed out: that piece is read in the home default voice, said so, and the sign-in watch hears it; picking is refused", async () => {
  const b = as(box);
  ctrl("signedout");
  try {
    HOME.calls = [];
    const r = await b("POST", "/os/api/speech", { text: "Signed out.", voice: "xai_eve" });
    assert.equal(r.status, 200);
    assert.ok(r.buf.equals(MP3), "never silence");
    assert.deepEqual([r.headers.get("x-voice"), r.headers.get("x-fallback"), r.headers.get("x-voice-asked")], ["bm_george", "xai-signin", "xai_eve"]);
    assert.deepEqual(HOME.calls, [{ text: "Signed out.", voice: "bm_george", speed: 1, format: "mp3" }]);
    const seen = JSON.parse(readFileSync(join(box.dir, "data", "signins.json"), "utf8"))["xai-oauth"];
    assert.match(seen.lastError.message, /Sign in again in Settings → Sign-ins/, "the OS's own words, not the helper's");
    const p = await b("PUT", "/os/api/speech/pick", { voice: "xai_eve" });
    assert.equal(p.status, 409);
    assert.match(json(p).error, /isn't signed in on this OS\. Sign in again in Settings → Sign-ins/);
    const s = json(await b("GET", "/os/api/speech"));
    assert.deepEqual(s.voices.filter((v: any) => v.engine === "xai").map((v: any) => [v.id, v.status, v.sample]), [["xai_eve", "off", false], ["xai_rex", "off", false]]);
  } finally { ctrl(""); }
  const ok = await b("POST", "/os/api/speech", { text: "Back.", voice: "xai_eve" });
  assert.equal(ok.headers.get("x-fallback"), null, "signed in again: xAI reads");
  assert.equal(JSON.parse(readFileSync(join(box.dir, "data", "signins.json"), "utf8"))["xai-oauth"].lastError, null);
});

test("xAI refuses a piece: the home voice reads that piece, and the next piece tries xAI again", async () => {
  const b = as(box);
  ctrl("refuse");
  const r = await b("POST", "/os/api/speech", { text: "Refused.", voice: "xai_eve" });
  ctrl("");
  assert.deepEqual([r.status, r.headers.get("x-voice"), r.headers.get("x-fallback")], [200, "bm_george", "xai-away"]);
  const n = await b("POST", "/os/api/speech", { text: "Next.", voice: "xai_eve" });
  assert.deepEqual([n.headers.get("x-voice"), n.headers.get("x-fallback")], ["xai_eve", null]);
});

test("xAI and the home service both down: it fails plainly, in fixed words, never the home service's own (which can repeat the text)", async () => {
  const b = as(box);
  ctrl("refuse");
  HOME.down = true;
  HOME.calls = [];
  const asked = runs().filter((x) => x.cmd === "speak").length;
  try {
    const r = await b("POST", "/os/api/speech", { text: "Nobody home, said the private marker.", voice: "xai_eve" });
    assert.equal(r.status, 502);
    assert.equal(json(r).error, "Neither xAI nor the home voice could read this piece. Try again in a minute.");
    assert.doesNotMatch(r.buf.toString(), /private marker|card fell over/);
    assert.equal(runs().filter((x) => x.cmd === "speak").length, asked + 1, "xAI was asked first");
    assert.deepEqual(HOME.calls.map((c) => c.voice), ["bm_george"], "then the home default voice");
  } finally { HOME.down = false; ctrl(""); }
});

test("xAI too slow: the home voice reads past the limit, and for a minute after the next pieces go straight home", async () => {
  const b = as(box);
  ctrl("slow");
  const t = Date.now();
  const r = await b("POST", "/os/api/speech", { text: "Too slow.", voice: "xai_eve" });
  const took = Date.now() - t;
  assert.deepEqual([r.status, r.headers.get("x-voice"), r.headers.get("x-fallback"), r.headers.get("x-voice-asked")], [200, "bm_george", "xai-away", "xai_eve"]);
  assert.ok(took >= LIMIT_BASE && took < SLOW_MS, `fell back at the limit, not after xAI (${took} ms)`);
  ctrl("");
  const spoke = runs().filter((x) => x.cmd === "speak").length;
  const next = await b("POST", "/os/api/speech", { text: "Resting.", voice: "xai_eve" });
  assert.equal(next.headers.get("x-fallback"), "xai-away");
  assert.equal(runs().filter((x) => x.cmd === "speak").length, spoke, "no helper started while xAI rests");
  await sleep(REST + 100);
  const back = await b("POST", "/os/api/speech", { text: "Awake.", voice: "xai_eve" });
  assert.equal(back.headers.get("x-fallback"), null);
  await sleep(SLOW_MS); // (the killed helper never finished its slow answer: checked in the next test's log)
  assert.ok(!runs().some((x) => x.slowDone), "the slow helper was stopped at the limit");
});

test("the page stopping a piece stops the xAI helper too, and nothing falls back", async () => {
  const b = as(box);
  ctrl("slow");
  HOME.calls = [];
  const stop = new AbortController();
  const pending = b("POST", "/os/api/speech", { text: "A".repeat(400), voice: "xai_eve" }, stop.signal).catch((e) => e);
  await sleep(400);
  stop.abort();
  assert.equal((await pending)?.name, "AbortError");
  await sleep(SLOW_MS + 500);
  ctrl("");
  assert.ok(!runs().some((x) => x.slowDone), "the helper was stopped, not left to finish");
  assert.deepEqual(HOME.calls, [], "a stopped piece isn't read by anyone");
});

test("a voice's sample: made through the helper on the first ▶, kept on disk (600), never spoken twice", async () => {
  const b = as(box);
  const before = runs().filter((x) => x.cmd === "speak").length;
  const [one, two] = await Promise.all([b("GET", "/os/api/speech/sample/xai_eve"), b("GET", "/os/api/speech/sample/xai_eve")]);
  assert.deepEqual([one.status, two.status, one.headers.get("content-type")], [200, 200, "audio/mpeg"]);
  assert.ok(one.buf.equals(XAI_AUDIO) && two.buf.equals(XAI_AUDIO));
  const made = runs().filter((x) => x.cmd === "speak").slice(before);
  assert.equal(made.length, 1, "two clicks at once: one sample spoken");
  assert.match(made[0].input.text, /^Hi, I'm Eve, one of xAI's voices\./);
  const file = join(box.dir, "data", "speech-samples", "xai_eve.mp3");
  assert.equal(statSync(file).mode & 0o777, 0o600);
  assert.equal(statSync(join(box.dir, "data", "speech-samples")).mode & 0o777, 0o700);
  ctrl("signedout");
  try {
    assert.equal((await b("GET", "/os/api/speech/sample/xai_eve")).status, 200, "kept: no helper needed");
    const rex = await b("GET", "/os/api/speech/sample/xai_rex");
    assert.equal(rex.status, 409);
    assert.match(json(rex).error, /Sign in again in Settings → Sign-ins/);
  } finally { ctrl(""); }
  assert.equal(runs().filter((x) => x.cmd === "speak").length, before + 2, "only rex's try ran after the first");
  assert.equal((await b("GET", "/os/api/speech/sample/xai_nobody")).status, 404);
});

test("xAI unreachable: a well-formed xAI pick is kept (as with the home voices), the home list shows, and every piece falls back", async () => {
  const b = as(away);
  const t = Date.now();
  const s = json(await b("GET", "/os/api/speech"));
  assert.ok(Date.now() - t < 3500, "the home list wasn't held up");
  assert.deepEqual(s.voices.map((v: any) => v.id), ["af_heart", "bm_george"]);
  assert.equal((await b("PUT", "/os/api/speech/pick", { voice: "xai_eve" })).status, 200);
  assert.equal((await b("PUT", "/os/api/speech/pick", { voice: "xai_Eve!" })).status, 400);
  const s2 = json(await b("GET", "/os/api/speech"));
  assert.deepEqual(s2.voices.filter((v: any) => v.engine === "xai").map((v: any) => [v.id, v.name]), [["xai_eve", "Eve"]], "the pick is still shown by name");
  const r = await b("POST", "/os/api/speech", { text: "Anyone?" });
  assert.deepEqual([r.status, r.headers.get("x-voice"), r.headers.get("x-fallback")], [200, "bm_george", "xai-away"]);
});

test("a slow xAI list never holds the home list past its short wait, and shows up once it lands", async () => {
  const slow = await sandbox();
  configure(slow, (c) => { c.speech = { voice: "bm_george" }; c.studio.video = { xai: { python: PY, hermes: HERMES } }; });
  const SC = join(slow.dir, "ctrl");
  writeFileSync(SC, "slow");
  const s = await start(slow, { ...common, FAKE_XAI_CTRL: SC, FAKE_XAI_SLOW_MS: String(SLOW_MS + 2000) });
  try {
    const t = Date.now();
    const first = json(await as(slow)("GET", "/os/api/speech"));
    const took = Date.now() - t;
    assert.ok(took < 3200, `waited ${took} ms`);
    assert.deepEqual(first.voices.map((v: any) => v.id), ["af_heart", "bm_george"]);
    await sleep(SLOW_MS + 2500 - took);
    const later = json(await as(slow)("GET", "/os/api/speech"));
    assert.deepEqual(later.voices.map((v: any) => v.id), ["af_heart", "bm_george", "xai_eve", "xai_rex"]);
  } finally { await stop(s); }
});

test("a pick waits at most 3 s for a slow xAI list (the phone gives voices.use 5 s), and keeps a well-formed id", async () => {
  const slow = await sandbox();
  configure(slow, (c) => { c.speech = { voice: "bm_george" }; c.studio.video = { xai: { python: PY, hermes: HERMES } }; });
  const SC = join(slow.dir, "ctrl");
  writeFileSync(SC, "slow");
  const s = await start(slow, { ...common, FAKE_XAI_CTRL: SC, FAKE_XAI_SLOW_MS: "8000" });
  try {
    const t = Date.now();
    const p = await as(slow)("PUT", "/os/api/speech/pick", { voice: "xai_eve" });
    const took = Date.now() - t;
    assert.equal(p.status, 200, p.buf.toString());
    assert.ok(took >= 2800 && took < 4000, `waited ${took} ms`);
  } finally { await stop(s); }
});

// ── the phone ────────────────────────────────────────────────────────────────────────────────────────────────────
test("the phone: voices.list shows xAI's voices ('xAI'), voices.use picks one per agent, speak reads in it within the size cap", async () => {
  const ws = await connectLocal(osSocket, "/os/api/app-line/local", "os", "47".repeat(32));
  const frames: any[] = [];
  ws.on("message", (raw) => frames.push(JSON.parse(raw.toString())));
  let n = 0;
  const call = async (m: string, p: unknown = {}) => {
    const id = String(++n);
    ws.send(JSON.stringify({ device: "sample-phone", req: { t: "req", id, m, p } }));
    for (let i = 0; i < 200; i++) { const f = frames.find((x) => x.res?.id === id); if (f) return f.res; await sleep(50); }
    throw new Error(`no answer to ${m}`);
  };
  try {
    await call("boot", { app: "Sample", protocol: 0, platform: "ios" });
    const list = (await call("voices.list")).r.voices;
    const x = list.filter((v: any) => v.id.startsWith("xai_"));
    assert.ok(x.length >= 2, JSON.stringify(list));
    assert.ok(x.every((v: any) => v.sounds === "xAI"));
    assert.equal((await call("voices.use", { agent: "juno", voice: "xai_rex" })).ok, true);
    const before = runs().filter((r) => r.cmd === "speak").length;
    const said = await call("speak", { agent: "juno", text: "From the phone." });
    assert.equal(said.ok, true, JSON.stringify(said));
    const spoke = runs().filter((r) => r.cmd === "speak").slice(before);
    assert.deepEqual(spoke.map((r) => r.input.voice), ["rex"], "Juno's own pick, read on xAI");
    assert.equal((await call("voices.use", { agent: "juno", voice: "xai_nobody" })).ok, false);
    ctrl("big");
    const big = await call("speak", { agent: "juno", text: "Too big." });
    ctrl("");
    assert.equal(big.ok, false, "over the phone's 4 MB a piece");
    assert.equal(big.error.kind, "too-big", JSON.stringify(big.error));
  } finally { ws.terminate(); }
});

// ── nothing from the helper or xAI reaches a log, a notification or a client ────────────────────────────────────
const MARK = "PRIVATE-WORDS-7f3a";
/** Every file under `dir`, as text (the OS's data folder: sign-ins, notifications, picks…). */
function everyFile(dir: string): string[] {
  const out: string[] = [];
  for (const e of readdirSync(dir, { withFileTypes: true })) {
    const p = join(dir, e.name);
    if (e.isDirectory()) out.push(...everyFile(p)); else if (e.isFile()) out.push(readFileSync(p).toString("latin1"));
  }
  return out;
}
test("what the helper or xAI says (a refusal echoing the words, junk on stderr, a sign-in error's detail) never reaches the log, the sign-in watch or the page", async () => {
  const b = as(box);
  const text = `Please read ${MARK} aloud.`;
  try {
    for (const mood of ["leak", "junk", "secret-signin"]) {
      ctrl(mood);
      const r = await b("POST", "/os/api/speech", { text, voice: "xai_eve" });
      assert.equal(r.status, 200, `${mood}: ${r.buf.toString()}`);
      assert.equal(r.headers.get("x-fallback"), mood === "secret-signin" ? "xai-signin" : "xai-away", mood);
      assert.ok(r.buf.equals(MP3), `${mood}: the home voice read it`);
      if (mood === "junk") { ctrl(""); await sleep(REST + 100); } // (junk is "xAI didn't answer": it rests a moment)
    }
    ctrl("leak");
    const s = await b("GET", "/os/api/speech/sample/xai_rex");
    assert.equal(s.status, 404);
    assert.doesNotMatch(s.buf.toString(), /Hi, I'm|refused "|stderr/, "the sample's error is the OS's own words");
  } finally { ctrl(""); }
  const log = logOf(srv);
  assert.match(log, /an xAI voice didn't read a piece \(refused, xAI said 400\)/, "the log still says what kind of failure it was");
  for (const leaked of [MARK, "stderr says", "Traceback", "not json", "Hi, I'm Rex", "token expired"]) assert.ok(!log.includes(leaked), `the log has "${leaked}":\n${log}`);
  const files = everyFile(join(box.dir, "data"));
  for (const leaked of [MARK, "token expired"]) assert.ok(!files.some((f) => f.includes(leaked)), `"${leaked}" was written under data/`);
  const seen = JSON.parse(readFileSync(join(box.dir, "data", "signins.json"), "utf8"))["xai-oauth"];
  assert.equal(seen.lastError.message, "xAI isn't signed in on this OS. Sign in again in Settings → Sign-ins.", "the sign-in watch gets the OS's fixed words");
  // signed in again: back to xAI
  assert.equal((await b("POST", "/os/api/speech", { text: "Back.", voice: "xai_eve" })).headers.get("x-fallback"), null);
});

// ── at most 4 helpers at once ────────────────────────────────────────────────────────────────────────────────────
test("at most 4 xAI helpers at once: a piece with no free slot is read at home straight away (no rest), a sample says try again and keeps nothing", async () => {
  const b = as(box);
  const spoke = () => runs().filter((x) => x.cmd === "speak").length;
  const sampleFile = join(box.dir, "data", "speech-samples", "xai_rex.mp3");
  ctrl("slow"); // each helper takes SLOW_MS, well inside a 1,000-character piece's limit
  const before = spoke();
  try {
    const four = Array.from({ length: 4 }, (_, i) => b("POST", "/os/api/speech", { text: `${i} ${"B".repeat(1000)}`, voice: "xai_eve" }));
    await sleep(600);
    assert.equal(spoke(), before + 4, "four helpers running");
    const t = Date.now();
    const fifth = await b("POST", "/os/api/speech", { text: "Fifth.", voice: "xai_eve" });
    assert.ok(Date.now() - t < 1000, `read at home straight away (${Date.now() - t} ms)`);
    assert.deepEqual([fifth.status, fifth.headers.get("x-voice"), fifth.headers.get("x-fallback"), fifth.headers.get("x-voice-asked")], [200, "bm_george", "xai-away", "xai_eve"]);
    const smp = await b("GET", "/os/api/speech/sample/xai_rex");
    assert.ok([502, 503].includes(smp.status), String(smp.status));
    assert.match(json(smp).error, /Try again in a moment/);
    assert.ok(!existsSync(sampleFile), "nothing kept");
    assert.equal(spoke(), before + 4, "no fifth helper, for the piece or the sample");
    const done = await Promise.all(four);
    assert.deepEqual(done.map((r) => r.headers.get("x-fallback")), [null, null, null, null], "the four were read by xAI");
  } finally { ctrl(""); }
  const next = await b("POST", "/os/api/speech", { text: "No rest.", voice: "xai_eve" });
  assert.equal(next.headers.get("x-fallback"), null, "a busy fallback doesn't make xAI rest");
});

test("eight pieces at once start four helpers; the slots come back after the helpers are stopped at the limit", async () => {
  const b = as(box);
  const spoke = () => runs().filter((x) => x.cmd === "speak").length;
  ctrl("slow");
  const before = spoke();
  let all;
  try { all = await Promise.all(Array.from({ length: 8 }, (_, i) => b("POST", "/os/api/speech", { text: `Piece ${i}.`, voice: "xai_eve" }))); }
  finally { ctrl(""); }
  assert.equal(spoke(), before + 4, "four helpers, not eight");
  assert.deepEqual(all.map((r) => [r.status, r.headers.get("x-fallback")]), Array(8).fill([200, "xai-away"]), "every piece read at home");
  await sleep(REST + 100); // (the four that timed out made xAI rest)
  const back = await Promise.all(Array.from({ length: 4 }, (_, i) => b("POST", "/os/api/speech", { text: `Again ${i}.`, voice: "xai_eve" })));
  assert.deepEqual(back.map((r) => r.headers.get("x-fallback")), [null, null, null, null], "all four slots free again");
});

// ── audio that isn't audio ───────────────────────────────────────────────────────────────────────────────────────
test("the helper says ok but the file isn't MP3: the piece is read at home; a sample isn't kept, and a kept one that isn't audio is made again", async () => {
  const b = as(box);
  ctrl("empty");
  const r = await b("POST", "/os/api/speech", { text: "Empty.", voice: "xai_eve" });
  ctrl("");
  assert.deepEqual([r.status, r.headers.get("x-voice"), r.headers.get("x-fallback")], [200, "bm_george", "xai-away"]);
  assert.ok(r.buf.equals(MP3), "never an empty 200");
  const file = join(box.dir, "data", "speech-samples", "xai_rex.mp3");
  ctrl("notmp3");
  const bad = await b("GET", "/os/api/speech/sample/xai_rex");
  ctrl("");
  assert.equal(bad.status, 502);
  assert.ok(!existsSync(file), "JSON isn't kept as a sample");
  mkdirSync(join(box.dir, "data", "speech-samples"), { recursive: true });
  writeFileSync(file, JSON.stringify({ error: "kept from before" }).padEnd(600), { mode: 0o600 });
  const before = runs().filter((x) => x.cmd === "speak").length;
  const again = await b("GET", "/os/api/speech/sample/xai_rex");
  assert.equal(again.status, 200);
  assert.ok(again.buf.equals(XAI_AUDIO), "made again through the helper");
  assert.equal(runs().filter((x) => x.cmd === "speak").length, before + 1);
  assert.ok(readFileSync(file).equals(XAI_AUDIO), "the good one is kept in its place");
  await sleep(REST + 100); // (the empty piece made xAI rest)
});

test("one xAI piece on the stand-in, request to bytes (the cost of starting the helper per piece)", async (t) => {
  const b = as(box), times: number[] = [], homeTimes: number[] = [];
  for (let i = 0; i < 5; i++) {
    let s = Date.now(); const r = await b("POST", "/os/api/speech", { text: "Measuring one piece.", voice: "xai_eve" }); times.push(Date.now() - s);
    assert.ok(r.buf.equals(XAI_AUDIO), "read by the xAI stand-in");
    s = Date.now(); await b("POST", "/os/api/speech", { text: "Measuring one piece.", voice: "af_heart" }); homeTimes.push(Date.now() - s);
  }
  const med = (a: number[]) => [...a].sort((x, y) => x - y)[2];
  t.diagnostic(`xAI stand-in piece: median ${med(times)} ms (${times.join(", ")}); home stand-in: median ${med(homeTimes)} ms`);
  assert.ok(med(times) < 2000);
});

test("xAI's odd voice ids map to well-formed ones and back to xAI's own", async () => {
  // a fresh list: restart with the "odd" stand-in (the list is kept an hour otherwise)
  await stop(srv);
  ctrl("odd");
  srv = await start(box, { ...common, FAKE_XAI_LOG: LOG, FAKE_XAI_CTRL: CTRL, BWOS_APP_LINE_LOCAL_KEY: "47".repeat(32) });
  try {
    const s = json(await as(box)("GET", "/os/api/speech"));
    assert.deepEqual(s.voices.filter((v: any) => v.engine === "xai").map((v: any) => [v.id, v.name]), [["xai_eve-v2", "Eve two"]],
      "Eve.V2 maps to xai_eve-v2; a one-letter id and a second one mapping the same are left out");
    await as(box)("POST", "/os/api/speech", { text: "Odd.", voice: "xai_eve-v2" });
    assert.equal(runs().filter((x) => x.cmd === "speak").at(-1)!.input.voice, "Eve.V2");
  } finally { ctrl(""); }
});
