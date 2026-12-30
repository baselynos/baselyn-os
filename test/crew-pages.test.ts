// The plain parts of Crew's Saved and Updates pages (src/lib/saved-links.ts, src/lib/crew-updates.ts): what's kept and
// what it's called, and the agents' posts folded into days.
import { test } from "node:test";
import assert from "node:assert/strict";
import type { Idea } from "../src/lib/api.ts";
import { appOf, appsIn, linksIn, savedBy, savedLine, savedLinks, savedName } from "../src/lib/saved-links.ts";
import { bodyOf, byDay, dayName, fold, gist, headline, placesOf, waitingOn, type Update } from "../src/lib/crew-updates.ts";

const idea = (o: Partial<Idea> & { url: string }): Idea => ({ id: o.url, kind: "link", title: "", note: "", tags: [], createdBy: "bruce", createdAt: "2026-12-29T10:00:00.000Z", preview: null, ...o }) as unknown as Idea;
const page = (title: string, more = {}) => ({ title, description: "", ...more }) as unknown as Idea["preview"];

test("which app a link is from goes by its address, never by words in it", () => {
  assert.deepEqual(["https://www.instagram.com/reel/abc", "https://x.com/a/status/1", "https://vm.tiktok.com/z", "https://youtu.be/z", "https://notx.com/a", "https://evil.com/instagram.com/", "nope"].map(appOf),
    ["Instagram", "X", "TikTok", "YouTube", "Other", "Other", "Other"]);
});

test("Saved shows the links, newest first: no clip to film, no script to read, nothing on this OS itself", () => {
  const all = [idea({ url: "https://x.com/old", createdAt: "2026-12-01T00:00:00Z" }), idea({ url: "https://instagram.com/reel/new", createdAt: "2026-12-30T00:00:00Z" }), idea({ url: "https://a.com/clip", tags: ["film"] }), idea({ url: "https://a.com/words", tags: ["readaloud"] }),
    idea({ url: "https://os.example.com/?x" }), idea({ url: "" }), idea({ url: "javascript:alert(1)" })];
  const got = savedLinks(all, "os.example.com");
  assert.deepEqual(got.map((i) => i.url), ["https://instagram.com/reel/new", "https://x.com/old"]);
  assert.deepEqual(appsIn([...got, idea({ url: "https://a.com" })]), ["Instagram", "X", "Other"]);
});

test("a pasted post is called by its caption's first sentence; what an agent named keeps its whole name", () => {
  const post = idea({ url: "https://www.instagram.com/reel/a", preview: page('Ana Diaz on Instagram: "Stop scrolling and look at this. Comment LINK #ai"', { description: '13K likes, 200 comments - ana.builds on December 3' }) });
  assert.equal(savedName(post), "Stop scrolling and look at this.");
  assert.equal(savedBy(post), "ana.builds");
  assert.equal(savedLine(post), "Instagram · ana.builds · 13K likes");
  assert.equal(savedName(idea({ url: "https://www.instagram.com/reel/b", createdBy: "apollo", title: "Which Window? Ten days inside the build", preview: page("x on Instagram: \"y\"") })), "Which Window? Ten days inside the build");
  assert.equal(savedName(idea({ url: "https://www.example.com/post" })), "example.com", "nothing known yet: its site");
});

test("what was pasted: every link in it once, with or without https://", () => {
  assert.deepEqual(linksIn("look instagram.com/reel/abc and https://x.com/a/status/1 https://x.com/a/status/1"), ["https://instagram.com/reel/abc", "https://x.com/a/status/1"]);
  assert.deepEqual(linksIn("just some words. And more"), []);
});

let seq = 0;
const post = (o: Partial<Update> & { at: string; body: string }): Update => ({ id: `p${++seq}`, seq, kind: "post", by: "otto", byName: "Otto", links: [], channel: "c1", source: "ops", fresh: false, ...o }) as Update;

test("a post's headline drops what the row says already: a picture character, a date at the end", () => {
  assert.equal(headline({ title: "🌡️ Fans back to normal", body: "x" }), "Fans back to normal");
  assert.equal(headline({ title: "Bid Watch · 2026-12-29", body: "x" }), "Bid Watch");
  assert.equal(headline({ title: "", body: "## Daily digest\n\nAll good." }), "Daily digest");
  assert.equal(headline({ title: "2026-12-29", body: "x" }), "2026-12-29", "nothing left without it: it stays");
  assert.equal(headline({ title: "", body: "" }), "An update");
});

test("the first words under it: no headings, no machine's timestamp; opened, the heading isn't said twice", () => {
  const p = { title: "", body: "## Heat check\n\n### Host\nTower is fine (2026-12-29 08:16 PM UTC-08:00)\nFans are quiet" };
  assert.equal(gist(p), "Tower is fine. Fans are quiet");
  assert.equal(bodyOf(p), "### Host\nTower is fine (2026-12-29 08:16 PM UTC-08:00)\nFans are quiet");
  assert.equal(bodyOf({ title: "Bids", body: "## Two new bids\ntext" }), "## Two new bids\ntext", "a heading with words of its own stays");
  assert.equal(bodyOf({ title: "", body: "## Only this" }), "## Only this", "never an empty post");
  assert.ok(gist({ title: "t", body: "word ".repeat(200) }).length <= 220);
});

test("a day's repeats are one row; two agents, two days, and one that waits for the owner are not", () => {
  const posts = [post({ at: "2026-12-30T07:30:00Z", body: "Fans ok" }), post({ at: "2026-12-30T05:00:00Z", body: "Fans ok" }), post({ at: "2026-12-30T04:00:00Z", body: "Fans ok", needsYou: true }), post({ at: "2026-12-30T03:00:00Z", body: "Fans ok", by: "mira" }), post({ at: "2026-12-29T05:00:00Z", body: "Fans ok" })];
  const days = byDay(posts, "America/Los_Angeles"); // 11:30 PM on the 29th there, not the 30th
  assert.deepEqual(days.map((d) => [d.day, d.rows.map((r) => r.earlier.length)]), [["2026-12-29", [1, 0, 0]], ["2026-12-28", [0]]]);
  assert.equal(fold(posts.filter((p) => p.needsYou)).length, 1);
  const now = Date.parse("2026-12-30T08:30:00Z"), tz = "America/Los_Angeles";
  assert.deepEqual(["2026-12-30T08:10:00Z", "2026-12-30T07:30:00Z", "2026-12-28T20:00:00Z"].map((at) => dayName(at, now, tz)), ["Today", "Yesterday", "Mon, Dec 28"]);
});

test("one check that went well and one that didn't are never one row, and neither are two channels'", () => {
  const at = (h: number) => `2026-12-30T0${h}:00:00Z`, said = (h: number, body: string, more = {}) => post({ at: at(h), title: "Nightly backup", body, ...more });
  const rows = fold([said(9, "All nine copies opened. Checked 1:00 AM."), said(8, "2 of 9 failed. Checked 12:00 AM."), said(7, "All nine copies opened. Checked 11:00 PM."), said(6, "All nine copies opened. Checked 11:00 PM.", { channel: "c2" })]);
  assert.deepEqual(rows.map((r) => [r.post.body.slice(0, 8), r.earlier.length]), [["All nine", 1], ["2 of 9 f", 0], ["All nine", 0]], "the same words an hour apart are one row: only the clock moved");
  // a fan check's amounts move every time; none is still never the same as some
  const fans = (h: number, rpm: string, failed: number) => said(h, `Tower is warm\nfan1 ${rpm} RPM, ${failed} failed\n\nbusiest: ${rpm}`);
  assert.deepEqual(fold([fans(9, "3,318", 0), fans(8, "2,862", 0), fans(7, "2,862.5", 3), fans(6, "900", 1)]).map((r) => r.earlier.length), [1, 1]);
});

test("a 21st post that needs the owner waits with the rest once it's on the page, and one already read doesn't", () => {
  const posts = Array.from({ length: 22 }, (_, n) => post({ at: "", body: `ask ${n}`, needsYou: true, fresh: n < 21 })), needs = posts.slice(0, 20);
  assert.deepEqual(waitingOn({ needs, posts }).map((p) => p.id), posts.slice(0, 21).map((p) => p.id));
});

test("what was on the page: the new posts' places by channel, each once, and nothing for a channel with none", () => {
  const p4 = post({ at: "", body: "", seq: 4, fresh: true });
  assert.deepEqual(placesOf([p4, p4, post({ at: "", body: "", seq: 9, fresh: true }), post({ at: "", body: "", seq: 2, channel: "c2" }), post({ at: "", body: "", seq: 3, channel: "c3", fresh: true })]), { c1: [4, 9], c3: [3] });
});
