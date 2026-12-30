// Settings → Sign-ins: the xAI (Grok) card, where Studio → Video's xAI engine is set up (studio.video.xai): the owner's
// SuperGrok sign-in that Hermes holds, NEVER the xAI API key. The status is the video helper's own (a stand-in here,
// fixtures/fake-xai-video.mjs); Test asks xAI about a clip that doesn't exist (free; nothing made); Sign in opens a
// terminal running Hermes' device-code sign-in (fixtures/fake-hermes-cli.mjs) with no xAI key in it. Crew → AI usage
// counts the clips made and says plainly that xAI publishes no allowance.
import { after, before, test } from "node:test";
import assert from "node:assert/strict";
import { createServer, type Server } from "node:http";
import { accessSync, chmodSync, constants, existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { dirname, join, resolve } from "node:path";
import type { ChildProcess } from "node:child_process";
import { WebSocket } from "ws";
import { client, configure, sandbox, start, stop, TOKEN, type Box } from "./helpers.ts";

const FAKE_SIGNIN = resolve(import.meta.dirname, "fixtures/fake-signin-cli.mjs");
const KEY = "xai-key-that-must-never-reach-the-sign-in";
let box: Box, srv: ChildProcess, api: ReturnType<typeof client>, clips: Server;
let LOG = "", CTRL = "", CLI_LOG = "", HERMES_CLI = "";
const lines = (f: string) => (existsSync(f) ? readFileSync(f, "utf8").trim().split("\n").filter(Boolean).map((l) => JSON.parse(l)) : []);
const item = async (id: string, fresh = true) => ((await api.get(`/os/api/signins${fresh ? "?fresh=1" : ""}`)).data.items as any[]).find((x) => x.id === id);
const system = async () => ((await api.get("/os/api/notify?limit=200")).data.items as any[]).filter((n) => n.category === "system");
const ptyBroken = (() => { // node-pty's spawn-helper on a Mac, as in signins-google.test.ts
  if (process.platform !== "darwin") return false;
  const helper = join(dirname(createRequire(import.meta.url).resolve("node-pty")), "..", "prebuilds", `darwin-${process.arch}`, "spawn-helper");
  try { accessSync(helper, constants.X_OK); return false; } catch { return `node-pty can't start a terminal on this Mac: chmod +x ${helper}`; }
})();

before(async () => {
  box = await sandbox();
  clips = createServer((_q, res) => { res.writeHead(200, { "content-type": "video/mp4" }); res.end(Buffer.concat([Buffer.from([0, 0, 0, 0x18]), Buffer.from("ftypmp42"), Buffer.alloc(4096, 7)])); }).listen(0, "127.0.0.1");
  await new Promise((r) => clips.once("listening", r));
  const host = `127.0.0.1:${(clips.address() as any).port}`;
  const bin = join(box.dir, "fake bin");
  mkdirSync(bin, { recursive: true });
  const shim = (name: string, fixture: string) => { writeFileSync(join(bin, name), `#!/bin/sh\nexec "${process.execPath}" "${join(import.meta.dirname, "fixtures", fixture)}" "$@"\n`); chmodSync(join(bin, name), 0o755); return join(bin, name); };
  const python = shim("hermes-python", "fake-xai-video.mjs");
  HERMES_CLI = shim("hermes", "fake-hermes-cli.mjs");
  const signin = join(box.dir, "fake-signin");
  mkdirSync(signin); mkdirSync(join(box.dir, "home"));
  configure(box, (c) => { c.terminals = true; c.studio.video = { xai: { python, hermes: join(box.dir, "hermes-agent") } }; });
  LOG = join(box.dir, "xai.log"); CTRL = join(box.dir, "xai.ctrl"); CLI_LOG = join(box.dir, "hermes-cli.log");
  srv = await start(box, {
    XAI_API_KEY: KEY, XAI_BASE_URL: "https://elsewhere.example/v1", BWOS_XAI_TEST_HOST: host, BWOS_HERMES_CLI: HERMES_CLI,
    FAKE_XAI_LOG: LOG, FAKE_XAI_CTRL: CTRL, FAKE_XAI_SEEN: join(box.dir, "xai-seen.json"), FAKE_XAI_VIDEO: `http://${host}/video.mp4`, FAKE_HERMES_CLI_LOG: CLI_LOG,
    BWOS_CLAUDE_BIN: FAKE_SIGNIN, BWOS_CODEX_BIN: FAKE_SIGNIN, FAKE_SIGNIN_DIR: signin, CODEX_HOME: join(box.dir, "codex-home"),
    SHELL: "/bin/sh", HOME: join(box.dir, "home"),
  });
  api = client(box);
});
after(async () => { if (srv) await stop(srv); clips?.close(); });

test("listed where xAI video is set up: signed in through Hermes, when it was last renewed, and no allowance to show", async () => {
  const x = await item("xai-oauth");
  assert.equal(x.name, "xAI (Grok)");
  assert.equal(x.state, "ok");
  assert.equal(x.detail, "Signed in through Hermes. xAI publishes no allowance for a SuperGrok sign-in, so how much is left can't be shown.");
  assert.equal(x.since, "2026-10-19T09:24:40.675623Z");
  assert.equal(x.sinceLabel, "last renewed");
  assert.deepEqual(x.fix, { kind: "terminal", launch: "xai-login", command: `'${HERMES_CLI}' auth add xai-oauth --no-browser`, label: "Sign in" });
  assert.equal(x.test, true);
  const calls = lines(LOG);
  assert.ok(calls.length && calls.every((c) => c.keyReached === false), "the xAI key never reaches Hermes' helper");
  assert.doesNotMatch(JSON.stringify(await api.get("/os/api/signins")), new RegExp(KEY));
});

test("Test asks xAI about a clip that doesn't exist: xAI took the sign-in, and nothing was made", async () => {
  writeFileSync(LOG, "");
  const t = await api.post("/os/api/signins/xai-oauth/test");
  assert.equal(t.status, 200);
  assert.equal(t.data.ok, true, t.data.message);
  assert.match(t.data.message, /^Worked in [\d.]+ s\. xAI took the sign-in \(asked about a clip that doesn't exist, so nothing was made\)\.$/);
  assert.equal(t.data.item.state, "ok");
  assert.ok(t.data.item.lastOkAt);
  const [check] = lines(LOG).filter((c) => c.cmd === "check");
  assert.match(check.input.requestId, /^[0-9a-f-]{36}$/, "a made-up id");
  assert.ok(!lines(LOG).some((c) => c.cmd === "submit"), "no clip asked for");
  assert.equal((await api.get("/os/api/studio/video")).data.jobs?.length ?? 0, 0);
});

test("xAI won't take the sign-in Hermes holds: signed out with Sign in, in our words (not xAI's API-key message), one notification", async () => {
  writeFileSync(CTRL, "badtoken");
  const t = await api.post("/os/api/signins/xai-oauth/test");
  assert.equal(t.data.ok, false);
  assert.equal(t.data.message, "xAI didn't accept the sign-in Hermes holds; sign in again.");
  assert.equal(t.data.item.state, "down");
  assert.equal(t.data.item.fix.launch, "xai-login");
  assert.doesNotMatch(JSON.stringify(t.data), /API key/i);
  await item("xai-oauth");
  assert.equal((await system()).filter((n) => n.title === "xAI (Grok) is signed out").length, 1);
  writeFileSync(CTRL, "");
  const again = await api.post("/os/api/signins/xai-oauth/test");
  assert.equal(again.data.ok, true, again.data.message);
  assert.equal(again.data.item.state, "ok", "a check xAI answers signs it back in");
});

test("a plan xAI won't serve (403) is said as such, and doesn't count as signed out", async () => {
  writeFileSync(CTRL, "tier");
  const t = await api.post("/os/api/signins/xai-oauth/test");
  assert.equal(t.data.ok, false);
  assert.match(t.data.message, /^xAI refused this account \(403\); its plan may not allow this use\./);
  assert.equal(t.data.item.state, "ok");
  writeFileSync(CTRL, "");
});

test("Hermes holds no xAI sign-in: signed out, the Sign in terminal offered, no Test", async () => {
  writeFileSync(CTRL, "signedout");
  const x = await item("xai-oauth");
  assert.equal(x.state, "down");
  assert.equal(x.detail, "Signed out. Grok Imagine clips fail until it's signed in again.");
  assert.equal(x.fix.launch, "xai-login");
  assert.equal(x.test, false);
  writeFileSync(CTRL, "");
  assert.equal((await api.post("/os/api/signins/xai-oauth/test")).data.item.state, "ok");
});

test("Crew → AI usage counts the clips made on the sign-in, by who asked, and says xAI publishes no allowance", async () => {
  const r = await api.post("/os/api/studio/video", { model: "grok-imagine", prompt: "a hard hat spinning slowly", seconds: 8, aspect: "16:9", resolution: "720p", audio: false });
  assert.equal(r.status, 200, JSON.stringify(r.data));
  for (const until = Date.now() + 60_000; ; await new Promise((res) => setTimeout(res, 250))) {
    const j = (await api.get(`/os/api/studio/video/${r.data.id}`)).data;
    if (j.status === "done") break;
    assert.ok(j.status !== "failed" && Date.now() < until, JSON.stringify(j));
  }
  const x = (await api.get("/os/api/usage")).data.xai;
  assert.deepEqual(x.last7, { clips: 1, seconds: 8, failed: 0, by: { owner: 1 } });
  assert.deepEqual(x.last30, x.last7);
  assert.equal(x.allowance, "xAI publishes no allowance for a SuperGrok sign-in, so how much is left can't be shown.");
  assert.ok((await item("xai-oauth", false)).lastOkAt, "a clip xAI took counts as the sign-in working");
});

test("Sign in opens a terminal running Hermes' device-code sign-in, with no xAI key in it", { skip: ptyBroken }, async () => {
  const s = await api.post("/os/api/pty", { agent: "xai-login" });
  assert.equal(s.status, 200, JSON.stringify(s.data));
  assert.equal(s.data.agent, "xai-login");
  const ws = new WebSocket(`ws://127.0.0.1:${box.port}/os/pty/${s.data.id}`, { headers: { cookie: `bwos=${TOKEN}` } });
  let text = "";
  await new Promise<void>((done, fail) => {
    const t = setTimeout(() => { ws.close(); fail(new Error(`never saw the code in: ${JSON.stringify(text)}`)); }, 30_000);
    ws.on("message", (d) => { text += String(d); if (/enter the code: WXYZ-1234/.test(text)) { clearTimeout(t); ws.close(); done(); } });
    ws.on("error", (e) => { clearTimeout(t); fail(e); });
  });
  assert.match(text, /accounts\.x\.ai\/oauth2\/device/);
  const [run] = lines(CLI_LOG);
  assert.deepEqual(run.args, ["auth", "add", "xai-oauth", "--no-browser"]);
  assert.equal(run.keyReached, false, "neither XAI_API_KEY nor an xAI base URL is in that terminal");
  assert.equal((await api.del(`/os/api/pty/${s.data.id}`)).status, 200);
});
