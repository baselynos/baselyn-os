// Crew → Updates on the server (server/channels.ts `updates`, `seen`): the agents' posts of every open channel together,
// page by page, what waits for the owner however far down it is, and reading them. Against the real server.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { AGENT_KEY, client, configure, sandbox, start, stop } from "./helpers.ts";

const OTTO = "otto-key-" + "o".repeat(30), FAMILY = "family-token-" + "f".repeat(24);

test("Updates: agents' posts of every open channel, newest first, by page; what needs the owner comes with the first; seen reads no further than what was shown", async () => {
  const b = await sandbox();
  configure(b, (c) => { c.instance = { product: "Harbor OS", owner: "Kira", brand: "Harbor", short: "OS", pronoun: "she" }; });
  const s = await start(b, { BWOS_USERS: `sam:family:${FAMILY}`, BWOS_AGENT_KEYS: `mira:${AGENT_KEY},otto:${OTTO}` });
  try {
    const c = client(b);
    const say = async (slug: string, body: string, key = AGENT_KEY, more = {}) => {
      const r = await fetch(`${b.base}/os/api/agent/channels/${slug}/messages`, { method: "POST", headers: { authorization: `Bearer ${key}`, "content-type": "application/json" }, body: JSON.stringify({ body, ...more }) });
      assert.equal(r.status, 200, body); await new Promise((r) => setTimeout(r, 4)); // (a time of its own)
    };
    const get = async (q = "") => (await c.get(`/os/api/channels/updates${q}`)).data;
    const empty = await get();
    assert.deepEqual([empty.posts, empty.needs, empty.sources, empty.next], [[], [], [], null]);
    await say("inbox", "The oldest, and it waits for you", AGENT_KEY, { needsYou: true });
    for (let i = 1; i <= 4; i++) await say(i % 2 ? "general" : "inbox", `Post ${i}`, i % 2 ? OTTO : AGENT_KEY);
    const general = (await c.get("/os/api/channels")).data.channels.find((x: any) => x.slug === "general"), inbox = (await c.get("/os/api/channels")).data.channels.find((x: any) => x.slug === "inbox");
    await c.post(`/os/api/channels/${general.id}/posts`, { text: "my own note" });

    const first = await get("?limit=2");
    assert.deepEqual(first.posts.map((p: any) => p.body), ["Post 4", "Post 3"], "the owner's own note isn't an update");
    assert.ok(first.next);
    assert.deepEqual(first.needs.map((p: any) => p.body), ["The oldest, and it waits for you"], "further down than the page, and still first");
    assert.deepEqual(first.sources.map((x: any) => x.name).sort(), [general.name, inbox.name].sort());
    const next = await get(`?limit=2&next=${encodeURIComponent(first.next)}`);
    assert.deepEqual([next.posts.map((p: any) => p.body), next.needs], [["Post 2", "Post 1"], []]);
    const end = await get(`?limit=2&next=${encodeURIComponent(next.next)}`);
    assert.deepEqual([end.posts.length, end.next], [1, null]);
    assert.deepEqual((await get(`?channel=${general.id}`)).posts.map((p: any) => p.body), ["Post 3", "Post 1"]);
    // one that comes in while older pages are read isn't slipped in among them
    await say("general", "While you were reading", OTTO);
    assert.deepEqual((await get(`?limit=9&next=${encodeURIComponent(first.next)}`)).posts.map((p: any) => p.body), ["Post 2", "Post 1", "The oldest, and it waits for you"]);
    assert.equal((await c.get("/os/api/channels")).data.postsNeedYou, 1);

    // seen: through the posts that were on the page, and not past the first one that wasn't
    const see = (body: object) => c.post("/os/api/channels/updates/seen", body), fresh = async () => (await get()).posts.filter((p: any) => p.fresh).map((p: any) => p.body);
    const [p4, p2, oldest] = ["Post 4", "Post 2", "The oldest, and it waits for you"].map((t) => [...first.posts, ...next.posts, ...end.posts].find((p: any) => p.body === t));
    assert.equal((await see({ seen: { [inbox.id]: [p4.seq], "no-such-channel": [5], [general.id]: ["9", 999_999] } })).status, 200);
    assert.deepEqual(await fresh(), ["While you were reading", "Post 4", "Post 2", "The oldest, and it waits for you"], "Post 2 and the oldest weren't on it, so nothing in Inbox is read (writing in General read what was there)");
    await see({ seen: { [inbox.id]: [oldest.seq, p2.seq] } });
    assert.deepEqual(await fresh(), ["While you were reading", "Post 4"]);
    assert.deepEqual((await get()).needs, []);
    await see({ seen: { [inbox.id]: [] }, upTo: { [inbox.id]: 1 } });
    assert.deepEqual(await fresh(), ["While you were reading", "Post 4"], "never back");
    // Mark All Read: as far as the page knew, and never ahead
    const { tops } = await get();
    assert.deepEqual(Object.keys(tops).sort(), [general.id, inbox.id].sort());
    await say("inbox", "After");
    await see({ upTo: tops });
    assert.deepEqual(await fresh(), ["After"]);
    await see({ upTo: { [inbox.id]: 999_999 } });
    await say("inbox", "Later");
    assert.deepEqual(await fresh(), ["Later"], "a place that isn't there yet is never read ahead");

    // an archived channel's posts leave the list and stay on disk
    await c.patch(`/os/api/channels/${general.id}`, { archived: true });
    assert.ok(!(await get()).posts.some((p: any) => p.channel === general.id));
    await c.patch(`/os/api/channels/${general.id}`, { archived: false });
    assert.ok((await get()).posts.some((p: any) => p.channel === general.id));

    // nobody else: not a family sign-in, not an agent's key
    for (const [m, p] of [["GET", "/os/api/channels/updates"], ["POST", "/os/api/channels/updates/seen"]]) {
      const as = (headers: Record<string, string>) => fetch(b.base + p, { method: m, headers: { "content-type": "application/json", ...headers }, body: m === "POST" ? "{}" : undefined });
      assert.equal((await as({ cookie: `bwos=${FAMILY}` })).status, 403, `${m} family`);
      assert.ok([401, 403].includes((await as({ authorization: `Bearer ${AGENT_KEY}` })).status), `${m} agent`);
    }
  } finally { await stop(s); }
});

test("Updates over files of older posts: page by page to the very first one, each once, and a file is only opened when the page needs it", async () => {
  const b = await sandbox(), s = await start(b, { BWOS_AGENT_KEYS: `mira:${AGENT_KEY}`, BWOS_CHANNELS_BOOK_BYTES: "6000" });
  try {
    const c = client(b), get = async (q = "") => c.get(`/os/api/channels/updates${q}`);
    const inbox = (await c.get("/os/api/channels")).data.channels.find((x: any) => x.slug === "inbox");
    for (let i = 1; i <= 30; i++) assert.equal((await fetch(`${b.base}/os/api/agent/channels/inbox/messages`, { method: "POST", headers: { authorization: `Bearer ${AGENT_KEY}`, "content-type": "application/json" }, body: JSON.stringify({ body: `Post ${i} ${"x".repeat(600)}`, needsYou: i === 1 }) })).status, 200);
    const dir = join(b.dir, "data", "channels"), older = readdirSync(dir).filter((f) => f.startsWith(inbox.id) && f.includes("older"));
    assert.ok(older.length >= 2, `${older.length} files of older posts`);
    const names: string[] = [];
    let page = (await get("?limit=7")).data;
    assert.deepEqual(page.needs.map((p: any) => p.seq), [1], "what waits is in the oldest file, and is still found");
    for (;;) { names.push(...page.posts.map((p: any) => p.body.split(" x")[0])); if (!page.next) break; page = (await get(`?limit=7&next=${encodeURIComponent(page.next)}`)).data; }
    assert.deepEqual(names, Array.from({ length: 30 }, (_, i) => `Post ${30 - i}`));
    await c.post("/os/api/channels/updates/seen", { seen: { [inbox.id]: Array.from({ length: 12 }, (_, i) => i + 1) } });
    assert.equal((await get("?limit=100")).data.posts.filter((p: any) => p.fresh).length, 18, "read through the older files, up to where the page stopped");
    // the first page of a channel that's read never opens an older file, so one that can't be read doesn't stop it
    await c.post("/os/api/channels/updates/seen", { upTo: { [inbox.id]: 30 } });
    await stop(s);
    for (const f of older) writeFileSync(join(dir, f), "not posts");
    const again = await start(b, { BWOS_AGENT_KEYS: `mira:${AGENT_KEY}`, BWOS_CHANNELS_BOOK_BYTES: "6000" });
    try { const r = await get("?limit=2"); assert.deepEqual([r.status, r.data.posts.length], [200, 2]); } finally { await stop(again); }
  } finally { await stop(s).catch(() => {}); }
});
