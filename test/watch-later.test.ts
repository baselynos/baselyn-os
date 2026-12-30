// Watch Later: which list a saved idea is on, Watched / Skip / Put back, Old, "Watch it for me", and the morning's
// picks, on the computer's routes and on the phone's pages. Fake yt-dlp and fake Codex; nothing reaches the internet.
import "./clock-on.ts";
import assert from "node:assert/strict";
import { after, before, test } from "node:test";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { blocksOf, phone, type Phone } from "./phone-pages/demo.ts";
import { OLD_DAYS, shelfOf } from "../src/lib/ideas.ts";

const FIX = resolve(import.meta.dirname, "fixtures");
const yt = (id: string) => `https://www.youtube.com/watch?v=${id}`;
const SPEC = {
  ovenDrift01: { captions: "manual", title: "Your oven is lying" }, saltByHnd02: { captions: "auto" }, gone0000003: { fail: "Private video" },
  emptyAns004: { captions: "manual", title: "NOTHING USEFUL" }, slowOne0005: { captions: "manual", title: "SLOW WATCH" }, pickedVid06: { captions: "manual" },
  tooLong0007: { duration: 90_000 }, wordless008: { title: "No captions here" },
};
let os: Phone, codexLog = "", ytLog = "";
before(async () => {
  os = await phone({
    config(cfg, box) {
      cfg.hermes = { api: "", profiles: [{ id: "default", name: "Juno" }] };
      cfg.content.whisper = { url: "http://127.0.0.1:9" };
      cfg.content.digest = { dir: join(box.dir, "digest"), name: "Juno's morning list" };
      mkdirSync(join(box.dir, "digest"));
      writeFileSync(join(box.dir, "digest", "2026-11-25_14-00-00.md"), "## Response\n\n# Bread news\n\n1. **A pick from the day before**\n[Read](https://bread.example/before)\n");
      writeFileSync(join(box.dir, "digest", "2026-11-26_14-00-00.md"), `## Response\n\n# Bread news\n\n1. **The oven test**\nThree ovens, one loaf.\n**YouTube:** ${yt("pickedVid06")}\n\n2. **A thread on proofing**\nBakers compare notes.\n**Forum:** https://bread.example/proofing\n`);
    },
    env(box) {
      const spec = join(box.dir, "yt.json"); codexLog = join(box.dir, "codex.log"); ytLog = join(box.dir, "yt.log");
      writeFileSync(spec, JSON.stringify(SPEC)); writeFileSync(codexLog, ""); writeFileSync(ytLog, "");
      return { BWOS_PREVIEWS: "off", BWOS_YTDLP: join(FIX, "fake-ytdlp.mjs"), FAKE_YTDLP_SPEC: spec, FAKE_YTDLP_LOG: ytLog, BWOS_CODEX_BIN: join(FIX, "fake-codex.mjs"), FAKE_CODEX_LOG: codexLog };
    },
  });
});
after(async () => { await os?.stop(); });

const save = async (id: string, more = {}) => (await os.owner.post("/os/api/content/ideas", { url: yt(id), title: id, ...more })).data;
const all = async () => (await os.owner.get("/os/api/content/ideas")).data as any[];
const one = async (id: string) => (await all()).find((i) => i.id === id);
const age = (id: string, days: number) => { // the same video, saved longer ago
  const db = new DatabaseSync(join(os.box.dir, "data", "content.sqlite"));
  try { const at = db.prepare("select created_at from ideas where id = ?").get(id) as any; db.prepare("update ideas set created_at = ?, queued_at = null where id = ?").run(new Date(Date.parse(at.created_at) - days * 86_400_000).toISOString(), id); } finally { db.close(); }
};
const settled = async (id: string) => { for (let n = 0; n < 200; n++) { const i = await one(id); if (["done", "failed"].includes(i.takeawayState)) return i; await new Promise((r) => setTimeout(r, 50)); } throw new Error("never finished"); };
const titles = (page: any) => blocksOf(page, "card").map((c) => c.title);
const acts = (b: any) => (b.actions ?? []).map((a: any) => a.label);

test("every idea is on one list: its tag first, then watched, skipped, how long it's been there", () => {
  const at = Date.parse("2026-12-25T12:00:00Z"), ago = (days: number) => new Date(at - days * 86_400_000).toISOString();
  const idea = (more = {}) => ({ tags: [] as string[], queue: true, createdAt: ago(1), watchedAt: null, ...more });
  const shelf = (more = {}) => shelfOf(idea(more), at);
  assert.deepEqual([shelf(), shelf({ queue: false }), shelf({ watchedAt: ago(0) }), shelf({ skippedAt: ago(0) })], ["watch", "saved", "watched", "old"]);
  assert.deepEqual([shelf({ createdAt: ago(OLD_DAYS) }), shelf({ createdAt: ago(OLD_DAYS + 1) }), shelf({ createdAt: ago(90), queuedAt: ago(2) })], ["watch", "old", "watch"]);
  assert.deepEqual([shelf({ tags: ["Shoot Card"], createdAt: ago(90) }), shelf({ tags: ["readaloud"], queue: false }), shelf({ tags: ["script"], queue: false })], ["shoot", "script", "script"]);
  assert.equal(shelf({ queue: false, createdAt: ago(400) }), "saved", "a saved idea never gets old");
});

test("the phone: Watched and Skip take a video off the list, Old brings it back, nothing is deleted", async () => {
  const a = await save("ovenDrift01"), b = await save("saltByHnd02"), c = await save("tooLong0007");
  age(c.id, 40);
  const list = await os.page("content", { path: "watch" });
  assert.deepEqual([list.sub, titles(list).sort()], ["2 videos to watch", ["ovenDrift01", "saltByHnd02"]]);
  assert.deepEqual(acts(blocksOf(list, "card")[0]), ["Watch it for me", "Skip"], "a card has room for two");
  assert.deepEqual(blocksOf(list, "row").map((r) => [r.title, r.sub]).at(-1), ["Old", "1 video skipped or over 30 days old"]);
  const page = await os.page("content", { path: "idea/" + a.id });
  assert.deepEqual(acts(blocksOf(page, "buttons")[0]), ["Watched", "Skip", "Watch it for me"], "its own page has all three");
  assert.equal(page.tabs!.find((t) => t.on)!.label, "Watch Later");

  const skipped = await os.page("content", { path: "watch", act: { id: "skip", row: b.id } });
  assert.deepEqual([skipped.say, titles(skipped)], ["Skipped. It's in Old if you want it back.", ["ovenDrift01"]]);
  await os.page("content", { path: "idea/" + a.id, act: { id: "watched" } });
  const empty = await os.page("content", { path: "watch" });
  assert.deepEqual([titles(empty), blocksOf(empty, "row").map((r) => r.title)], [[], ["Latest picks", "Old", "Watched"]]);

  const old = await os.page("content", { path: "watch/old" });
  assert.deepEqual(blocksOf(old, "row").map((r) => [r.title, acts(r)]).sort(), [["saltByHnd02", ["Put back"]], ["tooLong0007", ["Put back"]]]);
  await os.page("content", { path: "watch/old", act: { id: "back", row: c.id } });
  await os.page("content", { path: "watch/watched", act: { id: "back", row: a.id } });
  assert.deepEqual(titles(await os.page("content", { path: "watch" })).sort(), ["ovenDrift01", "tooLong0007"]);
  // a press the page isn't drawing is refused
  await assert.rejects(os.page("content", { path: "watch", act: { id: "back", row: a.id } }), /That changed since you opened it/);
  await assert.rejects(os.page("content", { path: "watch", act: { id: "skip", row: b.id } }), /That changed since you opened it/);
  assert.equal((await all()).length, 3);
});

test("pasting a link that slid into Old puts it back; an agent finding it again doesn't", async () => {
  const b = (await all()).find((i) => i.title === "saltByHnd02");
  assert.equal(shelfOf(b), "old");
  const r = await os.owner.post("/os/api/content/ideas/paste", { text: yt("saltByHnd02") });
  assert.deepEqual([r.data.added.map((i: any) => i.id), r.data.skipped], [[b.id], []]);
  assert.equal(shelfOf(await one(b.id)), "watch");
  const again = await os.owner.post("/os/api/content/ideas/paste", { text: yt("saltByHnd02") });
  assert.equal(again.data.skipped.length, 1);
});

test("watch it for me: from the phone, off what's said, one at a time, and the lines land on the idea", async () => {
  const a = (await all()).find((i) => i.title === "ovenDrift01");
  assert.equal(a.canWatch, true);
  const pressed = await os.page("content", { path: "watch", act: { id: "watchfor", row: a.id } });
  assert.equal(pressed.say, "On it. You'll get a note when it's ready.");
  const done = await settled(a.id);
  assert.equal(done.takeaway, "Worth a quick skim. Only the middle is new.\n\n• Ovens drift by ten degrees.\n• Weigh the salt.\n\nTry this: Check the oven with a second thermometer.");
  const log = readFileSync(codexLog, "utf8");
  assert.match(log, /TITLE: Your oven is lying/);
  assert.match(log, /--ephemeral/, "the video's words go to a run that keeps nothing");
  const list = await os.page("content", { path: "watch" });
  assert.equal(blocksOf(list, "section")[0].label, "Watched for You");
  assert.deepEqual([titles(list)[0], acts(blocksOf(list, "card")[0])], ["ovenDrift01", ["Got it", "Skip"]]);
  assert.equal(blocksOf(await os.page("content", { path: "idea/" + a.id }), "text")[0].text, done.takeaway);
  const bell = (await os.owner.get("/os/api/notify")).data;
  assert.ok(JSON.stringify(bell).includes("Watched for you"));
});

test("a video it can't watch says why in plain words, and can be tried again; a link that isn't a video is refused", async () => {
  const gone = await save("gone0000003"), dull = await save("emptyAns004"), long = (await all()).find((i) => i.title === "tooLong0007");
  const web = (await os.owner.post("/os/api/content/ideas", { url: "https://bread.example/salt", title: "Salt" })).data;
  for (const i of [gone, dull, long]) assert.equal((await os.owner.post(`/os/api/content/ideas/${i.id}/watch`, {})).status, 200);
  assert.deepEqual([(await settled(gone.id)).takeawayError, (await settled(dull.id)).takeawayError, (await settled(long.id)).takeawayError],
    ["That video is private.", "It couldn't be watched this time. Try again.", "That video is too long to watch for you."]);
  const card = blocksOf(await os.page("content", { path: "watch" }), "card").find((c) => c.id === gone.id)!;
  assert.deepEqual([card.body, card.tone, acts(card)], ["That video is private.", "alert", ["Watch it for me", "Skip"]]);
  assert.equal((await os.owner.post(`/os/api/content/ideas/${web.id}/watch`, {})).status, 409);
  assert.equal((await os.owner.post("/os/api/content/ideas/nosuchidea/watch", {})).status, 404);
});

test("asked for from an iPhone it goes by the captions alone: the video's sound is never brought down", async () => {
  const mute = await save("wordless008");
  await os.page("content", { path: "watch", act: { id: "watchfor", row: mute.id } });
  assert.equal((await settled(mute.id)).takeawayError, "This one has no captions, so it can't be watched from an iPhone or iPad. Ask on your OS instead.");
  const runs = () => readFileSync(ytLog, "utf8").split("\n").filter((l) => l.includes("wordless008")).map((l) => JSON.parse(l).argv as string[]).filter(Boolean);
  assert.deepEqual(runs().map((argv) => argv.includes("-J")), [true], "it was looked up, and nothing more");
  // The same video asked for on the OS itself goes on to its sound, as before.
  await os.owner.post(`/os/api/content/ideas/${mute.id}/watch`, {});
  await settled(mute.id);
  assert.ok(runs().some((argv) => argv.includes("ba/b")));
});

test("the morning's picks: the newest morning only, added with one tap, and once", async () => {
  const page = await os.page("content", { path: "watch/picks" });
  assert.deepEqual(blocksOf(page, "card").map((c) => [c.title, c.body, acts(c)]), [["The oven test", "Three ovens, one loaf.", ["Add to Watch Later"]], ["A thread on proofing", "Bakers compare notes.", ["Save to Ideas"]]]);
  const [video, thread] = blocksOf(page, "card");
  const added = await os.page("content", { path: "watch/picks", act: { id: "add", row: video.id } });
  assert.deepEqual([added.say, acts(blocksOf(added, "card")[0]), blocksOf(added, "card")[0].label!.startsWith("On your list")], ["Added to Watch Later.", [], true]);
  assert.equal((await os.page("content", { path: "watch/picks", act: { id: "add", row: thread.id } })).say, "Saved to Ideas.");
  await assert.rejects(os.page("content", { path: "watch/picks", act: { id: "add", row: video.id } }), /That changed since you opened it/);
  const saved = (await all()).find((i) => i.url === yt("pickedVid06"));
  assert.deepEqual([saved.source, saved.queue, saved.note], ["digest", true, "Three ovens, one loaf.\n\nFrom Juno's morning list, 2026-11-26 (pick 1)."]);
});

test("scripts and shoot cards get their own tabs, only once there are any", async () => {
  const names = async () => (await os.page("content", { path: "ideas" })).tabs!.map((t) => t.label);
  assert.deepEqual(await names(), ["Videos", "Watch Later", "Ideas", "X", "Instagram"]);
  await os.owner.post("/os/api/content/ideas", { title: "The loaf I burned", note: "I burned forty loaves.", tags: ["script"] });
  await os.owner.post("/os/api/content/ideas", { title: "The counter at five", note: "One wide.", tags: ["shoot card"] });
  const scripts = await os.page("content", { path: "scripts" });
  assert.deepEqual([titles(scripts), scripts.sub], [["The loaf I burned"], "1 script"]);
  assert.deepEqual(titles(await os.page("content", { path: "shoot" })), ["The counter at five"]);
  assert.ok(!titles(await os.page("content", { path: "ideas" })).includes("The loaf I burned"));
});

test("a restart in the middle picks up what was being watched", async () => {
  const slow = await save("slowOne0005");
  await os.owner.post(`/os/api/content/ideas/${slow.id}/watch`, {});
  const db = new DatabaseSync(join(os.box.dir, "data", "content.sqlite"));
  try { assert.match(String((db.prepare("select takeaway_state s from ideas where id = ?").get(slow.id) as any).s), /queued|working/); } finally { db.close(); }
  await os.restart?.();
  assert.equal((await settled(slow.id)).takeawayState, "done");
});

test("thumbnails: beside each video for an app that draws them, small in Old, and only ones the OS already has", async () => {
  const mine = await save("withPic0001"), bare = await save("noPict00002"), key = "a".repeat(40), can = ["cardpicture" as const];
  const bytes = Buffer.from("made-up thumbnail");
  writeFileSync(join(os.box.dir, "data", "previews", `${key}.webp`), bytes);
  const db = new DatabaseSync(join(os.box.dir, "data", "content.sqlite"));
  const put = db.prepare("insert or replace into previews (url, data, fetched_at) values (?, ?, ?)"), at = new Date().toISOString();
  try {
    put.run(mine.url, JSON.stringify({ url: mine.url, kind: "youtube", title: "How Small Shops Set Prices", image: key, fetchedAt: at }), at);
    put.run(bare.url, JSON.stringify({ url: bare.url, kind: "youtube", title: "Kept, but its file is gone", image: "b".repeat(40), fetchedAt: at }), at);
  } finally { db.close(); }
  const cardOf = (page: any, id: string) => blocksOf(page, "card").find((c) => c.id === id)!;
  const list = await os.page("content", { path: "watch", can });
  const pic = cardOf(list, mine.id).picture!;
  assert.equal(pic.kind, "picture");
  assert.equal(cardOf(list, bare.id).picture, undefined);
  const opened = await os.open(pic);
  assert.ok(opened.ok);
  assert.deepEqual(await os.pull((opened.r as any).view.transfer), bytes);
  // an app that doesn't draw one is never sent it, and gets the plain picture on the video's own page
  assert.equal(cardOf(await os.page("content", { path: "watch" }), mine.id).picture, undefined);
  assert.equal(blocksOf(await os.page("content", { path: "idea/" + mine.id }), "pictures").length, 1);
  const own = blocksOf(await os.page("content", { path: "idea/" + mine.id, can }), "card")[0];
  assert.deepEqual([own.title, !!own.picture, own.open], ["Watch it on YouTube", true, { url: mine.url }]);
  await os.page("content", { path: "watch", act: { id: "skip", row: mine.id } });
  const old = blocksOf(await os.page("content", { path: "watch/old" }), "row").find((r) => r.id === mine.id)!;
  assert.ok(old.lead && "picture" in old.lead);
});
