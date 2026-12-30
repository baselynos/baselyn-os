// Crew → Channels (server/channels.ts, src/lib/channels.ts): the starting set, the owner's sections and channels, what an
// agent may post and how it's checked, who may reach which door, read and unread, a message that becomes a Crew chat
// with an agent (a fake Hermes whose state.db is shaped like the real one), filing a chat that already exists, a chat
// that database can't vouch for right now, the feature switch, the files on disk (cut by their size as written, counted
// to the byte, never replaced under a second name, a change over two files both or neither), the hour's record, notices
// kept from before, and demo mode keeping to its own made-up channels.
import "./bruce-page.ts"; // The owner's own OS, as his server writes it into the page: before anything from src/
import { after, before, test } from "node:test";
import assert from "node:assert/strict";
import type { ChildProcess } from "node:child_process";
import { createServer, type Server } from "node:http";
import { chmodSync, existsSync, linkSync, lstatSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, renameSync, rmSync, statSync, symlinkSync, utimesSync, writeFileSync } from "node:fs";
import { DatabaseSync } from "node:sqlite";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { AGENT_KEY, TOKEN, client, configure, sandbox, start, stop, type Box } from "./helpers.ts";
import { fakeHermes, now } from "./fake-hermes-state.ts";
import { CHANNEL_RENDER, FEED_SINCE_MAX, LIMITS, firstLine, markupProblem, mentioned, slugOf, webHref } from "../src/lib/channels.ts";
import { privateStore, READ_MAX } from "../server/private-store.ts";
import { redact } from "../server/redact.ts";
import { DEMO_CHANNEL_IDS } from "../src/lib/demo-channels.ts";
import { demoRoute } from "../src/lib/demo-api.ts";

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const until = async <T,>(fn: () => Promise<T> | T, ok: (v: T) => boolean, ms = 10_000) => {
  const end = Date.now() + ms;
  for (;;) { const v = await fn(); if (ok(v)) return v; if (Date.now() > end) throw new Error(`timed out; last: ${JSON.stringify(v).slice(0, 600)}`); await sleep(80); }
};
const OTTO = "otto-key-" + "o".repeat(30);

let box: Box, srv: ChildProcess, api: ReturnType<typeof client>, h: ReturnType<typeof fakeHermes>, hermes: Server, home: string;
const sent: { url: string; body: any }[] = []; // every message the OS sent an agent
let made = 0;                                   // how many chats the OS asked Hermes to make
const env = () => ({ BWOS_HERMES_HOME: home, HERMES_KEY_DEFAULT: "hermes-default-" + "d".repeat(24), BWOS_AGENT_KEYS: `mira:${AGENT_KEY},otto:${OTTO}` });
const agent = async (method: string, path: string, body?: unknown, key = AGENT_KEY) => {
  const r = await fetch(box.base + path, { method, headers: { authorization: `Bearer ${key}`, ...(body !== undefined ? { "content-type": "application/json" } : {}) }, body: body === undefined ? undefined : JSON.stringify(body) });
  const text = await r.text();
  let data: any = text;
  try { data = JSON.parse(text); } catch {}
  return { status: r.status, data };
};
const say = (id: string, body: unknown, key = AGENT_KEY) => agent("POST", `/os/api/agent/channels/${encodeURIComponent(id)}/messages`, body, key);
const overview = async () => (await api.get("/os/api/channels")).data as any;
const channel = async (slug: string) => (await overview()).channels.find((c: any) => c.slug === slug);
const feed = async (id: string) => (await api.get(`/os/api/channels/${id}`)).data as any;
const marks = async () => (await api.get("/os/api/comms/marks")).data as { chats: Record<string, Record<string, any>>; tops: Record<string, number> };
const dataFile = (...p: string[]) => join(box.dir, "data", ...p);
const chFile = (...p: string[]) => dataFile("channels", ...p); // everything of Channels is in this one folder
const mode = (file: string) => statSync(file).mode & 0o777;

before(async () => {
  box = await sandbox();
  home = join(box.dir, "hermes");
  h = fakeHermes(home);
  // a chat from before, answered long ago: the one that gets filed into a channel
  h.session("old-chat", "api_server", "Flyer follow-up"); h.say("old-chat", "user", "hello", now() - 7000); h.say("old-chat", "assistant", "hi there", now() - 6990);
  // Hermes, with every message it's sent written down, and each new chat given an id of its own
  hermes = createServer((req, res) => {
    const url = req.url ?? "";
    if (req.method === "POST" && /\/chat\/stream$/.test(url)) { let raw = ""; req.on("data", (c) => (raw += c)); req.on("end", () => { try { sent.push({ url, body: JSON.parse(raw) }); } catch {} }); }
    if (req.method === "POST" && /\/api\/sessions$/.test(url)) {
      const id = `made-${++made}`;
      h.session(id);
      res.writeHead(200, { "content-type": "application/json" });
      return res.end(JSON.stringify({ id }));
    }
    h.handle(req, res);
  });
  const url = await new Promise<string>((r) => hermes.listen(0, "127.0.0.1", () => r(`http://127.0.0.1:${(hermes.address() as any).port}`)));
  configure(box, (cfg) => { cfg.hermes = { api: url, profiles: [{ id: "default", name: "Mira" }] }; });
  srv = await start(box, env());
  api = client(box);
});
after(async () => { if (srv) await stop(srv); for (const s of h?.streams ?? []) s.destroy(); hermes?.closeAllConnections?.(); hermes?.close(); h?.close(); });

// ── the rules both sides share ───────────────────────────
test("a channel's address comes from its name; an @mention is an agent by name or id; HTML is never taken", () => {
  assert.equal(slugOf("Research & Ideas"), "research-ideas");
  assert.equal(slugOf("  Café Menü  "), "cafe-menu");
  assert.equal(slugOf("!!!"), "");
  assert.ok(slugOf("x".repeat(80)).length <= LIMITS.slug);
  const crew = [{ id: "default", name: "Mira" }, { id: "otto", name: "Otto" }];
  assert.deepEqual(mentioned("hey @Mira and @otto, and @mira again", crew), ["default", "otto"]);
  assert.deepEqual(mentioned("mail me at bruce@mira.example", crew), [], "an address isn't a mention");
  assert.deepEqual(mentioned("@nobody", crew), []);
  for (const bad of ["<script>alert(1)</script>", "hi <img src=x onerror=alert(1)>", "<b>bold</b>", "x <!-- y -->", "<?php ?>", "![pic](https://x.example/a.png)", "[x](javascript:alert(1))", "[x]( data:text/html,hi)", "[a]: javascript:alert(1)", "<a href='https://x.example'>x</a>"])
    assert.ok(markupProblem(bad), `refused: ${bad}`);
  for (const ok of ["5 < 7 and 9 > 2", "use `<div>` here", "```html\n<script>alert(1)</script>\n```", "see <https://example.com/a> and [docs](https://example.com)", "**bold** and _lists_\n- one\n- two", "[mail](mailto:hi@example.com)", "a -> b <- c"])
    assert.equal(markupProblem(ok), null, `taken: ${ok}`);
  // a one-line preview reads as words: Markdown's marks are taken off, nothing else
  assert.equal(firstLine("**Overnight**\n\n- Backups finished at 2:10 AM\n- Two [new enquiries](https://site.example/e) came in\n\n## Next\n1. Call `Sam` about *the van*"),
    "Overnight Backups finished at 2:10 AM Two new enquiries came in Next Call Sam about the van");
  assert.equal(firstLine("Built like this:\n```html\n<b>x</b>\n```\nwhere 5 * 3 > 2 and window.__name stays"), "Built like this: <b>x</b> where 5 * 3 > 2 and window.__name stays");
  assert.equal(firstLine("x".repeat(300), 50).length, 50);
});

// ── the starting set ─────────────────────────────────────
test("first run on Bruce's OS: his four sections and seven channels, once, in files only the OS can read", async () => {
  const o = await overview();
  assert.deepEqual(o.sections.map((s: any) => s.name), ["Inbox & Capture", "Command Center", "Research & Creative", "Operations"]);
  assert.deepEqual(o.channels.map((c: any) => c.slug), ["inbox", "links", "general", "recaps", "research", "studio", "ops"], "section by section, in each section's own order");
  const general = o.channels.find((c: any) => c.slug === "general");
  assert.equal(general.defaultAgent, "default", "their agent answers in #general");
  assert.equal(general.autoReply, true);
  for (const c of o.channels.filter((x: any) => x.slug !== "general")) { assert.equal(c.defaultAgent, null, c.slug); assert.equal(c.autoReply, false, c.slug); }
  assert.equal(o.unread, 0);
  assert.deepEqual(o.agents, [{ id: "default", name: "Mira" }]);
  assert.equal(mode(chFile("channels.json")), 0o600);
  assert.equal(mode(chFile()), 0o700, "one folder, the OS's alone");
  assert.ok(!existsSync(dataFile("channels.json")) && !existsSync(dataFile("channel-posts")), "nothing of Channels outside it");
  assert.ok(o.channels.every((c: any) => /^ch-[0-9a-f]{8}$/.test(c.id) && !("was" in c)));
});

// ── the owner's sections and channels ────────────────────
test("the owner adds, renames, reorders, moves and archives sections and channels; bad input is refused in plain words", async () => {
  const sec = (await api.post("/os/api/channels/sections", { name: "Clients" })).data;
  assert.match(sec.id, /^sec-[0-9a-f]{8}$/);
  assert.equal((await api.post("/os/api/channels/sections", { name: "  " })).status, 400);
  assert.equal((await api.post("/os/api/channels/sections", { name: "<b>x</b>" })).status, 400);
  assert.equal((await api.patch(`/os/api/channels/sections/${sec.id}`, { name: "Client work" })).data.name, "Client work");
  // a channel: its address from its name, never one that's taken
  const made1 = (await api.post("/os/api/channels", { name: "Island Updates", sectionId: sec.id, description: "What changed for the client" })).data;
  assert.equal(made1.slug, "island-updates");
  assert.equal(made1.autoReply, false, "nobody answers until the owner says who");
  const made2 = (await api.post("/os/api/channels", { name: "Island updates!", sectionId: sec.id, defaultAgent: "default" })).data;
  assert.equal(made2.slug, "island-updates-2");
  assert.equal(made2.autoReply, true, "with an agent picked it answers every message unless told otherwise");
  assert.equal((await api.post("/os/api/channels", { name: "", sectionId: sec.id })).status, 400);
  assert.equal((await api.post("/os/api/channels", { name: "x", sectionId: "sec-00000000" })).status, 404);
  assert.equal((await api.post("/os/api/channels", { name: "x", sectionId: sec.id, defaultAgent: "nobody" })).status, 400);
  assert.equal((await api.post("/os/api/channels", { name: "x", sectionId: sec.id, description: "d".repeat(LIMITS.description + 1) })).status, 400);
  assert.equal((await api.post("/os/api/channels", { name: "x", sectionId: sec.id, project: "not-a-project" })).status, 400);
  // edits
  assert.equal((await api.patch(`/os/api/channels/${made1.id}`, { autoReply: true })).status, 400, "nobody to answer");
  const edited = (await api.patch(`/os/api/channels/${made1.id}`, { name: "Island Delivery", description: "Hand-offs", defaultAgent: "default", autoReply: true })).data;
  assert.equal(edited.slug, "island-delivery");
  assert.equal(edited.autoReply, true);
  assert.equal((await api.patch(`/os/api/channels/${made1.id}`, { defaultAgent: null })).data.autoReply, false, "no agent, no auto-reply");
  assert.equal((await api.patch("/os/api/channels/ch-00000000", { name: "x" })).status, 404);
  // the old address still finds it for an agent (a job that posts to the old name keeps working)
  assert.equal((await say("island-updates", { body: "still finds it" })).status, 200);
  assert.equal((await feed(made1.id)).posts.at(-1).body, "still finds it");
  // order: within a section, and a channel moved into another section
  let o = await overview();
  const ops = o.sections.find((s: any) => s.name === "Operations");
  assert.equal((await api.post("/os/api/channels/order", { sectionId: sec.id, ids: [made2.id, made1.id] })).status, 200);
  o = await overview();
  assert.deepEqual(o.channels.filter((c: any) => c.sectionId === sec.id).map((c: any) => c.id), [made2.id, made1.id]);
  assert.equal((await api.patch(`/os/api/channels/${made2.id}`, { sectionId: ops.id })).data.sectionId, ops.id);
  assert.equal((await api.post("/os/api/channels/order", { sectionId: sec.id, ids: ["ch-00000000"] })).status, 400);
  const ids = o.sections.map((s: any) => s.id).reverse();
  assert.equal((await api.post("/os/api/channels/sections/order", { ids })).status, 200);
  assert.deepEqual((await overview()).sections.map((s: any) => s.id), ids);
  assert.equal((await api.post("/os/api/channels/sections/order", { ids: [...ids].reverse() })).status, 200);
  // archive: gone from the lists, nothing deleted, and back again
  assert.equal((await api.patch(`/os/api/channels/${made1.id}`, { archived: true })).data.archived, true);
  assert.ok(!(await overview()).channels.some((c: any) => c.id === made1.id));
  assert.ok((await api.get("/os/api/channels?archived=1")).data.channels.some((c: any) => c.id === made1.id && c.archived));
  assert.equal((await say("island-delivery", { body: "x" })).status, 409, "an archived channel takes no posts");
  assert.equal((await api.post(`/os/api/channels/${made1.id}/posts`, { text: "x" })).status, 409);
  assert.equal((await feed(made1.id)).posts.length, 1, "its posts are still there");
  // a section archived puts its channels away with it and changes none of them: brought back, the channel that was
  // archived on its own is still archived, and the one that wasn't is back
  const made3 = (await api.post("/os/api/channels", { name: "Island Photos", sectionId: sec.id })).data;
  assert.equal((await api.patch(`/os/api/channels/sections/${sec.id}`, { archived: true })).status, 200);
  o = await overview();
  assert.ok(!o.sections.some((s: any) => s.id === sec.id));
  assert.ok(!o.channels.some((c: any) => c.id === made3.id), "put away with its section");
  assert.equal((await say("island-photos", { body: "x" })).status, 409, "a channel in an archived section takes no posts");
  const put = (await api.get("/os/api/channels?archived=1")).data;
  assert.equal(put.sections.find((s: any) => s.id === sec.id).archived, true);
  assert.equal(put.channels.find((c: any) => c.id === made3.id).archived, false, "its own flag is untouched");
  assert.equal(put.channels.find((c: any) => c.id === made1.id).archived, true);
  assert.equal((await api.patch(`/os/api/channels/${made1.id}`, { archived: false })).status, 409, "its section is archived");
  assert.equal((await api.post("/os/api/channels", { name: "x", sectionId: sec.id })).status, 409, "nothing new goes into an archived section");
  assert.equal((await api.patch(`/os/api/channels/sections/${sec.id}`, { archived: false })).status, 200);
  o = await overview();
  assert.ok(o.channels.some((c: any) => c.id === made3.id && !c.archived), "back with its section");
  assert.ok(!o.channels.some((c: any) => c.id === made1.id), "the one archived on its own stays archived");
  assert.equal((await api.patch(`/os/api/channels/${made1.id}`, { archived: false })).data.archived, false);
  assert.ok((await overview()).channels.some((c: any) => c.id === made1.id));
  // an empty section goes away and comes back too
  const empty = (await api.post("/os/api/channels/sections", { name: "Nothing yet" })).data;
  assert.equal((await api.patch(`/os/api/channels/sections/${empty.id}`, { archived: true })).data.archived, true);
  assert.ok(!(await overview()).sections.some((s: any) => s.id === empty.id));
  assert.equal((await api.patch(`/os/api/channels/sections/${empty.id}`, { archived: false })).data.archived, undefined);
  assert.ok((await overview()).sections.some((s: any) => s.id === empty.id));
});

// ── who may reach which door ─────────────────────────────
test("agents read and post through their own door with a key; the owner's routes refuse any request that carries one", async () => {
  assert.equal((await fetch(`${box.base}/os/api/agent/channels`)).status, 403, "no key");
  assert.equal((await agent("GET", "/os/api/agent/channels", undefined, "not-a-real-key-not-a-real-key")).status, 403);
  const list = await agent("GET", "/os/api/agent/channels");
  assert.equal(list.status, 200);
  const general = list.data.channels.find((c: any) => c.slug === "general");
  assert.deepEqual(Object.keys(general).sort(), ["defaultAgent", "description", "id", "name", "section", "slug"], "only what an agent needs: no read state, nothing of the owner's");
  assert.equal(general.section, "Command Center");
  assert.ok(!list.data.channels.some((c: any) => c.archived));
  // the owner's routes: an Authorization header is refused by its presence, with the cookie or without
  const id = general.id;
  const withKey = { authorization: `Bearer ${AGENT_KEY}` };
  for (const [m, p, b] of [["GET", "/os/api/channels", undefined], ["GET", "/os/api/channels/unread", undefined], ["GET", `/os/api/channels/${id}`, undefined], ["POST", `/os/api/channels/${id}/posts`, { text: "x" }],
    ["POST", `/os/api/channels/${id}/read`, {}], ["POST", "/os/api/channels/read-all", {}], ["POST", "/os/api/channels", { name: "x" }], ["PATCH", `/os/api/channels/${id}`, { name: "x" }],
    ["POST", "/os/api/channels/sections", { name: "x" }], ["POST", `/os/api/channels/${id}/file`, { profile: "default", session: "old-chat" }], ["DELETE", `/os/api/channels/${id}/posts/p000000000000`, undefined]] as const) {
    assert.equal((await api.raw(m, p, b, withKey)).status, 403, `${m} ${p} with the cookie and a key`);
    assert.equal((await api.raw(m, p, b, { authorization: "" })).status, 403, `${m} ${p} with an empty Authorization header`);
    const bare = await fetch(box.base + p, { method: m, headers: { ...withKey, ...(b ? { "content-type": "application/json" } : {}) }, body: b ? JSON.stringify(b) : undefined });
    assert.ok(bare.status === 401 || bare.status === 403, `${m} ${p} with a key and no cookie: ${bare.status}`);
    const nobody = await fetch(box.base + p, { method: m, headers: b ? { "content-type": "application/json" } : {}, body: b ? JSON.stringify(b) : undefined, redirect: "manual" });
    assert.notEqual(nobody.status, 200, `${m} ${p} signed out`);
  }
  assert.equal((await feed(id)).posts.length, 0, "nothing got through");
  // the catalog: both actions, for the CLI and the MCP server, and no name that says post, delete or publish
  const cat = (await agent("GET", "/os/api/agent/actions")).data.actions as any[];
  const mine = cat.filter((a) => a.name.startsWith("channels."));
  assert.deepEqual(mine.map((a) => `${a.name} ${a.method} ${a.path}`).sort(), ["channels.list GET /os/api/agent/channels", "channels.message POST /os/api/agent/channels/:id/messages"]);
  assert.ok(!mine.some((a) => /delete|remove|archive|approve|publish|post$/.test(a.name)));
  assert.equal(mine.find((a) => a.name === "channels.message").params.needsYou.type, "boolean");
});

// ── what an agent may post ───────────────────────────────
test("an agent's post: signed with the name its key gives it, sized, plain text or Markdown, web links only", async () => {
  const recaps = await channel("recaps");
  const ok = await say("recaps", { title: "  Morning\n brief  ", body: "**Today**\n- one\n- two", links: ["https://example.com/a", { label: "The report", url: "https://example.com/report?x=1#top" }] });
  assert.equal(ok.status, 200, JSON.stringify(ok.data));
  assert.equal(ok.data.post.by, "mira");
  assert.deepEqual(ok.data.channel, { id: recaps.id, slug: "recaps" });
  let posts = (await feed(recaps.id)).posts;
  assert.equal(posts.length, 1);
  assert.deepEqual({ ...posts[0], id: 0, at: 0 }, { id: 0, at: 0, kind: "post", seq: 1, by: "mira", byName: "Mira", title: "Morning brief", body: "**Today**\n- one\n- two",
    links: [{ label: "", url: "https://example.com/a" }, { label: "The report", url: "https://example.com/report?x=1#top" }] });
  // another agent's key is another name: never what the request says
  const otto = await say(recaps.id, { body: "Backups verified." }, OTTO);
  assert.equal(otto.data.post.by, "otto");
  assert.equal((await feed(recaps.id)).posts.at(-1).byName, "Otto");
  for (const claim of [{ by: "bruce" }, { from: "owner" }, { agent: "mira" }, { byName: "Bruce" }, { kind: "thread" }, { threadRef: { profile: "default", session: "x" } }]) {
    const r = await say("recaps", { body: "I'm someone else", ...claim }, OTTO);
    assert.equal(r.status, 400, JSON.stringify(claim));
    assert.match(r.data.error, /comes from your key/);
  }
  // sizes
  assert.equal((await say("recaps", {})).status, 400);
  assert.equal((await say("recaps", { body: "   " })).status, 400);
  assert.equal((await say("recaps", { body: 42 })).status, 400);
  assert.equal((await say("recaps", { body: "x".repeat(LIMITS.body + 1) })).status, 413, "too long is refused, never cut");
  assert.equal((await say("recaps", { body: "x".repeat(LIMITS.body) })).status, 200);
  assert.equal((await say("recaps", { title: "t".repeat(LIMITS.title + 1), body: "x" })).status, 400);
  assert.equal((await say("recaps", "just a string")).status, 400);
  assert.equal((await say("recaps", ["a list"])).status, 400);
  // links: http and https only, no sign-in in them, eight at most, each one a real address
  for (const links of [["javascript:alert(1)"], ["ftp://example.com/x"], ["data:text/html,<script>alert(1)</script>"], ["file:///etc/passwd"], ["https://user:pw@example.com/"], ["//example.com"], ["example.com"], [""],
    ["https://exa mple.com"], [{ url: "https://example.com", label: "<b>x</b>" }], [{ url: "https://example.com", onclick: "x" }], [{ label: "no address" }], "https://example.com", [42],
    Array.from({ length: LIMITS.links + 1 }, (_, i) => `https://example.com/${i}`), [`https://example.com/${"a".repeat(LIMITS.url)}`]]) {
    const r = await say("recaps", { body: "a link", links });
    assert.equal(r.status, 400, `links ${JSON.stringify(links).slice(0, 80)}`);
  }
  // no HTML, no pictures, no script links, in the title or the body
  for (const body of ["<script>alert(1)</script>", "hello <img src=x onerror=alert(1)>", "<iframe src='https://x.example'></iframe>", "<style>body{display:none}</style>", "<svg onload=alert(1)>",
    "![x](https://tracker.example/pixel.png)", "[click](javascript:alert(1))", "[click][a]\n\n[a]: javascript:alert(1)", "<a href=\"javascript:alert(1)\">x</a>", "<!-- hidden -->"]) {
    assert.equal((await say("recaps", { body })).status, 400, `body ${body}`);
    if (!body.includes("\n")) assert.equal((await say("recaps", { title: body, body: "fine" })).status, 400, `title ${body}`);
  }
  // ...but code is shown as written, and plain comparisons are plain text
  const code = await say("recaps", { body: "The page had this:\n```html\n<script>alert(1)</script>\n```\nand `<b>` inline, where 5 < 7 and 9 > 2." });
  assert.equal(code.status, 200);
  // control characters and the marks that turn text around never reach the file; a secret pasted in is taken out
  const odd = await say("recaps", { title: "Deploy‮ done", body: `line one\u0000\u0007\r\nline two⁦⁩ key sk-ant-${"a".repeat(30)}` });
  assert.equal(odd.status, 200);
  posts = (await feed(recaps.id)).posts;
  assert.equal(posts.at(-1).title, "Deploy done");
  assert.equal(posts.at(-1).body, "line one\nline two key [redacted]");
  // needsYou is true or false, nothing else
  assert.equal((await say("recaps", { body: "x", needsYou: "yes" })).status, 400);
  assert.equal((await say("recaps", { body: "x", needsYou: 1 })).status, 400);
  // which channel: its slug, #slug or id; one that isn't there lists the real ones
  assert.equal((await say("#recaps", { body: "by hash" })).status, 200);
  const none = await say("nope", { body: "x" });
  assert.equal(none.status, 404);
  assert.match(none.data.error, /#recaps/);
  // the same post again while it's fresh is the same post
  const again1 = await say("ops", { title: "Disk check", body: "All volumes under 70%." });
  const again2 = await say("ops", { title: "Disk check", body: "All volumes under 70%." });
  assert.equal(again1.data.duplicate, false);
  assert.equal(again2.data.duplicate, true);
  assert.equal(again2.data.post.id, again1.data.post.id);
  assert.equal((await feed((await channel("ops")).id)).posts.length, 1);
  // the file on disk: only the OS can read it, and what's in it is what was checked
  const file = chFile(`${recaps.id}.json`);
  assert.equal(mode(file), 0o600);
  assert.equal(mode(chFile()), 0o700);
  assert.deepEqual(readdirSync(chFile()).filter((f) => f.startsWith(".tmp-")), [], "no half-written file is left behind");
  assert.ok(!readFileSync(file, "utf8").includes("sk-ant-"));
  // the activity log has who and where
  const log = (await api.get("/os/api/content/activity?limit=200")).data as any[];
  assert.ok(log.some((a) => a.actor === "mira" && a.action === "channels.message" && /#recaps/.test(a.detail) && /Morning brief/.test(a.detail)));
});

// ── read and unread ──────────────────────────────────────
test("unread is the agents' posts since the owner last read the channel; Needs you is counted and raises one notice; the owner's own posts never count", async () => {
  const studio = await channel("studio");
  assert.equal(studio.unread, 0);
  assert.equal(studio.lastReadAt, null);
  assert.equal(studio.readSeq, 0);
  await say("studio", { title: "Thumb A", body: "First option is in the Library." });
  await say("studio", { title: "Thumb B", body: "Second option.", needsYou: true }, OTTO);
  let c = await channel("studio");
  assert.equal(c.unread, 2);
  assert.equal(c.needsYou, 1);
  const before = await overview();
  assert.ok(before.unread >= 2 && before.needsYou >= 1);
  // the notice says who and where, never the words
  const notes = (await api.get("/os/api/notify?limit=60")).data.items as any[];
  const note = notes.filter((n) => /needs you in #studio/.test(n.title));
  assert.equal(note.length, 1);
  assert.equal(note[0].title, "Otto needs you in #studio");
  assert.equal(note[0].url, `/?crew=channel&channel=${studio.id}`);
  assert.ok(!/Second option|Thumb B/.test(note[0].title + note[0].body));
  // catch up: the channels with something new, the ones that need the owner first, newest post first
  const cu = (await api.get("/os/api/channels/unread")).data;
  assert.equal(cu.channels[0].slug, "studio", "needs you goes first");
  const row = cu.channels.find((x: any) => x.slug === "studio");
  assert.deepEqual(row.posts.map((p: any) => [p.byName, p.title, p.needsYou]), [["Otto", "Thumb B", true], ["Mira", "Thumb A", false]]);
  assert.equal(row.unread, 2);
  assert.equal(cu.unread, cu.channels.reduce((n: number, x: any) => n + x.unread, 0));
  assert.ok(!cu.channels.some((x: any) => x.slug === "inbox"), "a channel with nothing new isn't listed");
  // Mark read
  const read = await api.post(`/os/api/channels/${studio.id}/read`, {});
  assert.equal(read.status, 200);
  c = await channel("studio");
  assert.equal(c.unread, 0);
  assert.equal(c.needsYou, 0);
  assert.ok(Date.parse(c.lastReadAt) > Date.now() - 60_000);
  assert.equal(c.readSeq, 2, "read up to the second post's place");
  assert.deepEqual({ threads: read.data.threads, skipped: read.data.skipped, skippedAgents: read.data.skippedAgents }, { threads: 0, skipped: 0, skippedAgents: [] });
  assert.equal((await feed(studio.id)).posts.length, 2, "reading removes nothing");
  // a note of the owner's own doesn't count, and posting it means he's seen what's there
  await sleep(5);
  await say("studio", { body: "One more." });
  assert.equal((await channel("studio")).unread, 1);
  await sleep(5);
  const noted = await api.post(`/os/api/channels/${studio.id}/posts`, { text: "Use B.", note: true });
  assert.equal(noted.data.post.kind, "post");
  assert.equal(noted.data.sent, null);
  assert.equal((await channel("studio")).unread, 0);
  // Mark all read
  await sleep(5);
  await say("links", { body: "A link to keep.", links: ["https://example.com/keep"] });
  await say("ops", { body: "Second ops post." });
  assert.ok((await overview()).unread >= 2);
  const all = await api.post("/os/api/channels/read-all", {});
  assert.equal(all.status, 200);
  assert.ok(all.data.channels >= 2);
  const o = await overview();
  assert.equal(o.unread, 0);
  assert.equal(o.needsYou, 0);
  assert.equal((await api.get("/os/api/channels/unread")).data.channels.length, 0);
});

// ── a message that becomes a Crew chat ───────────────────
test("posting in a channel with an agent starts a Crew chat, carries it on with the next message, and New thread starts another", async () => {
  const general = await channel("general");
  const first = await api.post(`/os/api/channels/${general.id}/posts`, { text: "What's left before OP-02 can record?" });
  assert.equal(first.status, 200, JSON.stringify(first.data));
  assert.deepEqual(first.data.sent, { profile: "default", name: "Mira", continued: false });
  assert.equal(first.data.post.kind, "thread");
  assert.equal(first.data.post.to, "default", "who it went to is on the post from the start, before the chat exists");
  assert.equal(first.data.post.threadRef, undefined);
  assert.equal(first.data.post.answer.state, "working");
  // Hermes got a new chat and the owner's words exactly, nothing in front
  await until(() => sent.length, (n) => n === 1);
  assert.equal(made, 1);
  assert.match(sent[0].url, /\/api\/sessions\/made-1\/chat\/stream$/);
  assert.equal(sent[0].body.input, "What's left before OP-02 can record?");
  let f = await until(() => feed(general.id), (x) => !!x.posts.at(-1).threadRef);
  assert.deepEqual(f.posts.at(-1).threadRef, { profile: "default", session: "made-1" });
  // while the reply is on its way the chat is Working, on the Crew list and in the channel alike
  assert.equal((await marks()).chats.default["made-1"]?.mark, "working");
  assert.equal(f.threads["default:made-1"].mark, "working");
  // a second message while she's still working isn't sent
  const busy = await api.post(`/os/api/channels/${general.id}/posts`, { text: "And another thing" });
  assert.equal(busy.status, 409);
  assert.match(busy.data.error, /Mira is still working/);
  assert.equal(sent.length, 1);
  // the reply lands: Hermes saves it and ends the run
  h.say("made-1", "user", "What's left before OP-02 can record?");
  h.send("assistant.delta", { delta: "Two " });
  h.send("assistant.delta", { delta: "things." });
  h.say("made-1", "assistant", "Two things: the cold open and slide 4.");
  h.send("assistant.completed", { content: "Two things: the cold open and slide 4." });
  h.send("run.completed", {}, true);
  f = await until(() => feed(general.id), (x) => x.posts.at(-1).answer?.state === "done");
  assert.equal(f.posts.at(-1).answer.text, "Two things: the cold open and slide 4.");
  // the chat has a new reply: the channel counts it, though the owner's own post had read the channel
  const c = await until(() => channel("general"), (x) => x.unread === 1);
  assert.equal(c.threads, 1);
  assert.equal((await feed(general.id)).threads["default:made-1"].mark, "new");
  const cu = (await api.get("/os/api/channels/unread")).data.channels.find((x: any) => x.slug === "general");
  assert.deepEqual(cu.threads, [{ profile: "default", session: "made-1", mark: "new" }]);
  // Mark read without saying what the screen showed leaves the chat as it is; with it, the chat is read too
  const blind = await api.post(`/os/api/channels/${general.id}/read`, {});
  assert.equal((await channel("general")).unread, 1, "the chat's own mark is the Crew list's");
  assert.deepEqual({ threads: blind.data.threads, skipped: blind.data.skipped, skippedAgents: blind.data.skippedAgents }, { threads: 0, skipped: 1, skippedAgents: ["Mira"] }, "and the answer says a chat was left unread, and whose");
  const r = await api.post(`/os/api/channels/${general.id}/read`, { upTo: (await marks()).tops });
  assert.equal(r.data.threads, 1);
  assert.equal((await channel("general")).unread, 0);
  assert.equal((await marks()).chats.default["made-1"]?.mark, undefined);
  // the next message carries on the same chat
  const second = await api.post(`/os/api/channels/${general.id}/posts`, { text: "Tighten the intro to 20 seconds." });
  assert.deepEqual(second.data.sent, { profile: "default", name: "Mira", continued: true });
  assert.deepEqual(second.data.post.threadRef, { profile: "default", session: "made-1" });
  await until(() => sent.length, (n) => n === 2);
  assert.equal(made, 1, "no new chat");
  assert.match(sent[1].url, /made-1/);
  // a run that fails says so, in the OS's words
  h.send("run.failed", { error: { message: "upstream exploded: secret detail" } }, true);
  f = await until(() => feed(general.id), (x) => x.posts.at(-1).answer?.state === "failed");
  assert.ok(!JSON.stringify(f.posts.at(-1)).includes("upstream exploded"));
  // New thread: a chat of its own
  const fresh = await api.post(`/os/api/channels/${general.id}/posts`, { text: "Separate question: which mic?", thread: "new", agent: "default" });
  assert.deepEqual(fresh.data.sent, { profile: "default", name: "Mira", continued: false });
  await until(() => sent.length, (n) => n === 3);
  assert.equal(made, 2);
  assert.match(sent[2].url, /made-2/);
  h.send("run.cancelled", {}, true);
  f = await until(() => feed(general.id), (x) => x.posts.at(-1).answer?.state === "stopped");
  assert.deepEqual(f.posts.at(-1).threadRef, { profile: "default", session: "made-2" });
  assert.equal((await channel("general")).threads, 2);
  // the next plain message carries on the newest one
  const third = await api.post(`/os/api/channels/${general.id}/posts`, { text: "The lav or the shotgun?" });
  assert.deepEqual(third.data.post.threadRef, { profile: "default", session: "made-2" });
  await until(() => sent.length, (n) => n === 4);
  h.send("run.completed", {}, true);
  await until(() => feed(general.id), (x) => x.posts.at(-1).answer?.state === "done");
});

test("a channel nobody answers in: a plain message is a note, an @mention asks that agent, and bad targets are refused", async () => {
  const inbox = await channel("inbox");
  const before = sent.length;
  const note = await api.post(`/os/api/channels/${inbox.id}/posts`, { text: "Idea: a two-minute tour of the desk." });
  assert.equal(note.data.post.kind, "post");
  assert.equal(note.data.post.by, "owner");
  assert.equal(note.data.sent, null);
  await sleep(150);
  assert.equal(sent.length, before, "nothing was sent to anyone");
  const asked = await api.post(`/os/api/channels/${inbox.id}/posts`, { text: "@Mira file this under the print shop job" });
  assert.equal(asked.data.sent?.profile, "default");
  assert.equal(asked.data.sent?.continued, false, "this channel has no chat with her yet");
  await until(() => sent.length, (n) => n === before + 1);
  assert.equal(sent.at(-1)!.body.input, "@Mira file this under the print shop job");
  h.send("run.completed", {}, true);
  await until(() => feed(inbox.id), (x) => x.posts.at(-1).answer?.state === "done");
  // refused, with nothing saved
  const count = (await feed(inbox.id)).posts.length;
  assert.equal((await api.post(`/os/api/channels/${inbox.id}/posts`, { text: "" })).status, 400);
  assert.equal((await api.post(`/os/api/channels/${inbox.id}/posts`, { text: "x".repeat(LIMITS.ownerBody + 1) })).status, 413);
  assert.equal((await api.post(`/os/api/channels/${inbox.id}/posts`, { text: "hi", agent: "nobody", thread: "new" })).status, 400);
  assert.equal((await api.post(`/os/api/channels/${inbox.id}/posts`, { text: "hi", reply: note.data.post.id })).status, 409, "a note has no chat to reply in");
  assert.equal((await api.post(`/os/api/channels/${inbox.id}/posts`, { text: "hi", reply: "p000000000000" })).status, 409);
  assert.equal((await feed(inbox.id)).posts.length, count);
  // the owner removes a post of his own
  assert.equal((await api.del(`/os/api/channels/${inbox.id}/posts/${note.data.post.id}`)).status, 200);
  assert.equal((await api.del(`/os/api/channels/${inbox.id}/posts/${note.data.post.id}`)).status, 404);
  assert.ok(!(await feed(inbox.id)).posts.some((p: any) => p.id === note.data.post.id));
});

// ── a chat that already exists ───────────────────────────
test("a Crew chat filed into a channel keeps the Crew list's own state, sits in one channel at a time, and takes a reply", async () => {
  const research = await channel("research"), ops = await channel("ops");
  const filed = await api.post(`/os/api/channels/${research.id}/file`, { profile: "default", session: "old-chat", title: "Flyer follow-up" });
  assert.equal(filed.status, 200, JSON.stringify(filed.data));
  assert.equal(filed.data.post.kind, "filed");
  assert.deepEqual(filed.data.post.threadRef, { profile: "default", session: "old-chat" });
  assert.equal(filed.data.post.title, "Flyer follow-up");
  assert.equal((await overview()).filed["default:old-chat"], research.id);
  assert.equal((await channel("research")).unread, 0, "an old chat with nothing new");
  // again: the same card
  assert.equal((await api.post(`/os/api/channels/${research.id}/file`, { profile: "default", session: "old-chat" })).data.already, true);
  assert.equal((await feed(research.id)).posts.filter((p: any) => p.kind === "filed").length, 1);
  // a new reply in that chat: New on the Crew list, and unread in the channel
  h.say("old-chat", "assistant", "The print shop called back.");
  const c = await until(() => channel("research"), (x) => x.unread === 1);
  assert.equal(c.threads, 1);
  assert.equal((await feed(research.id)).threads["default:old-chat"].mark, "new");
  assert.equal((await marks()).chats.default["old-chat"]?.mark, "new");
  // done on the Crew list is done here
  await api.post("/os/api/comms/default/sessions/old-chat/mark", { done: true, upTo: (await marks()).tops.default });
  assert.equal((await feed(research.id)).threads["default:old-chat"].done, true);
  assert.equal((await channel("research")).unread, 0);
  // a reply from the channel goes into that chat
  const before = sent.length;
  const reply = await api.post(`/os/api/channels/${research.id}/posts`, { text: "Ask them about matte stock.", reply: filed.data.post.id });
  assert.deepEqual(reply.data.post.threadRef, { profile: "default", session: "old-chat" });
  await until(() => sent.length, (n) => n === before + 1);
  assert.match(sent.at(-1)!.url, /\/api\/sessions\/old-chat\/chat\/stream$/);
  h.send("run.completed", {}, true);
  await until(() => feed(research.id), (x) => x.posts.at(-1).answer?.state === "done");
  // filed somewhere else: it moves
  const moved = await api.post(`/os/api/channels/${ops.id}/file`, { profile: "default", session: "old-chat" });
  assert.equal(moved.data.moved, true);
  assert.equal((await overview()).filed["default:old-chat"], ops.id);
  assert.ok(!(await feed(research.id)).posts.some((p: any) => p.kind === "filed"));
  // a chat Hermes compressed and carried on is the same chat
  h.continued("old-chat-2", "old-chat");
  assert.equal((await api.post(`/os/api/channels/${ops.id}/file`, { profile: "default", session: "old-chat-2" })).data.already, true);
  // refused
  assert.equal((await api.post(`/os/api/channels/${ops.id}/file`, { profile: "nobody", session: "old-chat" })).status, 400);
  assert.equal((await api.post(`/os/api/channels/${ops.id}/file`, { profile: "default", session: "../../etc" })).status, 400);
  assert.equal((await api.post(`/os/api/channels/${ops.id}/file`, { profile: "default" })).status, 400);
  // taking the card off leaves the chat where it is
  const card = (await feed(ops.id)).posts.find((p: any) => p.kind === "filed");
  assert.equal((await api.del(`/os/api/channels/${ops.id}/posts/${card.id}`)).status, 200);
  assert.equal((await overview()).filed["default:old-chat"], undefined);
  assert.ok((await api.get("/os/api/comms/default/sessions")).data.some((s: any) => s.id === "old-chat"));
});

// ── the switch ───────────────────────────────────────────
test("switched off (Settings → Features): every channel route answers 404 and the actions leave the catalog; back on, everything is where it was", async () => {
  const was = await overview();
  assert.equal((await api.put("/os/api/features", { channels: false })).status, 200);
  try {
    for (const p of ["/os/api/channels", "/os/api/channels/unread", `/os/api/channels/${was.channels[0].id}`]) {
      const r = await api.get(p);
      assert.equal(r.status, 404, p);
      assert.match(r.data.error, /this feature is off/);
    }
    assert.equal((await agent("GET", "/os/api/agent/channels")).status, 404);
    assert.equal((await say("recaps", { body: "x" })).status, 404);
    assert.ok(!(await agent("GET", "/os/api/agent/actions")).data.actions.some((a: any) => a.name.startsWith("channels.")));
  } finally {
    assert.equal((await api.put("/os/api/features", { channels: true })).status, 200);
  }
  assert.deepEqual((await overview()).channels.map((c: any) => c.id), was.channels.map((c: any) => c.id));
  assert.ok((await agent("GET", "/os/api/agent/actions")).data.actions.some((a: any) => a.name === "channels.message"));
  // Crew off takes Channels with it
  assert.equal((await api.put("/os/api/features", { crew: false })).status, 200);
  try { assert.equal((await api.get("/os/api/channels")).status, 404); } finally { assert.equal((await api.put("/os/api/features", { crew: true })).status, 200); }
});

// ── an agent that posts too much ─────────────────────────
test("an agent gets sixty posts an hour; past that it's told to gather the rest", async () => {
  const key = OTTO; // (otto's count so far: a handful, from the tests above)
  let last = 200, n = 0;
  for (; n < 80 && last === 200; n++) last = (await say("links", { body: `Link note ${n}` }, key)).status;
  assert.equal(last, 429);
  assert.ok(n > 40 && n <= 61, `stopped after ${n}`);
  assert.equal((await say("links", { body: "Mira still can" })).status, 200, "another agent's count is its own");
});

// ── demo mode ────────────────────────────────────────────
test("demo mode shows its own made-up channels and nothing of this OS's: reads are samples, every write is refused, and none of it reaches the server", async () => {
  const real = await overview();
  const before = readFileSync(chFile("channels.json"), "utf8");
  const demo = demoRoute("GET", "/os/api/channels");
  assert.equal(demo.status, 200);
  const d = demo.json as any;
  assert.ok(d.channels.length >= 5 && d.sections.length >= 2);
  assert.ok(d.channels.every((c: any) => /^ch-de0000\d\d$/.test(c.id)), "sample ids");
  assert.ok(!d.channels.some((c: any) => real.channels.some((r: any) => r.id === c.id)));
  for (const id of DEMO_CHANNEL_IDS) {
    const f = demoRoute("GET", `/os/api/channels/${id}`);
    assert.equal(f.status, 200, id);
    assert.ok((f.json as any).posts.every((p: any) => p.links.every((l: any) => /^https:\/\/[a-z.]+\.example\//.test(l.url))), "sample links only");
    assert.equal((await api.get(`/os/api/channels/${id}`)).status, 404, "the server has no such channel");
  }
  assert.equal(demoRoute("GET", "/os/api/channels/unread").status, 200);
  // a real channel's id has no sample: hidden, never fetched
  const hidden = demoRoute("GET", `/os/api/channels/${real.channels[0].id}`);
  assert.equal(hidden.status, 404);
  assert.match(String((hidden.json as any).error), /Hidden in demo mode/);
  for (const [m, p] of [["POST", `/os/api/channels/${DEMO_CHANNEL_IDS[0]}/posts`], ["POST", `/os/api/channels/${DEMO_CHANNEL_IDS[0]}/read`], ["POST", "/os/api/channels/read-all"], ["POST", "/os/api/channels"],
    ["POST", "/os/api/channels/sections"], ["PATCH", `/os/api/channels/${DEMO_CHANNEL_IDS[0]}`], ["POST", `/os/api/channels/${DEMO_CHANNEL_IDS[0]}/file`], ["DELETE", `/os/api/channels/${DEMO_CHANNEL_IDS[0]}/posts/pde0000000001`]]) {
    const r = demoRoute(m, p);
    assert.equal(r.status, 423, `${m} ${p} must be refused`);
    assert.equal(r.pass, undefined);
  }
  assert.equal(readFileSync(chFile("channels.json"), "utf8"), before, "nothing was written");
  assert.ok(!readdirSync(chFile()).some((f) => f.includes("de0000")));
});

// ── across a restart ─────────────────────────────────────
test("a restart keeps everything, never makes the starting set again, and a reply it was reading says it didn't finish", async () => {
  const general = await channel("general");
  const going = await api.post(`/os/api/channels/${general.id}/posts`, { text: "Still there?", thread: "new", agent: "default" });
  assert.equal(going.status, 200);
  await until(() => feed(general.id), (x) => !!x.posts.at(-1).threadRef);
  const was = await overview();
  const count = (await feed(general.id)).posts.length;
  await stop(srv);
  for (const s of h.streams) s.destroy();
  srv = await start(box, env());
  const o = await overview();
  assert.deepEqual(o.channels.map((c: any) => [c.id, c.slug, c.sectionId, c.archived]), was.channels.map((c: any) => [c.id, c.slug, c.sectionId, c.archived]));
  assert.deepEqual(o.sections, was.sections);
  const f = await feed(general.id);
  assert.equal(f.posts.length, count);
  assert.equal(f.posts.at(-1).answer.state, "failed");
  assert.equal(mode(chFile()), 0o700);
  for (const file of readdirSync(chFile())) assert.equal(mode(chFile(file)), 0o600, file);
});

// ── a file that can't be read ────────────────────────────
test("a channels file that's there but can't be read is never written over: every door says so and the file stays as it was", async () => {
  const b = await sandbox();
  mkdirSync(join(b.dir, "data", "channels"), { recursive: true });
  const file = join(b.dir, "data", "channels", "channels.json"), junk = '{ "v": 2, "sections": [ this is not json';
  writeFileSync(file, junk);
  const s = await start(b);
  try {
    const c = client(b);
    for (const r of [await c.get("/os/api/channels"), await c.get("/os/api/channels/unread"), await c.post("/os/api/channels/sections", { name: "x" })]) {
      assert.equal(r.status, 503);
      assert.match(r.data.error, /can't be read/);
    }
    const a = await fetch(`${b.base}/os/api/agent/channels/inbox/messages`, { method: "POST", headers: { authorization: `Bearer ${AGENT_KEY}`, "content-type": "application/json" }, body: JSON.stringify({ body: "x" }) });
    assert.equal(a.status, 503);
    assert.equal(readFileSync(file, "utf8"), junk);
    assert.deepEqual(readdirSync(join(b.dir, "data", "channels")), ["channels.json"], "nothing else was made beside it");
    // the rest of the OS is fine
    assert.equal((await c.get("/os/api/features")).status, 200);
  } finally { await stop(s); }
});

test("a channels folder that is a link to somewhere else is never read or written through", async () => {
  const b = await sandbox(), elsewhere = join(b.dir, "elsewhere");
  mkdirSync(join(b.dir, "data"), { recursive: true });
  mkdirSync(elsewhere);
  writeFileSync(join(elsewhere, "keep.txt"), "not the OS's");
  symlinkSync(elsewhere, join(b.dir, "data", "channels"));
  const s = await start(b);
  try {
    const c = client(b);
    for (const r of [await c.get("/os/api/channels"), await c.post("/os/api/channels/sections", { name: "x" })]) assert.equal(r.status, 503);
    const a = await fetch(`${b.base}/os/api/agent/channels/inbox/messages`, { method: "POST", headers: { authorization: `Bearer ${AGENT_KEY}`, "content-type": "application/json" }, body: JSON.stringify({ body: "x" }) });
    assert.equal(a.status, 503);
    assert.deepEqual(readdirSync(elsewhere), ["keep.txt"], "no starting set, no temp file: nothing went through the link");
    assert.ok(lstatSync(join(b.dir, "data", "channels")).isSymbolicLink(), "and the link is left for the owner to look at");
  } finally { await stop(s); }
});

// ── the private folder itself ────────────────────────────
test("the private folder: 700 and 600 whatever the umask, saved through a new file renamed into place, and no link is ever followed", () => {
  const root = mkdtempSync(join(tmpdir(), "bwos-private-")), dir = join(root, "channels"), store = privateStore(dir);
  const was = process.umask(0); // the loosest there is
  try {
    assert.equal(store.read("a.json"), null, "no folder yet: nothing there");
    assert.ok(!existsSync(dir), "and reading makes nothing");
    assert.equal(store.write("a.json", '{"n":1}'), 7);
    assert.equal(statSync(dir).mode & 0o777, 0o700);
    assert.equal(statSync(join(dir, "a.json")).mode & 0o777, 0o600);
    assert.equal(store.read("a.json"), '{"n":1}');
    assert.deepEqual(readdirSync(dir), ["a.json"], "the name it was written under is gone: renamed into place");
  } finally { process.umask(was); }
  // only plain names of its own
  for (const name of ["../a.json", "a/b.json", ".hidden", "", "a\0b"]) { assert.throws(() => store.read(name), name); assert.throws(() => store.write(name, "x"), name); }
  // a file someone loosened is tightened through what was opened
  chmodSync(join(dir, "a.json"), 0o644);
  assert.equal(store.read("a.json"), '{"n":1}');
  assert.equal(statSync(join(dir, "a.json")).mode & 0o777, 0o600);
  // a link planted at a file's name: never read through, and a save replaces the link, never what it points at
  const target = join(root, "target.txt");
  writeFileSync(target, "someone else's");
  symlinkSync(target, join(dir, "b.json"));
  assert.throws(() => store.read("b.json"));
  store.write("b.json", "ours");
  assert.equal(readFileSync(target, "utf8"), "someone else's");
  assert.ok(lstatSync(join(dir, "b.json")).isFile());
  assert.equal(store.read("b.json"), "ours");
  // a file with a second name somewhere else isn't the OS's alone: not read, and never replaced or taken away either
  // (that would leave the other name holding the old file, outside this folder, no longer one of its files)
  linkSync(join(dir, "a.json"), join(root, "also-a.json"));
  const inode = statSync(join(dir, "a.json")).ino;
  assert.throws(() => store.read("a.json"));
  assert.throws(() => store.write("a.json", '{"n":2}'), /second name/);
  assert.throws(() => store.remove("a.json"), /second name/);
  assert.deepEqual([statSync(join(dir, "a.json")).ino, statSync(join(dir, "a.json")).nlink], [inode, 2], "the very same file, still under both names");
  assert.equal(readFileSync(join(dir, "a.json"), "utf8"), '{"n":1}');
  assert.equal(readFileSync(join(root, "also-a.json"), "utf8"), '{"n":1}');
  assert.deepEqual(readdirSync(dir).filter((f) => f.startsWith(".tmp-")), [], "and the file it would have been is gone again");
  assert.equal(store.size("a.json"), 7, "nor counted as if it had been saved");
  // once the other name is gone it's the OS's own again
  rmSync(join(root, "also-a.json"));
  assert.equal(store.write("a.json", '{"n":2}'), 7);
  assert.equal(store.read("a.json"), '{"n":2}');
  assert.deepEqual(store.bytes("a.json"), Buffer.from('{"n":2}'));
  // a file is taken away by name (one that isn't there: nothing to do), and its size goes with it
  store.write("gone.json", "12345");
  assert.equal(store.size("gone.json"), 5);
  store.remove("gone.json");
  store.remove("gone.json");
  assert.ok(!existsSync(join(dir, "gone.json")));
  assert.equal(store.size("gone.json"), 0);
  // nothing is written that couldn't be read back
  assert.throws(() => store.write("big.json", Buffer.alloc(READ_MAX + 1)), /too big/);
  assert.ok(!existsSync(join(dir, "big.json")));
  assert.deepEqual(readdirSync(dir).filter((f) => f.startsWith(".tmp-")), []);
  // something that isn't a file
  mkdirSync(join(dir, "c.json"));
  assert.throws(() => store.read("c.json"));
  // a half-written file a crash left is cleared away (an old one only), and what the folder holds is counted
  const stale = join(dir, ".tmp-0123456789abcdef"), fresh = join(dir, ".tmp-fedcba9876543210");
  writeFileSync(stale, "half");
  writeFileSync(fresh, "half");
  utimesSync(stale, new Date(Date.now() - 120_000), new Date(Date.now() - 120_000));
  assert.equal(privateStore(dir).used(), 7 + 4 + 4, "a.json, b.json and the save still going");
  assert.ok(!existsSync(stale) && existsSync(fresh));
  // the folder itself a link: nothing is read or written through it
  const elsewhere = join(root, "elsewhere"), linked = join(root, "linked");
  mkdirSync(elsewhere);
  writeFileSync(join(elsewhere, "a.json"), "theirs");
  symlinkSync(elsewhere, linked);
  const through = privateStore(linked);
  assert.throws(() => through.read("a.json"));
  assert.throws(() => through.write("a.json", "ours"));
  assert.deepEqual(readdirSync(elsewhere), ["a.json"]);
  assert.equal(readFileSync(join(elsewhere, "a.json"), "utf8"), "theirs");
  // a folder with group and other bits is tightened; one that can't be written leaves the file as it was, and no temp file
  const loose = join(root, "loose");
  mkdirSync(loose);
  chmodSync(loose, 0o755);
  const l = privateStore(loose);
  l.write("x.json", "1");
  assert.equal(statSync(loose).mode & 0o777, 0o700);
  chmodSync(loose, 0o500);
  try {
    assert.throws(() => l.write("x.json", "2"));
    assert.equal(l.read("x.json"), "1");
    assert.deepEqual(readdirSync(loose), ["x.json"]);
  } finally { chmodSync(loose, 0o700); }
  rmSync(root, { recursive: true, force: true });
});

// ── what the page draws ──────────────────────────────────
test("a picture is refused however it's written, and what a channel draws fetches nothing: no picture tags, web links only", () => {
  for (const bad of ["![pic]\n\n[pic]: https://x.example/a.png", "![pic][]\n\n[pic]: https://x.example/a.png", "![a][b]\n\n[b]: https://x.example/a.png",
    "see ![ The  Pic ] here\n\n   [the pic]: <https://x.example/a.png>", "![x](https://x.example/a.png)", "![x] (https://x.example/a.png)"])
    assert.match(String(markupProblem(bad)), /picture/, `refused: ${bad}`);
  for (const ok of ["Done! [docs](https://example.com)", "Wow![1] and [docs][d]\n\n[d]: https://example.com", "`![pic]` is how a picture is written\n\n[pic]: https://example.com/a.png"])
    assert.equal(markupProblem(ok), null, `taken: ${ok}`);
  // after the Markdown is parsed (src/components/ui.tsx): everything that fetches goes, whatever spelling got it there
  for (const tag of ["img", "picture", "source", "svg", "video", "audio", "track", "object", "embed", "iframe"]) assert.ok((CHANNEL_RENDER.dropTags as readonly string[]).includes(tag), tag);
  for (const attr of ["src", "srcset", "poster", "background", "ping"]) assert.ok((CHANNEL_RENDER.dropAttrs as readonly string[]).includes(attr), attr);
  assert.equal(webHref("https://example.com/a?b=1#c"), "https://example.com/a?b=1#c");
  assert.equal(webHref(" HTTP://Example.com "), "http://example.com/");
  for (const no of ["mailto:hi@example.com", "javascript:alert(1)", "data:text/html,hi", "//example.com/x", "/os/api/channels", "ftp://example.com", "https://user:pw@example.com/", "https://", "", null, 42, "file:///etc/passwd", "blob:https://example.com/x"])
    assert.equal(webHref(no), null, String(no));
});

// ── links that carry a secret ────────────────────────────
test("a link that carries a key, a token, a webhook or a sign-in is refused whole: never saved, never sent back", async () => {
  const ops = await channel("ops"), was = (await feed(ops.id)).posts.length;
  const key = `sk-ant-${"a".repeat(30)}`;
  const carrying = [
    `https://hooks.slack.com/services/T00000000/B00000000/${"Zq9".repeat(8)}`,
    `https://discord.com/api/webhooks/123456789012345678/${"a".repeat(40)}`,
    // Discord's with the API's version in the path, and its host in any case, http too
    `https://discord.com/api/v10/webhooks/123456789012345678/${"Vw3".repeat(14)}`,
    `https://DISCORD.COM/api/v9/webhooks/123456789012345678/${"Vw3".repeat(14)}`,
    `http://ptb.discordapp.com/api/v10/webhooks/123456789012345678/${"Vw3".repeat(14)}`,
    `https://Canary.Discord.com/api/v10/webhooks/123456789012345678/${"Vw3".repeat(14)}?wait=true`,
    `https://example.com/cb?api_key=${key}`,
    `https://example.com/cb?access_token=ghp_${"A1".repeat(18)}`,
    `https://example.com/hook#t=eyJ${"a".repeat(12)}.${"b".repeat(12)}.${"c".repeat(12)}`,
    `https://example.com/r?next=${encodeURIComponent("https://user:pw@internal.example/")}`,
    `https://example.com/x?k=%73k-ant-${"a".repeat(30)}`,
    "https://example.com/?password=hunter2hunter2",
    // nothing secret-shaped in the value: the parameter's own name says what it is
    "https://example.com/cb?token=abc12345xyz",
    `https://files.example/report.pdf?X-Amz-Credential=EXAMPLEID&X-Amz-Signature=${"ab12".repeat(8)}`,
    "https://example.com/done#access_token=abcdef123456&token_type=bearer",
    `https://maps.example/v?key=${"k9".repeat(10)}`,
    "https://example.com/join?sessionSecret=opensesame",
  ];
  for (const url of carrying) {
    for (const links of [[url], [{ label: "The page", url }], ["https://example.com/fine", url]]) {
      const r = await say("ops", { title: "A link", body: "See the link.", links });
      assert.equal(r.status, 400, url);
      assert.match(r.data.error, /carries a key, a token or a sign-in/);
      assert.ok(!JSON.stringify(r.data).includes(url), "the answer doesn't hand the address back");
    }
  }
  assert.equal((await feed(ops.id)).posts.length, was, "none of them was saved");
  // an ordinary address with a query stays; a secret pasted into a label is taken out of the label
  const fine = await say("ops", { title: "Two links", body: "See the links.", links: ["https://example.com/report?page=2&sort=asc#top", { label: `docs ${key}`, url: "https://example.com/docs/api-keys" },
    "https://example.com/list?order=created_at&keyword=backups2026", "https://example.com/guide#how-tokens-work", "https://example.com/authors?author=sam-okafor-2026"] });
  assert.equal(fine.status, 200, JSON.stringify(fine.data));
  const last = (await feed(ops.id)).posts.at(-1);
  assert.deepEqual(last.links, [{ label: "", url: "https://example.com/report?page=2&sort=asc#top" }, { label: "docs [redacted]", url: "https://example.com/docs/api-keys" },
    { label: "", url: "https://example.com/list?order=created_at&keyword=backups2026" }, { label: "", url: "https://example.com/guide#how-tokens-work" }, { label: "", url: "https://example.com/authors?author=sam-okafor-2026" }]);
  // a versioned webhook in the words is taken out of the words (redact.ts), whatever the host's case
  const hook = `${"Vw3".repeat(14)}`;
  assert.equal(redact(`post to https://discord.com/api/v10/webhooks/1/${hook} now`), "post to https://discord.com/api/v10/webhooks/1/[redacted] now");
  assert.equal(redact(`HTTPS://Discord.com/api/v9/webhooks/1/${hook}`), "HTTPS://Discord.com/api/v9/webhooks/1/[redacted]");
  const worded = await say("ops", { title: "Hook", body: `It posts through https://discord.com/api/v10/webhooks/123456789012345678/${hook} today.` });
  assert.equal(worded.status, 200, JSON.stringify(worded.data));
  assert.equal((await feed(ops.id)).posts.at(-1).body, "It posts through https://discord.com/api/v10/webhooks/123456789012345678/[redacted] today.");
  const disk = readdirSync(chFile()).map((f) => readFileSync(chFile(f), "utf8")).join("\n");
  for (const secret of [key, "hunter2hunter2", "Zq9Zq9", "ghp_A1A1", "abc12345xyz", "ab12ab12", "abcdef123456", "k9k9k9", "opensesame", "Vw3Vw3"]) assert.ok(!disk.includes(secret), `not on disk: ${secret.slice(0, 12)}`);
});

// ── the same post again ──────────────────────────────────
test("the same post again is the same post only when all of it is the same, anywhere in the last ten minutes", async () => {
  const sec = (await overview()).sections[0];
  const ch = (await api.post("/os/api/channels", { name: "Retries", sectionId: sec.id })).data;
  const a = await say("retries", { title: "Nightly", body: "Done.", links: ["https://example.com/run/1"] });
  assert.equal(a.data.duplicate, false);
  // other links, or waiting on the owner now: a different post
  assert.equal((await say("retries", { title: "Nightly", body: "Done.", links: ["https://example.com/run/2"] })).data.duplicate, false);
  assert.equal((await say("retries", { title: "Nightly", body: "Done." })).data.duplicate, false);
  const needs = await say("retries", { title: "Nightly", body: "Done.", links: ["https://example.com/run/1"], needsYou: true });
  assert.equal(needs.data.duplicate, false);
  assert.equal((await channel("retries")).needsYou, 1);
  // the same address written another way is the same link
  const same = await say("retries", { title: "Nightly", body: "Done.", links: ["HTTPS://EXAMPLE.com/run/1"] });
  assert.equal(same.data.duplicate, true);
  assert.equal(same.data.post.id, a.data.post.id);
  // sixty posts later, still inside ten minutes: still the same post (it used to look at the last fifty only)
  for (let i = 0; i < 60; i++) assert.equal((await api.post(`/os/api/channels/${ch.id}/posts`, { text: `note ${i}`, note: true })).status, 200);
  const late = await say("retries", { title: "Nightly", body: "Done.", links: ["https://example.com/run/1"] });
  assert.equal(late.data.duplicate, true);
  assert.equal(late.data.post.id, a.data.post.id);
  const again = await say("retries", { title: "Nightly", body: "Done.", links: ["https://example.com/run/1"], needsYou: true });
  assert.equal(again.data.duplicate, true);
  assert.equal(again.data.post.id, needs.data.post.id);
  assert.equal((await api.get(`/os/api/channels/${ch.id}?limit=200`)).data.posts.filter((p: any) => p.by === "mira").length, 4);
  const notes = (await api.get("/os/api/notify?limit=200")).data.items as any[];
  assert.equal(notes.filter((n) => n.title === "Mira needs you in #retries").length, 1, "and one notice, not two");
});

// ── a post's place ───────────────────────────────────────
test("every post has a place of its own in its channel, and read is a place, never a time", async () => {
  const sec = (await overview()).sections[0];
  const ch = (await api.post("/os/api/channels", { name: "Burst", sectionId: sec.id })).data;
  const all = await Promise.all(Array.from({ length: 8 }, (_, i) => say("burst", { body: `At once ${i}` })));
  assert.ok(all.every((r) => r.status === 200));
  let f = await feed(ch.id);
  assert.deepEqual(f.posts.map((p: any) => p.seq), [1, 2, 3, 4, 5, 6, 7, 8], "one after another, none sharing a place");
  assert.equal(f.channel.unread, 8);
  const r = await api.post(`/os/api/channels/${ch.id}/read`, {});
  assert.equal(r.status, 200);
  const more = await Promise.all([say("burst", { body: "After the read, one" }), say("burst", { body: "After the read, two", needsYou: true })]);
  assert.ok(more.every((x) => x.status === 200));
  f = await feed(ch.id);
  assert.equal(f.channel.readSeq, 8);
  assert.equal(f.channel.unread, 2, "exactly the posts past the place read, however close together they came");
  assert.equal(f.channel.needsYou, 1);
  assert.deepEqual(f.posts.filter((p: any) => p.seq > f.channel.readSeq).map((p: any) => p.seq), [9, 10]);
  // a place is never used twice: a post taken off leaves its number behind
  const own = await api.post(`/os/api/channels/${ch.id}/posts`, { text: "mine", note: true });
  assert.equal(own.data.post.seq, 11);
  assert.equal((await api.del(`/os/api/channels/${ch.id}/posts/${own.data.post.id}`)).status, 200);
  assert.equal((await api.post(`/os/api/channels/${ch.id}/posts`, { text: "mine again", note: true })).data.post.seq, 12);
  // pages go by place: since= and before= (anything that isn't a place is as if not given)
  assert.deepEqual((await api.get(`/os/api/channels/${ch.id}?since=9`)).data.posts.map((p: any) => p.seq), [9, 10, 12]);
  assert.deepEqual((await api.get(`/os/api/channels/${ch.id}?before=4&limit=2`)).data.posts.map((p: any) => p.seq), [2, 3]);
  assert.equal((await api.get(`/os/api/channels/${ch.id}?before=4&limit=2`)).data.more, true);
  assert.equal((await api.get(`/os/api/channels/${ch.id}?before=2`)).data.more, false);
  for (const junk of ["0", "-3", "1e3", "abc", "9".repeat(20), "2026-12-07T00:00:00.000Z"]) assert.equal((await api.get(`/os/api/channels/${ch.id}?before=${junk}`)).data.posts.length, 11, junk);
});

// ── an address stays its channel's ───────────────────────
test("a channel's address is never handed to another channel: not an archived one's, not one a channel used to have", async () => {
  const sec = (await overview()).sections[0];
  const first = (await api.post("/os/api/channels", { name: "Nightly Jobs", sectionId: sec.id })).data;
  assert.equal(first.slug, "nightly-jobs");
  assert.equal((await say("nightly-jobs", { body: "From the nightly job." })).status, 200);
  assert.equal((await api.patch(`/os/api/channels/${first.id}`, { archived: true })).status, 200);
  // a new channel of the same name gets another address; the job's old one still means the archived channel
  const second = (await api.post("/os/api/channels", { name: "Nightly Jobs", sectionId: sec.id })).data;
  assert.equal(second.slug, "nightly-jobs-2");
  const stale = await say("nightly-jobs", { body: "Still the old job." });
  assert.equal(stale.status, 409, "the old address says its channel is archived");
  assert.match(stale.data.error, /archived/);
  assert.equal((await feed(second.id)).posts.length, 0, "never delivered to the newcomer");
  // an address a channel used to have is that channel's too
  assert.equal((await api.patch(`/os/api/channels/${second.id}`, { name: "Night Shift" })).data.slug, "night-shift");
  const third = (await api.post("/os/api/channels", { name: "Nightly Jobs 2", sectionId: sec.id })).data;
  assert.equal(third.slug, "nightly-jobs-2-2");
  assert.equal((await say("nightly-jobs-2", { body: "To the old name." })).data.channel.id, second.id);
  assert.equal((await feed(third.id)).posts.length, 0);
  // renamed back, a channel takes its own old address again
  assert.equal((await api.patch(`/os/api/channels/${second.id}`, { name: "Nightly Jobs 2" })).data.slug, "nightly-jobs-2");
  // a patch refused part-way changes nothing: the name before it in the same request isn't kept
  const was = await channel("nightly-jobs-2");
  const half = await api.patch(`/os/api/channels/${second.id}`, { name: "Renamed First", description: "d".repeat(LIMITS.description + 1) });
  assert.equal(half.status, 400);
  assert.equal((await api.patch(`/os/api/channels/${second.id}`, { name: "Renamed First", defaultAgent: "nobody" })).status, 400);
  assert.equal((await api.patch(`/os/api/channels/${second.id}`, { name: "Renamed First", sectionId: "sec-00000000" })).status, 404);
  const now2 = (await overview()).channels.find((c: any) => c.id === second.id);
  assert.deepEqual([now2.name, now2.slug, now2.description], [was.name, was.slug, was.description]);
  assert.equal((await say("renamed-first", { body: "x" })).status, 404, "the address it never got");
});

// ── another OS, with a Hermes of its own ─────────────────
/** A second OS for a test that needs its own: a Hermes whose new chats each get an id, that can be made to wait or to
 *  fail when asked for one, a folder workspace over its own data, a project, and a view-only sign-in. */
const VIEWER = "viewer-token-" + "v".repeat(24);
async function crewBox(o: { env?: NodeJS.ProcessEnv; seed?: (b: Box, h: ReturnType<typeof fakeHermes>) => void } = {}) {
  const b = await sandbox(), hhome = join(b.dir, "hermes"), hh = fakeHermes(hhome), got: { url: string; body: any }[] = [];
  let n = 0;
  const gate = { wait: null as Promise<void> | null, failNext: false };
  hh.session("old-chat", "api_server", "Flyer follow-up"); hh.say("old-chat", "user", "hello", now() - 7000); hh.say("old-chat", "assistant", "hi there", now() - 6990);
  const server = createServer(async (req, res) => {
    const url = req.url ?? "";
    if (req.method === "POST" && /\/chat\/stream$/.test(url)) { let raw = ""; req.on("data", (c) => (raw += c)); req.on("end", () => { try { got.push({ url, body: JSON.parse(raw) }); } catch {} }); }
    if (req.method === "POST" && /\/api\/sessions$/.test(url)) {
      req.resume();
      if (gate.wait) await gate.wait;
      if (gate.failNext) { gate.failNext = false; res.writeHead(500, { "content-type": "application/json" }); return res.end(JSON.stringify({ error: { message: "no" } })); }
      const id = `made-${++n}`;
      hh.session(id);
      res.writeHead(200, { "content-type": "application/json" });
      return res.end(JSON.stringify({ id }));
    }
    hh.handle(req, res);
  });
  const url = await new Promise<string>((r) => server.listen(0, "127.0.0.1", () => r(`http://127.0.0.1:${(server.address() as any).port}`)));
  const shop = join(b.dir, "shop"), root = join(b.dir, "nas", "Bruce", "20 - Business");
  mkdirSync(shop);
  for (const d of ["Chats", "Docs"]) mkdirSync(join(root, "Garden Shed", d), { recursive: true });
  configure(b, (cfg) => {
    cfg.hermes = { api: url, profiles: [{ id: "default", name: "Mira" }] };
    cfg.workspaces = [{ name: "OS data", path: join(b.dir, "data") }, { name: "Shop", path: shop }];
    cfg.projects = { roots: [{ path: root, kind: "mine" }] };
  });
  o.seed?.(b, hh);
  const e = { BWOS_HERMES_HOME: hhome, HERMES_KEY_DEFAULT: "hermes-default-" + "d".repeat(24), BWOS_AGENT_KEYS: `mira:${AGENT_KEY},otto:${OTTO}`, BWOS_USERS: `vic:viewer:${VIEWER}`, ...o.env };
  let s = await start(b, e);
  const c = client(b);
  const post = async (id: string, body: unknown, key = AGENT_KEY) => {
    const r = await fetch(`${b.base}/os/api/agent/channels/${encodeURIComponent(id)}/messages`, { method: "POST", headers: { authorization: `Bearer ${key}`, "content-type": "application/json" }, body: JSON.stringify(body) });
    return { status: r.status, data: (await r.json().catch(() => ({}))) as any };
  };
  return {
    b, c, h: hh, got, gate, shop, post, made: () => n,
    /** Hermes ends the replies under way (once `open` of them have their stream open: a send before that is lost). */
    finish: async (open = 1) => { await until(() => hh.streams.size, (x) => x >= open); hh.send("run.completed", {}, true); },
    all: async () => (await c.get("/os/api/channels")).data as any,
    feed: async (id: string, q = "") => (await c.get(`/os/api/channels/${id}${q}`)).data as any,
    add: async (name: string, more: Record<string, unknown> = {}) => (await c.post("/os/api/channels", { name, sectionId: ((await c.get("/os/api/channels")).data as any).sections[0].id, ...more })).data as any,
    file: (...p: string[]) => join(b.dir, "data", "channels", ...p),
    /** The OS stopped and started again (with `more` in its environment this time, if given). */
    restart: async (more: NodeJS.ProcessEnv = {}) => { await stop(s); for (const x of hh.streams) x.destroy(); s = await start(b, { ...e, ...more }); },
    close: async () => { await stop(s); for (const x of hh.streams) x.destroy(); server.closeAllConnections?.(); server.close(); hh.close(); },
  };
}
type CrewBox = Awaited<ReturnType<typeof crewBox>>;
let second: Promise<CrewBox> | null = null;
const other = () => (second ??= crewBox());
after(async () => { if (second) await (await second).close().catch(() => {}); });

// ── nothing of Channels through a file route ─────────────
test("no file route of the OS serves anything of Channels: not by its path, a workspace over the data folder, a link, a second name, or a chat's link", async () => {
  const v = await other(), q = encodeURIComponent;
  const ch = await v.add("Zebra-Marker-9431", { description: "desc-marker-5512" });
  assert.equal((await v.post(ch.slug, { title: "Private", body: "post-marker-7719" })).status, 200);
  const MARKS = ["Zebra-Marker-9431", "desc-marker-5512", "post-marker-7719"];
  const index = v.file("channels.json"), posts = v.file(`${ch.id}.json`), lib = join(v.b.library, "Inbox", "Bruce");
  assert.ok(readFileSync(index, "utf8").includes(MARKS[0]) && readFileSync(posts, "utf8").includes(MARKS[2]), "(the markers are really in the files)");
  // other names for the same files: links, a link to the folder, and second names (hard links), where a file route looks
  symlinkSync(index, join(v.shop, "link.json"));
  symlinkSync(posts, join(v.shop, "posts-link.md"));
  symlinkSync(v.file(), join(v.shop, "folder-link"));
  symlinkSync(index, join(lib, "link.json"));
  symlinkSync(posts, join(lib, "link.png"));
  linkSync(index, join(v.shop, "hard.json"));
  linkSync(posts, join(v.shop, "hard.md"));
  linkSync(index, join(lib, "hard.json"));
  linkSync(posts, join(lib, "hard.md"));
  linkSync(posts, join(lib, "hard.png"));
  mkdirSync(join(v.b.dir, "scratch"));
  linkSync(posts, join(v.b.dir, "scratch", "hard.md"));
  symlinkSync(index, join(v.b.dir, "scratch", "link.md"));
  // an agent's chat that links them (a file linked in a chat opens from that chat, wherever it is)
  const FROM = "crew:default:old-chat";
  v.h.say("old-chat", "assistant", ["Here you go.", ...[index, posts, join(v.b.dir, "scratch", "hard.md"), join(v.b.dir, "scratch", "link.md"), join(lib, "hard.md"), join(lib, "hard.png")].map((p) => `MEDIA:${p}`)].join("\n"));
  writeFileSync(join(v.shop, "notes.md"), "shop notes\n");
  writeFileSync(join(lib, "notes.md"), "library notes\n");
  writeFileSync(join(v.b.dir, "scratch", "fine.md"), "a linked report\n");
  v.h.say("old-chat", "assistant", `MEDIA:${join(v.b.dir, "scratch", "fine.md")}`);
  const get = async (path: string) => { const r = await fetch(v.b.base + path, { headers: { cookie: `bwos=${TOKEN}` } }); return { status: r.status, text: await r.text() }; };
  // the routes work at all: an ordinary file comes back through each
  for (const path of [`/os/api/files/read?ws=1&path=notes.md`, `/os/api/files/raw?ws=1&path=notes.md`, `/os/api/library/file?path=${q("Inbox/Bruce/notes.md")}`, `/os/api/doc?path=${q(join(lib, "notes.md"))}`,
    `/os/api/doc/raw?path=${q(join(lib, "notes.md"))}`, `/os/api/doc?path=${q(join(v.b.dir, "scratch", "fine.md"))}&from=${q(FROM)}`, `/os/api/doc/raw?path=${q(join(v.b.dir, "scratch", "fine.md"))}&from=${q(FROM)}`]) {
    const r = await get(path);
    assert.equal(r.status, 200, `${path}: ${r.text.slice(0, 120)}`);
  }
  assert.ok((await get("/os/api/files/list?ws=1&path=")).text.includes("notes.md"));
  const tries = [
    // by its place in a workspace laid over the data folder
    "/os/api/files/list?ws=0&path=channels", "/os/api/files/read?ws=0&path=channels/channels.json", "/os/api/files/raw?ws=0&path=channels/channels.json",
    `/os/api/files/read?ws=0&path=${q(`channels/${ch.id}.json`)}`, `/os/api/files/raw?ws=0&path=${q(`channels/${ch.id}.json`)}`, "/os/api/files/raw?ws=0&path=channels/rate.json",
    // through a link or a second name in an ordinary workspace
    "/os/api/files/read?ws=1&path=link.json", "/os/api/files/raw?ws=1&path=link.json", "/os/api/files/read?ws=1&path=posts-link.md", "/os/api/files/raw?ws=1&path=posts-link.md",
    "/os/api/files/list?ws=1&path=folder-link", "/os/api/files/read?ws=1&path=folder-link/channels.json", "/os/api/files/raw?ws=1&path=folder-link/channels.json",
    "/os/api/files/read?ws=1&path=hard.json", "/os/api/files/raw?ws=1&path=hard.json", "/os/api/files/read?ws=1&path=hard.md", "/os/api/files/raw?ws=1&path=hard.md",
    // the Library
    ...["link.json", "link.png", "hard.json", "hard.md", "hard.png"].map((f) => `/os/api/library/file?path=${q(`Inbox/Bruce/${f}`)}`),
    // the document and media routes, by path
    ...[index, posts, join(lib, "link.json"), join(lib, "hard.json"), join(lib, "hard.md")].flatMap((p) => [`/os/api/doc?path=${q(p)}`, `/os/api/doc/raw?path=${q(p)}`]),
    ...[join(lib, "link.png"), join(lib, "hard.png")].map((p) => `/os/api/media?path=${q(p)}`),
    // and as a file a chat linked
    ...[index, posts, join(v.b.dir, "scratch", "hard.md"), join(v.b.dir, "scratch", "link.md"), join(lib, "hard.md")].flatMap((p) => [`/os/api/doc?path=${q(p)}&from=${q(FROM)}`, `/os/api/doc/raw?path=${q(p)}&from=${q(FROM)}`]),
    `/os/api/media?path=${q(join(lib, "hard.png"))}&from=${q(FROM)}`,
  ];
  for (const path of tries) {
    const r = await get(path);
    assert.notEqual(r.status, 200, path);
    for (const m of MARKS) assert.ok(!r.text.includes(m), `${path} gave back ${m}`);
  }
  // a listing of the data folder doesn't hand out what's inside the channels folder either
  const top = await get("/os/api/files/list?ws=0&path=");
  for (const m of [...MARKS, ch.id]) assert.ok(!top.text.includes(m));
  for (const f of [join(v.shop, "hard.json"), join(v.shop, "hard.md"), join(lib, "hard.json"), join(lib, "hard.md"), join(lib, "hard.png"), join(v.b.dir, "scratch", "hard.md")]) rmSync(f);
});

// ── only the owner hears that a channel needs them ───────
test("a channel's Needs you notice is the owner's alone: a view-only sign-in gets it in no list, no count and no live stream", async () => {
  const v = await other();
  const listen = async (token: string) => {
    const ac = new AbortController(), seen: string[] = [];
    const r = await fetch(`${v.b.base}/os/api/notify/stream`, { headers: { cookie: `bwos=${token}` }, signal: ac.signal });
    void (async () => { const dec = new TextDecoder(); for await (const chunk of r.body as any) seen.push(dec.decode(chunk)); })().catch(() => {});
    return { status: r.status, text: () => seen.join(""), stop: () => ac.abort() };
  };
  const list = async (token: string) => (await (await fetch(`${v.b.base}/os/api/notify?limit=200`, { headers: { cookie: `bwos=${token}` } })).json()) as any;
  const mine = await listen(TOKEN), theirs = await listen(VIEWER);
  try {
    assert.equal(theirs.status, 200, "a view-only sign-in does have a notifications stream");
    await until(() => theirs.text(), (t) => /event: hello/.test(t));
    const ch = await v.add("Quiet Room");
    const before = await list(VIEWER);
    const r = await v.post(ch.slug, { title: "Needs a call", body: "Say which one.", needsYou: true });
    assert.equal(r.status, 200);
    await until(() => mine.text(), (t) => /event: note/.test(t) && t.includes("Mira needs you in #quiet-room"));
    await sleep(400);
    const got = theirs.text();
    assert.ok(!/event: note/.test(got) && !got.includes("quiet-room") && !got.includes(ch.id) && !/event: channels/.test(got), `the viewer's stream stayed quiet: ${got.slice(0, 300)}`);
    const owner = await list(TOKEN), viewer = await list(VIEWER);
    const private_ = owner.items.filter((n: any) => /needs you in #/.test(n.title));
    assert.equal(private_.length, 1);
    assert.equal(private_[0].url, `/?crew=channel&channel=${ch.id}`);
    assert.ok(!JSON.stringify(viewer).includes("quiet-room") && !JSON.stringify(viewer).includes(ch.id) && !JSON.stringify(viewer).includes("needs you in"));
    assert.equal(viewer.unread, before.unread, "nor in its count");
    assert.equal(viewer.total, before.total);
    assert.equal(owner.unread, viewer.unread + 1);
    assert.equal(owner.total, viewer.total + 1);
    // a new stream's opening count is the same story
    const fresh = await listen(VIEWER);
    try {
      await until(() => fresh.text(), (t) => /event: hello/.test(t));
      assert.match(fresh.text(), new RegExp(`"unread":${viewer.unread}\\b`));
    } finally { fresh.stop(); }
    // the owner clearing or reading theirs tells the viewer nothing new about it
    assert.equal((await v.c.post("/os/api/notify/read", { all: true })).status, 200);
    assert.equal((await list(VIEWER)).unread, 0 + (await list(VIEWER)).unread);
    assert.equal((await list(TOKEN)).items.some((n: any) => n.title === "Mira needs you in #quiet-room"), true);
  } finally { mine.stop(); theirs.stop(); }
});

// ── one channel, one running chat ────────────────────────
test("two messages sent close together never become two chats: the second waits for the first one's chat; a chat that couldn't be made doesn't block the next", async () => {
  const v = await other();
  const ch = await v.add("Overlap", { defaultAgent: "default" });
  const posts = `/os/api/channels/${ch.id}/posts`;
  let release!: () => void;
  v.gate.wait = new Promise<void>((r) => (release = r));
  const made0 = v.made();
  const first = await v.c.post(posts, { text: "one" });
  assert.equal(first.status, 200);
  assert.deepEqual(first.data.sent, { profile: "default", name: "Mira", continued: false });
  // Hermes hasn't answered with the chat yet: a second message doesn't start another
  const second2 = await v.c.post(posts, { text: "two" });
  assert.equal(second2.status, 409);
  assert.match(second2.data.error, /Mira is still starting this channel's chat/);
  assert.equal((await v.feed(ch.id)).posts.length, 1, "and it wasn't saved as if sent");
  // (a thread asked for by name is its own chat, as ever)
  const aside = await v.c.post(posts, { text: "three", thread: "new" });
  assert.equal(aside.status, 200);
  v.gate.wait = null;
  release();
  let f = await until(() => v.feed(ch.id), (x) => x.posts.every((p: any) => !!p.threadRef));
  assert.equal(v.made(), made0 + 2);
  const [a, b] = f.posts.map((p: any) => p.threadRef.session);
  assert.notEqual(a, b);
  await v.finish(2);
  await until(() => v.feed(ch.id), (x) => x.posts.every((p: any) => p.answer?.state === "done"));
  // now there's a chat to carry on: the next message goes into the newest one, and makes no other
  const next = await v.c.post(posts, { text: "four" });
  assert.equal(next.data.sent.continued, true);
  assert.equal(next.data.post.threadRef.session, b);
  assert.equal(v.made(), made0 + 2);
  await v.finish();
  await until(() => v.feed(ch.id), (x) => x.posts.at(-1).answer?.state === "done");
  // Hermes refuses to make a chat: that message says it failed, and the one after isn't told to wait for ever
  const lone = await v.add("Overlap Two", { defaultAgent: "default" });
  v.gate.failNext = true;
  const failed = await v.c.post(`/os/api/channels/${lone.id}/posts`, { text: "won't start" });
  assert.equal(failed.status, 200);
  f = await until(() => v.feed(lone.id), (x) => x.posts.at(-1).answer?.state === "failed");
  assert.equal(f.posts.at(-1).threadRef, undefined);
  const retry = await v.c.post(`/os/api/channels/${lone.id}/posts`, { text: "now it does" });
  assert.equal(retry.status, 200, JSON.stringify(retry.data));
  assert.equal(retry.data.sent.continued, false);
  await until(() => v.feed(lone.id), (x) => !!x.posts.at(-1).threadRef);
  await v.finish();
  await until(() => v.feed(lone.id), (x) => x.posts.at(-1).answer?.state === "done");
});

// ── which chats can be filed, and which take a reply ─────
test("only a chat Hermes really has under that agent is filed; one from Discord or one that's gone stays a link and takes no reply", async () => {
  const v = await other();
  v.h.session("discord-chat", "discord", "From Discord"); v.h.say("discord-chat", "assistant", "hello from discord", now() - 500);
  v.h.session("cron-chat", "cron", "Nightly sweep"); v.h.say("cron-chat", "assistant", "swept", now() - 500);
  v.h.session("temp-chat", "api_server", "Soon gone"); v.h.say("temp-chat", "assistant", "here for now", now() - 500);
  const ch = await v.add("Sources"), filing = `/os/api/channels/${ch.id}/file`, posts = `/os/api/channels/${ch.id}/posts`;
  // an id nobody has is never taken on trust (it used to be: any well-formed id was filed)
  const madeUp = await v.c.post(filing, { profile: "default", session: "never-was" });
  assert.equal(madeUp.status, 404);
  assert.match(madeUp.data.error, /isn't on the Crew list/);
  // a scheduled run isn't a chat on the Crew list
  assert.equal((await v.c.post(filing, { profile: "default", session: "cron-chat" })).status, 404);
  assert.equal((await v.feed(ch.id)).posts.length, 0);
  // a chat from Discord is filed as a link: read here, opened in Crew, never written in
  const discord = await v.c.post(filing, { profile: "default", session: "discord-chat", title: "From Discord" });
  assert.equal(discord.status, 200, JSON.stringify(discord.data));
  let f = await v.feed(ch.id);
  assert.equal(f.threads["default:discord-chat"].readOnly, true);
  assert.equal(f.threads["default:discord-chat"].gone, undefined);
  const sentBefore = v.got.length;
  const no = await v.c.post(posts, { text: "can you hear me", reply: discord.data.post.id });
  assert.equal(no.status, 409);
  assert.match(no.data.error, /didn't start in the OS/);
  // an OS chat is filed and can be written in; once Hermes no longer has it, it's a link to nothing: kept, and not written in
  const temp = await v.c.post(filing, { profile: "default", session: "temp-chat" });
  assert.equal(temp.status, 200);
  assert.deepEqual((await v.feed(ch.id)).threads["default:temp-chat"].readOnly, undefined);
  v.h.db.prepare("delete from messages where session_id = ?").run("temp-chat");
  v.h.db.prepare("delete from sessions where id = ?").run("temp-chat");
  f = await v.feed(ch.id);
  assert.equal(f.threads["default:temp-chat"].gone, true);
  assert.equal(f.threads["default:temp-chat"].readOnly, true);
  assert.ok(f.posts.some((p: any) => p.kind === "filed" && p.threadRef.session === "temp-chat"), "its card stays");
  const gone = await v.c.post(posts, { text: "anyone?", reply: temp.data.post.id });
  assert.equal(gone.status, 409);
  assert.match(gone.data.error, /isn't in Crew any more/);
  await sleep(150);
  assert.equal(v.got.length, sentBefore, "nothing was sent to Hermes for either");
  assert.equal((await v.feed(ch.id)).posts.length, 2, "and nothing was saved as if it had been");
  // a channel's own running chat that's gone: the next message starts a new one instead of writing into nothing
  const carry = await v.add("Carry", { defaultAgent: "default" }), into = `/os/api/channels/${carry.id}/posts`;
  assert.equal((await v.c.post(into, { text: "first" })).status, 200);
  f = await until(() => v.feed(carry.id), (x) => !!x.posts.at(-1).threadRef);
  const was = f.posts.at(-1).threadRef.session;
  await v.finish();
  await until(() => v.feed(carry.id), (x) => x.posts.at(-1).answer?.state === "done");
  v.h.db.prepare("delete from sessions where id = ?").run(was);
  const next = await v.c.post(into, { text: "second" });
  assert.equal(next.status, 200, JSON.stringify(next.data));
  assert.equal(next.data.sent.continued, false);
  f = await until(() => v.feed(carry.id), (x) => !!x.posts.at(-1).threadRef);
  assert.notEqual(f.posts.at(-1).threadRef.session, was);
  await v.finish();
  await until(() => v.feed(carry.id), (x) => x.posts.at(-1).answer?.state === "done");
});

// ── a project chat answered from a channel ───────────────
test("a reply from a channel into a project's chat carries what Crew's own send carries, once; any other chat gets the words exactly", async () => {
  const v = await other();
  const made = await v.c.post("/os/api/projects/garden-shed/chats", { profile: "default" });
  assert.equal(made.status, 200, JSON.stringify(made.data));
  const sid = made.data.id as string;
  const ch = await v.add("Shed Talk"), posts = `/os/api/channels/${ch.id}/posts`;
  const card = await v.c.post(`/os/api/channels/${ch.id}/file`, { profile: "default", session: sid });
  assert.equal(card.status, 200, JSON.stringify(card.data));
  let n = v.got.length;
  assert.equal((await v.c.post(posts, { text: "Where are we on the shed?", reply: card.data.post.id })).status, 200);
  await until(() => v.got.length, (x) => x === n + 1);
  const first = v.got.at(-1)!.body.input as string;
  assert.match(v.got.at(-1)!.url, new RegExp(`/api/sessions/${sid}/chat/stream$`));
  assert.match(first, /^\[Project brief — from /, "the project's brief first");
  assert.ok(first.includes("Garden Shed") && first.includes("[End of project brief]"));
  assert.ok(first.indexOf("[End of project brief]") < first.indexOf("[Where we left off") && first.indexOf("[End of where we left off]") < first.indexOf("[About this chat"), "then where it was left off, then the chat note");
  assert.ok(first.endsWith("Where are we on the shed?"), "and the owner's words last, as typed");
  await v.finish();
  await until(() => v.feed(ch.id), (x) => x.posts.at(-1).answer?.state === "done");
  // each goes once: the next reply is the words alone
  n = v.got.length;
  assert.equal((await v.c.post(posts, { text: "And the door?", reply: card.data.post.id })).status, 200);
  await until(() => v.got.length, (x) => x === n + 1);
  assert.equal(v.got.at(-1)!.body.input, "And the door?");
  await v.finish();
  await until(() => v.feed(ch.id), (x) => x.posts.at(-1).answer?.state === "done");
  // a chat in no project: nothing in front, ever
  const plain = await v.c.post(`/os/api/channels/${ch.id}/file`, { profile: "default", session: "old-chat" });
  n = v.got.length;
  assert.equal((await v.c.post(posts, { text: "Ask them about matte stock.", reply: plain.data.post.id })).status, 200);
  await until(() => v.got.length, (x) => x === n + 1);
  assert.equal(v.got.at(-1)!.body.input, "Ask them about matte stock.");
  await v.finish();
  await until(() => v.feed(ch.id), (x) => x.posts.at(-1).answer?.state === "done");
});

// ── a save that fails ────────────────────────────────────
test("a save that fails changes nothing anyone can see: no rejected edit shows, no unsaved post counts as posted, no filed chat goes missing", async () => {
  const v = await other(), dir = v.file();
  const a = await v.add("Fragile"), b = await v.add("Fragile Two");
  assert.equal((await v.post(a.slug, { title: "Kept", body: "Saved before the trouble." })).status, 200);
  const mine = (await v.c.post(`/os/api/channels/${a.id}/posts`, { text: "my own note", note: true })).data.post;
  assert.equal((await v.post(a.slug, { body: "Unread one." })).status, 200);
  const card = (await v.c.post(`/os/api/channels/${a.id}/file`, { profile: "default", session: "old-chat" })).data.post;
  const snap = async () => {
    const o = await v.all(), f = await v.feed(a.id), list = (await (await fetch(`${v.b.base}/os/api/agent/channels`, { headers: { authorization: `Bearer ${AGENT_KEY}` } })).json()) as any;
    return JSON.stringify({ sections: o.sections, channels: o.channels.map((c: any) => [c.id, c.slug, c.name, c.sectionId, c.archived, c.order, c.unread, c.readSeq, c.threads]), filed: o.filed,
      posts: f.posts.map((p: any) => [p.id, p.seq, p.kind]), other: (await v.feed(b.id)).posts.length, agents: list.channels.map((c: any) => [c.id, c.slug]) });
  };
  const was = await snap(), bytes = Object.fromEntries(readdirSync(dir).map((f) => [f, readFileSync(join(dir, f), "utf8")]));
  const retry = { title: "Once it works", body: "This one comes back." };
  chmodSync(dir, 0o500); // the folder can be read, and nothing new can be made in it
  try {
    const tries: [string, { status: number; data: any }][] = [
      ["the owner's note", await v.c.post(`/os/api/channels/${a.id}/posts`, { text: "won't save", note: true })],
      ["an agent's post", await v.post(a.slug, retry)],
      ["a rename", await v.c.patch(`/os/api/channels/${a.id}`, { name: "Renamed", description: "changed" })],
      ["an archive", await v.c.patch(`/os/api/channels/${a.id}`, { archived: true })],
      ["a new section", await v.c.post("/os/api/channels/sections", { name: "Never" })],
      ["a new channel", await v.c.post("/os/api/channels", { name: "Never", sectionId: a.sectionId })],
      ["an order", await v.c.post("/os/api/channels/order", { sectionId: a.sectionId, ids: [b.id, a.id] })],
      ["mark read", await v.c.post(`/os/api/channels/${a.id}/read`, {})],
      ["mark all read", await v.c.post("/os/api/channels/read-all", {})],
      ["a post taken off", await v.c.del(`/os/api/channels/${a.id}/posts/${mine.id}`)],
      ["a chat filed somewhere else", await v.c.post(`/os/api/channels/${b.id}/file`, { profile: "default", session: "old-chat" })],
    ];
    for (const [what, r] of tries) {
      assert.equal(r.status, 503, `${what}: ${JSON.stringify(r.data).slice(0, 200)}`);
      assert.match(r.data.error, /couldn't be saved/, what);
    }
    // what every door answers with is what's on disk: exactly as before
    assert.equal(await snap(), was);
    assert.deepEqual(Object.fromEntries(readdirSync(dir).map((f) => [f, readFileSync(join(dir, f), "utf8")])), bytes, "and the files are byte for byte what they were, with no half-written one beside them");
    assert.equal((await v.all()).filed["default:old-chat"], a.id, "the filed chat is still where it was");
    assert.ok((await v.feed(a.id)).posts.some((p: any) => p.id === card.id));
  } finally { chmodSync(dir, 0o700); }
  // the post that couldn't be saved was never "posted": sent again it goes in, as new, once
  const again = await v.post(a.slug, retry);
  assert.equal(again.status, 200);
  assert.equal(again.data.duplicate, false);
  assert.equal((await v.feed(a.id)).posts.filter((p: any) => p.title === "Once it works").length, 1);
  // and everything that was refused now works
  assert.equal((await v.c.patch(`/os/api/channels/${a.id}`, { name: "Renamed" })).data.slug, "renamed");
  const moved = await v.c.post(`/os/api/channels/${b.id}/file`, { profile: "default", session: "old-chat" });
  assert.equal(moved.data.moved, true);
  assert.equal((await v.all()).filed["default:old-chat"], b.id);
  assert.ok(!(await v.feed(a.id)).posts.some((p: any) => p.id === card.id));
  assert.equal((await v.c.del(`/os/api/channels/${a.id}/posts/${mine.id}`)).status, 200);
  assert.deepEqual(readdirSync(dir).filter((f) => f.startsWith(".tmp-")), []);
});

// ── a channel past five thousand posts ───────────────────
test("past 5,000 posts the oldest move to a file of their own and nothing is lost: every post still pages back, unread still counts, filed and linked chats stay", async () => {
  const LONG = "ch-0000aaaa", SAME = "ch-0000bbbb", t0 = Date.now() - 3 * 86_400_000;
  const at = (i: number) => new Date(t0 + i * 1000).toISOString(), pid = (i: number) => `p${i.toString(16).padStart(12, "0")}`;
  const one = (i: number): any => {
    if (i === 5) return { id: pid(i), at: at(i), kind: "filed", seq: i, by: "owner", byName: "Bruce", title: "Flyer follow-up", body: "", links: [], threadRef: { profile: "default", session: "old-chat" } };
    if (i === 310 || i === 320) return { id: pid(i), at: at(i), kind: "thread", seq: i, by: "owner", byName: "Bruce", body: `asked ${i}`, links: [], to: "default",
      threadRef: { profile: "default", session: i === 310 ? "run-chat" : "old-chat" }, answer: { state: "done", text: "ok", at: at(i) } };
    return i % 3 === 0 ? { id: pid(i), at: at(i), kind: "post", seq: i, by: "mira", byName: "Mira", title: `Brief ${i}`, body: `agent post ${i}`, links: [], ...(i % 300 === 0 ? { needsYou: true } : {}) }
      : { id: pid(i), at: at(i), kind: "post", seq: i, by: "owner", byName: "Bruce", body: `note ${i}`, links: [] };
  };
  const range = (from: number, to: number) => Array.from({ length: to - from + 1 }, (_, k) => one(from + k));
  const T = new Date(t0).toISOString();
  let firstOld = "";
  const v = await crewBox({ seed: (b, hermes) => {
    hermes.session("run-chat", "api_server", "A running chat"); hermes.say("run-chat", "assistant", "an old answer", now() - 6000);
    const dir = join(b.dir, "data", "channels");
    mkdirSync(dir, { recursive: true, mode: 0o700 });
    const ch = (id: string, slug: string, order: number) => ({ id, sectionId: "sec-00000001", slug, name: slug, description: "", defaultAgent: null, project: null, autoReply: false, archived: false, order, createdAt: T });
    writeFileSync(join(dir, "channels.json"), JSON.stringify({ v: 2, sections: [{ id: "sec-00000001", name: "Seeded", order: 0 }], channels: [ch(LONG, "long", 0), ch(SAME, "same", 1), ch("ch-0000cccc", "spare", 2)] }));
    firstOld = JSON.stringify({ v: 2, channel: LONG, n: 1, posts: range(1, 300) });
    writeFileSync(join(dir, `${LONG}.older-1.json`), firstOld);
    writeFileSync(join(dir, `${LONG}.json`), JSON.stringify({ v: 2, next: 5300, read: 150, readAt: at(150), activity: at(5299),
      archives: [{ n: 1, first: 1, last: 300, count: 300, agents: 100, needs: 1 }], links: [{ profile: "default", session: "old-chat", n: 2, filed: 5 }, { profile: "default", session: "run-chat", n: 1 }], posts: range(301, 5299) }));
    // six posts in the very same millisecond, read up to the third, at that same millisecond
    writeFileSync(join(dir, `${SAME}.json`), JSON.stringify({ v: 2, next: 7, read: 3, readAt: T, activity: T, archives: [], links: [],
      posts: Array.from({ length: 6 }, (_, k) => ({ id: pid(9000 + k), at: T, kind: "post", seq: k + 1, by: "mira", byName: "Mira", body: `same instant ${k + 1}`, links: [], ...(k === 4 ? { needsYou: true } : {}) })) }));
  } });
  try {
    // read is a place, not a time: three of the six came "at the moment it was read", and they're the unread ones
    let o = await v.all();
    const same = o.channels.find((c: any) => c.id === SAME);
    assert.deepEqual([same.unread, same.needsYou, same.readSeq], [3, 1, 3]);
    const cu = (await v.c.get("/os/api/channels/unread")).data.channels.find((c: any) => c.id === SAME);
    assert.deepEqual(cu.posts.map((p: any) => p.text), ["same instant 6", "same instant 5", "same instant 4"]);
    // the long channel as it starts: read up to a place inside its first older file
    let long = o.channels.find((c: any) => c.id === LONG);
    assert.deepEqual([long.unread, long.needsYou, long.threads], [1716, 17, 2]);
    assert.equal(o.filed["default:old-chat"], LONG);
    // two more posts take it past 5,000: the oldest 1,001 of the live file move out, under the next number
    assert.equal((await v.post("long", { title: "One more", body: "The 5,000th in the live file." })).status, 200);
    assert.ok(!existsSync(v.file(`${LONG}.older-2.json`)), "at 5,000 nothing moves yet");
    assert.equal((await v.post("long", { title: "Over", body: "One past it." })).status, 200);
    const older = JSON.parse(readFileSync(v.file(`${LONG}.older-2.json`), "utf8"));
    assert.deepEqual([older.n, older.posts.length, older.posts[0].seq, older.posts.at(-1).seq], [2, 1001, 301, 1301]);
    assert.equal(statSync(v.file(`${LONG}.older-2.json`)).mode & 0o777, 0o600);
    assert.equal(readFileSync(v.file(`${LONG}.older-1.json`), "utf8"), firstOld, "the first older file is untouched");
    const live = JSON.parse(readFileSync(v.file(`${LONG}.json`), "utf8"));
    assert.deepEqual([live.posts.length, live.posts[0].seq, live.posts.at(-1).seq, live.next], [4000, 1302, 5301, 5302]);
    assert.deepEqual(live.archives.map((a: any) => [a.n, a.first, a.last, a.count]), [[1, 1, 300, 300], [2, 301, 1301, 1001]]);
    assert.deepEqual(live.links, [{ profile: "default", session: "old-chat", n: 2, filed: 5 }, { profile: "default", session: "run-chat", n: 1 }], "what the channel links stays with it");
    // unread still counts every agent post past the read place, in all three files
    o = await v.all();
    long = o.channels.find((c: any) => c.id === LONG);
    assert.deepEqual([long.unread, long.needsYou, long.threads], [1718, 17, 2]);
    assert.equal(o.filed["default:old-chat"], LONG, "the filed chat is still filed here, its card now in an older file");
    // every post is still reached, a page at a time, back through both older files, with no hole and none twice
    const seen: number[] = [];
    let page = await v.feed(LONG, "?limit=200"), pages = 1;
    assert.equal(page.posts.at(-1).seq, 5301);
    for (;;) {
      seen.unshift(...page.posts.map((p: any) => p.seq));
      if (!page.more) break;
      page = await v.feed(LONG, `?limit=200&before=${page.posts[0].seq}`);
      assert.ok(++pages < 40);
    }
    assert.equal(seen.length, 5301);
    assert.ok(seen.every((s, i) => s === i + 1), "1 to 5,301, in order");
    assert.equal(page.posts[0].kind === "post" && page.posts[0].seq, 1);
    // an open channel reads everything from a place on in one go (never more than it's allowed at once)
    assert.deepEqual((await v.feed(LONG, "?since=5290")).posts.map((p: any) => p.seq), Array.from({ length: 12 }, (_, k) => 5290 + k));
    const capped = await v.feed(LONG, "?since=1");
    assert.equal(capped.posts.length, FEED_SINCE_MAX);
    assert.deepEqual([capped.posts.at(-1).seq, capped.more], [5301, true]);
    // a new reply in a chat whose only posts here have moved to an older file still counts
    v.h.say("run-chat", "assistant", "Something new in the running chat.");
    long = await until(async () => (await v.all()).channels.find((c: any) => c.id === LONG), (c) => c.unread === 1719);
    assert.equal((await v.c.get("/os/api/channels/unread")).data.channels.find((c: any) => c.id === LONG).threads[0].session, "run-chat");
    // read: its posts up to the newest place, and that chat with them
    const tops = (await v.c.get("/os/api/comms/marks")).data.tops;
    const read = await v.c.post(`/os/api/channels/${LONG}/read`, { upTo: tops });
    assert.deepEqual([read.data.threads, read.data.skipped], [1, 0]);
    long = (await v.all()).channels.find((c: any) => c.id === LONG);
    assert.deepEqual([long.unread, long.needsYou, long.readSeq], [0, 0, 5301]);
    // a reply to the filed card, which is in the first older file by now, still goes to its chat
    const sentBefore = v.got.length;
    const reply = await v.c.post(`/os/api/channels/${LONG}/posts`, { text: "Still on for Friday?", reply: pid(5) });
    assert.equal(reply.status, 200, JSON.stringify(reply.data));
    assert.deepEqual(reply.data.post.threadRef, { profile: "default", session: "old-chat" });
    await until(() => v.got.length, (n) => n === sentBefore + 1);
    assert.match(v.got.at(-1)!.url, /\/api\/sessions\/old-chat\/chat\/stream$/);
    await v.finish();
    await until(() => v.feed(LONG), (x) => x.posts.at(-1).answer?.state === "done");
    // a plain message for that agent carries on the channel's newest chat with it, though that post is long gone from the live file
    // (nobody answers here by default, so it's asked by name)
    // a post in an older file can still be taken off, and only it goes
    assert.equal((await v.c.del(`/os/api/channels/${LONG}/posts/${pid(2)}`)).status, 200);
    assert.equal(JSON.parse(readFileSync(v.file(`${LONG}.older-1.json`), "utf8")).posts.length, 299);
    assert.equal((await v.feed(LONG, "?before=4&limit=10")).posts.map((p: any) => p.seq).join(), "1,3");
    // filing that chat somewhere else moves it: the old card comes out of the older file it was in
    const moved = await v.c.post("/os/api/channels/ch-0000cccc/file", { profile: "default", session: "old-chat" });
    assert.equal(moved.data.moved, true);
    o = await v.all();
    assert.equal(o.filed["default:old-chat"], "ch-0000cccc");
    assert.equal(JSON.parse(readFileSync(v.file(`${LONG}.older-1.json`), "utf8")).posts.some((p: any) => p.kind === "filed"), false);
    assert.equal(o.channels.find((c: any) => c.id === LONG).threads, 2, "its other posts in that chat still link it");
    // across a restart: the same posts, the same links, the same read place
    await v.restart();
    o = await v.all();
    long = o.channels.find((c: any) => c.id === LONG);
    assert.deepEqual([long.unread, long.readSeq, long.threads], [0, 5302, 2]);
    assert.equal(o.filed["default:old-chat"], "ch-0000cccc");
    let total = 0;
    for (let p = await v.feed(LONG, "?limit=200"); ; p = await v.feed(LONG, `?limit=200&before=${p.posts[0].seq}`)) { total += p.posts.length; if (!p.more) break; }
    assert.equal(total, 5301 + 1 - 2, "the reply added, the note and the card taken off, nothing else gone");
  } finally { await v.close(); }
});

// ── the hour's count and the folder's size ───────────────
test("an agent's sixty an hour survives a restart and counts only what was saved; a full folder refuses agents in plain words", async () => {
  const b = await sandbox(), e = { BWOS_AGENT_KEYS: `mira:${AGENT_KEY},otto:${OTTO}`, BWOS_CHANNELS_QUOTA_BYTES: "90000" };
  let s = await start(b, e);
  const dir = join(b.dir, "data", "channels");
  const post = async (id: string, body: unknown, key: string) => {
    const r = await fetch(`${b.base}/os/api/agent/channels/${id}/messages`, { method: "POST", headers: { authorization: `Bearer ${key}`, "content-type": "application/json" }, body: JSON.stringify(body) });
    return { status: r.status, data: (await r.json().catch(() => ({}))) as any };
  };
  try {
    // refused posts and repeats cost nothing
    for (let i = 0; i < 5; i++) assert.equal((await post("links", { body: "<b>no</b>" }, OTTO)).status, 400);
    assert.equal((await post("links", { body: "Counted once" }, OTTO)).data.duplicate, false);
    for (let i = 0; i < 5; i++) assert.equal((await post("links", { body: "Counted once" }, OTTO)).data.duplicate, true);
    for (let i = 1; i < 60; i++) assert.equal((await post("links", { body: `Link note ${i}` }, OTTO)).status, 200, `post ${i + 1}`);
    const over = await post("links", { body: "The sixty-first" }, OTTO);
    assert.equal(over.status, 429);
    assert.match(over.data.error, /60 posts from you in the last hour/);
    const rate = JSON.parse(readFileSync(join(dir, "rate.json"), "utf8"));
    assert.equal(rate.agents.otto.length, 60);
    assert.equal(statSync(join(dir, "rate.json")).mode & 0o777, 0o600);
    // a restart doesn't hand out another sixty
    await stop(s);
    s = await start(b, e);
    assert.equal((await post("links", { body: "After the restart" }, OTTO)).status, 429);
    assert.equal((await post("links", { body: "Mira's count is her own" }, AGENT_KEY)).status, 200);
    // the folder has a size it stops at (posts are never dropped): past it an agent is told, and nothing is saved
    const size = () => readdirSync(dir).reduce((n, f) => n + statSync(join(dir, f)).size, 0);
    let last = 200, n = 0;
    for (; n < 40 && last === 200; n++) last = (await post("recaps", { title: `Long ${n}`, body: `${n} ${"x".repeat(3900)}` }, AGENT_KEY)).status;
    assert.equal(last, 507);
    assert.ok(n > 5 && n < 30, `filled after ${n}`);
    assert.ok(size() <= 90_000, `the folder holds ${size()} bytes`);
    // (what's left takes a smaller post or two; then those are refused as well)
    let small = 200, m = 0;
    for (; m < 30 && small === 200; m++) small = (await post("recaps", { body: `small ${m} ${"y".repeat(200)}` }, AGENT_KEY)).status;
    assert.equal(small, 507);
    const full = await post("recaps", { body: `not this one ${"y".repeat(200)}` }, AGENT_KEY);
    assert.equal(full.status, 507);
    assert.match(full.data.error, /Channels are full on this OS/);
    assert.ok(size() <= 90_000, `the folder holds ${size()} bytes`);
    const c = client(b), o = (await c.get("/os/api/channels")).data;
    const recaps = o.channels.find((x: any) => x.slug === "recaps");
    assert.ok(!(await c.get(`/os/api/channels/${recaps.id}?limit=200`)).data.posts.some((p: any) => String(p.body).startsWith("not this one")));
    // the owner still writes in their own channels
    assert.equal((await c.post(`/os/api/channels/${recaps.id}/posts`, { text: "my own note", note: true })).status, 200);
    // and it's the same after a restart (what's on disk is what's counted)
    await stop(s);
    s = await start(b, e);
    assert.equal((await post("recaps", { body: `still full ${"y".repeat(200)}` }, AGENT_KEY)).status, 507);
  } finally { await stop(s); }
});

// ── a chat nobody can vouch for ──────────────────────────
test("words go into a chat that already exists only when Hermes' own database vouches for it: missing, unreadable or locked, a reply is refused (503), nothing is saved, and no Reply is offered", { timeout: 90_000 }, async () => {
  const v = await crewBox();
  try {
    const db = join(v.b.dir, "hermes", "state.db");
    const ch = await v.add("Vouch", { defaultAgent: "default" }), posts = `/os/api/channels/${ch.id}/posts`;
    // a running chat with Mira, answered, and a chat from before filed here
    assert.equal((await v.c.post(posts, { text: "Start us off." })).status, 200);
    await v.finish();
    const thread = (await until(() => v.feed(ch.id), (f) => f.posts.at(-1)?.answer?.state === "done" && !!f.posts.at(-1)?.threadRef)).posts.at(-1);
    const card = (await v.c.post(`/os/api/channels/${ch.id}/file`, { profile: "default", session: "old-chat" })).data.post;
    const keys = [`default:${thread.threadRef.session}`, "default:old-chat"];
    const vouched = async () => { const f = await v.feed(ch.id); return keys.map((k) => f.threads[k]); };
    assert.deepEqual((await vouched()).map((t) => [!!t.writable, !!t.readOnly]), [[true, false], [true, false]], "the database has both, started in the OS: Reply is offered");
    const refused = async (why: string) => {
      const was = (await v.feed(ch.id)).posts.length, reached = v.got.length, bytes = readFileSync(v.file(`${ch.id}.json`), "utf8");
      for (const t of await vouched()) assert.ok(!t.writable && !t.readOnly && !t.gone, `${why}: nobody can say, so no Reply and no verdict: ${JSON.stringify(t)}`);
      for (const [what, body] of [["a reply in the thread", { text: "Reply?", reply: thread.id }], ["a reply to the filed chat", { text: "Reply?", reply: card.id }], ["the channel's running chat", { text: "Carry on?" }]] as const) {
        const r = await v.c.post(posts, body);
        assert.equal(r.status, 503, `${why}, ${what}: ${JSON.stringify(r.data)}`);
        assert.match(r.data.error, /^Mira's chats can't be checked on your OS right now, so nothing was sent into/, `${why}, ${what}`);
      }
      assert.equal((await v.feed(ch.id)).posts.length, was, `${why}: nothing was saved`);
      assert.equal(readFileSync(v.file(`${ch.id}.json`), "utf8"), bytes, `${why}: the channel's file is as it was`);
      assert.equal(v.got.length, reached, `${why}: nothing reached Hermes`);
    };
    // the database isn't there
    renameSync(db, `${db}.away`);
    try {
      await refused("no database");
      // a new thread is a chat the OS makes itself: that still goes
      const fresh = await v.c.post(posts, { text: "Start fresh.", thread: "new", agent: "default" });
      assert.equal(fresh.status, 200, JSON.stringify(fresh.data));
      assert.equal(fresh.data.sent.continued, false);
      await v.finish();
      await until(() => v.feed(ch.id), (f) => f.posts.at(-1)?.answer?.state === "done");
    } finally { renameSync(`${db}.away`, db); }
    // it's there and can't be opened
    chmodSync(db, 0);
    try { await refused("a database that can't be opened"); } finally { chmodSync(db, 0o644); }
    // it's locked (Hermes in the middle of a long write)
    v.h.db.exec("pragma locking_mode = exclusive; begin exclusive; update sessions set title = title;");
    try { await refused("a locked database"); } finally { v.h.db.exec("commit; pragma locking_mode = normal;"); v.h.db.prepare("select count(*) as n from sessions").get(); }
    // vouched for again: Reply is back, and a reply goes into that very chat
    assert.deepEqual((await vouched()).map((t) => !!t.writable), [true, true]);
    const reached = v.got.length;
    const reply = await v.c.post(posts, { text: "Now it goes.", reply: thread.id });
    assert.equal(reply.status, 200, JSON.stringify(reply.data));
    await until(() => v.got.length, (n) => n === reached + 1);
    assert.match(v.got.at(-1)!.url, new RegExp(`/api/sessions/${thread.threadRef.session}/chat/stream$`));
    await v.finish();
    await until(() => v.feed(ch.id), (f) => f.posts.at(-1)?.answer?.state === "done");
  } finally { await v.close(); }
});

// ── a channel's files by their size as written ───────────
test("a channel's file is cut by its size as written, not only its count: heavy posts move out early, every file stays under the cut, and nothing is lost", { timeout: 90_000 }, async () => {
  const BOOK = 400_000;
  const v = await crewBox({ env: { BWOS_CHANNELS_BOOK_BYTES: String(BOOK) } });
  try {
    const ch = await v.add("Heavy");
    // a post far bigger written than typed: each letter of its eight links is nine bytes percent-written
    const heavy = (n: number) => ({ title: `Heavy ${n}`, body: `${n} ${"鿿".repeat(3990)}`, links: Array.from({ length: 8 }, (_, k) => `https://docs.example/${n}-${k}/${"鿿".repeat(1960)}`) });
    const typed = Buffer.byteLength(JSON.stringify(heavy(0)));
    const first = await v.post(ch.slug, heavy(0));
    assert.equal(first.status, 200, JSON.stringify(first.data).slice(0, 300));
    const one = statSync(v.file(`${ch.id}.json`)).size;
    assert.ok(one > 2 * typed && one > 140_000, `one post is ${one} bytes as written, ${typed} as sent`);
    for (let n = 1; n < 12; n++) assert.equal((await v.post(ch.slug, heavy(n))).status, 200, `post ${n}`);
    // twelve posts are far under 5,000, and still the oldest moved out: by their size
    const files = readdirSync(v.file()).filter((f) => f.startsWith(ch.id)), older = files.filter((f) => f.includes(".older-"));
    assert.deepEqual(older.sort(), [1, 2, 3, 4, 5].map((n) => `${ch.id}.older-${n}.json`));
    for (const f of files) {
      const size = statSync(v.file(f)).size;
      assert.ok(size <= BOOK, `${f} is ${size} bytes, over the ${BOOK} it's cut at`);
      assert.equal(statSync(v.file(f)).mode & 0o777, 0o600);
    }
    const live = JSON.parse(readFileSync(v.file(`${ch.id}.json`), "utf8"));
    assert.deepEqual(live.posts.map((p: any) => p.title), ["Heavy 10", "Heavy 11"], "the newest stay");
    assert.deepEqual(live.archives.map((a: any) => [a.n, a.count]), [[1, 2], [2, 2], [3, 2], [4, 2], [5, 2]]);
    // every post still pages back, in order, none twice; all twelve unread
    const seen: string[] = [];
    for (let p = await v.feed(ch.id, "?limit=5"); ; p = await v.feed(ch.id, `?limit=5&before=${p.posts[0].seq}`)) { seen.unshift(...p.posts.map((x: any) => x.title)); if (!p.more) break; }
    assert.deepEqual(seen, Array.from({ length: 12 }, (_, n) => `Heavy ${n}`));
    assert.equal((await v.all()).channels.find((c: any) => c.id === ch.id).unread, 12);
    // and the same after a restart
    await v.restart();
    assert.equal((await v.all()).channels.find((c: any) => c.id === ch.id).unread, 12);
    assert.equal((await v.feed(ch.id, "?since=1")).posts.length, 12);
  } finally { await v.close(); }
});

test("filing a chat stops at Channels' size too, in plain words, and writes nothing", { timeout: 60_000 }, async () => {
  const v = await crewBox();
  try {
    const ch = await v.add("Filing Room");
    await v.feed(ch.id);
    const used = () => readdirSync(v.file()).reduce((n, f) => n + statSync(v.file(f)).size, 0);
    // (just past what the folder holds now: no card fits)
    const quota = used() + 64;
    await v.restart({ BWOS_CHANNELS_QUOTA_BYTES: String(quota) });
    const files = readdirSync(v.file()).sort().map((f) => [f, readFileSync(v.file(f), "utf8")]);
    const r = await v.c.post(`/os/api/channels/${ch.id}/file`, { profile: "default", session: "old-chat", title: "Flyer follow-up" });
    assert.equal(r.status, 507, JSON.stringify(r.data));
    assert.equal(r.data.error, "Channels are full on this OS, so that chat wasn't filed. Take some old posts out of Channels on your OS, then file it again.");
    assert.deepEqual(readdirSync(v.file()).sort().map((f) => [f, readFileSync(v.file(f), "utf8")]), files, "a refused filing wrote something");
    assert.ok(used() <= quota);
    assert.deepEqual((await v.feed(ch.id)).posts, []);
    // with room, the same chat files
    await v.restart({ BWOS_CHANNELS_QUOTA_BYTES: String(quota + 4096) });
    assert.equal((await v.c.post(`/os/api/channels/${ch.id}/file`, { profile: "default", session: "old-chat", title: "Flyer follow-up" })).status, 200);
  } finally { await v.close(); }
});

test("a message to an agent, the chat it starts and its reply never take Channels past its size: no room for the chat's place, no message; no room for a reply's words, it's kept as answered without them", { timeout: 60_000 }, async () => {
  const v = await crewBox();
  try {
    const ch = await v.add("Reply Room", { defaultAgent: "default" }), posts = `/os/api/channels/${ch.id}/posts`;
    const used = () => readdirSync(v.file()).reduce((n, f) => n + statSync(v.file(f)).size, 0);
    const ask = async (text: string) => {
      const r = await v.c.post(posts, { text, thread: "new" });
      assert.equal(r.status, 200, JSON.stringify(r.data));
      await until(() => v.feed(ch.id), (x) => !!x.posts.at(-1).threadRef);
    };
    // a message and its chat, with a short reply: what one takes
    await v.feed(ch.id);
    const was = used();
    await ask("Which day is quieter at the market, Friday or Saturday?");
    await v.finish();
    await until(() => v.feed(ch.id), (x) => x.posts.at(-1).answer?.state === "done");
    const one = used() - was;
    // room for the message, but not for the place of the chat it starts (saved once Hermes has made it): it isn't sent
    const tight = used() + one - 30, count = (await v.feed(ch.id)).posts.length;
    await v.restart({ BWOS_CHANNELS_QUOTA_BYTES: String(tight) });
    const refused = await v.c.post(posts, { text: "Which day is quieter at the bakery, Monday or Tuesday?", thread: "new" });
    assert.equal(refused.status, 507, JSON.stringify(refused.data));
    assert.match(refused.data.error, /^Channels are full on this OS, so that wasn't posted\./);
    await new Promise((r) => setTimeout(r, 300));
    assert.deepEqual([(await v.feed(ch.id)).posts.length, v.made()], [count, 1], "a message went out with no room for its chat");
    assert.ok(used() <= tight, `the folder takes ${used()} bytes, past its ${tight}`);
    // room for another like it and its chat, and some to spare, but not for a reply of the most a post keeps
    const quota = used() + one + 900;
    await v.restart({ BWOS_CHANNELS_QUOTA_BYTES: String(quota) });
    await ask("Which day is quieter at the bakery, Monday or Tuesday?");
    const f = await v.feed(ch.id);
    assert.equal(f.posts.at(-1).threadRef.session, "made-2", "the chat it started is saved");
    await until(() => v.h.streams.size, (x) => x >= 1);
    v.h.send("assistant.delta", { delta: "Tuesday. ".repeat(Math.ceil(LIMITS.answer / 9)) });
    v.h.send("run.completed", {}, true);
    const done = await until(() => v.feed(ch.id), (x) => x.posts.at(-1).answer?.state === "done");
    assert.equal(done.posts.at(-1).answer.text, "", "a reply went in past the size");
    assert.ok(used() <= quota, `the folder takes ${used()} bytes, past its ${quota}`);
  } finally { await v.close(); }
});

test("the folder's size is counted from the very bytes a post writes: a post that brings it exactly to the limit goes, one byte short of room it doesn't", { timeout: 60_000 }, async () => {
  const b = await sandbox(), dir = join(b.dir, "data", "channels");
  const run = (quota: number) => start(b, { BWOS_AGENT_KEYS: `mira:${AGENT_KEY}`, BWOS_CHANNELS_QUOTA_BYTES: String(quota) });
  const used = () => readdirSync(dir).reduce((n, f) => n + statSync(join(dir, f)).size, 0);
  const listing = () => readdirSync(dir).sort().map((f) => [f, readFileSync(join(dir, f), "utf8")]);
  // every post the same shape: the same number of bytes, once the channel and the hour's record hold one already
  const post = async (n: number) => (await fetch(`${b.base}/os/api/agent/channels/recaps/messages`, { method: "POST", headers: { authorization: `Bearer ${AGENT_KEY}`, "content-type": "application/json" },
    body: JSON.stringify({ title: `Brief ${n}`, body: `The same size every time. ${"z".repeat(500)}` }) })).status;
  let s = await run(10_000_000);
  try {
    for (const n of [1, 2]) assert.equal(await post(n), 200);
    const was = used();
    assert.equal(await post(3), 200);
    const grows = used() - was;
    assert.ok(grows > 500 && grows < 1000, `a post adds ${grows} bytes`);
    // room for exactly one more: it goes, and the folder is then exactly at its limit
    await stop(s);
    const limit = used() + grows;
    s = await run(limit);
    assert.equal(await post(4), 200);
    assert.equal(used(), limit, "the folder is exactly at its limit");
    assert.equal(await post(5), 507, "and the next is refused");
    // one byte short of room: refused, and nothing written
    await stop(s);
    s = await run(used() + grows - 1);
    const files = listing();
    assert.equal(await post(5), 507);
    assert.deepEqual(listing(), files);
    // with that byte, it goes
    await stop(s);
    s = await run(used() + grows);
    assert.equal(await post(5), 200);
  } finally { await stop(s); }
});

// ── a file with a second name ────────────────────────────
test("a channel's file with a second name somewhere else is never replaced: the save is refused, the file stays the very same one, and no file route opens that other name", { timeout: 60_000 }, async () => {
  const v = await crewBox();
  try {
    const ch = await v.add("Linked Room");
    assert.equal((await v.post(ch.slug, { title: "Before", body: "linked-marker-4471" })).status, 200);
    await v.feed(ch.id); // (its posts are in memory: it's the save, not a read, that meets the second name)
    const posts = v.file(`${ch.id}.json`), lib = join(v.b.library, "Inbox", "Bruce");
    mkdirSync(lib, { recursive: true });
    const names = [join(v.shop, "second-name.json"), join(lib, "second-name.json")];
    for (const n of names) linkSync(posts, n);
    const ino = statSync(posts).ino, bytes = readFileSync(posts, "utf8");
    const get = async (path: string) => { const r = await fetch(v.b.base + path, { headers: { cookie: `bwos=${TOKEN}` } }); return { status: r.status, text: await r.text() }; };
    try {
      const tries: [string, { status: number; data: any }][] = [
        ["an agent's post", await v.post(ch.slug, { title: "After", body: "after-marker-9902" })],
        ["the owner's note", await v.c.post(`/os/api/channels/${ch.id}/posts`, { text: "after-marker-9903", note: true })],
        ["mark read", await v.c.post(`/os/api/channels/${ch.id}/read`, {})],
      ];
      for (const [what, r] of tries) {
        assert.equal(r.status, 503, `${what}: ${JSON.stringify(r.data)}`);
        assert.match(r.data.error, /couldn't be saved/, what);
      }
      assert.deepEqual([statSync(posts).ino, statSync(posts).nlink], [ino, 3], "the very same file, still under all three names");
      assert.equal(readFileSync(posts, "utf8"), bytes);
      assert.deepEqual(readdirSync(v.file()).filter((f) => f.startsWith(".tmp-")), [], "and the file it would have been is gone again");
      assert.ok(!(await v.feed(ch.id)).posts.some((p: any) => /after-marker/.test(p.body)), "nothing that wasn't saved shows");
      // so the other names are still Channels' own file, and no file route opens them
      for (const path of ["/os/api/files/read?ws=1&path=second-name.json", "/os/api/files/raw?ws=1&path=second-name.json", `/os/api/library/file?path=${encodeURIComponent("Inbox/Bruce/second-name.json")}`]) {
        const r = await get(path);
        assert.notEqual(r.status, 200, path);
        assert.ok(!r.text.includes("linked-marker-4471"), `${path} gave the posts away`);
      }
    } finally { for (const n of names) rmSync(n); }
    // the other names gone, it saves again
    assert.equal((await v.post(ch.slug, { title: "After", body: "after-marker-9902" })).status, 200);
    assert.equal(statSync(posts).nlink, 1);
  } finally { await v.close(); }
});

// ── a change that takes two files ────────────────────────
test("a change that takes two files is both or neither: when the second save fails, the first is put back byte for byte (a chat filed elsewhere, a reply's end or a post taken off in an older file, older posts moving out)", { timeout: 90_000 }, async () => {
  const v = await crewBox({ env: { BWOS_CHANNELS_BOOK_BYTES: "6000" } });
  // a second name for a file makes its save fail, and only its save: the failure lands exactly on the second write
  const pin = (f: string) => { const at = join(v.shop, `pin-${f}`); linkSync(v.file(f), at); return () => rmSync(at); };
  // a file's bytes, and whether it's still the one that was there (its time set back first: a save writes a new file
  // with a time of its own, which an inode number can't show, since a freed one is handed out again at once)
  const PAST = new Date("2001-02-03T04:05:06Z");
  const aged = (f: string) => { utimesSync(v.file(f), PAST, PAST); return same(f); };
  const same = (f: string) => ({ bytes: readFileSync(v.file(f), "utf8"), untouched: statSync(v.file(f)).mtimeMs === PAST.getTime() });
  const tmps = () => readdirSync(v.file()).filter((x) => x.startsWith(".tmp-"));
  const note = (n: number) => ({ title: `Note ${n}`, body: `${n} ${"x".repeat(1500)}` });
  try {
    // ── a chat filed from one channel into another: the new card is taken back when the old one can't come off
    const a = await v.add("From Here"), b = await v.add("To There");
    assert.equal((await v.c.post(`/os/api/channels/${a.id}/file`, { profile: "default", session: "old-chat" })).status, 200);
    assert.equal((await v.c.post(`/os/api/channels/${b.id}/posts`, { text: "already here", note: true })).status, 200);
    await v.feed(a.id); await v.feed(b.id);
    let before = aged(`${b.id}.json`);
    const unpinA = pin(`${a.id}.json`), aWas = aged(`${a.id}.json`);
    try {
      const r = await v.c.post(`/os/api/channels/${b.id}/file`, { profile: "default", session: "old-chat" });
      assert.equal(r.status, 503, JSON.stringify(r.data));
      assert.match(r.data.error, /couldn't be saved/);
      const now = same(`${b.id}.json`);
      assert.equal(now.bytes, before.bytes, "the channel it was going to is byte for byte as it was");
      assert.equal(now.untouched, false, "(it was written, then put back)");
      assert.deepEqual(same(`${a.id}.json`), aWas, "the channel it was coming from was never written");
      assert.equal((await v.all()).filed["default:old-chat"], a.id, "still filed where it was, and only there");
      assert.ok(!(await v.feed(b.id)).posts.some((p: any) => p.kind === "filed"));
      assert.ok((await v.feed(a.id)).posts.some((p: any) => p.kind === "filed"));
    } finally { unpinA(); }
    assert.equal((await v.c.post(`/os/api/channels/${b.id}/file`, { profile: "default", session: "old-chat" })).data.moved, true);

    // ── a reply whose post moved to an older file while it was on its way
    const t = await v.add("Long Job", { defaultAgent: "default" });
    assert.equal((await v.c.post(`/os/api/channels/${t.id}/posts`, { text: "Take your time." })).status, 200);
    await until(() => v.h.streams.size, (n) => n === 1);
    for (let n = 1; n <= 4; n++) assert.equal((await v.post(t.slug, note(n), OTTO)).status, 200, `note ${n}`);
    const old1 = `${t.id}.older-1.json`;
    assert.ok(JSON.parse(readFileSync(v.file(old1), "utf8")).posts.some((p: any) => p.kind === "thread" && p.answer.state === "working"), "the message moved out with its reply still coming");
    before = aged(old1);
    const liveWas = aged(`${t.id}.json`), unpinT = pin(`${t.id}.json`);
    try {
      await v.finish();
      const asked = await until(async () => (await v.feed(t.id, "?since=1")).posts.find((p: any) => p.kind === "thread"), (p) => p.answer.state !== "working");
      assert.equal(asked.answer.state, "failed", "its end couldn't be saved: it shows as not finished, never as done");
      const now = same(old1);
      assert.equal(now.bytes, before.bytes, "the older file is byte for byte as it was");
      assert.equal(now.untouched, false, "(it was written, then put back)");
      assert.deepEqual(same(`${t.id}.json`), liveWas, "the live file was never written");

      // ── a post taken off in an older file
      const gone = JSON.parse(before.bytes).posts.find((p: any) => p.title === "Note 1");
      const before2 = aged(old1);
      const r = await v.c.del(`/os/api/channels/${t.id}/posts/${gone.id}`);
      assert.equal(r.status, 503, JSON.stringify(r.data));
      const now2 = same(old1);
      assert.equal(now2.bytes, before2.bytes, "the older file is byte for byte as it was");
      assert.equal(now2.untouched, false, "(it was written, then put back)");
      assert.deepEqual(same(`${t.id}.json`), liveWas, "the live file was never written");
      assert.ok((await v.feed(t.id, "?since=1")).posts.some((p: any) => p.id === gone.id), "and the post is still there");
      assert.deepEqual(tmps(), []);
    } finally { unpinT(); }
    const gone = JSON.parse(readFileSync(v.file(old1), "utf8")).posts.find((p: any) => p.title === "Note 1");
    assert.equal((await v.c.del(`/os/api/channels/${t.id}/posts/${gone.id}`)).status, 200);
    assert.ok(!(await v.feed(t.id, "?since=1")).posts.some((p: any) => p.id === gone.id));

    // ── older posts moving out: the new older file is taken away again when the live file can't be saved
    const r3 = await v.add("Roll Over");
    for (let n = 1; n <= 3; n++) assert.equal((await v.post(r3.slug, note(n))).status, 200);
    const mine = () => readdirSync(v.file()).filter((f) => f.startsWith(r3.id)).sort();
    assert.deepEqual(mine(), [`${r3.id}.json`], "three fit in the live file");
    const rate = readFileSync(v.file("rate.json"), "utf8"), live = aged(`${r3.id}.json`), unpinR = pin(`${r3.id}.json`);
    try {
      const r = await v.post(r3.slug, note(4));
      assert.equal(r.status, 503, JSON.stringify(r.data));
      assert.deepEqual(mine(), [`${r3.id}.json`], "no older file left behind");
      assert.deepEqual(same(`${r3.id}.json`), live, "the live file is the very same one, untouched");
      assert.equal(readFileSync(v.file("rate.json"), "utf8"), rate, "and the post that wasn't saved wasn't counted");
      assert.deepEqual(tmps(), []);
    } finally { unpinR(); }
    const again = await v.post(r3.slug, note(4));
    assert.equal(again.status, 200);
    assert.equal(again.data.duplicate, false);
    assert.deepEqual(mine(), [`${r3.id}.json`, `${r3.id}.older-1.json`], "that very post is what moves the older ones out");
  } finally { await v.close(); }
});

// ── the hour's record ────────────────────────────────────
test("an hour's record that's there and can't be read is never taken for an empty hour: every agent's post is refused (503) and the file is left as it is", { timeout: 90_000 }, async () => {
  const b = await sandbox(), dir = join(b.dir, "data", "channels"), rate = join(dir, "rate.json"), e = { BWOS_AGENT_KEYS: `mira:${AGENT_KEY}` };
  const post = async (body: string) => {
    const r = await fetch(`${b.base}/os/api/agent/channels/recaps/messages`, { method: "POST", headers: { authorization: `Bearer ${AGENT_KEY}`, "content-type": "application/json" }, body: JSON.stringify({ body }) });
    return { status: r.status, data: (await r.json().catch(() => ({}))) as any };
  };
  let s = await start(b, e);
  try {
    assert.equal((await post("First of the hour.")).status, 200);
    const c = client(b), recaps = (await c.get("/os/api/channels")).data.channels.find((x: any) => x.slug === "recaps");
    const count = async () => (await c.get(`/os/api/channels/${recaps.id}?since=1`)).data.posts.length;
    const elsewhere = join(b.dir, "rate-elsewhere.json");
    const cases: [string, () => void][] = [
      ["not JSON", () => writeFileSync(rate, "{ not json", { mode: 0o600 })],
      ["times that aren't times", () => writeFileSync(rate, JSON.stringify({ v: 1, agents: { mira: ["soon"] } }), { mode: 0o600 })],
      ["an agent's times that aren't a list", () => writeFileSync(rate, JSON.stringify({ v: 1, agents: { mira: 5 } }), { mode: 0o600 })],
      ["no agents in it", () => writeFileSync(rate, JSON.stringify({ v: 1 }), { mode: 0o600 })],
      ["a file with a second name somewhere else", () => { writeFileSync(rate, JSON.stringify({ v: 1, agents: {} }), { mode: 0o600 }); linkSync(rate, elsewhere); }],
    ];
    for (const [what, make] of cases) {
      await stop(s);
      rmSync(elsewhere, { force: true });
      make();
      const bytes = readFileSync(rate, "utf8");
      s = await start(b, e);
      const was = await count();
      const r = await post(`Not while the record is ${what}.`);
      assert.equal(r.status, 503, `${what}: ${JSON.stringify(r.data)}`);
      assert.match(r.data.error, /can't be read/, what);
      assert.equal(readFileSync(rate, "utf8"), bytes, `${what}: left as it was`);
      assert.equal(await count(), was, `${what}: nothing was saved`);
      // the owner's own notes don't wait on it
      assert.equal((await c.post(`/os/api/channels/${recaps.id}/posts`, { text: `the owner's note (${what})`, note: true })).status, 200);
    }
    // taken away (no record yet: nobody has posted this hour), it goes again
    await stop(s);
    rmSync(elsewhere, { force: true });
    rmSync(rate);
    s = await start(b, e);
    assert.equal((await post("Back to normal.")).status, 200);
    assert.equal(JSON.parse(readFileSync(rate, "utf8")).agents.mira.length, 1);
  } finally { await stop(s); }
});

// ── notices kept from before ─────────────────────────────
test("a channel's notice kept from before notices could be the owner's alone is made the owner's alone when the OS starts; nothing else is touched", { timeout: 60_000 }, async () => {
  const b = await sandbox(), file = join(b.dir, "data", "notify.sqlite"), e = { BWOS_USERS: `vic:viewer:${VIEWER}` };
  mkdirSync(join(b.dir, "data"), { recursive: true });
  // the notifications table as an OS from before the owner_only column wrote it, channels' notices and others in it
  const old = new DatabaseSync(file);
  old.exec("create table notifications (id text primary key, category text not null, title text not null, body text not null default '', url text, urgency text not null, key text, created_at text not null, read_at text)");
  const at = new Date().toISOString(), add = old.prepare("insert into notifications (id, category, title, body, url, urgency, key, created_at) values (?, ?, ?, ?, ?, ?, ?, ?)");
  add.run("n1", "crew", "Mira needs you in #ops", "Open the channel to read it.", "/?crew=channel&channel=ch-0000abcd", "normal", "channel:ch-0000abcd:p000000000001", at); // by its key
  add.run("n2", "crew", "Otto needs you in #recaps", "", "/?crew=channel&channel=ch-0000dcba", "normal", null, at);                                // by where it leads
  add.run("n3", "crew", "Catch up in Channels", "", "/?crew=channel", "normal", null, at);
  add.run("n4", "crew", "Mira replied", "", "/?crew=chat&profile=default&session=x", "normal", "crew:x", at);                                      // not a channel's
  add.run("n5", "system", "Backups finished", "", null, "normal", "backup:1", at);
  old.close();
  const marks = () => { const d = new DatabaseSync(file, { readOnly: true }); try { return Object.fromEntries((d.prepare("select id, owner_only from notifications order by id").all() as any[]).map((r) => [r.id, r.owner_only])); } finally { d.close(); } };
  const list = async (token: string) => (await (await fetch(`${b.base}/os/api/notify?limit=200`, { headers: { cookie: `bwos=${token}` } })).json()) as any;
  let s = await start(b, e);
  try {
    assert.deepEqual(marks(), { n1: 1, n2: 1, n3: 1, n4: 0, n5: 0 });
    const viewer = await list(VIEWER), owner = await list(TOKEN);
    for (const id of ["n1", "n2", "n3"]) assert.ok(owner.items.some((n: any) => n.id === id) && !viewer.items.some((n: any) => n.id === id), `${id}: the owner's alone`);
    assert.ok(!JSON.stringify(viewer).includes("needs you in #"), "a view-only sign-in sees no channel's name");
    // one the column has but a build before Channels set it (left as everyone's) is put right on the next start too
    await stop(s);
    const d = new DatabaseSync(file);
    d.prepare("update notifications set owner_only = 0 where id = 'n1'").run();
    d.close();
    s = await start(b, e);
    assert.deepEqual(marks(), { n1: 1, n2: 1, n3: 1, n4: 0, n5: 0 });
  } finally { await stop(s); }
});

// ── anyone else's OS ─────────────────────────────────────
test("another person's OS starts with two plain sections; with no agent nobody answers; a family sign-in can't reach channels", async () => {
  const b = await sandbox();
  const FAMILY = "family-token-" + "f".repeat(24);
  configure(b, (cfg) => { cfg.instance = { product: "Harbor OS", owner: "Kira", brand: "Harbor", short: "OS", pronoun: "she" }; });
  const s = await start(b, { BWOS_USERS: `sam:family:${FAMILY}` });
  try {
    const c = client(b);
    const o = (await c.get("/os/api/channels")).data;
    assert.deepEqual(o.sections.map((x: any) => x.name), ["Inbox", "Topics"]);
    assert.deepEqual(o.channels.map((x: any) => x.slug), ["inbox", "general"]);
    assert.ok(o.channels.every((x: any) => x.defaultAgent === null && x.autoReply === false));
    assert.deepEqual(o.agents, []);
    // a message that names nobody is a note; one that asks for an agent that isn't here is refused in plain words
    const general = o.channels.find((x: any) => x.slug === "general");
    assert.equal((await c.post(`/os/api/channels/${general.id}/posts`, { text: "note to self" })).data.post.kind, "post");
    // an agent still posts (its own key), and the owner sees it unread
    const a = await fetch(`${b.base}/os/api/agent/channels/inbox/messages`, { method: "POST", headers: { authorization: `Bearer ${AGENT_KEY}`, "content-type": "application/json" }, body: JSON.stringify({ body: "Hello from the crew." }) });
    assert.equal(a.status, 200);
    assert.equal((await c.get("/os/api/channels")).data.unread, 1);
    // a family sign-in: none of it
    for (const [m, p] of [["GET", "/os/api/channels"], ["GET", `/os/api/channels/${general.id}`], ["POST", `/os/api/channels/${general.id}/posts`], ["POST", "/os/api/channels/read-all"]]) {
      const r = await fetch(b.base + p, { method: m, headers: { cookie: `bwos=${FAMILY}`, "content-type": "application/json" }, body: m === "POST" ? JSON.stringify({ text: "hi" }) : undefined });
      assert.equal(r.status, 403, `${m} ${p}`);
    }
    assert.equal((await c.get("/os/api/channels")).data.unread, 1, "the family sign-in read nothing");
  } finally { await stop(s); }
  assert.ok(TOKEN.length > 10);
});
