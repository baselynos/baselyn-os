// The OS's own side of a recording that didn't finish: Try again on Settings → Phones → View recordings, and the
// "If home can't listen, use xAI" switch under the Home / xAI choice. The owner's only: no agent key or other sign-in.
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { AGENT_KEY, client, configure, sandbox, start, stop } from "./helpers.ts";

const API = "/os/api/app-line";
const viewer = "4a".repeat(32);
const later = new Date(Date.now() + 60 * 60_000).toISOString(); // the OS's own next try, an hour off

function fixture(dir: string, state: "failed" | "ready", audio = true) {
  const id = randomUUID(), transfer = "ab".repeat(16), folder = join(dir, "data", "app-line", "recordings", id);
  mkdirSync(join(folder, transfer), { recursive: true, mode: 0o700 });
  if (audio) writeFileSync(join(folder, transfer, "0"), Buffer.from("not really audio"), { mode: 0o600 });
  const started = "2026-12-02T08:00:00.000Z";
  const row = { owner: "fixture-phone", format: { codec: "aac-adts", sampleRate: 16000, channels: 1, bitrate: 32000 },
    recording: { id, title: "Sample walk-through", started, seconds: 1, state, parts: [{ kind: "in-person", started, seconds: 1, app: null }],
      marks: [], speakers: [], summary: null, todos: [], project: null },
    parts: [{ transfer, kind: "in-person", started, seconds: 1, app: null, finished: true }], segments: [], audio: null,
    ...state === "failed" && { retryAt: later, autoRetries: 1 } };
  writeFileSync(join(folder, "recording.json"), JSON.stringify(row), { mode: 0o600 });
  return { id, saved: () => JSON.parse(readFileSync(join(folder, "recording.json"), "utf8")) };
}

test("Try again and the xAI fallback switch are the owner's, in plain words", { timeout: 40_000 }, async (t) => {
  const box = await sandbox();
  configure(box, (cfg) => {
    cfg.instance = { product: "Sample OS", owner: "Alex" };
    cfg.features = { appLine: true };
    cfg.studio.video = { xai: { python: "/nonexistent/python", hermes: "/nonexistent/hermes" } };
  });
  const failed = fixture(box.dir, "failed"), ready = fixture(box.dir, "ready"), gone = fixture(box.dir, "failed", false);
  const server = await start(box, { BWOS_USERS: "fixture:viewer:" + viewer });
  t.after(async () => { await stop(server); rmSync(box.dir, { recursive: true, force: true }); });
  const owner = client(box);
  const as = (headers: Record<string, string>) => (method: string, path: string, body?: unknown) => owner.raw(method, path, body, headers);
  const someone = as({ cookie: "bwos=" + viewer }), agent = as({ authorization: "Bearer " + AGENT_KEY });

  // The recording page says when the OS will try by itself and whether xAI redo is available.
  assert.equal((await owner.get(`${API}/recordings/${failed.id}`)).data.recording.retryAt, later);
  assert.equal((await owner.get(`${API}/recordings/${ready.id}`)).data.recording.retryAt, undefined);
  assert.equal((await owner.get(`${API}/recordings/${ready.id}`)).data.xaiAvailable, true);

  for (const knock of [someone, agent]) assert.equal((await knock("POST", `${API}/recordings/${failed.id}/retry`)).status, 403);
  assert.equal(failed.saved().recording.state, "failed");
  const finished = await owner.post(`${API}/recordings/${ready.id}/retry`);
  assert.deepEqual([finished.status, finished.data], [409, { error: "This recording already finished." }]);
  const redone = await owner.post(`${API}/recordings/${ready.id}/retry`, { redo: true, source: "xai" });
  assert.deepEqual([redone.status, redone.data], [200, {}]);
  assert.equal(ready.saved().autoRetries, 0, "redo starts a fresh transcription run on a finished recording");
  assert.notEqual(ready.saved().recording.state, "ready");
  const missing = await owner.post(`${API}/recordings/${gone.id}/retry`);
  assert.deepEqual([missing.status, missing.data], [404, { error: "The audio for this recording is no longer on your OS." }]);
  assert.equal((await owner.post(`${API}/recordings/not-a-recording/retry`)).status, 404);
  const again = await owner.post(`${API}/recordings/${failed.id}/retry`);
  assert.deepEqual([again.status, again.data], [200, {}]);
  assert.equal(failed.saved().autoRetries, 0, "the owner's try starts the count over");

  const switchPath = `${API}/recording-xai-fallback`;
  assert.equal((await owner.get(`${API}/devices`)).data.xaiWhenHomeDown, true, "on until the owner turns it off");
  for (const knock of [someone, agent]) assert.equal((await knock("POST", switchPath, { enabled: false })).status, 403);
  assert.equal((await owner.post(switchPath, { enabled: "no" })).status, 400);
  assert.deepEqual((await owner.post(switchPath, { enabled: false })).data, { xaiWhenHomeDown: false });
  assert.equal((await owner.get(`${API}/devices`)).data.xaiWhenHomeDown, false);
  const settings = JSON.parse(readFileSync(join(box.dir, "data", "app-line", "recording-settings.json"), "utf8"));
  assert.equal(settings.xaiWhenHomeDown, false);
});

test("without the Grok sign-in there's no fallback switch to see or set", { timeout: 40_000 }, async (t) => {
  const box = await sandbox();
  configure(box, (cfg) => { cfg.features = { appLine: true }; });
  const server = await start(box);
  t.after(async () => { await stop(server); rmSync(box.dir, { recursive: true, force: true }); });
  const owner = client(box);
  assert.equal((await owner.get(`${API}/devices`)).data.xaiWhenHomeDown, undefined);
  assert.equal((await owner.post(`${API}/recording-xai-fallback`, { enabled: true })).status, 409);
});
