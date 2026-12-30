// Rendering on a connected computer (server/workers.ts, Render on… in the Edit Bay) against the real server, with a
// stand-in computer: what the door takes (a bearer key, never the cookie), hello and the kit, a version handed to one
// computer and no other, its preview as a .tar.gz, progress, the MP4 back into the Library; and every way it ends
// otherwise: never taken, gone quiet, stopped, restarted, a stale kit, not an MP4, a computer taken off.
import { after, before, test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import type { ChildProcess } from "node:child_process";
import { AGENT_KEY, client, sandbox, start, stop, type Box } from "./helpers.ts";

const FIX = resolve(import.meta.dirname, "fixtures");
const REPO = resolve(import.meta.dirname, "..");
const LOCK = createHash("sha1").update(readFileSync(join(REPO, "server", "motion-base", "package-lock.json"))).digest("hex");
let box: Box, srv: ChildProcess, api: ReturnType<typeof client>;
const st: Record<string, any> = {};

function skills(root: string) {
  const w = (rel: string, body: string) => { mkdirSync(join(root, rel, ".."), { recursive: true }); writeFileSync(join(root, rel), body); };
  w("remotion-field-manual/SKILL.md", "# Remotion Field Manual (test)\n");
  w("remotion-field-manual/reference/src/index.ts", "registerRoot(RemotionRoot);\n");
  w("remotion-field-manual/reference/src/Root.tsx", "// the worked example: OpBrief\n");
  w("hyperframes-field-manual/SKILL.md", "# HyperFrames Field Manual (test)\n");
  w("hyperframes-field-manual/reference/index.html", '<html><head></head><body><div id="root" data-composition-id="main" data-start="0" data-width="1920" data-height="1080" data-duration="8"></div></body></html>\n');
}
const until = async <T,>(fn: () => Promise<T> | T, ok: (v: T) => boolean, ms = 20_000) => {
  const t = Date.now();
  for (;;) {
    const v = await fn();
    if (ok(v)) return v;
    if (Date.now() - t > ms) throw new Error("timed out waiting: " + JSON.stringify(v).slice(0, 800));
    await new Promise((r) => setTimeout(r, 60));
  }
};
const job = (id: string) => api.get(`/os/api/studio/motion/${id}`).then((r) => r.data);
const settled = (id: string, n = 1) => until(() => job(id), (j) => j.runs?.length >= n && ["ready", "done", "failed", "canceled"].includes(j.runs[n - 1].status));
const make = async (b: Record<string, unknown> = {}) => {
  const j = await settled((await api.post("/os/api/studio/motion", { engine: "remotion", aspect: "16:9", seconds: 2, via: "claude", prompt: "A lower third", ...b })).data.id);
  assert.equal(j.runs[0].status, "ready", j.runs[0].error);
  return j.id as string;
};

// a stand-in computer: its key, the id hello gave it, and nothing else (no cookie, as a real one has none)
function computer(keyOf = AGENT_KEY) {
  let wid = "";
  const call = async (method: string, path: string, body?: unknown, raw?: Uint8Array) => {
    const r = await fetch(box.base + path, {
      method, body: raw ? (raw as Uint8Array<ArrayBuffer>) : body === undefined ? undefined : JSON.stringify(body),
      headers: { authorization: `Bearer ${keyOf}`, "x-bwos-worker": wid, ...(body !== undefined ? { "content-type": "application/json" } : {}) },
    });
    const buf = Buffer.from(await r.arrayBuffer());
    let data: any = buf.toString("utf8");
    try { data = JSON.parse(data); } catch {}
    return { status: r.status, data, buf, type: r.headers.get("content-type") };
  };
  const me = {
    call,
    get id() { return wid; },
    async hello(extra: Record<string, unknown> = {}) {
      const r = await call("POST", "/os/api/worker/hello", { device: "mac-0123456789abcdef", label: "Pat's Mac Studio", caps: { platform: "darwin", arch: "arm64", cpu: "Apple M4 Max", cores: 16, memGB: 64, gpus: [{ name: "Apple M4 Max", cores: 40, memGB: null }], node: "22.12.0" }, kit: { state: "ready", lock: LOCK, bytes: 6e8 }, version: "1", ...extra });
      if (r.status === 200) wid = r.data.worker;
      return r;
    },
    next: (lock = LOCK) => call("POST", "/os/api/worker/next", { lock, waitMs: 400 }),
    progress: (jid: string, progress: number, activity = "rendered 10/60 frames") => call("POST", `/os/api/worker/jobs/${jid}/progress`, { progress, activity }),
    result: (jid: string, bytes: Uint8Array) => call("PUT", `/os/api/worker/jobs/${jid}/result`, undefined, bytes),
  };
  return me;
}
// what a render of a 2-second 16:9 version is: 1920×1080, 2 s (made once; anything else isn't kept)
const MP4: Record<string, Uint8Array> = {};
const mp4 = (size = "1920x1080", secs = 2) => (MP4[`${size}/${secs}`] ??= (() => {
  const f = join(mkdtempSync(join(tmpdir(), "bwos-mp4-")), "out.mp4");
  execFileSync("ffmpeg", ["-y", "-loglevel", "error", "-f", "lavfi", "-i", `color=c=0x15181C:s=${size}:d=${secs}:r=30`, "-pix_fmt", "yuv420p", f]);
  return new Uint8Array(readFileSync(f));
})());
// a real 1920×1080, 2-second MP4 whose picture data is zeroed: its header says all the right things, nothing decodes
const broken = () => {
  const b = Buffer.from(mp4());
  for (let i = 0; i + 8 <= b.length;) {
    const size = b.readUInt32BE(i), kind = b.toString("latin1", i + 4, i + 8);
    if (kind === "mdat") { b.fill(0, i + 8, i + size); break; }
    i += size || b.length;
  }
  return new Uint8Array(b);
};

// quiet longer than ONLINE_MS = away; the clocks short, so the tests can watch every way a job ends
const ENV = () => ({
  BWOS_MOTION_SKILLS: join(box.dir, "skills"), BWOS_MOTION_RENDER_CMD: join(FIX, "fake-render.mjs"), BWOS_MOTION_TOOLS_CMD: join(FIX, "fake-motion-tools.mjs"),
  BWOS_CLAUDE_BIN: join(FIX, "fake-motion-model.mjs"), BWOS_CODEX_BIN: join(FIX, "fake-motion-model.mjs"),
  BWOS_MOTION_RENDER_TIMEOUT_MS: "8000", FAKE_STILLS_MS: "50",
  BWOS_WORKER_PICKUP_MS: "1500", BWOS_WORKER_SILENT_MS: "2500", BWOS_WORKER_WAIT_MS: "1000", BWOS_WORKER_ONLINE_MS: "8000",
});
before(async () => {
  mp4(); // encode the 1080p fixture before any test starts so ffmpeg under CPU load never outruns BWOS_WORKER_SILENT_MS
  box = await sandbox();
  skills(join(box.dir, "skills"));
  srv = await start(box, ENV());
  api = client(box);
  await until(() => api.get("/os/api/thinkers"), (r) => r.data.find((t: any) => t.id === "claude")?.models?.length > 0);
  st.id = await make();
});
after(async () => { if (srv) await stop(srv); });

test("the door takes a computer's bearer key, never the owner's cookie; hello lists it for the owner", async () => {
  assert.equal((await fetch(`${box.base}/os/api/worker/hello`, { method: "POST", body: "{}" })).status, 403, "nobody");
  assert.equal((await api.post("/os/api/worker/hello", { device: "mac-0123456789abcdef" })).status, 403, "the owner's cookie isn't a computer");
  assert.equal((await computer("not-a-key-" + "z".repeat(40)).hello()).status, 403, "a key this OS never gave");
  const pc = computer();
  assert.equal((await pc.call("POST", "/os/api/worker/hello", { device: "../etc" })).status, 400, "a device id is plain");
  const hi = await pc.hello({ kit: { state: "missing" } });
  assert.equal(hi.status, 200);
  assert.match(hi.data.worker, /^[0-9a-f]{16}$/);
  assert.equal(hi.data.lock, LOCK, "the same lock the shared install here uses");
  assert.match(hi.data.tools, /^[0-9a-f]{40}$/);

  // the kit is this OS's own files: the pinned lockfile, the fence around Chrome, the Chrome finder
  const kit = await pc.call("GET", "/os/api/worker/kit");
  assert.equal(kit.status, 200);
  assert.deepEqual(Object.keys(kit.data.files).sort(), ["motion-chrome.sh", "motion-tools.mjs", "package-lock.json", "package.json"]);
  assert.equal(kit.data.files["motion-chrome.sh"], readFileSync(join(REPO, "server", "motion-chrome.sh"), "utf8"));
  assert.equal(kit.data.lock, LOCK);

  // the owner sees it (with why it can't render yet); an agent key can't list or forget computers
  const listed = (await api.get("/os/api/workers")).data.workers;
  assert.equal(listed.length, 1);
  assert.equal(listed[0].label, "Pat's Mac Studio");
  assert.equal(listed[0].by, "agent");
  assert.deepEqual(listed[0].caps.gpus, [{ name: "Apple M4 Max", cores: 40, memGB: null }]);
  assert.equal(listed[0].ready, false);
  assert.match(listed[0].why, /hasn't got this OS's render kit yet/);
  assert.ok(!("principal" in listed[0]) && !("device" in listed[0]), "never which key it is");
  assert.equal((await pc.call("GET", "/os/api/workers")).status, 403);
  assert.equal((await pc.call("DELETE", `/os/api/workers/${pc.id}`)).status, 403);
  // Motion's own state offers it under Render
  const offered = (await api.get("/os/api/studio/motion")).data.workers;
  assert.deepEqual(offered.map((w: any) => [w.id, w.ready]), [[pc.id, false]]);

  // a kit that isn't this OS's gets no job, whatever is waiting
  assert.equal((await api.post(`/os/api/studio/motion/${st.id}/render`, { n: 1, on: pc.id })).status, 409, "no kit yet: refused up front");
  await pc.hello();
  assert.equal((await api.get("/os/api/workers")).data.workers[0].ready, true);
  const stale = await pc.next("0".repeat(40));
  assert.deepEqual(stale.data, { job: null, lock: LOCK });
});

test("a version renders on the computer it was given to, and lands in the Library", async () => {
  const pc = computer(), other = computer();
  await pc.hello();
  await other.hello({ device: "mac-fedcba9876543210", label: "Someone else's Mac" });
  const asked = await api.post(`/os/api/studio/motion/${st.id}/render`, { n: 1, on: pc.id });
  assert.equal(asked.status, 200, JSON.stringify(asked.data));
  let j = await job(st.id);
  assert.equal(j.runs[0].status, "queued");
  assert.equal(j.runs[0].on, pc.id);
  assert.match(j.runs[0].activity, /waiting for Pat's Mac Studio to take it/);
  assert.equal((await api.post(`/os/api/studio/motion/${st.id}/render`, { n: 1, on: pc.id })).status, 409, "once");

  assert.equal((await other.next()).data.job, null, "another computer never sees it");
  const got = (await pc.next()).data.job;
  assert.ok(got, "it takes the job");
  assert.equal(got.kind, "remotion-render");
  assert.deepEqual([got.comp, got.width, got.height, got.fps, got.frames, got.version], ["Main", 1920, 1080, 30, 60, 1]);
  assert.ok(got.timeoutMs > 0 && got.maxBytes > 0);
  j = await job(st.id);
  assert.equal(j.runs[0].status, "rendering");
  assert.equal(j.runs[0].onLabel, "Pat's Mac Studio");
  assert.equal((await other.call("GET", `/os/api/worker/jobs/${got.jid}/files`)).status, 404, "not its job");

  // the preview it played, as a .tar.gz: index.html and the bundle, nothing from outside it
  const files = await pc.call("GET", `/os/api/worker/jobs/${got.jid}/files`);
  assert.equal(files.status, 200);
  assert.equal(files.type, "application/gzip");
  const tgz = join(mkdtempSync(join(tmpdir(), "bwos-tgz-")), "v.tgz");
  writeFileSync(tgz, files.buf);
  const names = execFileSync("tar", ["-tzf", tgz], { encoding: "utf8" }).split("\n").filter(Boolean);
  assert.ok(names.some((n) => /(^|\/)index\.html$/.test(n)), names.join(","));
  assert.ok(names.every((n) => !n.includes("..") && !n.startsWith("/")));

  const prog = await pc.progress(got.jid, 40);
  assert.deepEqual(prog.data, { stop: false });
  j = await job(st.id);
  assert.equal(j.runs[0].progress, 40);
  assert.equal(j.runs[0].activity, "rendered 10/60 frames · on Pat's Mac Studio");

  // not an MP4: refused, and the job is still its own to send again
  const junk = await pc.result(got.jid, new TextEncoder().encode("<html>not a video</html>"));
  assert.equal(junk.status, 422);
  assert.equal((await job(st.id)).runs[0].status, "rendering");
  assert.equal((await other.result(got.jid, mp4())).status, 404, "another computer can't send it");

  const sent = await pc.result(got.jid, mp4());
  assert.equal(sent.status, 200, JSON.stringify(sent.data));
  j = await until(() => job(st.id), (x) => x.runs[0].status === "done");
  const r = j.runs[0];
  assert.equal(r.file, "renders/v1.mp4");
  assert.ok(r.posterFile && r.video, "a poster, and filed in the Library");
  assert.ok(existsSync(join(box.dir, "data", "motion", st.id, "renders", "v1.mp4")));
  assert.ok(existsSync(join(box.library, r.video)), r.video);
  assert.ok(r.renderMs >= 0);
  assert.equal(r.renderError, null);
  assert.equal((await pc.result(got.jid, mp4())).status, 409, "once it's in, the job is over");
});

test("never taken, gone quiet, stopped, or the computer restarted: the version is ready again, saying why", async () => {
  const pc = computer();
  await pc.hello();

  // never taken
  const a = await make();
  assert.equal((await api.post(`/os/api/studio/motion/${a}/render`, { n: 1, on: pc.id })).status, 200);
  let j = await until(() => job(a), (x) => x.runs[0].status === "ready", 10_000);
  assert.match(j.runs[0].renderError, /Pat's Mac Studio didn't take it within 1 min/);

  // taken, then nothing more from it
  assert.equal((await api.post(`/os/api/studio/motion/${a}/render`, { n: 1, on: pc.id })).status, 200);
  const quiet = (await pc.next()).data.job;
  assert.ok(quiet);
  j = await until(() => job(a), (x) => x.runs[0].status === "ready", 10_000);
  assert.match(j.runs[0].renderError, /lost touch with Pat's Mac Studio during the render/);
  assert.equal((await pc.progress(quiet.jid, 50)).data.stop, true, "it hears it's over");
  assert.equal((await pc.result(quiet.jid, mp4())).status, 409, "and what it sends is refused");

  // stopped by the owner while it renders
  assert.equal((await api.post(`/os/api/studio/motion/${a}/render`, { n: 1, on: pc.id })).status, 200);
  const stopped = (await pc.next()).data.job;
  await pc.progress(stopped.jid, 20);
  assert.equal((await api.post(`/os/api/studio/motion/${a}/cancel`)).status, 200);
  j = await job(a);
  assert.equal(j.runs[0].status, "ready");
  assert.equal(j.runs[0].renderError, "canceled");
  assert.equal((await pc.progress(stopped.jid, 30)).data.stop, true);
  assert.equal((await pc.result(stopped.jid, mp4())).status, 409);

  // it said it failed
  assert.equal((await api.post(`/os/api/studio/motion/${a}/render`, { n: 1, on: pc.id })).status, 200);
  const failing = (await pc.next()).data.job;
  assert.equal((await pc.call("POST", `/os/api/worker/jobs/${failing.jid}/fail`, { error: "\u001b[31mError: Chrome crashed\u001b[0m" })).status, 200);
  j = await job(a);
  assert.equal(j.runs[0].renderError, "on Pat's Mac Studio: Error: Chrome crashed");

  // the computer restarted mid-render: its first hello ends what it had
  assert.equal((await api.post(`/os/api/studio/motion/${a}/render`, { n: 1, on: pc.id })).status, 200);
  assert.ok((await pc.next()).data.job);
  await pc.hello({ fresh: true });
  j = await job(a);
  assert.equal(j.runs[0].status, "ready");
  assert.match(j.runs[0].renderError, /Pat's Mac Studio restarted during the render/);

  // the version renders here as before, and nothing was left half-written
  assert.equal((await api.post(`/os/api/studio/motion/${a}/render`, { n: 1, on: "here" })).status, 200);
  j = await until(() => job(a), (x) => x.runs[0].status === "done" || !!x.runs[0].renderError);
  assert.equal(j.runs[0].status, "done", j.runs[0].renderError);
  assert.equal(j.runs[0].on, null);
});

test("what comes back has to be this version: a header-only file, the wrong size or length isn't kept", async () => {
  const pc = computer();
  await pc.hello();
  const id = await make();
  for (const [bytes, why] of [
    [Uint8Array.from([0, 0, 0, 12, 0x66, 0x74, 0x79, 0x70, 0x69, 0x73, 0x6f, 0x6d]), /doesn't play as a video/],
    [mp4("640x360", 2), /it's 640×360, not 1920×1080/],
    [mp4("1920x1080", 6), /it's 6\.\d+ s long, not 2 s/],
    [broken(), /pictures don't decode|frames, not 60|doesn't play/],
  ] as const) {
    assert.equal((await api.post(`/os/api/studio/motion/${id}/render`, { n: 1, on: pc.id })).status, 200);
    const got = (await pc.next()).data.job;
    const sent = await pc.result(got.jid, bytes);
    assert.equal(sent.status, 422, "the computer is told");
    const j = await job(id);
    assert.equal(j.runs[0].status, "ready");
    assert.match(j.runs[0].renderError, why);
    assert.equal(j.runs[0].file, null);
    assert.ok(!existsSync(join(box.dir, "data", "motion", id, "renders", "v1.mp4")), "nothing kept");
  }
});

test("a stopped upload is refused and its half-written file goes", async () => {
  const pc = computer();
  await pc.hello();
  const id = await make();
  assert.equal((await api.post(`/os/api/studio/motion/${id}/render`, { n: 1, on: pc.id })).status, 200);
  const got = (await pc.next()).data.job;
  // a slow upload: half the bytes, then Stop, then the rest
  const bytes = mp4();
  const half = bytes.length >> 1;
  let push!: (b: Uint8Array | null) => void;
  const body = new ReadableStream<Uint8Array>({ start(c) { push = (b) => (b ? c.enqueue(b) : c.close()); } });
  const sending = fetch(`${box.base}/os/api/worker/jobs/${got.jid}/result`, {
    method: "PUT", body, duplex: "half", headers: { authorization: `Bearer ${AGENT_KEY}`, "x-bwos-worker": pc.id, "content-length": String(bytes.length) },
  } as RequestInit).then((r) => r.status, () => 0);
  push(bytes.slice(0, half));
  await until(() => readdirSync(join(box.dir, "data", "motion", id, "renders")).some((f) => f.endsWith(".upload")), (v) => v, 5000);
  assert.equal((await api.post(`/os/api/studio/motion/${id}/cancel`)).status, 200);
  push(bytes.slice(half));
  push(null);
  assert.ok([0, 409].includes(await sending), "refused (or cut off)");
  await until(() => readdirSync(join(box.dir, "data", "motion", id, "renders")).filter((f) => f.endsWith(".upload")), (v) => v.length === 0, 5000);
  const j = await job(id);
  assert.equal(j.runs[0].status, "ready");
  assert.equal(j.runs[0].renderError, "canceled");
});

test("an agent key's computer is that key's: another key for the same agent can't take its job", async () => {
  await stop(srv);
  const second = "mira-key-two-" + "q".repeat(30);
  srv = await start(box, { ...ENV(), BWOS_AGENT_KEYS: `mira:${AGENT_KEY},mira:${second}` });
  const a = computer(), b = computer(second);
  await a.hello();
  await b.hello(); // the same device id, another key: another computer to the OS
  assert.notEqual(a.id, b.id);
  const id = await make();
  assert.equal((await api.post(`/os/api/studio/motion/${id}/render`, { n: 1, on: a.id })).status, 200);
  const stolen = await fetch(`${box.base}/os/api/worker/next`, { method: "POST", body: JSON.stringify({ lock: LOCK, waitMs: 200 }), headers: { authorization: `Bearer ${second}`, "x-bwos-worker": a.id, "content-type": "application/json" } });
  assert.equal(stolen.status, 409, "it can't speak as the other's computer");
  assert.ok((await a.next()).data.job, "the computer it was given to gets it");
});

test("HyperFrames stays on this OS; a computer that's away is refused up front; the owner can let one go", async () => {
  const pc = computer();
  await pc.hello();
  const hf = await make({ engine: "hyperframes" });
  const r = await api.post(`/os/api/studio/motion/${hf}/render`, { n: 1, on: pc.id });
  assert.equal(r.status, 409);
  assert.match(r.data.error, /HyperFrames versions render on this OS for now/);
  assert.equal((await job(hf)).runs[0].status, "ready", "nothing changed");
  const rem = await make();
  assert.equal((await api.post(`/os/api/studio/motion/${rem}/render`, { n: 1, on: "ffffffffffffffff" })).status, 404, "no such computer");
  assert.equal((await job(rem)).runs[0].status, "ready", "nothing changed");
  // a computer the OS knows, gone quiet longer than it asks for work: refused up front, saying so
  const sleepy = computer();
  await sleepy.hello({ device: "mac-5555555555555555", label: "Sleepy Mac" });
  await until(() => api.get("/os/api/workers"), (r) => r.data.workers.find((w: any) => w.id === sleepy.id)?.online === false, 15_000);
  const away = await api.post(`/os/api/studio/motion/${rem}/render`, { n: 1, on: sleepy.id });
  assert.equal(away.status, 409);
  assert.match(away.data.error, /Sleepy Mac isn't on right now/);
  assert.equal((await job(rem)).runs[0].status, "ready", "nothing changed");

  const gone = await api.del(`/os/api/workers/${pc.id}`);
  assert.equal(gone.status, 200);
  assert.ok(!gone.data.workers.some((w: any) => w.id === pc.id));
  assert.equal((await pc.next()).status, 409, "it says hello again before anything else");
});

test("a connected computer's own key opens the door, and taking the computer off closes it", async () => {
  const code = (await api.post("/os/api/connect/start", { origin: box.base })).data.command.match(/\/os\/connect\/([a-f0-9]{40})/)[1];
  const key = (await (await fetch(`${box.base}/os/connect/${code}/claim`, { method: "POST", body: "name=Robin%27s%20MacBook" })).text()).trim();
  assert.match(key, /^[a-f0-9]{64}$/);
  const mac = computer(key);
  const hi = await mac.hello({ label: "" });
  assert.equal(hi.status, 200);
  const listed = (await api.get("/os/api/connect")).data;
  const w = listed.workers.find((x: any) => x.id === mac.id);
  assert.equal(w.by, "computer");
  assert.equal(w.label, "Robin's MacBook", "the name it was connected under, when it gives none");
  assert.equal((await mac.call("GET", "/os/api/agent/actions")).status, 200, "its agent door still works as before");

  // it's rendering when it's taken off: the version is ready again at once, and what it sends after is refused
  const film = await make();
  assert.equal((await api.post(`/os/api/studio/motion/${film}/render`, { n: 1, on: mac.id })).status, 200);
  const got = (await mac.next()).data.job;
  assert.ok(got);
  const id = listed.computers.find((c: any) => c.label === "Robin's MacBook").id;
  assert.equal((await api.del(`/os/api/connect/${id}`)).status, 200);
  const j = await job(film);
  assert.equal(j.runs[0].status, "ready");
  assert.match(j.runs[0].renderError, /Robin's MacBook was taken off/);
  assert.equal((await mac.result(got.jid, mp4())).status, 403);
  assert.equal((await mac.hello()).status, 403, "taken off: the door is shut");
  assert.ok(!(await api.get("/os/api/workers")).data.workers.some((x: any) => x.id === mac.id), "and it isn't offered");
});

test("Motion switched off: no render door", async () => {
  assert.equal((await api.put("/os/api/features", { motion: false })).status, 200);
  try {
    assert.equal((await computer().hello()).status, 404);
    assert.equal((await api.get("/os/api/workers")).status, 404);
  } finally { await api.put("/os/api/features", { motion: true }); }
});

test("the worker reports this computer as it is (--status), without a key or the network", () => {
  const home = mkdtempSync(join(tmpdir(), "bwos-worker-home-"));
  const out = JSON.parse(execFileSync(process.execPath, [join(REPO, "scripts", "bwos-worker.mjs"), "--status"], { env: { HOME: home, PATH: process.env.PATH ?? "", BWOS_URL: box.base }, encoding: "utf8" }));
  assert.equal(out.os, box.base);
  assert.match(out.device, /^(mac|pc)-[0-9a-f]{16}$/);
  assert.ok(out.caps.cores > 0 && out.caps.memGB > 0 && out.caps.cpu);
  assert.equal(out.kit.state, "missing");
  const again = JSON.parse(execFileSync(process.execPath, [join(REPO, "scripts", "bwos-worker.mjs"), "--status"], { env: { HOME: home, PATH: process.env.PATH ?? "", BWOS_URL: box.base }, encoding: "utf8" }));
  assert.equal(again.device, out.device, "the same computer every time");
});
