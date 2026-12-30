// Phone uploads that were started and never used expire by themselves (build 10 review, 2026-12-02): a sweep at start
// and every hour clears every phone's, not only when the same phone starts another upload; an expired id is refused when
// it's used; a money export or a voice typing clip goes an hour after it was last used, everything else after a day. A file bound to a talk
// message that's still being sent is kept.
import assert from "node:assert/strict";
import { existsSync, mkdirSync, readFileSync, rmSync, statSync, utimesSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { after, test } from "node:test";
import { configure, sandbox, start, stop, useSandbox } from "./helpers.ts";

const box = await sandbox();
useSandbox(box);
after(() => rmSync(box.dir, { recursive: true, force: true }));
const { makeUploads } = await import("../server/app-line/uploads.ts");
const { LineFailure } = await import("../server/app-line/shared.ts");

const dir = join(box.dir, "data", "app-line");
const bound = new Set<string>(), journalHolds = new Set<string>();
const uploads = makeUploads(dir, () => bound, null, (id) => journalHolds.has(id));
const folder = (id: string) => join(dir, "uploads", id);
const age = (id: string, ms: number) => { const at = (Date.now() - ms) / 1000; utimesSync(join(folder(id), "upload.json"), at, at); };
function sent(owner: string, use: "finance" | "talk" | "hear", name = "a.csv") {
  const bytes = Buffer.from("date,amount\n2026-12-01,1\n");
  const { transfer } = uploads.begin(owner, { for: use, name, mime: "text/csv", size: bytes.length });
  uploads.chunk(owner, transfer, 0, bytes);
  uploads.finish(owner, transfer);
  return transfer;
}
const gone = (error: unknown) => error instanceof LineFailure && error.kind === "not-found" && error.message === "Start the upload again.";

test("a money export is refused an hour after it was last used, and a preview counts as use", () => {
  const fresh = sent("phone-a", "finance"), stale = sent("phone-a", "finance");
  age(fresh, 50 * 60_000);
  uploads.file("phone-a", fresh, "finance"); // looked at (a preview): the hour starts again
  age(stale, 61 * 60_000);
  assert.throws(() => uploads.file("phone-a", stale, "finance"), gone);
  assert.equal(existsSync(folder(stale)), false, "an expired upload is removed when it's refused");
  assert.ok(uploads.file("phone-a", fresh, "finance").abs);
  age(fresh, 59 * 60_000);
  assert.ok(uploads.file("phone-a", fresh, "finance").abs);
});

test("a voice typing clip the phone gave up on goes within the hour", () => {
  const hear = sent("phone-a", "hear", "a.m4a");
  age(hear, 59 * 60_000);
  assert.ok(uploads.file("phone-a", hear, "hear").abs);
  age(hear, 61 * 60_000);
  assert.throws(() => uploads.file("phone-a", hear, "hear"), gone);
  assert.equal(existsSync(folder(hear)), false);
});

test("anything else lasts a day from its last use; one bound to a talk message stays", () => {
  const talk = sent("phone-a", "talk", "b.pdf"), held = sent("phone-a", "talk", "c.pdf");
  bound.add(held);
  for (const id of [talk, held]) age(id, 23 * 60 * 60_000);
  assert.ok(uploads.file("phone-a", talk, "talk").abs);
  for (const id of [talk, held]) age(id, 25 * 60 * 60_000);
  assert.throws(() => uploads.offset("phone-a", talk), gone);
  assert.ok(uploads.file("phone-a", held, "talk").abs, "a message still being sent keeps its file");
  bound.delete(held);
});

test("the sweep clears every phone's expired uploads, and only those", () => {
  const a = sent("phone-a", "finance"), b = sent("phone-b", "finance"), c = sent("phone-c", "hear", "c.m4a"), keep = sent("phone-b", "finance");
  const held = sent("phone-c", "talk", "d.pdf");
  bound.add(held);
  age(a, 2 * 60 * 60_000);
  age(b, 2 * 60 * 60_000);
  age(c, 2 * 24 * 60 * 60_000);
  age(held, 2 * 24 * 60 * 60_000);
  assert.equal(uploads.sweep(), 3);
  for (const id of [a, b, c]) assert.equal(existsSync(folder(id)), false);
  for (const id of [keep, held]) assert.equal(existsSync(folder(id)), true);
});

// Build 10 review, 2026-12-02 (Astra, Sol): a damaged record is aged out by its folder's own time and never stops the sweep
// or another phone's upload; one a send journal still names is kept; and an upload still arriving in parts on the older
// chunk path is never expired mid-transfer.
const damaged = ["{not json", "7", "[]", JSON.stringify({ owner: 5 }), JSON.stringify({ owner: "phone-a", use: "talk" })];
const ageFolder = (id: string, ms: number) => { const at = (Date.now() - ms) / 1000; utimesSync(folder(id), at, at); };

test("a damaged upload record is aged out by its folder, and never stops the sweep or another upload", () => {
  const ids = damaged.map((text) => {
    const id = sent("phone-a", "hear", "a.m4a");
    writeFileSync(join(folder(id), "upload.json"), text, { mode: 0o600 });
    return id;
  });
  const held = sent("phone-a", "talk", "kept.pdf");
  writeFileSync(join(folder(held), "upload.json"), "{not json", { mode: 0o600 });
  journalHolds.add(held);
  assert.ok(sent("phone-b", "hear", "b.m4a"), "another phone's upload starts");
  assert.ok(sent("phone-a", "hear", "c.m4a"), "the same phone's too");
  for (const id of ids) assert.throws(() => uploads.offset("phone-a", id), gone);
  uploads.sweep();
  for (const id of ids) assert.equal(existsSync(folder(id)), true, "a day hasn't passed");
  for (const id of [...ids, held]) ageFolder(id, 25 * 60 * 60_000);
  uploads.sweep();
  for (const id of ids) assert.equal(existsSync(folder(id)), false, "a day after its folder was last touched, it goes");
  assert.equal(existsSync(folder(held)), true, "a file a send journal still names stays");
  journalHolds.delete(held);
});

test("repeating a synced upload part acknowledges it without advancing the cursor twice", () => {
  const bytes = Buffer.from("clip");
  const { transfer } = uploads.begin("phone-a", { for: "inbox", name: "clip.mp4", mime: "video/mp4", size: bytes.length * 2 });
  assert.equal(uploads.chunk("phone-a", transfer, 0, bytes), 1);
  assert.equal(uploads.chunk("phone-a", transfer, 0, bytes), 1);
  assert.throws(() => uploads.chunk("phone-a", transfer, 0, Buffer.from("edit")), LineFailure);
  assert.deepEqual(uploads.offset("phone-a", transfer), { next: 1, done: false });
  assert.equal(uploads.chunk("phone-a", transfer, 1, bytes), 2);
  assert.deepEqual(uploads.finish("phone-a", transfer), { next: 2, done: true });
});

test("an upload arriving in parts on the older path is never expired while its parts are still coming", (t) => {
  const bytes = Buffer.from("date,amount\n2026-12-01,1\n");
  const { transfer } = uploads.begin("phone-a", { for: "finance", name: "late.csv", mime: "text/csv", size: bytes.length * 2 });
  const meta = join(folder(transfer), "upload.json");
  const row = JSON.parse(readFileSync(meta, "utf8"));
  delete row.next;
  delete row.written; // the older chunk path: a file per part
  writeFileSync(meta, JSON.stringify(row), { mode: 0o600 });
  age(transfer, 59 * 60_000);
  assert.equal(uploads.chunk("phone-a", transfer, 0, bytes), 1);
  assert.ok(Date.now() - statSync(meta).mtimeMs < 5_000, "a part taken is use");
  t.mock.timers.enable({ apis: ["Date"], now: Date.now() + 2 * 60_000 });
  uploads.sweep();
  assert.equal(existsSync(folder(transfer)), true, "the sweep leaves it");
  assert.equal(uploads.chunk("phone-a", transfer, 1, bytes), 2);
  assert.deepEqual(uploads.finish("phone-a", transfer), { next: 2, done: true });
});

test("an Inbox upload is named missing only when its bytes are gone before it was put in", () => {
  const inboxUpload = () => {
    const bytes = Buffer.from("made-up clip");
    const { transfer } = uploads.begin("phone-a", { for: "inbox", name: "clip.mp4", mime: "video/mp4", size: bytes.length });
    uploads.chunk("phone-a", transfer, 0, bytes);
    uploads.finish("phone-a", transfer);
    return transfer;
  };
  const whole = inboxUpload(), lost = inboxUpload(), marked = inboxUpload(), old = inboxUpload();
  rmSync(join(folder(lost), "upload-clip.mp4"));
  assert.equal(uploads.inboxCheck("phone-a", whole), null, "still there: put it in");
  assert.equal(uploads.inboxCheck("phone-a", lost), "missing");
  assert.equal(uploads.inboxCheck("phone-b", lost), null, "another phone's is never named back to it");
  // Being put in: the bytes left behind, or not, never make it missing, and it is never marked twice.
  assert.equal(uploads.markInboxPlacing("phone-a", marked), true);
  assert.equal(uploads.inboxCheck("phone-a", marked), "unsure");
  assert.equal(uploads.markInboxPlacing("phone-a", marked), false);
  rmSync(join(folder(marked), "upload-clip.mp4"));
  assert.equal(uploads.inboxCheck("phone-a", marked), "unsure");
  // No record (putting it in removes it), a damaged one, or one past its life: it may be in already.
  assert.equal(uploads.inboxCheck("phone-a", "e".repeat(32)), "unsure");
  age(old, 25 * 3_600_000);
  assert.equal(uploads.inboxCheck("phone-a", old), "unsure");
  writeFileSync(join(folder(whole), "upload.json"), "{");
  assert.equal(uploads.inboxCheck("phone-a", whole), "unsure");
  assert.equal(uploads.inboxCheck("phone-a", "not an id"), null);
  for (const id of [whole, lost, marked, old]) rmSync(folder(id), { recursive: true, force: true });
});

test("the OS sweeps them with the phone line switched off", { timeout: 30_000 }, async () => {
  const os = await sandbox();
  try {
    configure(os, (cfg) => { cfg.features = { ...cfg.features, appLine: false }; });
    const stale = join(os.dir, "data", "app-line", "uploads", "cd".repeat(16));
    mkdirSync(stale, { recursive: true });
    writeFileSync(join(stale, "upload.json"), JSON.stringify({ owner: "phone-a", use: "finance", name: "a.csv", mime: "text/csv", size: 1, done: true }));
    const at = (Date.now() - 2 * 60 * 60_000) / 1000;
    utimesSync(join(stale, "upload.json"), at, at);
    const server = await start(os);
    try {
      for (let i = 0; i < 100 && existsSync(stale); i++) await new Promise((done) => setTimeout(done, 100));
      assert.equal(existsSync(stale), false, "a money export taken before the line was switched off still goes");
    } finally { await stop(server); }
  } finally { rmSync(os.dir, { recursive: true, force: true }); }
});
