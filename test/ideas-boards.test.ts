// Ideas inbox (bulk paste, dedupe, watch later, ranking), link-fetch fencing, and Boards — real server, fake codex.
import { after, before, test } from "node:test";
import assert from "node:assert/strict";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join, resolve } from "node:path";
import type { ChildProcess } from "node:child_process";
import { DatabaseSync } from "node:sqlite";
import { AGENT_KEY, client, sandbox, start, stop, type Box } from "./helpers.ts";
import { instagramPost, normalizeUrl, sameLink } from "../server/urls.ts";

let box: Box, srv: ChildProcess, api: ReturnType<typeof client>;
const APOLLO = "apollo-key-" + "a".repeat(30);
const agent = (path: string, init: RequestInit = {}, key = APOLLO) =>
  fetch(box.base + path, { ...init, headers: { authorization: `Bearer ${key}`, "content-type": "application/json", ...(init.headers ?? {}) } })
    .then(async (r) => ({ status: r.status, data: await r.json().catch(() => null) }));
before(async () => {
  box = await sandbox();
  srv = await start(box, { BWOS_CODEX_BIN: resolve(import.meta.dirname, "fixtures/fake-codex.mjs"), BWOS_AGENT_KEYS: `mira:${AGENT_KEY},apollo:${APOLLO}` });
  api = client(box);
});
after(async () => { if (srv) await stop(srv); });

test("pasting a pile of links saves each once; tracking junk and repeats don't make duplicates", async () => {
  const text = `watch these:
https://youtu.be/dQw4w9WgXcQ?si=abc123
https://www.youtube.com/watch?v=dQw4w9WgXcQ&utm_source=x
https://github.com/Pouzor/homelable,
also https://www.reddit.com/r/selfhosted/comments/1wq3tkj/x/?utm_medium=share and the end.`;
  const r = await api.post("/os/api/content/ideas/paste", { text });
  assert.equal(r.status, 200, JSON.stringify(r.data));
  assert.deepEqual(r.data.added.map((i: any) => i.url).sort(), [
    "https://github.com/Pouzor/homelable", "https://www.reddit.com/r/selfhosted/comments/1wq3tkj/x", "https://www.youtube.com/watch?v=dQw4w9WgXcQ",
  ]);
  const yt = r.data.added.find((i: any) => i.url.includes("youtube"));
  assert.equal(yt.kind, "video");
  assert.equal(yt.queue, true, "videos go to Watch later");
  assert.equal(r.data.added.find((i: any) => i.url.includes("github")).queue, false);
  const again = await api.post("/os/api/content/ideas/paste", { text: "https://youtube.com/shorts/dQw4w9WgXcQ" });
  assert.equal(again.data.added.length, 0);
  assert.equal(again.data.skipped.length, 1);
  const note = await api.post("/os/api/content/ideas/paste", { text: "Video idea: my desk at 5am before the baby wakes up" });
  assert.equal(note.data.added[0].kind, "note");
});

test("an idea made into a video takes the title typed for it; left blank, the idea's own", async () => {
  const make = async (title?: string) => {
    const idea = (await api.post("/os/api/content/ideas", { title: "Rough idea name", note: "Why it matters", url: `https://example.com/${title ?? "none"}` })).data;
    return (await api.post(`/os/api/content/ideas/${idea.id}/promote`, { title })).data;
  };
  const named = await make("The name I want");
  assert.equal(named.title, "The name I want");
  assert.deepEqual([named.fields.topic, named.fields.sources[0].title], ["Why it matters", "Rough idea name"], "the source keeps its own name");
  assert.equal((await make("  ")).title, "Rough idea name");
  assert.equal((await make()).title, "Rough idea name");
});

test("Watch later: mark watched, set priority by hand, and rank the queue (only queue data + Bruce's focus is sent)", async () => {
  await api.post("/os/api/content/ideas/paste", { text: "https://www.youtube.com/watch?v=aaaaaaaaaaa https://www.youtube.com/watch?v=bbbbbbbbbbb" });
  let list = (await api.get("/os/api/content/ideas")).data;
  const q = list.filter((i: any) => i.queue);
  assert.equal(q.length, 3);
  const w = await api.patch(`/os/api/content/ideas/${q[2].id}`, { watched: true });
  assert.ok(w.data.watchedAt);
  const r = await api.post("/os/api/content/ideas/rank", { via: "codex", focus: "Shipping OP-01 this week" });
  assert.equal(r.status, 200, JSON.stringify(r.data));
  assert.equal(r.data.ranked, 2, "watched videos aren't ranked");
  list = r.data.items;
  const ranked = list.filter((i: any) => i.priority).sort((a: any, b: any) => a.rankN - b.rankN);
  assert.equal(ranked.length, 2);
  assert.ok(ranked[0].reason.startsWith("fake reason"));
  assert.match(ranked[0].rankedBy, /^codex/);
  const hand = await api.patch(`/os/api/content/ideas/${ranked[1].id}`, { priority: "must", speed: "1.5x" });
  assert.equal(hand.data.priority, "must");
  assert.equal(hand.data.rankedBy, "bruce");
  assert.equal(hand.data.speed, "1.5x");
});

test("link previews never fetch private, local or odd-port addresses", async () => {
  // imported in-process for the pure checks below — pointed at the sandbox first, so the app's database/config
  // modules open the test's copies, never data/ in the repo
  process.env.BWOS_CONFIG = join(box.dir, "config.json");
  process.env.BWOS_DATA = join(box.dir, "data-inproc");
  const U = await import("../server/unfurl.ts");
  if (U) {
    for (const ip of ["127.0.0.1", "10.0.0.5", "192.168.50.13", "172.16.3.4", "100.100.100.100", "169.254.169.254", "::1", "fd7a:115c:a1e0::53", "::ffff:192.168.1.1", "0.0.0.0"]) assert.equal(U.blockedIp(ip), true, ip);
    for (const ip of ["8.8.8.8", "142.250.72.14", "2607:f8b0:4005:80a::200e"]) assert.equal(U.blockedIp(ip), false, ip);
    for (const url of ["http://127.0.0.1:4100/os/api/content", "http://192.168.50.13:3000/", "http://localhost/", "http://nas.local/", "https://example.com:8443/", "file:///etc/passwd", "http://user:pw@example.com/"]) {
      await assert.rejects(U.fencedGet(url), undefined, url);
    }
  }
});

test("boards: create, save, conflict between two tabs, rename, archive (never deleted)", async () => {
  const c = await api.post("/os/api/boards", { name: "Mood: OP-01 look" });
  assert.equal(c.status, 200, JSON.stringify(c.data));
  const id = c.data.id;
  const file = join(box.library, "Boards", `${id}.excalidraw`);
  assert.ok(existsSync(file));
  const g = await api.get(`/os/api/boards/${encodeURIComponent(id)}`);
  const scene = JSON.parse(g.data.text);
  scene.elements.push({ id: "r1", type: "rectangle", x: 0, y: 0, width: 10, height: 10 });
  const s1 = await api.put(`/os/api/boards/${encodeURIComponent(id)}`, { text: JSON.stringify(scene), baseSha: g.data.sha });
  assert.equal(s1.status, 200, JSON.stringify(s1.data));
  assert.equal(JSON.parse(readFileSync(file, "utf8")).elements.length, 1);
  const stale = await api.put(`/os/api/boards/${encodeURIComponent(id)}`, { text: JSON.stringify({ ...scene, elements: [] }), baseSha: g.data.sha });
  assert.equal(stale.status, 409, "the other tab's older copy can't overwrite");
  assert.equal(JSON.parse(readFileSync(file, "utf8")).elements.length, 1);
  assert.equal((await api.put(`/os/api/boards/${encodeURIComponent(id)}`, { text: "{not json", baseSha: s1.data.sha })).status, 400);
  assert.equal((await api.get(`/os/api/boards/${encodeURIComponent("../../etc/passwd")}`)).status, 400);
  const dup = await api.post("/os/api/boards", { name: "Mood: OP-01 look" });
  assert.equal(dup.data.id, "Mood OP-01 look 2");
  const rn = await api.post(`/os/api/boards/${encodeURIComponent(id)}/rename`, { name: "OP-01 mood board" });
  assert.equal(rn.data.id, "OP-01 mood board");
  assert.ok(existsSync(join(box.library, "Boards", "OP-01 mood board.excalidraw")));
  await api.post(`/os/api/boards/${encodeURIComponent("OP-01 mood board")}/archive`);
  assert.ok(!existsSync(join(box.library, "Boards", "OP-01 mood board.excalidraw")));
  assert.ok(readdirSync(join(box.library, ".archive")).some((f) => f.endsWith("__OP-01 mood board.excalidraw")));
  const l = await api.get("/os/api/boards");
  assert.deepEqual(l.data.boards.map((b: any) => b.id), ["Mood OP-01 look 2"]);
});

test("explain visually returns a titled Mermaid diagram, and retries with the parse error", async () => {
  const r = await api.post("/os/api/boards/explain", { text: "I lose ideas in the car. A voice memo catches them. Then it becomes a script.", via: "codex", style: "steps" });
  assert.equal(r.status, 200, JSON.stringify(r.data));
  assert.equal(r.data.title, "How capture works");
  assert.match(r.data.mermaid, /^flowchart TD/);
  assert.equal(r.data.via, "codex");
  const fix = await api.post("/os/api/boards/explain", { text: "same", via: "codex", previous: "flowchart TD\n A[", error: "Parse error on line 2" });
  assert.equal(fix.data.title, "Fixed diagram");
  assert.equal((await api.post("/os/api/boards/explain", { text: "x", via: "nobody" })).status, 400);
  const t = await api.get("/os/api/thinkers");
  assert.ok(t.data.some((x: any) => x.id === "codex"));
});

test("Instagram: every spelling of a post or Reel is one link, and /p/ and /reel/ with the same code are one post", () => {
  const REEL = "https://www.instagram.com/reel/DQx1-Ab_c9Z";
  for (const u of [
    "https://www.instagram.com/reel/DQx1-Ab_c9Z/",
    "https://instagram.com/reel/DQx1-Ab_c9Z/?igsh=MWQ1ZGUxMzBkMA==",
    "https://m.instagram.com/reel/DQx1-Ab_c9Z",
    "https://www.instagram.com/reels/DQx1-Ab_c9Z/",
    "https://www.instagram.com/tv/DQx1-Ab_c9Z",
    "https://www.instagram.com/some.creator_1/reel/DQx1-Ab_c9Z/?utm_source=ig_web_copy_link",
    "https://WWW.Instagram.com/reel/DQx1-Ab_c9Z#comments",
  ]) assert.equal(normalizeUrl(u), REEL, u);
  const POST = "https://www.instagram.com/p/C8kLmNoPqRs";
  for (const u of [
    "https://instagram.com/p/C8kLmNoPqRs/?img_index=2",
    "https://www.instagram.com/some.creator/p/C8kLmNoPqRs/",
    "https://instagr.am/p/C8kLmNoPqRs/",
    "https://www.instagram.com/p/C8kLmNoPqRs/c/18012345678901234/",
  ]) assert.equal(normalizeUrl(u), POST, u);
  assert.ok(sameLink("https://www.instagram.com/p/DQx1-Ab_c9Z/", REEL), "Instagram opens a Reel at /p/<code> too");
  assert.ok(!sameLink("https://www.instagram.com/reel/DQx1-Ab_c9z", REEL), "codes are case-sensitive");
  assert.ok(!sameLink(POST, REEL));
  // not a post or Reel: only the host changes
  assert.equal(normalizeUrl("https://instagram.com/samplebrand/"), "https://www.instagram.com/samplebrand");
  assert.equal(normalizeUrl("https://www.instagram.com/reels/audio/1234567890/"), "https://www.instagram.com/reels/audio/1234567890", "a sound's page, not a Reel");
  assert.equal(normalizeUrl("https://www.instagram.com/share/reel/BAxyz12345/"), "https://www.instagram.com/share/reel/BAxyz12345", "a share token isn't the post's code");
  assert.equal(normalizeUrl("https://www.instagram.com/stories/some.creator/3412345678901234567/?igsh=x"), "https://www.instagram.com/stories/some.creator/3412345678901234567");
  assert.equal(instagramPost("https://notinstagram.com/reel/DQx1-Ab_c9Z"), null);
  assert.equal(instagramPost("https://www.instagram.com/reels/"), null, "the Reels tab");
});

const LONG_NOTE = [
  "Outlier: 2,140,000 views, 41x this creator's median of 52,000 over their last 30 Reels.",
  "Hook: split screen, a broken invoice on the left and the fixed one on the right, first 2 seconds.",
  "Why it worked: one problem a small shop owner has every week, solved on screen without talking.",
  "Bruce Works version: Field Manual look, the OS making a quote from a voice note.",
  "Credit: @some.creator on Instagram. Found by Apollo's reel-outlier-scout, 2026-11-15.",
  "x".repeat(900),
].join("\n");

test("a Reel Apollo filed is the same idea when Bruce pastes it another way, and so is one saved under an older spelling", async () => {
  const a = await agent("/os/api/agent/content/ideas", { method: "POST", body: JSON.stringify({
    url: "https://www.instagram.com/reel/DQx1-Ab_c9Z", title: "Split-screen invoice fix", note: LONG_NOTE, tags: ["outlier", "instagram", "bruceworks", "build-in-public"] }) });
  assert.equal(a.status, 200, JSON.stringify(a.data));
  assert.equal(a.data.createdBy, "apollo");
  const pasted = await api.post("/os/api/content/ideas/paste", { text: "https://instagram.com/p/DQx1-Ab_c9Z/?igsh=abc and https://www.instagram.com/some.creator/reel/DQx1-Ab_c9Z/" });
  assert.equal(pasted.data.added.length, 0, JSON.stringify(pasted.data));
  assert.equal(pasted.data.skipped.length, 2);
  assert.equal((await api.post("/os/api/content/ideas", { url: "https://m.instagram.com/reels/DQx1-Ab_c9Z" })).data.id, a.data.id, "the one Apollo filed");
  // a row saved before the one spelling (host and user path as they came) is found too; nothing rewrites it
  const db = new DatabaseSync(join(box.dir, "data", "content.sqlite"));
  db.exec("pragma busy_timeout = 5000");
  const t = new Date().toISOString();
  db.prepare("insert into ideas (id, kind, url, title, note, tags, source, created_by, created_at, updated_at) values (?,?,?,?,?,?,?,?,?,?)")
    .run("oldspelling1", "link", "https://instagram.com/some.creator/reel/OLDc0de_99", "Saved last month", "", "[]", "manual", "bruce", t, t);
  db.close();
  const again = await api.post("/os/api/content/ideas/paste", { text: "https://www.instagram.com/reel/OLDc0de_99/?igsh=zz" });
  assert.equal(again.data.added.length, 0);
  assert.deepEqual(again.data.skipped, ["https://www.instagram.com/reel/OLDc0de_99"]);
  const old = (await api.get("/os/api/content/ideas")).data.find((i: any) => i.id === "oldspelling1");
  assert.equal(old.url, "https://instagram.com/some.creator/reel/OLDc0de_99", "the stored link is kept as it was");
});

test("agents read Ideas back: the whole note, by tag, words, who saved it or the link; key only, archived left out, capped", async () => {
  assert.equal((await fetch(`${box.base}/os/api/agent/content/ideas`)).status, 403, "needs an agent key");
  await agent("/os/api/agent/content/ideas", { method: "POST", body: JSON.stringify({ url: "https://www.instagram.com/reel/SecondOne42", title: "Second outlier", note: "Desk tour, 12x median", tags: ["outlier", "youtube-later"] }) });
  await api.post("/os/api/content/ideas", { url: "https://example.com/bruce-own", title: "Bruce's own", note: "split screen idea he had", tags: ["outlier"] });

  const out = await agent("/os/api/agent/content/ideas?tag=outlier");
  assert.equal(out.status, 200, JSON.stringify(out.data));
  assert.equal(out.data.total, 3);
  const reel = out.data.ideas.find((i: any) => i.url === "https://www.instagram.com/reel/DQx1-Ab_c9Z");
  assert.equal(reel.note, LONG_NOTE, "the whole note, not the card's first 400 characters");
  for (const k of ["id", "url", "title", "note", "tags", "createdBy", "createdAt"]) assert.ok(k in reel, k);
  assert.deepEqual(reel.tags, ["outlier", "instagram", "bruceworks", "build-in-public"]);
  assert.ok(out.data.ideas[0].createdAt >= out.data.ideas.at(-1).createdAt, "newest first");

  const ids = async (qs: string) => (await agent(`/os/api/agent/content/ideas?${qs}`)).data.ideas.map((i: any) => i.title).sort();
  assert.deepEqual(await ids("tag=OUTLIER,instagram"), ["Split-screen invoice fix"], "every tag given, any case");
  assert.deepEqual(await ids("tag=outlier&by=apollo"), ["Second outlier", "Split-screen invoice fix"]);
  assert.deepEqual(await ids("tag=outlier&by=bruce"), ["Bruce's own"]);
  assert.deepEqual(await ids(`q=${encodeURIComponent("Split SCREEN")}`), ["Bruce's own", "Split-screen invoice fix"], "every word, anywhere");
  assert.deepEqual(await ids(`q=${encodeURIComponent("split screen invoice")}`), ["Split-screen invoice fix"]);
  assert.deepEqual(await ids(`url=${encodeURIComponent("https://instagram.com/p/DQx1-Ab_c9Z/?igsh=abc")}`), ["Split-screen invoice fix"], "the link however it's spelled");
  assert.deepEqual(await ids(`url=${encodeURIComponent("https://www.instagram.com/p/OLDc0de_99")}`), ["Saved last month"], "an older spelling too");

  const one = await agent("/os/api/agent/content/ideas?tag=outlier&limit=1");
  assert.equal(one.data.ideas.length, 1);
  assert.equal(one.data.total, 3);
  assert.equal((await agent("/os/api/agent/content/ideas?limit=100000")).data.limit, 200);
  assert.equal((await agent("/os/api/agent/content/ideas?limit=nope")).data.limit, 50);

  await api.patch(`/os/api/content/ideas/${reel.id}`, { archived: true });
  assert.deepEqual(await ids("tag=outlier,instagram"), [], "archived ideas stay out");
  assert.equal((await agent("/os/api/agent/content/ideas", { method: "DELETE" })).status, 404, "there is no delete");
  await api.patch(`/os/api/content/ideas/${reel.id}`, { archived: false });
});
