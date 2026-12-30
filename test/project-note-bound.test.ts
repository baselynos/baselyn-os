// "Where we left off", the last fix round (server/project-note.ts, server/projects.ts, server/chat-once.ts,
// server/chat-blocks.ts): in-process, on a throwaway config, data folder, Hermes home and two project roots (never a real
// one). With two roots that each hold a "Garden Shed" and the first root offline, the chat's chip, its brief and its saved
// transcript never reach the other root's folder; a project folder swapped for a link to its sibling is never read or
// written; a save never erases a write that made the note longer than a read takes, and a save where there was no note
// never replaces one that appeared; filing and unfiling a compressed chat through a continuation keeps one record (an old
// record under a continuation is folded in), and a delivery record an older OS kept under a continuation is promoted, not
// started over; a brief in front of a recorded note on a later message comes off with it (history and the search
// cleaner); a block for a very long path still fits what the readers look at; and a record that can't be written never
// stops the owner's message or leaves its temp file.
import { after, test } from "node:test";
import assert from "node:assert/strict";
import { appendFileSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, renameSync, rmSync, symlinkSync, utimesSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";

const dir = mkdtempSync(join(tmpdir(), "bwos-left-off-bound-"));
const root = join(dir, "Ventures"), shed = join(root, "Garden Shed"), other = join(root, "Other Shed");
const clients = join(dir, "Clients"), theirShed = join(clients, "Garden Shed");
const data = join(dir, "data"), hermes = join(dir, "hermes");
for (const d of [shed, other, theirShed, data, hermes]) mkdirSync(d, { recursive: true });
const FILE = join(shed, "Where we left off.md"), THEIRS = join(theirShed, "Where we left off.md");
writeFileSync(THEIRS, "# Where we left off: a client's shed\n\n## Now\nCLIENT-PRIVATE-MARKER\n");
writeFileSync(join(dir, "config.json"), JSON.stringify({
  host: "127.0.0.1", port: 4198, library: { root: join(dir, "lib") }, hermes: { api: "http://127.0.0.1:9", profiles: [{ id: "default", name: "Alix" }] },
  projects: { roots: [{ path: root, kind: "mine" }, { path: clients, kind: "client" }] }, instance: { product: "Kira OS", owner: "Kira", pronoun: "she" },
}));
// Hermes' database: three compressed chats, each a first id and one continuation
const db = new DatabaseSync(join(hermes, "state.db"));
db.exec("create table sessions (id text primary key, source text, title text, parent_session_id text, end_reason text, started_at real)");
for (const [first, cont] of [["root_a", "cont_a"], ["old_root", "old_cont"], ["led_root", "led_cont"]]) {
  db.prepare("insert into sessions (id, source, end_reason, started_at) values (?, 'api_server', 'compression', 1)").run(first);
  db.prepare("insert into sessions (id, source, parent_session_id, started_at) values (?, 'api_server', ?, 2)").run(cont, first);
}
db.close();
const rec = (o: object) => ({ profile: "default", briefedAt: "2026-12-01T00:00:00.000Z", lastTurnAt: null, title: null, file: null, titled: false, exportedAt: null, exportError: null, ...o });
writeFileSync(join(data, "project-chats.json"), JSON.stringify({
  // an older OS filed a compressed chat twice: first through its first id (Other Shed), later through its continuation
  // (Garden Shed). The later one wins.
  "default/old_root": rec({ project: "other-shed", session: "old_root", createdAt: "2026-12-01T00:00:00.000Z", path: other }),
  "default/old_cont": rec({ project: "garden-shed", session: "old_cont", createdAt: "2026-12-03T00:00:00.000Z", path: shed }),
  // a chat filed before chats were bound to a folder
  "default/legacy_chat": rec({ project: "garden-shed", session: "legacy_chat", createdAt: "2026-12-01T00:00:00.000Z", briefedAt: null }),
}));
// a delivery record an older OS kept under a continuation's own id
writeFileSync(join(data, "once-test.json"), JSON.stringify({ "default/led_cont": { v: "A", at: 5 } }));
// and the chat note's own record with the current NOTE_VERSION under the continuation's id
writeFileSync(join(data, "chat-notes.json"), JSON.stringify({ "default/led_cont": { v: 3, at: 5 } }));
process.env.BWOS_CONFIG = join(dir, "config.json");
process.env.BWOS_DATA = data;
process.env.BWOS_HERMES_HOME = hermes;
const note = await import("../server/project-note.ts");
const projects = await import("../server/projects.ts");
const { onceLedger } = await import("../server/chat-once.ts");
const chatNote = await import("../server/chat-note.ts");
const { recordSent } = await import("../server/sent-blocks.ts");
const { cleanHermes } = await import("../server/crew-search.ts");
const { stripBlocks, noteTexts, blockHash, LEFT_END, LEFT_MAX } = await import("../server/chat-blocks.ts");
after(() => rmSync(dir, { recursive: true, force: true }));

const NOTES = noteTexts({ product: "Kira OS", owner: "Kira", pronoun: "she" });
const recs = () => JSON.parse(readFileSync(join(data, "project-chats.json"), "utf8"));
const p = () => projects.find("garden-shed")!;
/** Our root offline for the length of `fn`: "garden-shed" is nobody's meanwhile, never the client's "Garden Shed". */
function ventureOffline<T>(fn: () => T): T {
  const away = `${root}.away`;
  renameSync(root, away);
  try {
    assert.equal(projects.find("garden-shed"), null, "out of reach, not the client's folder");
    return fn();
  } finally { renameSync(away, root); }
}

test("the chat header's note goes by the chat's own folder: the other root's note never shows, it's 'not reachable'", () => {
  writeFileSync(FILE, "# Where we left off: Garden Shed\n\n## Now\nOUR-SHED-MARKER\n");
  projects.assignChat("default", "chip_chat", "garden-shed");
  const v = note.chatView("default", "chip_chat") as any;
  assert.equal(v.state, "ok");
  assert.match(v.text, /OUR-SHED-MARKER/);
  ventureOffline(() => {
    const off = note.chatView("default", "chip_chat") as any;
    assert.equal(off.state, "offline", "said as not reachable right now");
    assert.ok(!JSON.stringify(off).includes("CLIENT-PRIVATE-MARKER"), "never the client's note");
    // a chat filed before the binding, with a root offline: not bound, so nothing
    assert.equal((note.chatView("default", "legacy_chat") as any).state, "offline");
  });
  assert.equal((note.chatView("default", "not_a_project_chat") as any).state, "gone");
});

test("the brief goes only to the chat's own folder: none while it can't be settled, nothing recorded", () => {
  projects.assignChat("default", "brief_chat", "garden-shed");
  const send = (sid: string) => { const t = projects.turn("default", sid)!; return t.input("hello"); };
  ventureOffline(() => {
    for (const sid of ["brief_chat", "legacy_chat"]) {
      const sent = send(sid);
      assert.equal(sent, "hello", `${sid}: no brief this turn, never the client's folder`);
    }
  });
  assert.equal(recs()["default/legacy_chat"].briefedAt, null, "nothing recorded: it goes next time");
  const back = send("brief_chat");
  assert.ok(back.includes(`Its folder on the NAS: ${shed}/`) && !back.includes(clients), "back online: its own folder's brief");
});

test("the transcript is saved only into the chat's own folder: nothing at all while it can't be settled", async () => {
  projects.assignChat("default", "save_chat", "garden-shed");
  rmSync(join(theirShed, "Chats"), { recursive: true, force: true });
  await ventureOffline(async () => {
    let r: unknown = "threw";
    try { r = await projects.exportChat("default", "save_chat"); } catch {}
    assert.equal(r, null, "nothing saved");
    assert.ok(!existsSync(join(theirShed, "Chats")), "no Chats/ made in the client's folder");
  });
  assert.match(recs()["default/save_chat"].exportError, /isn't reachable/, "said as when a project is offline");
});

test("a project folder swapped for a link to its sibling is never read or written for the note", () => {
  const same = "# Where we left off: Garden Shed\n\n## Now\nSAME\n";
  writeFileSync(FILE, same);
  writeFileSync(join(other, "Where we left off.md"), same.replace("SAME", "SIBLING-MARKER"));
  const v = note.view("garden-shed") as any;
  // the sibling's note made identical to what the owner's editor opened
  writeFileSync(join(other, "Where we left off.md"), same);
  projects.list();
  const p0 = p(), moved = `${shed}.moved`;
  renameSync(shed, moved);
  symlinkSync(other, shed);
  try {
    try { note.save("garden-shed", { text: "## Now\nOWNER-WROTE", base: v.rev }); } catch {}
    assert.equal(readFileSync(join(other, "Where we left off.md"), "utf8"), same, "nothing written into the sibling");
    assert.ok(!readdirSync(other).some((f) => f.startsWith(".where")), "no temp file there either");
    writeFileSync(join(other, "Where we left off.md"), same.replace("SAME", "SIBLING-MARKER"));
    const r = note.readNote(p0);
    assert.equal(r.state, "unreadable", "the link isn't followed");
    assert.ok(!JSON.stringify(note.blockFor(p0)).includes("SIBLING-MARKER"), "the block never carries the sibling's note");
    assert.ok(!JSON.stringify(note.view("garden-shed")).includes("SIBLING-MARKER"), "nor the project page");
  } finally {
    rmSync(shed, { force: true });
    renameSync(moved, shed);
  }
});

test("a save never erases a write that made the note longer than a read takes", () => {
  const long = "x".repeat(17 * 1024) + "\n";
  for (const at of ["written", "opened"] as const) {
    writeFileSync(FILE, "# Where we left off: Garden Shed\n\n## Now\nshort\n");
    const v = note.view("garden-shed") as any;
    note.testHooks[at] = () => appendFileSync(FILE, long);
    try {
      const r = note.save("garden-shed", { text: "## Now\nmine", base: v.rev }) as any;
      assert.equal(r.ok, false, `${at}: refused`);
      assert.ok(readFileSync(FILE, "utf8").endsWith(long), `${at}: the agent's append stays`);
    } finally { delete note.testHooks[at]; }
  }
  // a file the same as the one opened in what's read, but not in size or time: a new version
  writeFileSync(FILE, "## Now\nsame\n");
  const a = (note.view("garden-shed") as any).rev;
  appendFileSync(FILE, long);
  const b = (note.view("garden-shed") as any).rev;
  assert.notEqual(a, b);
});

test("a note whose modified time moved while its words didn't is still the version the editor opened", () => {
  // (a network share settles a file's modified time a moment after the write: 11 ms later on the NAS mount, measured
  // 2026-12-04; with the time in the version, the owner's next save was a conflict screen over two identical notes)
  writeFileSync(FILE, "# Where we left off: Garden Shed\n\n## Now\nsteady\n");
  const v = note.view("garden-shed") as any;
  const later = new Date(Date.now() + 5000);
  utimesSync(FILE, later, later);
  assert.equal((note.view("garden-shed") as any).rev, v.rev, "the same version");
  const r = note.save("garden-shed", { text: "## Now\nmine", base: v.rev }) as any;
  assert.ok(r.ok, "saved, no conflict screen");
  assert.match(readFileSync(FILE, "utf8"), /mine/);
});

test("a save where there was no note creates it exclusively: a note that appeared meanwhile stays", () => {
  rmSync(FILE, { force: true });
  const agent = "# Where we left off: Garden Shed\nUpdated now by Alix\n\n## Now\nAGENT-STARTED-IT\n";
  // the agent's note lands at the last moment, after the save's last look: only an exclusive create keeps it
  note.testHooks.taking = () => writeFileSync(FILE, agent);
  try {
    const r = note.save("garden-shed", { text: "## Now\nmine", base: "none" }) as any;
    assert.equal(r.ok, false, "refused");
    assert.match(r.conflict.text, /AGENT-STARTED-IT/);
    assert.equal(readFileSync(FILE, "utf8"), agent);
    assert.deepEqual(readdirSync(shed).filter((f) => f.startsWith(".")), []);
  } finally { delete note.testHooks.taking; }
  rmSync(FILE);
  assert.ok((note.save("garden-shed", { text: "## Now\nmine", base: "none" }) as any).ok, "with nothing in the way, it's saved");
});

test("a compressed chat is one record: filed and unfiled through a continuation, an old continuation record folded in", () => {
  projects.assignChat("default", "cont_a", "garden-shed");
  assert.equal(recs()["default/cont_a"], undefined, "no second record under the continuation");
  assert.equal(recs()["default/root_a"]?.project, "garden-shed", "the chain's first id's");
  assert.equal(projects.chatProjectId("default", "root_a"), "garden-shed");
  const listed = projects.allChats().find((c) => c.session === "root_a")!;
  assert.deepEqual(listed.sessions.sort(), ["cont_a", "root_a"], "the chip finds it by either id");
  assert.ok(note.turn("default", "cont_a"), "the note goes by either id");
  assert.ok(projects.turn("default", "cont_a"), "and the brief and the transcript");
  projects.assignChat("default", "cont_a", null);
  assert.equal(recs()["default/root_a"], undefined, "unfiled through the continuation: gone for both ids");
  assert.equal(projects.chatProjectId("default", "root_a"), null);
  assert.equal(note.turn("default", "cont_a"), null, "no note again");
  assert.equal(projects.turn("default", "root_a"), null, "no brief or transcript");
  // the old continuation record (newer) is folded into the first id's
  assert.equal(projects.chatProjectId("default", "old_root"), "garden-shed", "the newer record wins");
  assert.equal(recs()["default/old_cont"], undefined);
  assert.equal(recs()["default/old_root"].session, "old_root");
  assert.equal(projects.chatBoundProject("default", "old_cont")?.path, shed);
});

test("a delivery record an older OS kept under a continuation's id is promoted: the chat doesn't get the block again", () => {
  const ledger = onceLedger("once-test.json");
  const want = () => ({ v: "A", block: "BLOCK" });
  const t = ledger.turn("default", "led_cont", want, { root: "led_root" })!;
  assert.equal(t.input("hi"), "hi", "it had this version already");
  t.done();
  const u = ledger.turn("default", "led_root", want, { root: "led_root" })!;
  assert.equal(u.input("hi"), "hi", "nor by its first id");
  u.done();
  const kept = JSON.parse(readFileSync(join(data, "once-test.json"), "utf8"));
  assert.deepEqual(Object.keys(kept), ["default/led_root"]);
  const changed = ledger.turn("default", "led_cont", () => ({ v: "B", block: "BLOCK" }), { root: "led_root" })!;
  assert.equal(changed.input("hi"), "BLOCK\n\nhi", "a new version still goes");
  changed.done();
  // the chat note itself: the chat already had it, so the ordinary chat note isn't sent again
  const cn = chatNote.turn("default", "led_cont", { root: "led_root" })!;
  assert.equal(cn.input("hello"), "hello");
  cn.done();
  assert.deepEqual(Object.keys(JSON.parse(readFileSync(join(data, "chat-notes.json"), "utf8"))), ["default/led_root"]);
});

test("a brief in front of a recorded note on a later message comes off with it (history's and search's cleaners)", () => {
  const brief = projects.brief(p());
  const left = note.blockFor(p())!.block, sent = new Set([blockHash(left)]);
  const msg = `${brief}\n\n${left}\n\n${NOTES[0]}\n\nmy words`;
  // the chat isn't a project chat any more and this isn't its first message: the brief alone doesn't come off
  assert.deepEqual(stripBlocks(msg, { notes: NOTES, brief: false, sent }), { text: "my words", brief: true, note: true, left: true });
  assert.equal(cleanHermes("user", msg, { brief: false, sent })!.text, "my words");
  // without the recorded note after it, a brief there is the owner's text
  const alone = `${brief}\n\nmy words`;
  assert.equal(stripBlocks(alone, { notes: NOTES, brief: false, sent }).text, alone);
  assert.equal(stripBlocks(msg, { notes: NOTES, brief: false }).text, msg, "nor without the record");
});

test("a block for a very long path still fits what the readers look at, and comes off", () => {
  assert.ok(note.BLOCK_MAX < LEFT_MAX - 1000, "safely under the readers' limit");
  // a valid Linux path of 3,818 characters, full of characters a JSON string doubles
  const longRoot = "/" + Array.from({ length: 16 }, (_, i) => `${i}${'\\"'.repeat(120)}`).join("/");
  const big = { ...p(), root: longRoot, path: join(longRoot, "Garden Shed") };
  assert.ok(big.path.length > 3800, String(big.path.length));
  const text = "# Where we left off: Garden Shed\n\n## Now\n" + Array.from({ length: 199 }, (_, i) => `- item ${i} ${"word ".repeat(5)}`).join("\n");
  for (const r of [{ state: "ok", text, cut: false }, { state: "none" }, { state: "unreadable", why: "x" }] as any[]) {
    const b = note.block(big, r);
    assert.ok(b.length <= note.BLOCK_MAX, `${r.state}: ${b.length}`);
    // (the note's own text pushes it over: the path and the request to update that file go, together; a block with no
    // note in it fits with the path)
    if (r.state === "ok") assert.ok(!b.includes(JSON.stringify(join(big.path, "Where we left off.md"))) && !/update that file/.test(b), "the path and the request left out together");
    assert.equal(b.split("\n").at(-1), LEFT_END);
    assert.equal(stripBlocks(`${b}\n\nmine`, { sent: new Set([blockHash(b)]) }).text, "mine", `${r.state}: it comes off`);
  }
  // an ordinary path keeps both
  assert.match(note.block(p(), { state: "none" } as any), /start that file/);
});

test("Linux: a real 3,800-character path's block fits and comes off", { skip: process.platform !== "linux" && "macOS paths stop at 1,024 characters" }, () => {
  let deep = join(dir, "deep");
  while (deep.length < 3700) deep = join(deep, '\\"'.repeat(100));
  const folder = join(deep, "Garden Shed");
  mkdirSync(folder, { recursive: true });
  writeFileSync(join(folder, "Where we left off.md"), "# Where we left off\n\n## Now\n" + "- a line of the note, long enough\n".repeat(170));
  const real = { ...p(), root: deep, path: folder };
  const b = note.blockFor(real)!.block;
  assert.ok(b.length <= note.BLOCK_MAX, String(b.length));
  assert.match(b, /> - a line of the note/);
  assert.equal(stripBlocks(`${b}\n\nmine`, { sent: new Set([blockHash(b)]) }).text, "mine");
});

test("a record that can't be written never stops the owner's message, and leaves no temp file", () => {
  mkdirSync(join(data, "fail-test.json")); // a folder where the record goes: every write fails
  const ledger = onceLedger("fail-test.json");
  const t = ledger.turn("default", "fail_chat", () => ({ v: 1, block: "BLOCK" }))!;
  assert.equal(t.input("hi"), "BLOCK\n\nhi");
  assert.doesNotThrow(() => t.onRun("run.completed", {}));
  t.done();
  mkdirSync(join(data, "sent-blocks.json"));
  try {
    assert.doesNotThrow(() => recordSent("default", "fail_chat", "BLOCK"));
    // the whole send: the note's block is recorded as it goes, and the message still goes
    projects.assignChat("default", "fail_note_chat", "garden-shed");
    const n = note.turn("default", "fail_note_chat")!;
    assert.match(n.input("hello"), /hello$/);
    n.done();
  } finally { rmSync(join(data, "sent-blocks.json"), { recursive: true }); }
  assert.deepEqual(readdirSync(data).filter((f) => f.endsWith(".tmp")), [], "no temp file left");
});
