// The owner's Inbox from the phone: files sent up land in the drop folder for agents,
// never over another file, with the note beside them; Done and back move a file and its note; nothing is deleted.
// Made-up files only; the phone line is the private socket with a test key.
import assert from "node:assert/strict";
import { cpSync, existsSync, mkdirSync, readdirSync, readFileSync, realpathSync, rmSync, symlinkSync, utimesSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { connectLocal } from "../server/app-line/local.ts";
import { configure, sandbox, start, stop } from "./helpers.ts";

const fakeLocalKey = "48".repeat(32);
const phone = "owner-phone", older = "older-phone";
const pad = (n: number) => String(n).padStart(2, "0");
const day = () => { const d = new Date(); return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`; };

async function line(path: string) {
  const ws = await connectLocal(path, "/os/api/app-line/local", "os", fakeLocalKey);
  const frames: any[] = [];
  const waiting = new Set<() => void>();
  ws.on("message", (raw) => { frames.push(JSON.parse(raw.toString())); for (const check of waiting) check(); });
  let count = 0;
  const wait = (match: (frame: any) => boolean) => new Promise<any>((resolve, reject) => {
    const timer = setTimeout(() => { waiting.delete(check); reject(new Error("No answer in time")); }, 15_000);
    function check() {
      const frame = frames.find(match);
      if (frame) { clearTimeout(timer); waiting.delete(check); resolve(frame); }
    }
    waiting.add(check);
    check();
  });
  const frame = (payload: object) => { const id = String(++count); ws.send(JSON.stringify({ id, ...payload })); return wait((f) => f.id === id); };
  const call = async (device: string, m: string, p: unknown = {}) => {
    const id = String(++count);
    ws.send(JSON.stringify({ device, req: { t: "req", id, m, p } }));
    return (await wait((f) => f.res?.id === id)).res;
  };
  const ok = async (device: string, m: string, p: unknown = {}) => {
    const res = await call(device, m, p);
    assert.equal(res.ok, true, JSON.stringify(res));
    return res.r;
  };
  async function upload(device: string, name: string, text: string | Buffer, mime = "video/mp4") {
    const bytes = Buffer.from(text);
    const { transfer } = await ok(device, "upload.begin", { for: "inbox", name, mime, size: bytes.length });
    for (let seq = 0, at = 0; at < bytes.length; seq++, at += 65_000)
      assert.equal((await frame({ device, chunk: { transfer, seq, data: bytes.subarray(at, at + 65_000).toString("base64") } })).next, seq + 1);
    assert.equal((await frame({ device, finish: transfer })).done, true);
    return transfer as string;
  }
  return { ws, call, ok, upload };
}

/** `inbox`: where the config's Inbox is (relative to the sandbox), or null for none. `space`: the Files workspace. */
async function os(t: { after: (fn: () => unknown) => void }, setup: { inbox: string | null; space?: string; relay?: string } = { inbox: "drop" }) {
  const box = await sandbox();
  const osSocket = join(realpathSync(box.dir), "sock", "os.sock");
  const space = join(box.dir, setup.space ?? "drop");
  mkdirSync(space, { recursive: true });
  const inbox = setup.inbox === null ? null : join(box.dir, setup.inbox);
  if (inbox) mkdirSync(inbox, { recursive: true });
  configure(box, (c) => {
    c.features = { appLine: true, files: true };
    c.workspaces = [{ name: "Agent inbox", path: space }];
    c.appLine = { osSocket, ...(inbox ? { inbox } : {}) };
  });
  let server = await start(box, { BWOS_APP_LINE_LOCAL_KEY: fakeLocalKey, BWOS_MESSAGES_RELAY: setup.relay });
  t.after(() => stop(server));
  const connect = async () => {
    const peer = await line(osSocket);
    t.after(async () => { peer.ws.terminate(); });
    await peer.ok(phone, "boot", { app: "Fixture", protocol: 0, platform: "ios", features: ["inbox"] });
    await peer.ok(older, "boot", { app: "Fixture", protocol: 0, platform: "ios" });
    return peer;
  };
  const peer = await connect();
  /** The OS stopped and started again (a deploy), and the phone line back on. */
  const restart = async () => {
    await stop(server);
    server = await start(box, { BWOS_APP_LINE_LOCAL_KEY: fakeLocalKey, BWOS_MESSAGES_RELAY: setup.relay });
    return connect();
  };
  return { box, peer, inbox: inbox ?? "", restart };
}

test("with no Inbox in the config the phone isn't offered one and every door says so", { timeout: 60_000 }, async (t) => {
  const { peer } = await os(t, { inbox: null });
  const boot = await peer.ok(phone, "boot", { app: "Fixture", protocol: 0, platform: "ios", features: ["inbox"] });
  assert.ok(!boot.has.includes("inbox"));
  assert.ok(!(await peer.ok(phone, "os.areas")).areas.some((area: any) => area.id === "inbox"));
  for (const [m, p] of [["inbox.list", {}], ["inbox.add", { files: ["a".repeat(32)] }], ["inbox.done", { id: "x.mp4" }],
    ["upload.begin", { for: "inbox", name: "clip.mp4", mime: "video/mp4", size: 10 }]] as const) {
    const res = await peer.call(phone, m, p);
    assert.equal(res.ok, false, m);
    assert.equal(res.error.kind, "off", m);
  }
});

test("an Inbox folder outside every Files workspace is not offered", { timeout: 60_000 }, async (t) => {
  const { peer } = await os(t, { inbox: "elsewhere/drop", space: "workspace" });
  assert.ok(!(await peer.ok(phone, "boot", { app: "Fixture", protocol: 0, platform: "ios", features: ["inbox"] })).has.includes("inbox"));
  assert.equal((await peer.call(phone, "inbox.list")).error.kind, "off");
});

test("files sent up land in the Inbox, never over another, with the note beside them; Done and back move both", { timeout: 90_000 }, async (t) => {
  const { peer, inbox, box } = await os(t);
  writeFileSync(join(inbox, "README.md"), "# rules for agents\n");
  writeFileSync(join(inbox, "clip.mp4"), "an older clip already here");

  // Offered: the feature, the area (only to an app that can show it) and a tab slot.
  assert.ok((await peer.ok(phone, "boot", { app: "Fixture", protocol: 0, platform: "ios", features: ["inbox"] })).has.includes("inbox"));
  const area = (await peer.ok(phone, "os.areas")).areas.find((item: any) => item.id === "inbox");
  assert.deepEqual({ open: area.open, screen: area.screen, name: area.name, icon: area.icon }, { open: "screen", screen: "inbox", name: "Inbox", icon: "inbox" });
  assert.ok(!(await peer.ok(older, "os.areas")).areas.some((item: any) => item.id === "inbox"));
  const tabs = [{ kind: "agent" }, { kind: "area", area: "inbox" }, { kind: "record" }];
  await peer.ok(phone, "tabs.set", { tabs });
  assert.deepEqual((await peer.ok(phone, "tabs.get")).tabs, tabs);
  assert.deepEqual((await peer.ok(older, "tabs.get")).tabs, [{ kind: "agent" }, { kind: "record" }]);

  // Two files and a note: the taken name gets " (2)", nothing is replaced, the uploads are let go.
  const first = await peer.upload(phone, "clip.mp4", "screen recording bytes ".repeat(5000));
  const second = await peer.upload(phone, "notes.pdf", "%PDF-1.4 made-up", "application/pdf");
  const { added } = await peer.ok(phone, "inbox.add", { files: [first, second], note: "  The Back button loops on Today.  " });
  assert.deepEqual(added.map((item: any) => item.name), ["clip (2).mp4", "notes.pdf"]);
  assert.equal(readFileSync(join(inbox, "clip.mp4"), "utf8"), "an older clip already here");
  assert.equal(readFileSync(join(inbox, "clip (2).mp4"), "utf8").length, "screen recording bytes ".length * 5000);
  assert.equal(readFileSync(join(inbox, "clip (2).mp4.note.txt"), "utf8"), "The Back button loops on Today.\n");
  assert.equal(added[0].note, "The Back button loops on Today.");
  assert.equal(added[0].done, null);
  assert.ok(added[0].file?.ref, "a file the phone can open");
  assert.ok(!existsSync(join(box.dir, "data", "app-line", "uploads", first)), "the upload is let go once it is in the Inbox");
  assert.ok(!readdirSync(inbox).some((name) => name.startsWith(".inbox-")), "no half-copied file is left");

  // Asked again with the same files (the answer was lost): the same files, nothing added.
  const again = await peer.ok(phone, "inbox.add", { files: [first, second], note: "The Back button loops on Today." });
  assert.deepEqual(again.added.map((item: any) => item.id), ["clip (2).mp4", "notes.pdf"]);
  assert.equal(readdirSync(inbox).filter((name) => name.startsWith("clip")).length, 3); // clip, clip (2), its note

  // The list: newest first, the note folded into its file, the README for agents not shown.
  const listed = await peer.ok(phone, "inbox.list");
  assert.deepEqual(listed.open.map((item: any) => item.id).sort(), ["clip (2).mp4", "clip.mp4", "notes.pdf"]);
  assert.equal(listed.done.length, 0);
  assert.equal(listed.where, "Agent inbox");
  const opened = await peer.ok(phone, "files.open", { ref: listed.open.find((item: any) => item.id === "notes.pdf").file.ref });
  assert.equal(opened.file.size, "%PDF-1.4 made-up".length);

  // Done moves the file and its note into Done/<today>; back puts them in the Inbox again.
  await peer.ok(phone, "inbox.done", { id: "clip (2).mp4" });
  assert.ok(existsSync(join(inbox, "Done", day(), "clip (2).mp4")));
  assert.ok(existsSync(join(inbox, "Done", day(), "clip (2).mp4.note.txt")));
  const after = await peer.ok(phone, "inbox.list");
  assert.deepEqual(after.done.map((item: any) => [item.id, item.done, item.note]),
    [[`Done/${day()}/clip (2).mp4`, day(), "The Back button loops on Today."]]);
  await peer.ok(phone, "inbox.back", { id: `Done/${day()}/clip (2).mp4` });
  assert.ok(existsSync(join(inbox, "clip (2).mp4")) && existsSync(join(inbox, "clip (2).mp4.note.txt")));
  assert.equal((await peer.ok(phone, "inbox.list")).done.length, 0);

  // A name already in Done gets its own number there too: nothing in Done is replaced.
  await peer.ok(phone, "inbox.done", { id: "clip.mp4" });
  await peer.ok(phone, "inbox.done", { id: "clip (2).mp4" });
  writeFileSync(join(inbox, "clip.mp4"), "a third clip with the same name");
  await peer.ok(phone, "inbox.done", { id: "clip.mp4" });
  assert.deepEqual(readdirSync(join(inbox, "Done", day())).sort(), ["clip (2).mp4", "clip (2).mp4.note.txt", "clip (3).mp4", "clip.mp4"]);
  assert.equal(readFileSync(join(inbox, "Done", day(), "clip (3).mp4"), "utf8"), "a third clip with the same name");

  // Only names in the Inbox: nothing above it, nothing hidden, not the rules file.
  for (const [m, id] of [["inbox.done", "../config.json"], ["inbox.done", ".inbox-x.partial"], ["inbox.done", "README.md"], ["inbox.done", "gone.mp4"],
    ["inbox.back", "Done/../../config.json"], ["inbox.back", `Done/${day()}/../../config.json`], ["inbox.back", "notes.pdf"]] as const) {
    const res = await peer.call(phone, m, { id });
    assert.equal(res.ok, false, `${m} ${id}`);
    assert.equal(res.error.kind, "not-found", `${m} ${id}`);
  }
  assert.ok(existsSync(join(box.dir, "config.json")));
});

test("an upload for the Inbox is one phone's own, and a bad add is turned away whole", { timeout: 60_000 }, async (t) => {
  const { peer, inbox } = await os(t);
  const mine = await peer.upload(phone, "clip.mp4", "made-up bytes");
  const theirs = await peer.call(older, "inbox.add", { files: [mine] });
  assert.equal(theirs.ok, false);
  assert.equal(theirs.error.kind, "not-found");
  for (const p of [{ files: [] }, { files: [mine, mine] }, { files: [mine], note: "x".repeat(2001) }, { files: "nope" }]) {
    const res = await peer.call(phone, "inbox.add", p);
    assert.equal(res.ok, false, JSON.stringify(p).slice(0, 80));
  }
  assert.deepEqual(readdirSync(inbox), []);
  // Still there for the phone that sent it.
  assert.deepEqual((await peer.ok(phone, "inbox.add", { files: [mine] })).added.map((item: any) => item.name), ["clip.mp4"]);
});

test("the Inbox never reaches past its folder through a linked Done", { timeout: 90_000 }, async (t) => {
  const { peer, inbox, box } = await os(t);
  const outside = join(box.dir, "outside");
  mkdirSync(join(outside, "2026-12-01"), { recursive: true });
  writeFileSync(join(outside, "2026-12-01", "private.txt"), "not the Inbox's");
  writeFileSync(join(outside, "2026-12-01", "private.txt.note.txt"), "a note outside");
  writeFileSync(join(inbox, "clip.mp4"), "made-up clip");

  // Done is a link to a folder outside: nothing outside is listed, nothing is moved into it.
  symlinkSync(outside, join(inbox, "Done"));
  assert.deepEqual((await peer.ok(phone, "inbox.list")).done, []);
  const refused = await peer.call(phone, "inbox.done", { id: "clip.mp4" });
  assert.equal(refused.ok, false);
  assert.ok(existsSync(join(inbox, "clip.mp4")), "the file stays in the Inbox");
  assert.deepEqual(readdirSync(outside), ["2026-12-01"]);
  const out = await peer.call(phone, "inbox.back", { id: "Done/2026-12-01/private.txt" });
  assert.equal(out.ok, false);
  assert.ok(existsSync(join(outside, "2026-12-01", "private.txt")) && !existsSync(join(inbox, "private.txt")));
});

test("a linked day in Done is refused", { timeout: 90_000 }, async (t) => {
  const { peer, inbox, box } = await os(t);
  const outside = join(box.dir, "outside");
  mkdirSync(outside, { recursive: true });
  writeFileSync(join(inbox, "clip.mp4"), "made-up clip");
  mkdirSync(join(inbox, "Done"));
  symlinkSync(outside, join(inbox, "Done", day()));
  assert.equal((await peer.call(phone, "inbox.done", { id: "clip.mp4" })).ok, false);
  assert.deepEqual(readdirSync(outside), []);
  assert.ok(existsSync(join(inbox, "clip.mp4")));
});

test("an Inbox folder reached through a link isn't read", { timeout: 60_000 }, async (t) => {
  const { peer, box } = await os(t, { inbox: "drop/linked/in", space: "drop" });
  const outside = join(box.dir, "outside");
  mkdirSync(join(outside, "in"), { recursive: true });
  writeFileSync(join(outside, "in", "private.txt"), "not the Inbox's");
  rmSync(join(box.dir, "drop", "linked"), { recursive: true });
  symlinkSync(outside, join(box.dir, "drop", "linked"));
  const res = await peer.call(phone, "inbox.list");
  assert.equal(res.ok, false);
  // "can't be reached", not "gone": a phone keeps what it sent up and tries the same again
  assert.equal(res.error.kind, "failed");
});

test("a name whose note is taken, a file named like a note, and a half-copy left behind", { timeout: 90_000 }, async (t) => {
  const { peer, inbox } = await os(t);
  // An agent's note with no file yet: a file sent up never takes that name (it would get the agent's note).
  writeFileSync(join(inbox, "clip.mp4.note.txt"), "an agent's own note");
  // A note-shaped name sent up is renamed, so it is never folded into brief.pdf.
  writeFileSync(join(inbox, "brief.pdf"), "%PDF-1.4 made-up");
  const clip = await peer.upload(phone, "clip.mp4", "made-up clip");
  const noteLike = await peer.upload(phone, "brief.pdf.note.txt", "made-up text", "text/plain");
  const { added } = await peer.ok(phone, "inbox.add", { files: [clip, noteLike] });
  assert.deepEqual(added.map((item: any) => item.name), ["clip (2).mp4", "brief.pdf note.txt"]);
  assert.equal(readFileSync(join(inbox, "clip.mp4.note.txt"), "utf8"), "an agent's own note");
  assert.equal((await peer.ok(phone, "inbox.list")).open.find((item: any) => item.id === "brief.pdf").note, null);

  // A half-copied file the OS left when it stopped goes once it is six hours old; a newer one (a copy still going) stays.
  const old = join(inbox, ".inbox-0123456789abcdef.partial"), fresh = join(inbox, ".inbox-fedcba9876543210.partial");
  writeFileSync(old, "half");
  writeFileSync(fresh, "half");
  const hoursAgo = new Date(Date.now() - 7 * 3_600_000);
  utimesSync(old, hoursAgo, hoursAgo);
  await peer.ok(phone, "inbox.list");
  assert.ok(!existsSync(old) && existsSync(fresh));
});

test("an add with one file that can't go turns away whole; one asked again after a restart adds nothing", { timeout: 120_000 }, async (t) => {
  const { peer, inbox, restart } = await os(t);
  const good = await peer.upload(phone, "clip.mp4", "made-up clip");
  const res = await peer.call(phone, "inbox.add", { files: [good, "f".repeat(32)] });
  assert.equal(res.ok, false);
  // An id with no upload behind it may be one already put in (its receipt gone): never "not-found", which an older phone
  // answers by sending every file again.
  assert.equal(res.error.kind, "failed");
  assert.equal(res.error.say, "Couldn't confirm every file went in. Check Inbox and Done before sending any again.");
  assert.deepEqual(readdirSync(inbox), [], "nothing went in");
  const { added } = await peer.ok(phone, "inbox.add", { files: [good], note: "made-up note" });
  assert.deepEqual(added.map((item: any) => item.name), ["clip.mp4"]);

  // The OS restarts before the phone hears back, and the phone asks again with the same upload.
  const again = await restart();
  const after = await again.ok(phone, "inbox.add", { files: [good], note: "made-up note" });
  assert.deepEqual(after.added.map((item: any) => item.name), ["clip.mp4"]);
  assert.equal("filed" in after, false, "no receipt for a phone that didn't ask");
  const { filed } = await again.ok(phone, "inbox.add", { files: [good], note: "made-up note", receipts: true });
  assert.deepEqual(filed, [{ transfer: good, where: "inbox", size: readFileSync(join(inbox, "clip.mp4")).length }], "its receipt outlives a restart");
  assert.deepEqual(readdirSync(inbox).sort(), ["clip.mp4", "clip.mp4.note.txt"]);
});

test("a full Inbox with long notes is still answered, inside what the line can carry", { timeout: 120_000 }, async (t) => {
  const { peer, inbox } = await os(t);
  for (let n = 0; n < 220; n++) {
    const name = `recording ${String(n).padStart(3, "0")} ${"x".repeat(150)}.mp4`;
    writeFileSync(join(inbox, name), "made-up");
    writeFileSync(join(inbox, name + ".note.txt"), "é".repeat(2000));
  }
  const listed = await peer.ok(phone, "inbox.list");
  assert.ok(listed.open.length > 50 && listed.open.length <= 200);
  assert.ok(listed.open.every((item: any) => item.note.length <= 500));
  assert.ok(Buffer.byteLength(JSON.stringify(listed)) < 500_000);
});

test("a long file name is shortened so its number and note still fit; an upload whose copy is gone asks to send again", { timeout: 90_000 }, async (t) => {
  const { peer, inbox, box } = await os(t);
  const long = `${"a".repeat(244)}.mp4`;
  const sent = await peer.upload(phone, long, "made-up clip");
  const { added } = await peer.ok(phone, "inbox.add", { files: [sent], note: "made-up note" });
  const name = added[0].name;
  assert.ok(name.endsWith(".mp4") && Buffer.byteLength(name + " (999).note.txt") <= 255, name);
  assert.equal(readFileSync(join(inbox, name + ".note.txt"), "utf8"), "made-up note\n");
  // the same long name again: its own number, and its note, still fit
  const again = await peer.upload(phone, long, "made-up clip two");
  assert.ok((await peer.ok(phone, "inbox.add", { files: [again], note: "made-up note" })).added[0].name.includes(" (2)"));

  const lost = await peer.upload(phone, "lost.mp4", "made-up bytes");
  rmSync(join(box.dir, "data", "app-line", "uploads", lost, "upload-lost.mp4"));
  const res = await peer.call(phone, "inbox.add", { files: [lost] });
  assert.equal(res.ok, false);
  assert.equal(res.error.kind, "not-found");
  assert.ok(!readdirSync(inbox).some((file) => file.startsWith("lost") || file.startsWith(".inbox-")));
});

test("in a folder of 1,100 files every row listed opens, and a huge note costs no more than a short one", { timeout: 180_000 }, async (t) => {
  const { peer, inbox } = await os(t);
  const now = Date.now();
  for (let n = 0; n < 1100; n++) {
    const at = join(inbox, `clip ${String(n).padStart(4, "0")}.mp4`);
    writeFileSync(at, "made-up");
    const when = new Date(now - n * 60_000);
    utimesSync(at, when, when);
  }
  writeFileSync(join(inbox, "clip 0000.mp4.note.txt"), "made-up words ".repeat(300_000));
  const listed = await peer.ok(phone, "inbox.list");
  assert.equal(listed.open.length, 200);
  assert.equal(listed.open[0].name, "clip 0000.mp4");
  assert.ok(listed.open[0].note.length <= 500 && listed.open[0].note.endsWith("…"));
  for (const item of listed.open) {
    const res = await peer.call(phone, "files.open", { ref: item.file.ref });
    assert.equal(res.ok, true, item.name);
  }
});

test("paired app opens the same private inbox as the desktop, only when both ends support it",async t=>{
  const {box,peer}=await os(t);
  const {client}=await import("./helpers.ts");
  const api=client(box);
  const path="/os/api/messages";
  const call={method:"GET",path:""};
  const boot=()=>peer.ok(phone,"boot",{app:"Fixture",protocol:0,platform:"ios",features:["messages"]});
  assert.equal((await boot()).has.includes("messages"),false);
  assert.equal((await peer.call(phone,"messages.call",call)).ok,false);
  const changed=await api.put("/os/api/features",{messages:true});
  assert.equal(changed.status,200);
  assert.equal((await boot()).has.includes("messages"),true);
  const app=(await peer.ok(phone,"messages.call",call)).value;
  for (const prefix of ["undo","album"]) {
    const missing = await peer.call(phone,"messages.call",{...call,path:"/people/"+prefix+"OtherIdentifier"});
    assert.equal(missing.error.kind,"failed","ordinary chat lookup reaches Messages");
  }
  assert.deepEqual(app,(await api.get(path)).data);
  assert.equal((await peer.call(older,"messages.call",call)).ok,false);
  assert.equal((await peer.call(phone,"messages.call",{...call,path:"/../agent"})).ok,false);
  assert.equal((await peer.ok(phone,"os.areas")).areas.find((a:any)=>a.id==="messages").screen,"messages");
  assert.equal((await peer.ok(older,"os.areas")).areas.some((a:any)=>a.id==="messages"),false);
  await peer.ok(phone,"messages.call",{method:"PUT",path:"/settings",body:{receipts:false}});
  assert.equal((await api.get(path)).data.settings.receipts,false);

  // Both screens edit one profile. No relay is configured for this local-only phone.
  assert.equal(app.network.photos, true);
  const { default: sharp } = await import("sharp");
  const image = await sharp({ create: { width: 128, height: 128, channels: 3, background: "teal" } }).jpeg().toBuffer();
  const photo = "data:image/jpeg;base64," + image.toString("base64");
  const profile = { mode: "local", handle: "", presence: false, lastSeen: false };
  const saved = await peer.ok(phone, "messages.call", { method: "PUT", path: "/network", body: { ...profile, photo } });
  const thumbnail = (await api.get(path)).data.network.photo;
  assert.match(thumbnail, /^data:image\/jpeg;base64,/);
  assert.equal(saved.value.photo, thumbnail);
  assert.notEqual(thumbnail, photo);
  assert.equal((await api.put(path + "/network", { ...profile, photo: null })).status, 200);
  assert.equal((await peer.ok(phone, "messages.call", call)).value.network.photo, undefined);
});

test("paired Messages safety shares the owner routes and keeps older clients working", async t => {
  const { createRelay } = await import("../server/message-relay.ts");
  const { listen, standIn } = await import("./messages-kit.ts");
  const relay = createRelay(":memory:");
  t.after(() => { relay.closeAllConnections(); relay.close(); });
  const { box, peer } = await os(t, { inbox: null, relay: "http://127.0.0.1:" + await listen(relay) });
  const api = (await import("./helpers.ts")).client(box);
  await api.put("/os/api/features", { messages: true });
  await peer.ok(phone, "boot", { app: "Fixture", protocol: 0, platform: "ios", features: ["messages"] });
  const use = async (path: string, method = "GET", body?: object) =>
    (await peer.ok(phone, "messages.call", { method, path, body })).value;
  const prefs = { mode: "private", handle: "willow", presence: false, lastSeen: false };
  assert.equal((await use("/network", "PUT", prefs)).safety, 1);
  await use("/settings", "PUT", { coverOffensive: false });
  await use("/settings", "PUT", { receipts: true });
  assert.equal((await use("")).network.coverOffensive, false);
  const target = { name: "Glenn", handle: "glenn", identity: standIn("Glenn").sign.pub };
  assert.ok((await use("/network/report", "POST", { ...target, block: true, reason: "spam" })).ref);
  const { people } = await use("/network/blocked");
  assert.deepEqual(people, (await api.get("/os/api/messages/network/blocked")).data.people);
  assert.equal(people[0].handle, "glenn");
  assert.equal(people[0].pending, undefined);
  assert.equal((await peer.call(older, "messages.call", { method: "GET", path: "/network/blocked" })).ok, false);
  await use("/network/unblock", "POST", { identity: target.identity });
  assert.deepEqual(await use("/network/blocked"), { people: [] });
  assert.deepEqual(await use("/network/delete", "POST", { confirm: "willow" }), { deleted: true });
});

test("a covered message reaches an app that can't cover it as a plain line, and is told as read only once shown", { timeout: 120_000 }, async t => {
  const { createRelay } = await import("../server/message-relay.ts");
  const { listen, side, item, until } = await import("./messages-kit.ts");
  const relay = createRelay(":memory:");
  t.after(() => { relay.closeAllConnections(); relay.close(); });
  const env = { BWOS_MESSAGES_RELAY: "http://127.0.0.1:" + await listen(relay), BWOS_MESSAGES_POLL_MS: "350" };
  const { box, peer } = await os(t, { inbox: null, relay: env.BWOS_MESSAGES_RELAY });
  await (await import("./helpers.ts")).client(box).put("/os/api/features", { messages: true });
  await peer.ok(phone, "boot", { app: "Fixture", protocol: 0, platform: "ios", features: ["messages", "messages-cover"] });
  await peer.ok(older, "boot", { app: "Fixture", protocol: 0, platform: "ios", features: ["messages"] });
  const use = async (path: string, method = "GET", body?: object, who = phone) => (await peer.ok(who, "messages.call", { method, path, body })).value;
  const prefs = (handle: string) => ({ mode: "public", handle, presence: false, lastSeen: false });
  assert.equal((await use("")).network.blocks, 1, "an OS with no mailbox name can still block someone by itself");
  assert.equal((await use("/network", "PUT", prefs("willow"))).coverOffensive, true);
  await use("/settings", "PUT", { receipts: true });
  const b = await side("Dawn", env);
  t.after(() => stop(b.srv));
  await b.api.put("/os/api/messages/network", prefs("dawn"));
  const [peerThere] = (await b.api.post("/os/api/messages/search", { query: "willow" })).data.people;
  const id = (await b.api.post("/os/api/messages/connect", peerThere)).data.id, theirs = "/os/api/messages/people/" + id;
  await until(async () => (await use("")).people.find((p: any) => p.id === id), p => p?.state === "asked", "the request");
  await use("/people/" + id + "/accept", "POST");
  await until(async () => (await b.api.get("/os/api/messages")).data.people[0], p => p?.state === "active", "the yes");
  const rude = (await b.api.post(theirs + "/text", { text: "FüCK https://example.test/clip" })).data.item;
  const row = async (who: string, msg = rude.id) => (await use("/people/" + id, "GET", undefined, who)).items.find((i: any) => i.id === msg);
  assert.equal((await until(() => row(phone), Boolean, "the text")).covered, "words");
  const plain = await row(older);
  assert.deepEqual(plain, { seq: plain.seq, id: rude.id, dir: "in", at: plain.at, kind: "text", text: "Covered message. Open it on your OS." });

  await use("/people/" + id + "/read", "POST", { ids: [rude.id] });
  assert.equal((await use("")).people[0].unread, 0, "seeing the cover settles the badge");
  const after = (await b.api.post(theirs + "/text", { text: "Lunch at noon?" })).data.item;
  await until(() => row(phone, after.id), Boolean, "the next text");
  await use("/people/" + id + "/read", "POST", { ids: [after.id] });
  await until(() => item(b, id, after.id), i => !!i?.out?.readAt, "an ordinary read receipt");
  assert.equal((await item(b, id, rude.id)).out.readAt, undefined, "a covered text is not told as read");
  const shown = await use("/people/" + id + "/items/" + rude.id + "/uncover", "POST");
  assert.equal(shown.item.text, "FüCK https://example.test/clip");
  await until(() => item(b, id, rude.id), i => !!i?.out?.readAt, "its receipt once shown");
  assert.equal((await row(older)).text, "FüCK https://example.test/clip", "shown on the OS, shown everywhere");

  // seen covered, then covering is turned off for everybody: that receipt was held, not lost
  const again = (await b.api.post(theirs + "/text", { text: "FüCK this rain" })).data.item;
  await until(() => row(phone, again.id), Boolean, "another one");
  await use("/people/" + id + "/read", "POST", { ids: [again.id] });
  const between = (await b.api.post(theirs + "/text", { text: "See you there" })).data.item;
  await until(() => row(phone, between.id), Boolean, "a plain one after it");
  await use("/people/" + id + "/read", "POST", { ids: [between.id] });
  await until(() => item(b, id, between.id), i => !!i?.out?.readAt, "the plain one's receipt");
  assert.equal((await item(b, id, again.id)).out.readAt, undefined, "still held");
  await use("/settings", "PUT", { coverOffensive: false });
  await until(() => item(b, id, again.id), i => !!i?.out?.readAt, "its receipt once covering is off");
});

// Send again could put a file in twice (2026-12-13): a "not-found" for one file of several made the phone send them all
// afresh, the ones already in too. Now only a file whose upload is surely gone before anything went in is named back.
const unconfirmed = "Couldn't confirm every file went in. Check Inbox and Done before sending any again.";

test("only uploads surely gone are named back, whatever the order; an older phone is told to look first", { timeout: 90_000 }, async (t) => {
  const { box, peer, inbox } = await os(t);
  const a = await peer.upload(phone, "A.mp4", "first");
  const b = await peer.upload(phone, "B.mp4", "second");
  const c = await peer.upload(phone, "C.mp4", "third");
  const d = await peer.upload(phone, "D.mp4", "fourth");
  const dir = join(box.dir, "data", "app-line", "uploads");
  await peer.ok(phone, "inbox.add", { files: [a], note: "made-up note" });
  await peer.ok(phone, "inbox.done", { id: "A.mp4" });
  for (const [id, name] of [[b, "B.mp4"], [d, "D.mp4"]]) rmSync(join(dir, id, "upload-" + name));
  for (const files of [[b, a, c, d], [c, b, d, a]]) {
    assert.deepEqual(await peer.ok(phone, "inbox.add", { files, checkMissing: true, note: "again" }), { added: [], missing: [b, d] });
    const legacy = await peer.call(phone, "inbox.add", { files });
    assert.equal(legacy.error.kind, "failed");
    assert.equal(legacy.error.say, unconfirmed);
    assert.deepEqual(readdirSync(inbox), ["Done"], "nothing went in");
  }
  // One file, from an older phone: still "send it again".
  assert.equal((await peer.call(phone, "inbox.add", { files: [b] })).error.kind, "not-found");
  // Another phone's uploads are never named back to it.
  assert.equal((await peer.call(older, "inbox.add", { files: [b, d], checkMissing: true })).ok, false);
  const done = await peer.ok(phone, "inbox.add", { files: [a, c], checkMissing: true });
  assert.deepEqual(done.added.map((item: any) => item.name), ["C.mp4"], "the one already in Done isn't put in again");
  assert.equal(readFileSync(join(inbox, "C.mp4"), "utf8"), "third");
  assert.deepEqual(readdirSync(join(inbox, "Done", day())), ["A.mp4", "A.mp4.note.txt"]);
});

test("a file already in, its receipt lost, is never put in again or named back", { timeout: 120_000 }, async (t) => {
  const { box, peer, inbox, restart } = await os(t);
  const dir = join(box.dir, "data", "app-line");
  const a = await peer.upload(phone, "A.mp4", "first");
  const b = await peer.upload(phone, "B.mp4", "second");
  // B's folder, as it would be left if removing it failed once B was being put in.
  const spare = join(box.dir, "spare-b");
  cpSync(join(dir, "uploads", b), spare, { recursive: true });
  await peer.ok(phone, "inbox.add", { files: [a, b], note: "first" });
  cpSync(spare, join(dir, "uploads", b), { recursive: true });
  const meta = join(dir, "uploads", b, "upload.json");
  writeFileSync(meta, JSON.stringify({ ...JSON.parse(readFileSync(meta, "utf8")), inboxPlacing: true }));
  // The OS's record of what went in is lost.
  rmSync(join(dir, "inbox-placed.json"));
  const fresh = await restart();
  for (const p of [{ files: [a, b], checkMissing: true }, { files: [a] }, { files: [b] }, { files: [b], checkMissing: true }]) {
    const res = await fresh.call(phone, "inbox.add", { ...p, note: "second" });
    assert.equal(res.ok, false, JSON.stringify(p));
    assert.equal(res.error.kind, "failed", JSON.stringify(p));
    assert.equal(res.error.say, unconfirmed);
  }
  assert.deepEqual(readdirSync(inbox).sort(), ["A.mp4", "A.mp4.note.txt", "B.mp4", "B.mp4.note.txt"]);
  for (const n of ["A", "B"]) assert.equal(readFileSync(join(inbox, n + ".mp4.note.txt"), "utf8"), "first\n");
});

test("with the record of what went in damaged, a missing upload is not named back", { timeout: 90_000 }, async (t) => {
  const { box, peer, inbox, restart } = await os(t);
  const dir = join(box.dir, "data", "app-line");
  const a = await peer.upload(phone, "A.mp4", "first");
  rmSync(join(dir, "uploads", a, "upload-A.mp4"));
  writeFileSync(join(dir, "inbox-placed.json"), JSON.stringify([["not", "a receipt"]]));
  const fresh = await restart();
  const res = await fresh.call(phone, "inbox.add", { files: [a], checkMissing: true });
  assert.equal(res.error.kind, "failed");
  assert.equal(res.error.say, unconfirmed);
  assert.deepEqual(readdirSync(inbox), []);
});

test("a lost answer asked again after a restart adds nothing and keeps the first note", { timeout: 90_000 }, async (t) => {
  const { peer, inbox, restart } = await os(t);
  const files = [await peer.upload(phone, "A.mp4", "first"), await peer.upload(phone, "B.mp4", "second")];
  await peer.ok(phone, "inbox.add", { files, note: "first", checkMissing: true });
  const fresh = await restart();
  for (let i = 0; i < 2; i++) {
    const r = await fresh.ok(phone, "inbox.add", { files, note: "second", checkMissing: true });
    assert.deepEqual(r.added.map((item: any) => item.name), ["A.mp4", "B.mp4"]);
    assert.equal(r.missing, undefined);
  }
  assert.deepEqual(readdirSync(inbox).sort(), ["A.mp4", "A.mp4.note.txt", "B.mp4", "B.mp4.note.txt"]);
  for (const n of ["A", "B"]) assert.equal(readFileSync(join(inbox, n + ".mp4.note.txt"), "utf8"), "first\n");
});

test("a name unavailable before publication leaves the same upload ready to retry", { timeout: 90_000 }, async (t) => {
  const { peer, inbox, restart } = await os(t);
  const id = await peer.upload(phone, "clip.mp4", "once");
  // No candidate can get its note. A deterministic pre-publication failure, even on a writable share.
  for (let n = 1; n < 1000; n++) writeFileSync(join(inbox, `clip${n === 1 ? "" : " (" + n + ")"}.mp4.note.txt`), "taken");
  const request = { files: [id], note: "first" };
  const failed = await peer.call(phone, "inbox.add", request);
  assert.match(failed.error.say, /too many files/);
  assert.ok(readdirSync(inbox).every((name) => name.endsWith(".note.txt")));
  rmSync(join(inbox, "clip.mp4.note.txt"));
  const fresh = await restart();
  const result = await fresh.ok(phone, "inbox.add", { ...request, checkMissing: true });
  assert.equal(result.added[0].name, "clip.mp4");
  await fresh.ok(phone, "inbox.add", request);
  assert.deepEqual(readdirSync(inbox).filter((name) => name.endsWith(".mp4")), ["clip.mp4"]);
  assert.equal(readFileSync(join(inbox, "clip.mp4.note.txt"), "utf8"), "first\n");
});

test("all data names taken: freeing one lets Send again place the original upload once", { timeout: 90_000 }, async (t) => {
  const { peer, inbox, restart } = await os(t);
  const id = await peer.upload(phone, "clip.mp4", "once");
  for (let n = 1; n < 1000; n++) writeFileSync(join(inbox, `clip${n === 1 ? "" : " (" + n + ")"}.mp4`), "taken");
  const request = { files: [id], note: "first" };
  const failed = await peer.call(phone, "inbox.add", request);
  assert.match(failed.error.say, /too many files/);
  assert.equal(readdirSync(inbox).length, 999);
  assert.equal(readFileSync(join(inbox, "clip.mp4"), "utf8"), "taken");
  rmSync(join(inbox, "clip.mp4"));
  const fresh = await restart();
  for (const p of [request, { ...request, checkMissing: true }]) {
    const result = await fresh.ok(phone, "inbox.add", p);
    assert.equal(result.added[0].name, "clip.mp4");
  }
  assert.equal(readFileSync(join(inbox, "clip.mp4"), "utf8"), "once");
  assert.equal(readFileSync(join(inbox, "clip.mp4.note.txt"), "utf8"), "first\n");
  assert.equal(readdirSync(inbox).length, 1000);
});
