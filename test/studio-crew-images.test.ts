// The crew's pictures (images.make / images.list / images.get): Studio's Google engine, filed as the agent's own, inside
// a daily count per agent and for the crew. A fake agy (fixtures/fake-agy.mjs) answers the way agy 1.4.2 does.
import { after, before, test } from "node:test";
import assert from "node:assert/strict";
import { chmodSync, existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { createHash } from "node:crypto";
import type { ChildProcess } from "node:child_process";
import sharp from "sharp";
import { client, configure, sandbox, start, stop, type Box } from "./helpers.ts";

const MIRA = "mira-key-" + "m".repeat(30), OTTO = "otto-key-" + "o".repeat(30);
let box: Box, srv: ChildProcess, owner: ReturnType<typeof client>;
let LOG = "", CTRL = "", IMAGE = "";
const sha = (p: string) => createHash("sha256").update(readFileSync(p)).digest("hex");
const meta = () => JSON.parse(readFileSync(join(box.dir, "data", "library-meta.json"), "utf8"));
const log = () => existsSync(LOG) ? readFileSync(LOG, "utf8").trim().split("\n").filter(Boolean).map((l) => JSON.parse(l)) : [];

async function call(key: string, method: string, path: string, body?: unknown) {
  const r = await fetch(box.base + path, { method, headers: { authorization: `Bearer ${key}`, ...(body ? { "content-type": "application/json" } : {}) }, body: body ? JSON.stringify(body) : undefined });
  const text = await r.text();
  let data: any = text;
  try { data = JSON.parse(text); } catch {}
  return { status: r.status, data };
}
async function finished(key: string, id: string) {
  for (const until = Date.now() + 60_000; Date.now() < until; await new Promise((r) => setTimeout(r, 100))) {
    const j = (await call(key, "GET", `/os/api/agent/images/${id}`)).data;
    if (j.status === "done" || j.status === "failed") return j;
  }
  throw new Error("job never finished");
}
const make = async (key: string, body: Record<string, unknown>) => {
  const r = await call(key, "POST", "/os/api/agent/images", body);
  assert.equal(r.status, 200, JSON.stringify(r.data));
  return finished(key, r.data.id);
};

before(async () => {
  box = await sandbox();
  const bin = join(box.dir, "bin");
  mkdirSync(bin);
  writeFileSync(join(bin, "agy"), `#!/bin/sh\nexec "${process.execPath}" "${join(import.meta.dirname, "fixtures", "fake-agy.mjs")}" "$@"\n`);
  chmodSync(join(bin, "agy"), 0o755);
  const brain = join(box.dir, "agy-home", "brain");
  configure(box, (c) => { c.studio.maxConcurrent = 2; c.studio.google = { bin: join(bin, "agy"), brain, agentDaily: 3, crewDaily: 4 }; });
  LOG = join(box.dir, "agy.log"); CTRL = join(box.dir, "agy.ctrl"); IMAGE = join(box.dir, "google.jpg");
  writeFileSync(IMAGE, await sharp({ create: { width: 64, height: 36, channels: 3, background: { r: 63, g: 65, b: 57 } } }).jpeg().toBuffer());
  srv = await start(box, { BWOS_AGENT_KEYS: `mira:${MIRA},otto:${OTTO}`, FAKE_AGY_LOG: LOG, FAKE_AGY_CTRL: CTRL, FAKE_AGY_IMAGE: IMAGE, FAKE_AGY_BRAIN: brain, FAKE_AGY_MS: "300" });
  owner = client(box);
});
after(async () => { if (srv) await stop(srv); });

test("the catalog offers images.make, images.list and images.get to the crew (so the bwos CLI and MCP have them)", async () => {
  const names = (await call(MIRA, "GET", "/os/api/agent/actions")).data.actions.map((a: any) => a.name);
  for (const n of ["images.make", "images.list", "images.get"]) assert.ok(names.includes(n), n);
});

test("an agent's picture lands in its own inbox, named and filed as its own, Google's file byte for byte; the owner isn't pinged", async () => {
  writeFileSync(CTRL, "");
  const j = await make(MIRA, { prompt: "a hard hat on a workbench", aspect: "16:9" });
  assert.equal(j.status, "done", j.error);
  assert.equal(j.images.length, 1);
  const [p] = j.images;
  assert.match(p, /^Inbox\/Mira\/\d{4}-\d\d-\d\d_a-hard-hat-on-a-workbench__mira\.jpg$/);
  assert.equal(sha(join(box.library, p)), sha(IMAGE));
  assert.equal(meta()[p].agent, "mira");
  assert.equal(meta()[p].tool, "google (antigravity)");
  const start = log().find((r) => r.args);
  assert.ok(start.args.includes("--sandbox") && !start.args.includes("--dangerously-skip-permissions"));
  assert.match(start.args[start.args.indexOf("-p") + 1], /Aspect ratio 16:9/);
  assert.deepEqual((await owner.get("/os/api/studio")).data.jobs, [], "the crew's jobs aren't the owner's Studio queue");
  const notes = (await owner.get("/os/api/notify")).data;
  assert.ok(!JSON.stringify(notes).includes("a hard hat"), "no 'image ready' ping for the owner");
  const other = await call(OTTO, "GET", `/os/api/agent/images/${j.id}`);
  assert.equal(other.status, 404, "one agent can't read another's job");
});

test("a folder, a project or the agent's inbox; bad input is refused with a plain reason", async () => {
  writeFileSync(CTRL, "");
  const j = await make(OTTO, { prompt: "night yard", folder: "Inbox/Shared Art" });
  assert.match(j.images[0], /^Inbox\/Shared Art\/.*__otto\.jpg$/);
  const bad = async (body: object, re: RegExp) => { const r = await call(OTTO, "POST", "/os/api/agent/images", body); assert.equal(r.status, 400, JSON.stringify(r.data)); assert.match(r.data.error, re); };
  await bad({}, /say what to make/);
  await bad({ prompt: "x", aspect: "7:3" }, /aspect is one of 1:1, 16:9/);
  await bad({ prompt: "x", count: 3 }, /1 or 2 images at a time/);
  await bad({ prompt: "x", refs: ["Inbox/nope.png"] }, /not an image in the Library: Inbox\/nope\.png/);
  await bad({ prompt: "x", refs: ["a", "b", "c", "d"] }, /3 references at most/);
  await bad({ prompt: "x", size: "huge" }, /size looks like "1280x720"/);
  await bad({ prompt: "x", project: "no-such-project" }, /there's no project "no-such-project"/);
});

test("the day's caps: per agent and for the crew, counted when asked; a failed take gives its count back", async () => {
  // so far today: mira 1, otto 1 (agentDaily 3, crewDaily 4)
  let t = (await call(MIRA, "GET", "/os/api/agent/images")).data.today;
  assert.deepEqual([t.you, t.yourCap, t.crew, t.crewCap], [1, 3, 2, 4]);
  writeFileSync(CTRL, "fail");
  const failed = await make(MIRA, { prompt: "signed out" });
  assert.equal(failed.status, "failed");
  assert.equal(failed.error, "Authentication expired. Please log back in.");
  t = (await call(MIRA, "GET", "/os/api/agent/images")).data.today;
  assert.equal(t.you, 1, "the failed take didn't count");
  writeFileSync(CTRL, "");
  assert.equal((await make(MIRA, { prompt: "two takes", count: 2 })).images.length, 2); // mira 3, crew 4
  let r = await call(MIRA, "POST", "/os/api/agent/images", { prompt: "one more" });
  assert.equal(r.status, 429);
  assert.match(r.data.error, /you've made 3 of your 3 Google images for today/);
  r = await call(OTTO, "POST", "/os/api/agent/images", { prompt: "one more" });
  assert.equal(r.status, 429);
  assert.match(r.data.error, /the crew has made 4 of its 4 Google images for today/);
  const saved = JSON.parse(readFileSync(join(box.dir, "data", "studio-crew-images.json"), "utf8"));
  assert.deepEqual(saved.by, { mira: 3, otto: 1 }, "kept on disk, so a restart doesn't reset it");
});

test("the owner's takes go first, and the crew leaves one run free for the owner", async () => {
  // a fresh day's count for this test: the caps above are spent
  await stop(srv);
  writeFileSync(join(box.dir, "data", "studio-crew-images.json"), JSON.stringify({ day: "", by: {} }));
  srv = await start(box, { BWOS_AGENT_KEYS: `mira:${MIRA},otto:${OTTO}`, FAKE_AGY_LOG: LOG, FAKE_AGY_CTRL: CTRL, FAKE_AGY_IMAGE: IMAGE, FAKE_AGY_BRAIN: join(box.dir, "agy-home", "brain"), FAKE_AGY_MS: "800" });
  writeFileSync(CTRL, ""); writeFileSync(LOG, "");
  const crew = (await call(MIRA, "POST", "/os/api/agent/images", { prompt: "crew pair", count: 2 })).data;
  await new Promise((r) => setTimeout(r, 300)); // the crew's first take is running, its second waits
  const mine = (await owner.post("/os/api/studio/generate", { prompt: "owner shot", engine: "google" })).data;
  const done = await finished(MIRA, crew.id);
  assert.equal(done.images.length, 2);
  for (const until = Date.now() + 30_000; Date.now() < until; await new Promise((r) => setTimeout(r, 100))) {
    const j = (await owner.get("/os/api/studio")).data.jobs.find((x: any) => x.id === mine.id);
    if (j?.status === "done") break;
  }
  // who ran when: the owner's take started while the crew's first was still going; the crew's two never overlapped
  const rows = log(), starts = rows.filter((r) => r.args), ends = new Map(rows.filter((r) => r.end).map((r) => [r.pid, r.end]));
  const brief = (r: any) => r.args[r.args.indexOf("-p") + 1] as string;
  const crewRuns = starts.filter((r) => brief(r).includes("crew pair")).map((r) => [r.at, ends.get(r.pid)]);
  const ownerRun = starts.find((r) => brief(r).includes("owner shot"));
  assert.equal(crewRuns.length, 2);
  assert.ok(crewRuns[1][0] >= crewRuns[0][1], "the crew's second take waited for its first (one run kept free)");
  assert.ok(ownerRun.at < crewRuns[0][1], "the owner's take started at once, beside the crew's");
});

test("without studio.google (another person's OS): no images.* in the catalog, and the routes are off", async () => {
  const b = await sandbox();
  const s = await start(b, { BWOS_AGENT_KEYS: `mira:${MIRA}` });
  try {
    const r = await fetch(b.base + "/os/api/agent/actions", { headers: { authorization: `Bearer ${MIRA}` } });
    const names = (await r.json()).actions.map((a: any) => a.name);
    assert.ok(!names.some((n: string) => n.startsWith("images.")));
    const make = await fetch(b.base + "/os/api/agent/images", { method: "POST", headers: { authorization: `Bearer ${MIRA}`, "content-type": "application/json" }, body: JSON.stringify({ prompt: "x" }) });
    assert.equal(make.status, 404);
    assert.match((await make.json()).error, /this feature is off on this OS/);
  } finally { await stop(s); }
});
