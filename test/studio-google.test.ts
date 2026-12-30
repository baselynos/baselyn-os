// Studio's second image engine: Google's image model through the Antigravity CLI (agy), next to ChatGPT (Codex).
// A fake agy (fixtures/fake-agy.mjs) answers the way agy 1.4.2 does. Google's file must reach the Library byte for byte,
// so its C2PA "made with AI" label stays in it; the engine is absent wherever the config has no studio.google.
import { after, before, test } from "node:test";
import assert from "node:assert/strict";
import { chmodSync, existsSync, mkdirSync, readFileSync, readdirSync, realpathSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { createHash } from "node:crypto";
import type { ChildProcess } from "node:child_process";
import sharp from "sharp";
import { client, configure, sandbox, start, stop, type Box } from "./helpers.ts";

let box: Box, srv: ChildProcess, api: ReturnType<typeof client>;
let LOG = "", CTRL = "", IMAGE = "", BRAIN = "", OUTSIDE = "";
const sha = (p: string) => createHash("sha256").update(readFileSync(p)).digest("hex");
const runs = () => readFileSync(LOG, "utf8").trim().split("\n").filter(Boolean).map((l) => JSON.parse(l)).filter((r) => r.args); // the starts, not the ends
const meta = () => JSON.parse(readFileSync(join(box.dir, "data", "library-meta.json"), "utf8"));

// A small JPEG with an APP11 segment that stands in for Google's C2PA manifest (JUMBF boxes live in APP11)
async function labelledJpeg(path: string) {
  const jpg = await sharp({ create: { width: 64, height: 36, channels: 3, background: { r: 254, g: 176, b: 25 } } }).jpeg().toBuffer();
  const body = Buffer.from("JP\0\x01c2pa test manifest: made with AI");
  const seg = Buffer.concat([Buffer.from([0xff, 0xeb, (body.length + 2) >> 8, (body.length + 2) & 0xff]), body]);
  writeFileSync(path, Buffer.concat([jpg.subarray(0, 2), seg, jpg.subarray(2)]));
}

function fakeBin(dir: string, name: string, fixture: string) {
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, name), `#!/bin/sh\nexec "${process.execPath}" "${join(import.meta.dirname, "fixtures", fixture)}" "$@"\n`);
  chmodSync(join(dir, name), 0o755);
  return join(dir, name);
}

before(async () => {
  box = await sandbox();
  const bin = join(box.dir, "bin");
  BRAIN = join(box.dir, "agy-home", "brain");
  configure(box, (c) => { c.studio.maxConcurrent = 2; c.studio.google = { bin: fakeBin(bin, "agy", "fake-agy.mjs"), brain: BRAIN }; });
  fakeBin(bin, "codex", "fake-codex-images.mjs");
  LOG = join(box.dir, "agy.log"); CTRL = join(box.dir, "agy.ctrl"); IMAGE = join(box.dir, "google.jpg"); OUTSIDE = join(box.dir, "not-agys.jpg");
  await labelledJpeg(IMAGE);
  await labelledJpeg(OUTSIDE);
  srv = await start(box, {
    PATH: `${bin}:${process.env.PATH}`, CODEX_HOME: join(box.dir, "codex-home"),
    FAKE_AGY_LOG: LOG, FAKE_AGY_CTRL: CTRL, FAKE_AGY_IMAGE: IMAGE, FAKE_AGY_BRAIN: BRAIN, FAKE_AGY_OUTSIDE: OUTSIDE,
  });
  api = client(box);
});
after(async () => { if (srv) await stop(srv); });

async function finished(id: string) {
  for (const until = Date.now() + 60_000; Date.now() < until; await new Promise((r) => setTimeout(r, 100))) {
    const j = (await api.get("/os/api/studio")).data.jobs.find((x: any) => x.id === id);
    if (j && (j.status === "done" || j.status === "failed")) return j;
  }
  throw new Error("job never finished");
}
const make = async (body: Record<string, unknown>) => {
  const r = await api.post("/os/api/studio/generate", { engine: "google", ...body });
  assert.equal(r.status, 200, JSON.stringify(r.data));
  return finished(r.data.id);
};

test("Studio offers ChatGPT and Google; Google's picture lands in the Library byte for byte, marked as Google's", async () => {
  writeFileSync(CTRL, "");
  const st = (await api.get("/os/api/studio")).data;
  assert.deepEqual(st.engines.map((e: any) => [e.id, e.label]), [["codex", "ChatGPT"], ["google", "Google"]]);
  const j = await make({ prompt: "server rack at dusk", aspect: "16:9" });
  assert.equal(j.status, "done", j.error);
  assert.equal(j.engine, "google");
  assert.equal(j.outputs.length, 1);
  const [p] = j.outputs;
  assert.match(p, /^Inbox\/Studio\/\d{4}-\d\d-\d\d_server-rack-at-dusk__studio\.jpg$/, "the standard name, Google's own .jpg");
  assert.equal(sha(join(box.library, p)), sha(IMAGE), "copied as it came: nothing re-encoded");
  assert.ok(readFileSync(join(box.library, p)).includes("c2pa"), "the made-with-AI label is still in the file");
  assert.equal(meta()[p].tool, "google (antigravity)");
  assert.equal(meta()[p].agent, "studio");
  assert.ok(existsSync(join(BRAIN, j.thread)), "agy's own copy stays where agy put it");
  assert.ok(readdirSync(join(BRAIN, j.thread)).length >= 1);

  const [r] = runs();
  assert.ok(r.args.includes("--sandbox"), "always in agy's terminal sandbox");
  assert.ok(!r.args.includes("--dangerously-skip-permissions"));
  assert.deepEqual(r.args.slice(r.args.indexOf("--model"), r.args.indexOf("--model") + 2), ["--model", "gemini-3.8-flash-low"]);
  assert.deepEqual(r.args.slice(r.args.indexOf("--output-format"), r.args.indexOf("--output-format") + 2), ["--output-format", "stream-json"]);
  assert.match(r.args[r.args.indexOf("-p") + 1], /image-generator subagent[\s\S]*Aspect ratio 16:9 \(wide landscape\)[\s\S]*Prompt: server rack at dusk[\s\S]*Do not run terminal commands/);
  assert.equal(r.cwd, realpathSync(join(box.dir, "data", "studio-google")), "agy works in a folder of its own, never the Library");
  assert.equal(r.noUpdate, "true", "agy's updater stays off for the OS's runs");
});

test("the reply's path wins over a newer try; with no path named, the newest picture in the conversation's folder", async () => {
  writeFileSync(CTRL, "retry");
  let j = await make({ prompt: "kept take" });
  assert.equal(j.status, "done", j.error);
  assert.equal(j.outputs.length, 1, "one picture per take, though agy saved two tries");
  assert.equal(sha(join(box.library, j.outputs[0])), sha(IMAGE), "the one the reply names");

  writeFileSync(CTRL, "nopath");
  j = await make({ prompt: "newest take" });
  assert.equal(j.status, "done", j.error);
  assert.equal(j.outputs.length, 1);
  assert.equal(sha(join(box.library, j.outputs[0])), sha(IMAGE), "the newest picture there");
});

test("a picture the reply names outside agy's own folder is never taken", async () => {
  writeFileSync(CTRL, "outside");
  const before = readdirSync(join(box.library, "Inbox", "Studio")).length;
  const j = await make({ prompt: "outside path" });
  assert.equal(j.status, "failed");
  assert.equal(j.error, "Google finished without producing an image");
  assert.equal(readdirSync(join(box.library, "Inbox", "Studio")).length, before, "nothing copied");
});

test("signed out: the job fails with agy's own reason", async () => {
  writeFileSync(CTRL, "fail");
  const j = await make({ prompt: "signed out" });
  assert.equal(j.status, "failed");
  assert.equal(j.error, "Authentication expired. Please log back in.");
});

test("an exact size is a resized copy beside Google's original, which keeps its label", async () => {
  writeFileSync(CTRL, "");
  const j = await make({ prompt: "youtube thumb", aspect: "16:9", size: { w: 640, h: 360 } });
  assert.equal(j.status, "done", j.error);
  assert.equal(j.outputs.length, 2);
  const [orig, small] = j.outputs;
  assert.match(orig, /_youtube-thumb__studio\.jpg$/);
  assert.equal(sha(join(box.library, orig)), sha(IMAGE));
  assert.match(small, /_youtube-thumb-640x360__studio\.png$/);
  const m = await sharp(join(box.library, small)).metadata();
  assert.deepEqual([m.width, m.height], [640, 360]);
  for (const p of j.outputs) assert.equal(meta()[p].tool, "google (antigravity)");
});

test("references: three at most, handed to agy as copies in its own folder, gone after the take", async () => {
  writeFileSync(CTRL, "");
  writeFileSync(LOG, "");
  const refs: string[] = [];
  for (let i = 1; i <= 4; i++) {
    const p = `Inbox/Bruce/ref-${i}.png`;
    await sharp({ create: { width: 8, height: 8, channels: 3, background: { r: 20 * i, g: 40, b: 60 } } }).png().toFile(join(box.library, p));
    refs.push(p);
  }
  const was = refs.map((p) => sha(join(box.library, p)));
  const j = await make({ prompt: "remix these", refs });
  assert.equal(j.status, "done", j.error);
  assert.deepEqual(j.refs, refs.slice(0, 3));
  assert.equal(j.note, "Google takes 3 references at most: used the first 3");
  const [r] = runs();
  assert.equal(r.refs.length, 3);
  for (const ref of r.refs) {
    assert.ok(ref.there, `${ref.p} was there while agy ran`);
    assert.ok(ref.p.startsWith(join(box.dir, "data", "studio-google") + "/") || ref.p.startsWith(realpathSync(join(box.dir, "data", "studio-google")) + "/"), "a copy in agy's own folder");
    assert.ok(!existsSync(ref.p), "and gone once the take is done");
  }
  assert.deepEqual(refs.map((p) => sha(join(box.library, p))), was, "the Library's own pictures untouched");
});

test("@1 and @2 in the prompt: agy is told which reference file each one is; a mention with no picture isn't named", async () => {
  writeFileSync(CTRL, "");
  writeFileSync(LOG, "");
  const refs = ["Inbox/Bruce/ref-1.png", "Inbox/Bruce/ref-2.png"];
  const prompt = "put the logo from @2 on the shirt in @1, like @4";
  const j = await make({ prompt, refs });
  assert.equal(j.status, "done", j.error);
  assert.equal(j.prompt, prompt, "the prompt is kept as typed");
  const brief = runs()[0].args.at(-1) as string;
  assert.match(brief, /In the prompt, @1 means the reference image reference-1\.png, @2 means the reference image reference-2\.png\./);
  assert.doesNotMatch(brief, /@4 means/);
  assert.equal(runs()[0].refs.length, 2, "each reference handed over once");

  writeFileSync(LOG, "");
  assert.equal((await make({ prompt: "remix these", refs })).status, "done");
  assert.doesNotMatch(runs()[0].args.at(-1), /In the prompt, @/, "no line without a mention");
});

test("Google switched off in Settings: not offered, refused; ChatGPT still makes images", async () => {
  assert.equal((await api.put("/os/api/features", { googleImages: false })).status, 200);
  try {
    assert.deepEqual((await api.get("/os/api/studio")).data.engines.map((e: any) => e.id), ["codex"]);
    const r = await api.post("/os/api/studio/generate", { prompt: "nope", engine: "google" });
    assert.equal(r.status, 409);
    assert.match(r.data.error, /Google images aren't on/);
    const c = await api.post("/os/api/studio/generate", { prompt: "codex still works" });
    const j = await finished(c.data.id);
    assert.equal(j.status, "done", j.error);
    assert.equal(j.engine, "codex");
    assert.equal(meta()[j.outputs[0]].tool, undefined, "Codex's pictures are saved as before");
  } finally { await api.put("/os/api/features", { googleImages: true }); }
});

test("no studio.google in the config: Google is absent, not offered and can't be switched on", async () => {
  const b = await sandbox();
  const s = await start(b);
  try {
    const a = client(b);
    const f = (await a.get("/os/api/features")).data;
    assert.ok(f.absent.includes("googleImages"));
    assert.equal(f.features.googleImages, false);
    const on = await a.put("/os/api/features", { googleImages: true });
    assert.equal(on.status, 409);
    assert.match(on.data.error, /studio\.google/);
    assert.deepEqual((await a.get("/os/api/studio")).data.engines.map((e: any) => e.id), ["codex"]);
    assert.equal((await a.post("/os/api/studio/generate", { prompt: "x", engine: "google" })).status, 409);
  } finally { await stop(s); }
});
