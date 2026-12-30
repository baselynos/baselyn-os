// Synthetic local fixtures only. No config import, live data, credential, or external Winston calls.
import { test, afterEach } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, mkdirSync, readFileSync, readdirSync, lstatSync, symlinkSync, linkSync, chmodSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { randomUUID, createHash } from "node:crypto";
import { EssayStore, type EssayChecker } from "../server/school-essays.ts";
import { essayScanLabel, essayChatPrompt } from "../src/lib/school-essays.ts";
import { exportDocx } from "../src/office/doc/docx-export.ts";
import { newModel } from "../src/office/doc/model.ts";

const roots: string[] = [];
const TEXT = "My own synthetic classroom observations. ".repeat(25);
const result = { score: 99.9, sentences: [{ text: "Synthetic sentence.", score: 36.2 }], chars: TEXT.trim().length, shaky: false, credits: { used: 125, left: 500 }, readability: null, version: "synthetic", language: "en", tricks: { zeroWidth: false, lookAlike: false } };

function fixture(overrides: Partial<EssayChecker> = {}) {
  const base = mkdtempSync(join(tmpdir(), "essays-unit-"));
  roots.push(base);
  mkdirSync(join(base, "data"), { mode: 0o775 });
  chmodSync(join(base, "data"), 0o775);
  let calls = 0;
  const checker: EssayChecker = {
    status: () => ({ on: true, credits: 5000, at: null }),
    textOf: async (p) => readFileSync(p, "utf8"),
    check: async (_input, capture) => { calls++; capture({ score: 99.9, fixture: true }); return result; },
    ...overrides,
  };
  const store = new EssayStore(join(base, "data"), checker);
  return { base, store, checker, calls: () => calls };
}

afterEach(() => { for (const p of roots.splice(0)) rmSync(p, { recursive: true, force: true }); });
const create = (store: EssayStore) => store.create({ title: "Synthetic essay", instructions: "Use my ideas; cite the assigned source.", text: TEXT });

test("read-only empty list/status do not create private storage", () => {
  const f = fixture();
  assert.deepEqual(f.store.list(), []);
  assert.equal(f.store.status().inflight, false);
  assert.deepEqual(readdirSync(join(f.base, "data")), []);
});

test("provider failures do not expose provider messages, paths or credentials", async () => {
  const f = fixture({ check: async () => { throw Object.assign(Error("SECRET /private/credential Try again."), { code: 502 }); } });
  const a = create(f.store), scan = await f.store.scan(a.id, { revisionId: a.revisions[0].id, requestId: randomUUID(), confirm: true });
  assert.equal(scan.state, "inconclusive");
  assert.doesNotMatch(scan.error!, /SECRET|credential|private|Try again/);
});

test("well-formed Unicode and all non-text controls are required", () => {
  const f = fixture();
  for (const text of ["bad\u0001", "bad\ud800"]) assert.throws(() => f.store.create({ title: "x", instructions: "", text }));
});

test("overlapping Word extraction cannot overwrite a newer save; path importer is never trusted", async () => {
  const model = newModel();
  model.doc = { type: "doc", content: [{ type: "paragraph", content: [{ type: "text", text: "Synthetic asynchronous Word source." }] }] };
  const bytes = Buffer.from(await exportDocx(model, "Synthetic"));
  const f = fixture({ textOf: async () => { throw Error("Path importer must not run"); } }), a = create(f.store), base = a.revisions[0].id;
  const importing = f.store.upload(a.id, "draft.docx", bytes, base);
  const saved = f.store.save(a.id, { base, title: "Newer", instructions: "", text: "Keep my newer edit." });
  await assert.rejects(importing, { code: 409 });
  const d = f.store.detail(a.id);
  assert.equal(d.revisions.length, 2);
  assert.equal(d.revisions.at(-1)!.id, saved.revisions.at(-1)!.id);
  assert.equal(d.originals.length, 1);
  assert.deepEqual(f.store.original(a.id, d.originals[0].id).bytes, bytes);
});

test("corrupt scan input/outcome/source hashes fail closed without another provider call", async () => {
  const f = fixture(), a = create(f.store), revisionId = a.revisions[0].id, requestId = randomUUID();
  await f.store.scan(a.id, { revisionId, requestId, confirm: true });
  const path = join(f.base, "data/school-essays/scans", requestId + ".result.json"), bytes = readFileSync(path);
  const outcome = JSON.parse(bytes.toString());
  outcome.inputText += "tampered";
  writeFileSync(path, JSON.stringify(outcome));
  assert.throws(() => f.store.report(a.id, requestId), { code: 409 });
  assert.equal(f.calls(), 1);
});

test("failed outcome publication never retries disclosure and restart makes the claim inconclusive", async () => {
  let calls = 0, resultPath = "";
  const f = fixture({ check: async () => { calls++; mkdirSync(resultPath, { mode: 0o700 }); return result; } }), a = create(f.store), requestId = randomUUID(), args = { revisionId: a.revisions[0].id, requestId, confirm: true };
  const root = join(f.base, "data/school-essays");
  resultPath = join(root, "scans", requestId + ".result.json");
  await assert.rejects(f.store.scan(a.id, args));
  assert.equal(calls, 1);
  await assert.rejects(f.store.scan(a.id, args));
  assert.equal(calls, 1);
  rmSync(resultPath, { recursive: true });
  writeFileSync(join(root, "active.json"), JSON.stringify({ requestId, pid: 2147483647 }));
  const recovered = new EssayStore(join(f.base, "data"), f.checker);
  assert.equal((await recovered.scan(a.id, args)).state, "inconclusive");
  assert.equal(calls, 1);
  assert.equal(recovered.status().inflight, false);
});

test("original symlinks, hardlinks, bad modes and changed source bytes are refused without repair", async () => {
  const f = fixture(), a = create(f.store), d = await f.store.upload(a.id, "x.txt", Buffer.from("Exact original source."), a.revisions[0].id), o = d.originals[0];
  const root = join(f.base, "data/school-essays"), path = join(root, "essays", a.id, "originals", o.id + o.ext), bytes = readFileSync(path), outside = join(f.base, "outside.txt");
  writeFileSync(outside, bytes, { mode: 0o600 });
  rmSync(path);
  symlinkSync(outside, path);
  assert.throws(() => f.store.original(a.id, o.id), { code: 409 });
  assert.deepEqual(readFileSync(outside), bytes);
  rmSync(path);
  linkSync(outside, path);
  assert.throws(() => f.store.original(a.id, o.id), { code: 409 });
  rmSync(path);
  writeFileSync(path, bytes, { mode: 0o600 });
  chmodSync(path, 0o644);
  assert.throws(() => f.store.original(a.id, o.id), { code: 409 });
  assert.equal(lstatSync(path).mode & 0o777, 0o644);
  chmodSync(path, 0o600);
  writeFileSync(path, "Changed original source.");
  assert.throws(() => f.store.original(a.id, o.id), { code: 409 });
  writeFileSync(path, bytes);
  chmodSync(root, 0o755);
  assert.throws(() => f.store.detail(a.id), { code: 409 });
  assert.equal(lstatSync(root).mode & 0o777, 0o755);
});

test("private append-only drafts and originals: exact bytes, hashes, modes, historical revisions, conflict refusal", async () => {
  const f = fixture(), a = create(f.store), first = a.revisions[0];
  const bytes = Buffer.from("# Synthetic upload\r\n\r\nOriginal bytes.\r\n");
  const uploaded = await f.store.upload(a.id, "draft.md", bytes, first.id);
  assert.equal(uploaded.originals.length, 1);
  assert.equal(uploaded.revisions.length, 2);
  assert.deepEqual(f.store.original(a.id, uploaded.originals[0].id).bytes, bytes);
  assert.equal(uploaded.originals[0].sha256, createHash("sha256").update(bytes).digest("hex"));
  assert.equal(uploaded.revisions[1].text, bytes.toString());
  const latest = uploaded.revisions[1];
  const saved = f.store.save(a.id, { base: latest.id, title: "Edited title", instructions: "New rubric", text: TEXT + "New line." });
  assert.equal(saved.revisions.length, 3);
  assert.deepEqual(saved.revisions[0], first);
  assert.throws(() => f.store.save(a.id, { base: first.id, title: "Stale", instructions: "", text: "stale" }), /changed/);
  const again = await f.store.upload(a.id, "draft.md", Buffer.from("Another upload"), saved.revisions[2].id);
  assert.equal(again.originals.length, 2);
  assert.notEqual(again.originals[0].id, again.originals[1].id);
  assert.deepEqual(f.store.original(a.id, uploaded.originals[0].id).bytes, bytes);
  assert.equal(lstatSync(join(f.base, "data")).mode & 0o777, 0o775, "never chmod the shared DATA parent");
  function modes(p: string) {
    for (const n of readdirSync(p)) {
      const path = join(p, n), s = lstatSync(path);
      assert.equal(s.mode & 0o777, s.isDirectory() ? 0o700 : 0o600, path);
      if (s.isDirectory()) modes(path);
    }
  }
  assert.equal(lstatSync(join(f.base, "data", "school-essays")).mode & 0o777, 0o700);
  modes(join(f.base, "data", "school-essays"));
  assert.equal(new EssayStore(join(f.base, "data"), f.checker).detail(a.id).revisions.length, 4);
  assert.equal(essayScanLabel(f.store.list()[0].scan), "Untested");
});

test("single explicit scan persists exact revision/input/hash, decimals, provider report; idempotency survives reload", async () => {
  const f = fixture(), a = create(f.store), rev = a.revisions[0], requestId = randomUUID();
  const scan = await f.store.scan(a.id, { revisionId: rev.id, requestId, confirm: true });
  assert.equal(scan.state, "complete");
  assert.equal(scan.result?.score, 99.9);
  assert.equal(essayScanLabel(scan), "99.9% Human");
  assert.equal(scan.revisionSha256, rev.sha256);
  assert.equal(scan.inputSha256, createHash("sha256").update(TEXT.trim()).digest("hex"));
  const report = f.store.report(a.id, requestId);
  assert.equal(report.inputText, TEXT.trim());
  assert.deepEqual(report.provider, { score: 99.9, fixture: true });
  assert.deepEqual(await new EssayStore(join(f.base, "data"), f.checker).scan(a.id, { revisionId: rev.id, requestId, confirm: true }), scan);
  assert.equal(f.calls(), 1);
  await assert.rejects(f.store.scan(a.id, { revisionId: rev.id, requestId: randomUUID(), confirm: false }));
  const saved = f.store.save(a.id, { base: rev.id, title: rev.title, instructions: rev.instructions, text: TEXT + "Edited." });
  assert.equal(essayScanLabel(f.store.list()[0].scan), "Untested");
  await assert.rejects(f.store.scan(a.id, { revisionId: saved.revisions[1].id, requestId, confirm: true }), /request/i);
});

test("Word upload uses existing document import, originals remain byte exact; chat is genuine-voice unsent context", async () => {
  const { importDocx } = await import("../src/office/doc/docx-import.ts"), { toText } = await import("../src/office/doc/markdown.ts");
  const f = fixture({ textOf: async (path) => { const r = importDocx(new Uint8Array(readFileSync(path))); return toText(r.model.doc, r.model); } }), a = create(f.store);
  const model = { ...newModel(), doc: { type: "doc", content: [{ type: "paragraph", content: [{ type: "text", text: "Synthetic Word draft." }] }] } } as any;
  const bytes = Buffer.from(await exportDocx(model, "Synthetic"));
  const uploaded = await f.store.upload(a.id, "draft.docx", bytes, a.revisions[0].id);
  assert.match(uploaded.revisions[1].text, /Synthetic Word draft/);
  assert.deepEqual(f.store.original(a.id, uploaded.originals[0].id).bytes, bytes);
  const prompt = essayChatPrompt(a.revisions[0]);
  assert.match(prompt, /genuine voice/);
  assert.match(prompt, /do not optimize|Do not optimize/);
  assert.match(prompt, /does not save (?:it|essay revisions) automatically/);
  assert.match(prompt, new RegExp(a.revisions[0].sha256));
});
