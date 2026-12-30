// Content → Film: clips to film. The page on the phone (pictures, the words, Record It), where a take lands (the Inbox,
// or the folder of the video it's for), the same press twice, "film it again", and what an agent may change. Made-up
// bakery, made-up clips; the phone is the private socket with a test key.
import "./clock-on.ts";
import assert from "node:assert/strict";
import { after, before, test } from "node:test";
import { chmodSync, existsSync, mkdirSync, readdirSync, readFileSync, renameSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { blocksOf, phone, type Phone } from "./phone-pages/demo.ts";
import { put, square } from "./phone-pages/library.ts";
import { problems } from "./phone-pages/check.ts";
import { clipCue, clipOrder, clipParts, clipSeconds, doSteps, sayWords, shelfOf } from "../src/lib/ideas.ts";
import { fileMark, sameFile } from "../server/file-mark.ts";
import type { PageCan } from "../server/app-line/protocol/messages.ts";

const AGENT = { mira: "mira-key-" + "m".repeat(30), otto: "otto-key-" + "o".repeat(30) };
const CAN: PageCan[] = ["upload", "cardpicture", "docpics"];
const PIC = "Inbox/Mira/where-the-phone-goes.png", PIC2 = "Inbox/Mira/what-it-sees.png";
const NOTE = "Say:\nForty loaves. One oven.\n\nDo:\n1. Look at the lens.\n2. Nod.\nPhone: On the shelf, sideways.\nBefore you roll: Wipe the lens.\nLength: 10 seconds\nGoes in: The bread Reel";
let os: Phone, inbox: string;
before(async () => {
  os = await phone({
    config(cfg, box) {
      cfg.features = { ...cfg.features, files: true };
      cfg.workspaces = [{ name: "Agent inbox", path: join(box.dir, "drop") }];
      cfg.appLine = { ...cfg.appLine, inbox: join(box.dir, "drop") };
      cfg.projects = { roots: [{ path: join(box.dir, "work"), kind: "client" }] };
      mkdirSync(join(box.dir, "drop")); mkdirSync(join(box.dir, "work", "Harbor Street Bakery", "Docs"), { recursive: true });
    },
    async seed(box) { for (const path of [PIC, PIC2]) put(join(box.library, path), await square("#f5b301"), 60_000); },
    env: (box) => {
      // while `short` is there, a video loses all but its first byte the moment it gets its own name
      const hook = join(box.dir, "short.mjs");
      writeFileSync(hook, `import fs from "node:fs"; import promises from "node:fs/promises"; import { syncBuiltinESMExports } from "node:module";
        const { link } = promises, { renameSync } = fs, cut = (to) => { if (/\\.mov$/i.test(String(to)) && fs.existsSync(${JSON.stringify(join(box.dir, "short"))})) fs.truncateSync(to, 1); };
        promises.link = async (from, to) => { await link(from, to); cut(to); };
        fs.renameSync = (from, to) => { renameSync(from, to); cut(to); };
        syncBuiltinESMExports();`);
      return { BWOS_PREVIEWS: "off", BWOS_AGENT_KEYS: `mira:${AGENT.mira},otto:${AGENT.otto}`, NODE_OPTIONS: `--import=${hook}` };
    },
  });
  inbox = join(os.box.dir, "drop");
});
after(async () => { await os?.stop(); });

const agent = async (method: string, path: string, body?: unknown, key = AGENT.mira) => {
  const r = await fetch(`${os.box.base}/os/api/agent/content${path}`, { method, headers: { authorization: `Bearer ${key}`, "content-type": "application/json" }, ...(body ? { body: JSON.stringify(body) } : {}) });
  return { status: r.status, data: await r.json().catch(() => null) as any };
};
const clip = async (title: string, more = {}) => { const r = await agent("POST", "/ideas", { title, note: NOTE, tags: ["film"], ...more }); assert.equal(r.status, 200, JSON.stringify(r.data)); return r.data as { id: string }; };
const saved = async (id: string) => ((await os.owner.get("/os/api/content/ideas")).data as any[]).find((idea) => idea.id === id);
const page = (path: string, more = {}) => os.page("content", { path, can: CAN, ...more });
/** A file sent up the way the app sends one picked from a page's button. */
async function send(bytes = "made-up clip", name = "IMG_4471.MOV", from: Pick<Phone, "call" | "frame"> = os) {
  const begun = await from.call("upload.begin", { for: "project", name, mime: "video/quicktime", size: Buffer.byteLength(bytes) });
  assert.ok(begun.ok, begun.ok ? "" : begun.error.say);
  const { transfer } = begun.r as { transfer: string };
  assert.equal((await from.frame({ chunk: { transfer, seq: 0, data: Buffer.from(bytes).toString("base64") } })).next, 1);
  assert.equal((await from.frame({ finish: transfer })).done, true);
  return transfer;
}
const press = (path: string, files: string[]) => page(path, { act: { id: "record", files } });
/** The page's Record It button, wherever it is on the page. */
const recordOn = (doc: Awaited<ReturnType<typeof page>>) => [...(doc.actions ?? []), ...blocksOf(doc, "buttons").flatMap((block) => block.actions)].filter((action) => action.id === "record");
const madeVideo = async (title: string) => (await os.owner.post("/os/api/content", { title, status: "script", folder: { mode: "create", rootId: "yt" } })).data;
const rollFolder = (video: { folder: string }, roll = "b-roll") => join(os.box.yt, video.folder, "05-video-clips", "raw", roll);
const movs = (dir: string) => existsSync(dir) ? readdirSync(dir).filter((name) => /\.(mov|mp4)$/i.test(name)).sort() : [];
const inInbox = () => readdirSync(inbox).filter((name) => /\.(mov|mp4)$/i.test(name)).sort();

test("a clip's note is read under its headings, and clips come in the order to film them", () => {
  assert.deepEqual(clipParts(NOTE), { say: "Forty loaves. One oven.", do: "1. Look at the lens.\n2. Nod.", phone: "On the shelf, sideways.", before: "Wipe the lens.", length: "10 seconds", goesIn: "The bread Reel" });
  assert.deepEqual(clipParts("Just the counter.\nNothing else"), { about: "Just the counter.\nNothing else" });
  assert.deepEqual(clipParts("say: One line\nand the next: with a colon"), { say: "One line\nand the next: with a colon" });
  const at = (title: string, createdAt: string, videoId: string | null = null) => ({ title, createdAt, videoId });
  const sorted = [at("Clip 10: J", "1"), at("Clip 2: B", "3"), at("The sign", "2"), at("Clip 1: V", "9", "video"), at("Clip 1: A", "4")].sort(clipOrder);
  assert.deepEqual(sorted.map((one) => one.title), ["Clip 1: A", "Clip 2: B", "Clip 10: J", "The sign", "Clip 1: V"]);
  assert.equal(shelfOf({ tags: ["shoot card", "Film"], queue: false, createdAt: "2026-01-01", watchedAt: null }), "film", "film wins over shoot card");
});

test("a take lands in the Inbox under the clip's name with a note, the same press twice adds nothing, and nothing is replaced", async () => {
  assert.ok(!(await page("")).tabs!.some((tab) => tab.label === "Film"), "no Film tab with nothing to film");
  const early = await os.call("upload.begin", { for: "project", name: "a.mov", mime: "video/quicktime", size: 4 });
  assert.equal(early.ok, false, "a phone that hasn't opened a clip can't send one up");
  const second = await clip("Clip 2: The Oven"), first = await clip("Clip 1: Your Face", { pictures: [PIC, PIC2] });
  const list = await page("film");
  assert.deepEqual([list.sub, blocksOf(list, "card").map((card) => card.title)], ["2 clips to film", ["Clip 1: Your Face", "Clip 2: The Oven"]]);
  assert.ok(blocksOf(list, "card")[0].picture, "its first picture is on the card");

  const path = "film/" + first.id, one = await page(path);
  assert.deepEqual(blocksOf(one, "section").map((s) => s.label), ["Say", "Do", "Your Phone", "Before You Roll"]);
  assert.deepEqual(blocksOf(one, "text").slice(1, 3).map((t) => t.text), ["Forty loaves. One oven.", "1. Look at the lens.\n2. Nod."], "the steps stay a list");
  assert.equal(blocksOf(one, "pictures")[0].items.length, 2);
  assert.deepEqual(blocksOf(one, "fields")[0].items.map((f) => [f.label, f.value]), [["Length", "10 seconds"], ["Goes in", "The bread Reel"]]);
  assert.deepEqual([one.sub, one.actions?.length ?? 0, recordOn(one).map((a) => [a.label, a.look, !!a.upload])], ["Not filmed yet", 0, [["Record It", "yellow", true]]],
    "a yellow button on the page itself: the app draws a page's own file button as a small + in the corner");
  assert.deepEqual(one.blocks.slice(0, 3).map((block) => block.kind), ["pictures", "buttons", "text"], "right under the pictures");
  assert.match(blocksOf(one, "text")[0].text, /^Tap Record It, then Camera, and slide to Video\./);

  const up = await send(), got = await press(path, [up]);
  assert.equal(got.say, "Got it. It's in your Inbox.");
  assert.deepEqual(inInbox(), ["Clip 1 - Your Face.mov"]);
  assert.equal(readFileSync(join(inbox, "Clip 1 - Your Face.mov"), "utf8"), "made-up clip");
  assert.match(readFileSync(join(inbox, "Clip 1 - Your Face.mov.note.txt"), "utf8"), /A take for “Clip 1: Your Face”[\s\S]*Goes in: The bread Reel/);
  assert.deepEqual([got.sub, recordOn(got)[0].label, blocksOf(got, "section").at(-1)!.label, blocksOf(got, "file").length], ["Filmed · 1 take", "Record Another", "Your Takes", 1]);
  assert.match(blocksOf(got, "text")[0].text, /^Tap Record Another, then Camera/);
  const android = await os.another("The other phone", "android");
  assert.match(blocksOf(await android.page("content", { path, can: CAN }), "text")[0].text, /^Tap Record Another, then Record a video\./);

  // the phone lost the answer and presses again with the same file
  assert.equal((await press(path, [up])).sub, "Filmed · 1 take");
  assert.deepEqual([inInbox(), (await saved(first.id)).takes.length], [["Clip 1 - Your Face.mov"], 1]);
  // another go
  await press(path, [await send("another go")]);
  assert.deepEqual(inInbox(), ["Clip 1 - Your Face (2).mov", "Clip 1 - Your Face.mov"]);
  assert.equal(readFileSync(join(inbox, "Clip 1 - Your Face.mov"), "utf8"), "made-up clip", "the first take is untouched");
  const after = await page("film");
  assert.deepEqual(after.tabs!.slice(0, 2).map((tab) => [tab.label, tab.on, tab.count]), [["Videos", false, undefined], ["Film", true, 1]], "the tab counts what's left to film");
  assert.deepEqual([after.sub, blocksOf(after, "section").map((s) => s.label), blocksOf(after, "card").map((c) => c.id)], ["1 clip to film", ["To Film", "Filmed"], [second.id, first.id]]);
});

test("a clip for a video puts its take in that video's folder, under its roll, as one of the video's files", async () => {
  const video = (await os.owner.post("/os/api/content", { title: "One oven, forty loaves", status: "script", folder: { mode: "create", rootId: "yt" } })).data;
  const one = await clip("Clip 1: The oven door", { video: video.code, roll: "b-roll" }), path = "film/" + one.id;
  const own = await page("video/" + video.id);
  assert.deepEqual(blocksOf(own, "section").filter((s) => s.label === "To Film").map((s) => s.count), ["1 of 1"]);
  assert.deepEqual(blocksOf(await page(path), "fields")[0].items.at(-1)!.value, "One oven, forty loaves · B-roll");
  const before = inInbox(), up = await send("door opens"), got = await press(path, [up]);
  assert.equal(got.say, "Got it. It's in One oven, forty loaves, B-roll.");
  const folder = join(os.box.yt, video.folder, "05-video-clips", "raw", "b-roll");
  assert.deepEqual(readdirSync(folder).filter((name) => name.endsWith(".mov")), ["Clip 1 - The oven door.mov"]);
  assert.deepEqual(inInbox(), before, "not in the Inbox as well");
  assert.equal(blocksOf(got, "file").length, 1, "the take opens from the clip");
  await press(path, [up]);
  assert.equal(readdirSync(folder).filter((name) => name.endsWith(".mov")).length, 1);
  assert.deepEqual((await agent("GET", "/" + video.id)).data.clips.map((c: any) => [c.title, c.roll, c.takes]), [["Clip 1: The oven door", "b-roll", ["Clip 1 - The oven door.mov"]]]);
});

test("an agent asks for a clip again, and the next take answers it; it changes only what it saved", async () => {
  const one = await clip("Clip 5: The sign"), path = "film/" + one.id;
  await press(path, [await (async () => { await page(path); return send("too dark"); })()]);
  assert.equal((await page(path)).sub, "Filmed · 1 take");
  assert.equal((await agent("PATCH", "/ideas/" + one.id, { again: "Too dark. Turn the lamp on." })).status, 200);
  const asked = await page(path);
  assert.deepEqual([asked.sub, blocksOf(asked, "card")[0].body], ["One more take", "Too dark. Turn the lamp on."]);
  assert.ok(blocksOf(await page("film"), "card").find((card) => card.id === one.id)!.label!.startsWith("Film it again"));
  await press(path, [await send("lamp on")]);
  assert.deepEqual([(await saved(one.id)).again, (await page(path)).sub], [null, "Filmed · 2 takes"]);

  assert.equal((await agent("PATCH", "/ideas/" + one.id, { title: "Mine now" }, AGENT.otto)).status, 403, "another agent's");
  const his = (await os.owner.post("/os/api/content/ideas", { title: "His own idea" })).data;
  assert.equal((await agent("PATCH", "/ideas/" + his.id, { note: "x" })).status, 403, "the owner's");
  assert.equal((await agent("PATCH", "/ideas/nosuchidea", { note: "x" })).status, 404);
  assert.equal((await agent("PATCH", "/ideas/" + one.id, { title: " " })).status, 400);
  for (const bad of [{ pictures: ["Inbox/Mira/nothing.png"] }, { video: "OP-99" }]) assert.equal((await agent("PATCH", "/ideas/" + one.id, bad)).status, 404, JSON.stringify(bad));
  assert.equal((await agent("PATCH", "/ideas/" + one.id, { roll: "c-roll" })).status, 400);
  assert.equal((await agent("PATCH", "/ideas/" + one.id, { pictures: ["../../config.json"] })).status >= 400, true, "only the Library's pictures");
  assert.equal((await agent("PATCH", "/ideas/" + one.id, { pictures: [PIC] })).status, 200);
  assert.deepEqual([(await saved(one.id)).pictures, (await saved(one.id)).title], [[PIC], "Clip 5: The sign"]);
});

test("two sent at once and the second fails: the first is already on the clip, and trying again finishes the second", async () => {
  const one = await clip("Clip 9: The mixer"), path = "film/" + one.id;
  await page(path);
  const first = await send("first"), second = await send("second");
  // the second one's bytes are gone from the OS by the time it's put away
  const bytes = join(os.box.dir, "data", "app-line", "uploads", second, "upload-IMG_4471.MOV");
  assert.ok(existsSync(bytes), "the test knows where an upload waits");
  renameSync(bytes, bytes + ".away");
  await assert.rejects(press(path, [first, second]));
  assert.deepEqual((await saved(one.id)).takes.map((take: any) => take.name), ["Clip 9 - The mixer.mov"], "the one that landed is on the clip");
  renameSync(bytes + ".away", bytes);
  assert.equal((await press(path, [first, second])).sub, "Filmed · 2 takes");
  assert.equal(inInbox().filter((name) => name.startsWith("Clip 9")).length, 2);
});

test("a retry says where the take really is, even when the clip has been given to a video since", async () => {
  const one = await clip("Clip 10: The rack"), path = "film/" + one.id;
  await page(path);
  const up = await send("rack");
  assert.equal((await press(path, [up])).say, "Got it. It's in your Inbox.");
  const video = await madeVideo("The night bake");
  assert.equal((await agent("PATCH", "/ideas/" + one.id, { video: video.code, roll: "a-roll" })).status, 200);
  await page(path);
  const again = await press(path, [up]);
  assert.deepEqual([again.say, again.sub, movs(rollFolder(video, "a-roll"))], ["Got it. It's in your Inbox.", "Filmed · 1 take", []]);
  assert.equal((await press(path, [await send("another")])).say, "Got it. It's in The night bake, A-roll.", "a new one goes to the video");
  // and one in the video still says so after the clip is taken off it
  const later = await send("third"); await press(path, [later]);
  assert.equal((await agent("PATCH", "/ideas/" + one.id, { video: "" })).status, 200);
  await page(path);
  assert.equal((await press(path, [later])).say, "Got it. It's in The night bake, A-roll.");
});

test("a take that has left the Inbox never opens another recording with its name", async () => {
  const one = await clip("Clip 11: The bell"), path = "film/" + one.id;
  await page(path);
  await press(path, [await send("first ring")]);
  mkdirSync(join(inbox, "Done", "2026-12-26"), { recursive: true });
  renameSync(join(inbox, "Clip 11 - The bell.mov"), join(inbox, "Done", "2026-12-26", "Clip 11 - The bell.mov"));
  rmSync(join(inbox, "Clip 11 - The bell.mov.note.txt"));
  const gone = await page(path);
  assert.deepEqual([blocksOf(gone, "file").length, blocksOf(gone, "row").map((row) => row.title)], [0, ["Clip 11 - The bell.mov"]]);
  assert.match(blocksOf(gone, "row")[0].sub!, /not in your Inbox any more/);
  const got = await press(path, [await send("second ring, longer")]);
  assert.deepEqual([(await saved(one.id)).takes.map((take: any) => take.name), blocksOf(got, "file").length, blocksOf(got, "row").length],
    [["Clip 11 - The bell.mov", "Clip 11 - The bell.mov"], 1, 1], "only the newest opens");
  // somebody else's file under that name isn't his take either
  writeFileSync(join(inbox, "Clip 11 - The bell.mov"), "not a take");
  assert.equal(blocksOf(await page(path), "file").length, 0);
});

test("a video's list of files that can't be written doesn't lose the take, and one that stopped halfway is finished, not put in twice", async () => {
  const video = await madeVideo("Closing up"), one = await clip("Clip 12: The lights", { video: video.code, roll: "b-roll" }), path = "film/" + one.id;
  const manifest = join(os.box.yt, video.folder, "00-admin", "asset-manifest.csv");
  await page(path);
  chmodSync(manifest, 0o400);
  const up = await send("lights off");
  try { assert.equal((await press(path, [up])).sub, "Filmed · 1 take"); } finally { chmodSync(manifest, 0o600); }
  assert.deepEqual(movs(rollFolder(video)), ["Clip 12 - The lights.mov"]);
  assert.equal((await press(path, [up])).sub, "Filmed · 1 take");

  // the OS stopped right after the file showed in the folder: the upload is still here, and says where it was going
  const half = await send("the last light"), at = join(os.box.dir, "data", "app-line", "uploads", half, "upload.json");
  const name = "Clip 12 - The lights-1.mov", rel = `${video.folder}/05-video-clips/raw/b-roll/${name}`;
  writeFileSync(join(rollFolder(video), name), "the last light");
  writeFileSync(at, JSON.stringify({ ...JSON.parse(readFileSync(at, "utf8")), takeAt: { video: video.id, roll: "b-roll", rel } }));
  const got = await press(path, [half]);
  assert.deepEqual([got.sub, got.say, movs(rollFolder(video))], ["Filmed · 2 takes", "Got it. It's in Closing up, B-roll.", ["Clip 12 - The lights-1.mov", "Clip 12 - The lights.mov"]]);
  assert.equal(blocksOf(got, "file").length, 2, "both open from the clip");
  assert.equal(readFileSync(manifest, "utf8").split(name).length - 1, 1, "on the list of files once");

  // it stopped before the file showed: it goes in now, wherever the clip belongs now
  const early = await send("before it showed"), meta = join(os.box.dir, "data", "app-line", "uploads", early, "upload.json");
  writeFileSync(meta, JSON.stringify({ ...JSON.parse(readFileSync(meta, "utf8")), takeAt: { video: video.id, roll: "b-roll", rel: `${video.folder}/05-video-clips/raw/b-roll/nothing.mov` } }));
  assert.equal((await press(path, [early])).sub, "Filmed · 3 takes");
  assert.equal(movs(rollFolder(video)).length, 3);
});

test("a recording is known by what's in it, not its name and size, and never through a link", async () => {
  const dir = join(os.box.dir, "marks"), at = (name: string) => join(dir, name), long = Buffer.alloc(3_000_000, 1), other = Buffer.from(long);
  other[1_500_000] = 2;
  mkdirSync(dir);
  for (const [name, bytes] of [["a", long], ["same", long], ["other", other], ["one", "aa"], ["two", "ab"]] as const) writeFileSync(at(name), bytes);
  symlinkSync(at("a"), at("link"));
  assert.deepEqual([await sameFile(at("a"), at("same")), await sameFile(at("a"), at("other")), await sameFile(at("a"), at("link")), await sameFile(at("a"), at("none"))], [true, false, false, false]);
  assert.equal(await fileMark(at("a")), await fileMark(at("same")));
  assert.notEqual(await fileMark(at("one")), await fileMark(at("two")));
  assert.deepEqual([await fileMark(at("link")), await fileMark(at("none")), await fileMark(dir)], [null, null, null]);
});

const uploadAt = (id: string, file = "upload.json") => join(os.box.dir, "data", "app-line", "uploads", id, file);
/** What the OS had written down with an upload when it stopped. */
const stoppedWith = (id: string, more: object) => writeFileSync(uploadAt(id), JSON.stringify({ ...JSON.parse(readFileSync(uploadAt(id), "utf8")), ...more }));

test("a try cut off before its file showed never takes another recording for its own", async () => {
  const video = await madeVideo("Two ovens"), one = await clip("Clip 14: The dough", { video: video.code, roll: "b-roll" }), path = "film/" + one.id;
  await page(path);
  // it had picked its name, and before it showed there somebody else saved a recording of the same size under that name
  const mine = await send("mine: the dough"), name = "Clip 14 - The dough.mov", at = join(rollFolder(video), name);
  mkdirSync(rollFolder(video), { recursive: true });
  writeFileSync(at, "else: the dough");
  stoppedWith(mine, { takeAt: { video: video.id, roll: "b-roll", rel: `${video.folder}/05-video-clips/raw/b-roll/${name}` } });
  assert.equal((await press(path, [mine])).sub, "Filmed · 1 take");
  assert.deepEqual(movs(rollFolder(video)).map((file) => readFileSync(join(rollFolder(video), file), "utf8")).sort(), ["else: the dough", "mine: the dough"], "both recordings are there");
  assert.equal((await saved(one.id)).takes[0].name, "Clip 14 - The dough-1.mov", "and the clip has his");
});

test("a take already in a video's folder waits for that folder instead of going to the Inbox as well", async () => {
  const video = await madeVideo("The long proof"), one = await clip("Clip 15: The proof", { video: video.code, roll: "b-roll" }), path = "film/" + one.id;
  await page(path);
  const up = await send("rising"), name = "Clip 15 - The proof.mov", folder = join(os.box.yt, video.folder), before = inInbox();
  mkdirSync(rollFolder(video), { recursive: true });
  writeFileSync(join(rollFolder(video), name), "rising"); // it showed, and the OS stopped before the clip was told
  stoppedWith(up, { takeAt: { video: video.id, roll: "b-roll", rel: `${video.folder}/05-video-clips/raw/b-roll/${name}` } });
  renameSync(folder, folder + " away");
  try {
    await page(path);
    await assert.rejects(press(path, [up]), /folder can’t be reached right now/);
    assert.deepEqual([inInbox(), (await saved(one.id)).takes, existsSync(uploadAt(up, "upload-IMG_4471.MOV"))], [before, [], true], "nothing went anywhere, and his recording is still held");
  } finally { renameSync(folder + " away", folder); }
  await page(path);
  assert.deepEqual([(await press(path, [up])).say, movs(rollFolder(video)), inInbox()], ["Got it. It's in The long proof, B-roll.", [name], before]);
});

test("a take opens only its own recording: not another clip's with the same name and size, nor a video's file filmed over its old name", async () => {
  const done = join(inbox, "Done", "2026-12-26");
  const a = await clip("Clip 16: The scale"), b = await clip("Clip 16: The scale");
  mkdirSync(done, { recursive: true });
  await page("film/" + a.id); await press("film/" + a.id, [await send("scale one")]);
  renameSync(join(inbox, "Clip 16 - The scale.mov"), join(done, "Clip 16 - The scale.mov"));
  rmSync(join(inbox, "Clip 16 - The scale.mov.note.txt"));
  await page("film/" + b.id);
  assert.equal(blocksOf(await press("film/" + b.id, [await send("scale two")]), "file").length, 1, "the new one opens from its own clip");
  const old = await page("film/" + a.id);
  assert.deepEqual([blocksOf(old, "file").length, blocksOf(old, "row").length], [0, 1], "and not from the first");

  const video = await madeVideo("Scales"), c = await clip("Clip 17: The flour", { video: video.code, roll: "b-roll" }), path = "film/" + c.id;
  await page(path); await press(path, [await send("flour one")]);
  renameSync(join(rollFolder(video), "Clip 17 - The flour.mov"), join(rollFolder(video), "used.mov"));
  const got = await press(path, [await send("flour two")]);
  assert.deepEqual([got.sub, blocksOf(got, "file").length, blocksOf(got, "row").length], ["Filmed · 2 takes", 1, 1], "only the second opens");
  assert.match(blocksOf(got, "row")[0].sub!, /not in the video's folder any more/);
});

test("a take cut off while it went into the Inbox is found and finished, wherever it is by now, and one that never got there goes in", async () => {
  const one = await clip("Clip 18: The timer"), path = "film/" + one.id, done = join(inbox, "Done", "2026-12-25");
  await page(path);
  const of = () => inInbox().filter((name) => name.startsWith("Clip 18"));
  // it showed in the Inbox, and the OS stopped before it wrote that down
  const landed = await send("ticking");
  writeFileSync(join(inbox, "Clip 18 - The timer.mov"), "ticking");
  stoppedWith(landed, { use: "inbox", inboxPlacing: true });
  const got = await press(path, [landed]);
  assert.deepEqual([got.sub, got.say, of(), blocksOf(got, "file").length], ["Filmed · 1 take", "Got it. It's in your Inbox.", ["Clip 18 - The timer.mov"], 1]);
  assert.ok(!existsSync(uploadAt(landed)), "its upload is cleared away");
  assert.equal((await press(path, [landed])).sub, "Filmed · 1 take");
  // the same, and an agent has used it since
  const used = await send("ringing");
  mkdirSync(done, { recursive: true });
  writeFileSync(join(done, "Clip 18 - The timer (2).mov"), "ringing");
  stoppedWith(used, { use: "inbox", inboxPlacing: true });
  assert.equal((await press(path, [used])).sub, "Filmed · 2 takes");
  assert.deepEqual(of(), ["Clip 18 - The timer.mov"], "not put in a second time");
  // it was about to show and never did: another recording of its size is not it
  const never = await send("stopped");
  stoppedWith(never, { use: "inbox", inboxPlacing: true });
  assert.equal((await press(path, [never])).sub, "Filmed · 3 takes");
  assert.deepEqual(of().map((name) => readFileSync(join(inbox, name), "utf8")).sort(), ["stopped", "ticking"]);
});

test("a file sent to the Inbox by itself isn't a take", async () => {
  const one = await clip("Clip 19: The broom"), path = "film/" + one.id;
  await page(path);
  const begun = await os.call("upload.begin", { for: "inbox", name: "shopping.mov", mime: "video/quicktime", size: 4 }), { transfer } = (begun as any).r;
  await os.frame({ chunk: { transfer, seq: 0, data: Buffer.from("list").toString("base64") } });
  await os.frame({ finish: transfer });
  assert.equal((await os.call("inbox.add", { files: [transfer] })).ok, true);
  await assert.rejects(press(path, [transfer]), /already in your Inbox/);
  assert.deepEqual((await saved(one.id)).takes, []);
});

test("only a video counts as a take, and an empty picture isn't one to show", async () => {
  const one = await clip("Clip 13: The clock"), path = "film/" + one.id;
  await page(path);
  await press(path, [await send("dark")]);
  await agent("PATCH", "/ideas/" + one.id, { again: "Too dark." });
  await page(path);
  const notes = await send("a shopping list", "list.txt"), good = await send("bright"), before = inInbox();
  await assert.rejects(press(path, [good, notes]), /isn’t a video/);
  assert.deepEqual([inInbox(), (await saved(one.id)).takes.length, (await saved(one.id)).again], [before, 1, "Too dark."], "nothing went in, and it still asks for another");
  put(join(os.box.library, "Inbox/Mira/empty.png"), Buffer.alloc(0), 60_000);
  assert.equal((await agent("PATCH", "/ideas/" + one.id, { pictures: ["Inbox/Mira/empty.png"] })).status, 400);
});

test("opening a clip doesn't open the way into a project, and another phone's file isn't this one's take", async () => {
  const one = await clip("Clip 7: The till"), path = "film/" + one.id;
  const other = await os.another();
  assert.equal((await other.call("upload.begin", { for: "project", name: "a.mov", mime: "video/quicktime", size: 4 })).ok, false, "only the phone that opened the clip");
  await other.page("content", { path, can: CAN });
  const theirs = await send("theirs", "IMG_1.MOV", other);
  await page(path);
  const before = inInbox();
  await assert.rejects(press(path, [theirs]));
  assert.deepEqual([inInbox(), (await saved(one.id)).takes], [before, []]);
  assert.ok(!existsSync(join(os.box.dir, "work", "Harbor Street Bakery", "Files")), "nothing went near a project");
});

test("with no Inbox there's no Record It, and the clip says what to do instead; an older app isn't offered it either", async () => {
  const one = await clip("Clip 8: The door");
  const old = await os.page("content", { path: "film/" + one.id, can: ["cardpicture"] });
  assert.equal(recordOn(old).length, 0);
  assert.equal(blocksOf(old, "text")[0].text, "Film it with your Camera, then send it from the Inbox.");
  await os.feature("files", false);
  try {
    const none = await page("film/" + one.id);
    assert.equal(recordOn(none).length, 0);
    assert.doesNotMatch(JSON.stringify(none.blocks), /from the Inbox/, "not sent to an Inbox that isn't there");
  } finally { await os.feature("files", true); }
});

// ---- the app's own film camera (docs/PAGE-FILM.md) ----
test("what a phone's camera is told: the words with no quote marks, or the steps when there's no talking, and how long", () => {
  for (const none of ["", "  ", "Nothing", "Nothing. No talking.", "No talking", "(No talking, just the oven sound)", "none", "Silent.", "-", "Don't say anything.", "No talking here.", "No talking \u2014 just the mixer.", undefined]) assert.equal(sayWords(none), null, String(none));
  assert.equal(sayWords("Nothing beats a warm loaf."), "Nothing beats a warm loaf.", "a line that starts with Nothing is a line");
  assert.equal(sayWords("There is no talking to a baker before five in the morning, so I bring coffee and I wait by the door."), "There is no talking to a baker before five in the morning, so I bring coffee and I wait by the door.");
  for (const line of ["There's no talking me out of this.", "No talking me out of it.", "Nothing. And I mean nothing.", "Look. No talking me down."]) assert.equal(sayWords(line), line, "a line to say");
  assert.equal(sayWords("\"No talking.\""), "No talking.", "a quoted line is always said");
  assert.equal(sayWords("\u201cNothing.\u201d"), "Nothing.");
  assert.equal(sayWords("\"Forty loaves. One oven.\""), "Forty loaves. One oven.");
  assert.equal(sayWords("\u201cForty loaves.\u201d"), "Forty loaves.");
  assert.equal(sayWords("\"Morning,\" I said. \"Bread?\""), "\"Morning,\" I said. \"Bread?\"", "quotes inside it stay");
  assert.deepEqual(doSteps("1. Open the oven.\n2. Take out the tray,\n   slowly.\n\n3) Shut it."), ["Open the oven.", "Take out the tray, slowly.", "Shut it."]);
  assert.deepEqual(doSteps("Open the oven.\nShut it."), ["Open the oven.", "Shut it."]);
  assert.deepEqual(doSteps("- 12 rolls on the tray\n- Smile"), ["12 rolls on the tray", "Smile"]);
  assert.deepEqual(doSteps(undefined), []);
  assert.equal(doSteps(Array.from({ length: 40 }, (_, i) => `${i + 1}. Step`).join("\n")).length, 20);
  for (const [length, seconds] of [["20 seconds", 20], ["About 10 seconds each", 10], ["5s", 5], ["15-20 sec", 20], ["1 minute", 60], ["1 min 30", 90], ["1 minute and 15 seconds", 75], ["1:30", 90], ["0:45", 45], ["a minute", 60], ["half a minute", 30], ["1.5 minutes", 90], ["Three short clips", null], ["", null], ["9 minutes", 540], ["400 minutes", 1800]] as const) assert.equal(clipSeconds(length), seconds, length);
  assert.deepEqual(clipCue(clipParts(NOTE)), { say: "Forty loaves. One oven.", seconds: 10 });
  assert.deepEqual(clipCue(clipParts("Say: Nothing. No talking.\nDo:\n1. Nod.\n2. Look down.\nLength: 5 seconds")), { steps: ["Nod.", "Look down."], seconds: 5 });
  assert.deepEqual(clipCue(clipParts("Just the counter.")), {});
});

const FILM: PageCan[] = [...CAN, "film"];
const actionsOf = (doc: Awaited<ReturnType<typeof page>>) => blocksOf(doc, "buttons").flatMap((block) => block.actions);
test("an app with the film camera gets the words on Record It and a quieter way to pick a video; one without gets the page it had", async () => {
  const one = await clip("Clip 31: The mixer"), path = "film/" + one.id;
  const now = await page(path, { can: FILM });
  assert.deepEqual(actionsOf(now), [
    { id: "record", label: "Record It", look: "yellow", upload: { max: 4 }, film: { say: "Forty loaves. One oven.", seconds: 10, clip: one.id } },
    { id: "pick", label: "Pick A Video", upload: { max: 4 } },
  ]);
  assert.deepEqual(problems(now, false, FILM), []);
  assert.ok(blocksOf(now, "text").some((block) => block.text === "Already filmed it? Pick A Video."));
  const before = await page(path);
  assert.deepEqual(actionsOf(before), [{ id: "record", label: "Record It", look: "yellow", upload: { max: 4 } }]);
  assert.match(blocksOf(before, "text")[0].text, /^Tap Record It, then .* Already filmed it\? Pick it from Photos\.$/);
  assert.doesNotMatch(JSON.stringify(before), /"film":\{|Pick A Video/);
  // no way to send a take: no film camera either
  assert.deepEqual(actionsOf(await page(path, { can: ["film", "cardpicture"] })), []);
});

test("a take from the film camera and one picked beside it both land on the clip, the same press twice is one take", async () => {
  const one = await clip("Clip 32: The scale"), path = "film/" + one.id, before = inInbox();
  await page(path, { can: FILM });
  const filmed = await send("filmed in the app", "Clip 32 - The scale.mov");
  const act = { id: "record", files: [filmed] };
  assert.match((await page(path, { can: FILM, act })).say ?? "", /^Got it/);
  assert.match((await page(path, { can: FILM, act })).say ?? "", /^Got it/, "asked again after a lost answer");
  assert.match((await page(path, { can: FILM, act: { id: "pick", files: [await send("picked from photos", "IMG_1.MOV")] } })).say ?? "", /^Got it/);
  assert.equal((await saved(one.id)).takes.length, 2);
  assert.equal(inInbox().length, before.length + 2);
});

test("a press with a take answers a receipt: this upload, this clip, where it went, its bytes on the disk; older apps' answer is as it was", async () => {
  const words = "filmed whole", size = Buffer.byteLength(words);
  const one = await clip("Clip 41: The rack"), path = "film/" + one.id;
  await page(path, { can: FILM });
  const up = await send(words), act = { id: "record", files: [up] }, receipt = [{ transfer: up, where: "inbox", clip: one.id, size }];
  const got = await page(path, { can: FILM, act });
  assert.deepEqual(got.filed, receipt);
  assert.deepEqual(problems(got, false, FILM), []);
  assert.deepEqual((await page(path, { can: FILM, act })).filed, receipt, "the answer was lost: the same receipt again");
  // an agent has moved it on since: it was put away whole all the same
  mkdirSync(join(inbox, "Done", "2026-12-26"), { recursive: true });
  renameSync(join(inbox, "Clip 41 - The rack.mov"), join(inbox, "Done", "2026-12-26", "Clip 41 - The rack.mov"));
  assert.deepEqual((await page(path, { can: FILM, act })).filed, receipt);
  assert.equal("filed" in await page(path, { can: FILM }), false, "only a press is answered with one");
  assert.equal("filed" in await page(path, { act }), false, "an app without the camera gets the answer it always got");
  // a clip for a video
  const video = await madeVideo("Three ovens"), two = await clip("Clip 42: The rack again", { video: video.code, roll: "b-roll" }), its = "film/" + two.id;
  await page(its, { can: FILM });
  const next = await send(words);
  assert.deepEqual((await page(its, { can: FILM, act: { id: "record", files: [next] } })).filed, [{ transfer: next, where: "video", clip: two.id, size }]);
});

test("a file for the Inbox answers a receipt to a phone that asks for one, the same one when asked again, and never to one that doesn't", async () => {
  const words = "just recorded", size = Buffer.byteLength(words);
  const begun = await os.call("upload.begin", { for: "inbox", name: "Filmed.mov", mime: "video/quicktime", size }), { transfer } = (begun as any).r;
  await os.frame({ chunk: { transfer, seq: 0, data: Buffer.from(words).toString("base64") } });
  await os.frame({ finish: transfer });
  const first = (await os.call("inbox.add", { files: [transfer], checkMissing: true, receipts: true }) as any).r;
  assert.deepEqual(first.filed, [{ transfer, where: "inbox", size }]);
  assert.equal(first.added.length, 1);
  const { name } = first.added[0];
  assert.equal(readFileSync(join(inbox, name), "utf8"), words);
  assert.deepEqual(Object.keys((await os.call("inbox.add", { files: [transfer], checkMissing: true }) as any).r), ["added"], "an older phone's answer");
  mkdirSync(join(inbox, "Done", "2026-12-26"), { recursive: true });
  renameSync(join(inbox, name), join(inbox, "Done", "2026-12-26", name));
  const moved = (await os.call("inbox.add", { files: [transfer], receipts: true }) as any).r;
  assert.deepEqual([moved.added, moved.filed], [[], [{ transfer, where: "inbox", size }]], "moved to Done since: still filed");
});

test("one upload pressed on two clips at once is a take of one of them, and only that one answers a receipt", async () => {
  const a = await clip("Clip 43: The left tray"), b = await clip("Clip 44: The right tray");
  for (const one of [a, b]) await page("film/" + one.id, { can: FILM });
  const up = await send("one tray, filmed once"), had = inInbox().length;
  const both = await Promise.allSettled([a, b].map((one) => page("film/" + one.id, { can: FILM, act: { id: "record", files: [up] } })));
  const filed = both.flatMap((got) => got.status === "fulfilled" ? got.value.filed ?? [] : []);
  const takes = await Promise.all([a, b].map(async (one) => ({ clip: one.id, count: (await saved(one.id)).takes.length })));
  assert.deepEqual(filed.map((one) => one.clip), takes.filter((one) => one.count).map((one) => one.clip));
  assert.deepEqual([filed.length, inInbox().length], [1, had + 1]);
});

test("a video that lands short gets no receipt, and the same upload asked again is put in whole", async () => {
  const words = "every loaf on the shelf", size = Buffer.byteLength(words), flag = join(os.box.dir, "short");
  const whole = (dir: string) => movs(dir).filter((name) => readFileSync(join(dir, name), "utf8") === words).length;
  const video = await madeVideo("The long shelf");
  for (const more of [{}, { video: video.code, roll: "b-roll" }]) {
    const one = await clip("Clip 45: The shelf", more), dir = "video" in more ? rollFolder(video) : inbox;
    await page("film/" + one.id, { can: FILM });
    const up = await send(words), act = { id: "record", files: [up] };
    writeFileSync(flag, "");
    try { await assert.rejects(page("film/" + one.id, { can: FILM, act })); } finally { rmSync(flag); }
    assert.deepEqual([(await saved(one.id)).takes.length, whole(dir)], [0, 0]);
    assert.deepEqual((await page("film/" + one.id, { can: FILM, act })).filed, [{ transfer: up, where: "video" in more ? "video" : "inbox", clip: one.id, size }]);
    assert.deepEqual([(await saved(one.id)).takes.length, whole(dir)], [1, 1]);
  }
  // Just Record
  const { transfer } = (await os.call("upload.begin", { for: "inbox", name: "The shelf.mov", mime: "video/quicktime", size }) as any).r, before = whole(inbox);
  await os.frame({ chunk: { transfer, seq: 0, data: Buffer.from(words).toString("base64") } });
  await os.frame({ finish: transfer });
  const add = () => os.call("inbox.add", { files: [transfer], checkMissing: true, receipts: true }) as any;
  writeFileSync(flag, "");
  try { assert.equal((await add()).ok, false); } finally { rmSync(flag); }
  assert.deepEqual((await add()).r.filed, [{ transfer, where: "inbox", size }]);
  assert.equal(whole(inbox), before + 1);
});

test("Just Record is on the Film list only for an app with the film camera and an Inbox, and is never a press", async () => {
  await clip("Clip 33: The sign");
  const list = await page("film", { can: FILM });
  assert.deepEqual(actionsOf(list), [{ id: "just", label: "Just Record", look: "yellow", film: { inbox: true } }]);
  assert.equal(list.blocks[0].kind, "buttons", "first on the page");
  assert.deepEqual(problems(list, false, FILM), []);
  assert.deepEqual(actionsOf(await page("film")), []);
  assert.deepEqual(actionsOf(await page("film", { can: FILM, q: "sign" })), [], "not over what was searched for");
  await assert.rejects(page("film", { can: FILM, act: { id: "just" } }), /Update the app/);
  await os.feature("files", false);
  try { assert.deepEqual(actionsOf(await page("film", { can: FILM })), []); } finally { await os.feature("files", true); }
});

test("the Film tab is always there for an app with the film camera, clips or not; other apps only see it with clips", async () => {
  const bare = await phone({ config(cfg, box) {
    cfg.features = { ...cfg.features, files: true };
    cfg.workspaces = [{ name: "Agent inbox", path: join(box.dir, "drop") }];
    cfg.appLine = { ...cfg.appLine, inbox: join(box.dir, "drop") };
    mkdirSync(join(box.dir, "drop"));
  }, env: () => ({ BWOS_PREVIEWS: "off" }) });
  try {
    const tabs = async (can: PageCan[]) => ((await bare.page("content", { path: "", can })).tabs ?? []).map((tab) => tab.label);
    assert.ok((await tabs(FILM)).includes("Film"));
    assert.ok(!(await tabs(CAN)).includes("Film"));
    const list = await bare.page("content", { path: "film", can: FILM });
    assert.deepEqual([list.sub, actionsOf(list).map((action) => action.label)], ["No clips yet", ["Just Record"]]);
  } finally { await bare.stop(); }
});
