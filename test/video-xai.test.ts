// Studio → Video's xAI engine: Grok Imagine on the owner's xAI sign-in through Hermes, NEVER the xAI API key. A stand-in
// for server/xai-video.py (fixtures/fake-xai-video.mjs) answers the way the helper does; a local server is xAI's video link.
import { after, before, test } from "node:test";
import assert from "node:assert/strict";
import { createServer, type Server } from "node:http";
import { chmodSync, existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { ChildProcess } from "node:child_process";
import { client, configure, sandbox, start, stop, type Box } from "./helpers.ts";

let box: Box, srv: ChildProcess, api: ReturnType<typeof client>, clips: Server;
let LOG = "", CTRL = "", HERMES = "";
const CLIP = Buffer.concat([Buffer.from([0, 0, 0, 0x18]), Buffer.from("ftypmp42"), Buffer.alloc(8192, 7)]);
const calls = () => existsSync(LOG) ? readFileSync(LOG, "utf8").trim().split("\n").filter(Boolean).map((l) => JSON.parse(l)) : [];

before(async () => {
  box = await sandbox();
  clips = createServer((_q, res) => { res.writeHead(200, { "content-type": "video/mp4" }); res.end(CLIP); }).listen(0, "127.0.0.1");
  await new Promise((r) => clips.once("listening", r));
  const host = `127.0.0.1:${(clips.address() as any).port}`;
  const bin = join(box.dir, "bin");
  mkdirSync(bin);
  // "Hermes' Python": the stand-in, given the same arguments the real helper gets
  writeFileSync(join(bin, "hermes-python"), `#!/bin/sh\nexec "${process.execPath}" "${join(import.meta.dirname, "fixtures", "fake-xai-video.mjs")}" "$@"\n`);
  chmodSync(join(bin, "hermes-python"), 0o755);
  HERMES = join(box.dir, "hermes-agent");
  configure(box, (c) => { c.studio.video = { xai: { python: join(bin, "hermes-python"), hermes: HERMES } }; });
  LOG = join(box.dir, "xai.log"); CTRL = join(box.dir, "xai.ctrl");
  srv = await start(box, {
    XAI_API_KEY: "xai-key-that-must-never-reach-video", XAI_BASE_URL: "https://elsewhere.example/v1", BWOS_XAI_TEST_HOST: host,
    FAKE_XAI_LOG: LOG, FAKE_XAI_CTRL: CTRL, FAKE_XAI_SEEN: join(box.dir, "xai-seen.json"), FAKE_XAI_VIDEO: `http://${host}/video.mp4`,
  });
  api = client(box);
});
after(async () => { if (srv) await stop(srv); clips?.close(); });

async function finished(id: string) {
  for (const until = Date.now() + 60_000; Date.now() < until; await new Promise((r) => setTimeout(r, 250))) {
    const j = (await api.get(`/os/api/studio/video/${id}`)).data;
    if (j.status === "done" || j.status === "failed") return j;
  }
  throw new Error("clip never finished");
}

test("Grok Imagine is offered on the xAI sign-in, free of the month's cap", async () => {
  writeFileSync(CTRL, "");
  const st = (await api.get("/os/api/studio/video")).data.status;
  const m = st.models.find((x: any) => x.id === "grok-imagine");
  assert.ok(m, JSON.stringify(st.models));
  assert.equal(m.engine, "xai");
  assert.deepEqual(st.xai, { ok: true, signedIn: true });
  const e = (await api.post("/os/api/studio/video/estimate", { model: "grok-imagine", prompt: "a hard hat spinning slowly", seconds: 8 })).data;
  assert.equal(e.usd, 0);
  assert.equal(e.free, true);
});

test("a clip goes to xAI through Hermes' Python with a bare environment, and lands in the Library", async () => {
  writeFileSync(CTRL, ""); writeFileSync(LOG, "");
  const r = await api.post("/os/api/studio/video", { model: "grok-imagine", prompt: "a yellow hard hat on a workbench, slow push-in", seconds: 8, aspect: "9:16", resolution: "720p", audio: true });
  assert.equal(r.status, 200, JSON.stringify(r.data));
  assert.equal(r.data.engine, "xai");
  const j = await finished(r.data.id);
  assert.equal(j.status, "done", j.error);
  assert.match(j.output, /^Inbox\/Studio\/Video\/\d{4}-\d\d-\d\d_.*__video\.mp4$/);
  assert.deepEqual(readFileSync(join(box.library, j.output)), CLIP);
  assert.equal((await api.get("/os/api/studio/video")).data.status.money.spent, 0, "nothing counted against the cap");
  const seen = calls();
  assert.ok(seen.length >= 3, "submit, then a check or two");
  for (const c of seen) {
    assert.equal(c.keyReached, false, "neither XAI_API_KEY nor an xAI base-URL override ever reaches the helper");
    assert.deepEqual(c.args.slice(0, 4), ["-I", "-B", c.args[2], HERMES], "Python isolated, the helper, then Hermes' root");
    assert.match(c.args[2], /server\/xai-video\.py$/);
  }
  const submit = seen.find((c) => c.cmd === "submit");
  assert.deepEqual([submit.input.prompt, submit.input.seconds, submit.input.aspect, submit.input.resolution, submit.input.audio], ["a yellow hard hat on a workbench, slow push-in", 8, "9:16", "720p", true]);
});

test("xAI's failure is the job's reason; xAI can't cancel, so the OS says so", async () => {
  writeFileSync(CTRL, "fail");
  const r = await api.post("/os/api/studio/video", { model: "grok-imagine", prompt: "fail me please", seconds: 5 });
  assert.equal(r.status, 200);
  const c = await api.post(`/os/api/studio/video/${r.data.id}/cancel`);
  assert.equal(c.status, 409);
  assert.match(c.data.error, /xAI can't stop a clip once it has it/);
  const j = await finished(r.data.id);
  assert.equal(j.status, "failed");
  assert.match(j.error, /the model couldn't make it/);
});

test("signed out of xAI: refused with how to sign in, never the API key", async () => {
  writeFileSync(CTRL, "signedout"); writeFileSync(LOG, "");
  const r = await api.post("/os/api/studio/video", { model: "grok-imagine", prompt: "while signed out", seconds: 5 });
  assert.equal(r.status, 409, JSON.stringify(r.data));
  assert.match(r.data.error, /xAI isn't signed in on Hermes .*hermes auth add xai-oauth.*never falls back to the xAI API key/);
  const j = (await api.get("/os/api/studio/video")).data.jobs.find((x: any) => x.prompt === "while signed out");
  assert.equal(j.status, "failed");
  for (const c of calls()) assert.equal(c.keyReached, false);
  writeFileSync(CTRL, "");
});
