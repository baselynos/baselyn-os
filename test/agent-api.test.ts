// The agent API's catalog and its build-never-destroy routes (server/agent-routes.ts), plus the `bwos` CLI and the
// `bwos-mcp` server (scripts/) driving the real server: what agents can add and edit, and everything they can't.
import { after, before, test } from "node:test";
import assert from "node:assert/strict";
import { execFile, spawn, type ChildProcess } from "node:child_process";
import { createServer, type Server } from "node:http";
import { chmodSync, existsSync, mkdirSync, readdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { promisify } from "node:util";
import sharp from "sharp";
import { AGENT_KEY, TOKEN, client, configure, sandbox, start, stop, type Box } from "./helpers.ts";
import { FEATURE_OFF } from "../src/lib/instance-defs.ts";
import { PDFDocument, PDFName, PDFString, StandardFonts } from "@cantoo/pdf-lib";

const REPO = resolve(import.meta.dirname, "..");
let box: Box, srv: ChildProcess, api: ReturnType<typeof client>, igBw = "";
// Studio → Voice speaks on the owner's xAI sign-in through Hermes: a stand-in for server/xai-voice.py
// (fixtures/fake-xai-voice.mjs) is "Hermes' Python". The API key is set to something that must never be used, and a
// stand-in for xAI's own /tts with that key counts any call that reaches it (there must be none).
const OTTO = "otto-key-" + "o".repeat(30), XAI_KEY = "xai-key-that-must-never-reach-voice";
const X = { calls: 0 };
let xai: Server, xaiBase = "", PY = "", HERMES = "", XLOG = "", XCTRL = "";
const helperCalls = () => existsSync(XLOG) ? readFileSync(XLOG, "utf8").trim().split("\n").filter(Boolean).map((l) => JSON.parse(l)) : [];
const speaks = () => helperCalls().filter((c) => c.cmd === "speak");
const agent = (path: string, init: RequestInit & { raw?: Uint8Array } = {}) =>
  fetch(box.base + path, {
    ...init,
    body: init.raw ?? init.body,
    headers: { authorization: `Bearer ${AGENT_KEY}`, ...(init.raw ? { "content-type": "application/octet-stream" } : { "content-type": "application/json" }), ...(init.headers ?? {}) },
  }).then(async (r) => ({ status: r.status, data: await r.json().catch(() => null) }));
const post = (path: string, body: unknown) => agent(path, { method: "POST", body: JSON.stringify(body) });
const patch = (path: string, body: unknown) => agent(path, { method: "PATCH", body: JSON.stringify(body) });
const cliEnv = () => ({ ...process.env, BWOS_URL: box.base, BWOS_AGENT_KEY: AGENT_KEY, BWOS_AGENT: "mira", HOME: box.dir });
const bwos = (...args: string[]) =>
  promisify(execFile)(process.execPath, [join(REPO, "scripts", "bwos.mjs"), ...args], { env: cliEnv() }).then(
    (r) => ({ code: 0, out: r.stdout, err: r.stderr }),
    (e) => ({ code: e.code as number, out: e.stdout as string, err: e.stderr as string }),
  );

before(async () => {
  xai = createServer((req, res) => {
    let raw = "";
    req.on("data", (d) => (raw += d)).on("end", () => {
      const u = new URL(req.url!, "http://x");
      if (u.pathname === "/xai/tts/voices") { res.end(JSON.stringify({ voices: [{ voice_id: "eve", name: "Eve" }, { voice_id: "rex", name: "Rex" }] })); return; }
      if (u.pathname === "/xai/tts") { X.calls++; res.setHeader("content-type", "audio/mpeg"); res.end(Buffer.alloc(2048, 1)); return; }
      res.writeHead(404); res.end("{}");
    });
  });
  await new Promise<void>((r) => xai.listen(0, "127.0.0.1", () => r()));
  xaiBase = `http://127.0.0.1:${(xai.address() as any).port}/xai`;
  box = await sandbox();
  igBw = join(box.dir, "nas", "instagram", "bruceworks");
  mkdirSync(igBw, { recursive: true });
  mkdirSync(join(box.dir, "Clients", "nws"), { recursive: true });
  const cfgPath = join(box.dir, "config.json"), cfg = JSON.parse(readFileSync(cfgPath, "utf8"));
  cfg.content.roots.push({ id: "ig-bw", name: "Instagram · Bruce Works", path: igBw, platform: "instagram", brand: "bruceworks" });
  cfg.projects = { roots: [{ path: join(box.dir, "Clients"), kind: "client" }] };
  cfg.studio.voiceAgents = { agentDaily: 200, crewDaily: 300 }; // small, so the caps are easy to reach
  mkdirSync(join(box.dir, "bin"));
  PY = join(box.dir, "bin", "hermes-python"); HERMES = join(box.dir, "hermes-agent"); XLOG = join(box.dir, "xai-voice.log"); XCTRL = join(box.dir, "xai-voice.ctrl");
  writeFileSync(PY, `#!/bin/sh\nexec "${process.execPath}" "${join(import.meta.dirname, "fixtures", "fake-xai-voice.mjs")}" "$@"\n`);
  chmodSync(PY, 0o755);
  cfg.studio.video = { xai: { python: PY, hermes: HERMES } }; // the owner's xAI sign-in through Hermes (§6s)
  writeFileSync(cfgPath, JSON.stringify(cfg));
  srv = await start(box, { XAI_API_KEY: XAI_KEY, BWOS_XAI_API: xaiBase, BWOS_AGENT_KEYS: `mira:${AGENT_KEY},otto:${OTTO}`, FAKE_XAI_LOG: XLOG, FAKE_XAI_CTRL: XCTRL });
  api = client(box);
});
after(async () => { if (srv) await stop(srv); xai?.close(); });

test("the catalog and whoami need an agent key, and say who you are and the rules", async () => {
  assert.equal((await fetch(`${box.base}/os/api/agent/actions`)).status, 403);
  assert.equal((await fetch(`${box.base}/os/api/agent/actions`, { headers: { authorization: "Bearer not-a-real-key-not-a-real-key" } })).status, 403);
  const r = await agent("/os/api/agent/actions");
  assert.equal(r.status, 200);
  assert.equal(r.data.agent, "mira");
  assert.ok(r.data.rules.some((x: string) => /never destroy/i.test(x)));
  const names = r.data.actions.map((a: any) => a.name);
  for (const n of ["whoami", "sites.add", "sites.edit", "ig.create", "ig.upload", "ig.update", "ig.export", "library.upload", "library.mkdir", "content.idea", "content.idea.update", "content.ideas", "jot.add", "projects.links.list", "projects.links.add", "projects.tasks.list", "projects.tasks.add", "projects.tasks.update"]) assert.ok(names.includes(n), n);
  assert.ok(!names.some((n: string) => /delete|remove|archive|approve|publish|post$/.test(n)), "no destroy or publish actions");
  assert.equal((await agent("/os/api/agent/whoami")).data.agent, "mira");
});

test("sites: an agent adds a site (it shows in the Web view), can't add it twice, and edits keep the old values", async () => {
  const add = await post("/os/api/agent/sites", { group: "mira", name: "Agent Test Site", desc: "Made by a test", url: "http://192.168.50.13:7999" });
  assert.equal(add.status, 200, JSON.stringify(add.data));
  assert.equal(add.data.service.addedBy, "mira");
  const web = await api.get("/os/api/services");
  const mira = web.data.groups.find((g: any) => g.id === "mira");
  assert.ok(mira.services.some((s: any) => s.name === "Agent Test Site" && s.addedBy === "mira"), "listed in the Web view");
  assert.equal((await post("/os/api/agent/sites", { group: "mira", name: "agent test site", url: "http://192.168.50.13:7998" })).status, 409, "same name");
  assert.equal((await post("/os/api/agent/sites", { group: "helios", name: "Other", url: "http://192.168.50.13:7999/" })).status, 409, "same address");
  assert.equal((await post("/os/api/agent/sites", { group: "mira", name: "Repo dupe", url: "http://127.0.0.1:9/comfy" })).status, 409, "an address already in the sites file (test/fixtures/sites.json)");
  assert.equal((await post("/os/api/agent/sites", { group: "mira", name: "Leaky", url: "https://x.example/?token=abc" })).status, 400, "no query strings");
  assert.equal((await post("/os/api/agent/sites", { group: "mira", name: "Creds", url: "https://user:pw@x.example" })).status, 400, "no user:password");
  assert.equal((await post("/os/api/agent/sites", { group: "mira", name: "Nowhere" })).status, 400, "needs an address");
  assert.equal((await post("/os/api/agent/sites", { group: "nope", name: "Lost", url: "http://10.0.0.9" })).status, 404, "unknown group");
  const grp = await post("/os/api/agent/sites", { newGroup: { id: "vps", name: "VPS edge", host: "203.0.113.10" }, name: "Edge Portal", public: "https://edge.example" });
  assert.equal(grp.status, 200, JSON.stringify(grp.data));
  assert.equal(grp.data.group, "vps");
  const edit = await patch("/os/api/agent/sites", { group: "mira", name: "Agent Test Site", set: { desc: "Changed", tags: ["retired"] } });
  assert.equal(edit.status, 200, JSON.stringify(edit.data));
  assert.deepEqual(edit.data.was, { desc: "Made by a test", tags: null });
  const after = (await agent("/os/api/agent/sites")).data.groups.find((g: any) => g.id === "mira").services.find((s: any) => s.name === "Agent Test Site");
  assert.equal(after.desc, "Changed");
  assert.deepEqual(after.tags, ["retired"]);
  assert.equal((await patch("/os/api/agent/sites", { group: "mira", name: "Bruce Works OS", set: { url: "" } })).status, 400, "nothing is cleared");
  assert.equal((await patch("/os/api/agent/sites", { group: "mira", name: "Ghost", set: { desc: "x" } })).status, 404);
  assert.equal((await agent("/os/api/agent/sites", { method: "DELETE" })).status, 404, "there is no delete");
  const overlay = JSON.parse(readFileSync(join(box.dir, "data", "sites.json"), "utf8"));
  assert.equal(overlay.added.length, 2);
  assert.equal(overlay.edits.length, 1);
});

test("instagram: an agent builds a Reel end to end (create, upload, panels, caption, ready, export) and can't post it", async () => {
  const c = await post("/os/api/agent/ig", { title: "Bruce Works Intro", format: "reel", caption: "Field Brief 01" });
  assert.equal(c.status, 200, JSON.stringify(c.data));
  assert.equal(c.data.code, "IG-01");
  assert.equal(c.data.status, "idea");
  const video = new Uint8Array(Buffer.from("not really an mp4, but the name says video"));
  const cover = new Uint8Array(await sharp({ create: { width: 1080, height: 1920, channels: 3, background: "#15181C" } }).jpeg().toBuffer());
  const up1 = await agent("/os/api/agent/ig/IG-01/upload?name=reel.mp4", { method: "POST", raw: video });
  assert.equal(up1.status, 200, JSON.stringify(up1.data));
  assert.equal(up1.data.rel, "01-source/reel.mp4");
  const up2 = await agent("/os/api/agent/ig/ig-01/upload?name=reel.mp4", { method: "POST", raw: video });
  assert.equal(up2.data.rel, "01-source/reel (2).mp4", "never overwrites");
  const up3 = await agent("/os/api/agent/ig/IG-01/upload?name=cover.jpg", { method: "POST", raw: cover });
  assert.equal(up3.status, 200);
  const u = await patch("/os/api/agent/ig/IG-01", { caption: "Field Brief 01 // What we do.", status: "ready",
    panels: [{ kind: "video", file: "01-source/reel.mp4" }, { kind: "image", file: "01-source/cover.jpg" }] });
  assert.equal(u.status, 200, JSON.stringify(u.data));
  assert.equal(u.data.status, "ready");
  assert.equal(u.data.panels.length, 2);
  assert.equal((await patch("/os/api/agent/ig/IG-01", { status: "posted" })).status, 403, "posting is Bruce's");
  assert.equal((await patch("/os/api/agent/ig/IG-01", { postedUrl: "https://example.com/p/x" })).status, 400, "only an instagram.com link marks it posted");
  assert.equal((await patch("/os/api/agent/ig/IG-01", { archived: true })).status, 403);
  assert.equal((await patch("/os/api/agent/ig/IG-01", { panels: [{ kind: "image", file: "../../secret.txt" }] })).status, 400, "panels stay inside the post");
  const ex = await post("/os/api/agent/ig/IG-01/export", {});
  assert.equal(ex.status, 200, JSON.stringify(ex.data));
  const folder = join(igBw, c.data.folder, "03-export");
  assert.deepEqual(readdirSync(folder).sort(), ["caption.txt", "cover.jpg"]);
  assert.equal(readFileSync(join(folder, "caption.txt"), "utf8"), "Field Brief 01 // What we do.\n");
  const d = await agent("/os/api/agent/ig/IG-01");
  assert.equal(d.data.files.length, 3);
  assert.equal((await agent("/os/api/agent/ig/IG-99")).status, 404);
  // The owner marks it posted; after that an agent can't move it back
  assert.equal((await api.put(`/os/api/ig/${c.data.id}`, { postedUrl: "https://www.instagram.com/reel/abc" })).status, 200);
  assert.equal((await patch("/os/api/agent/ig/IG-01", { status: "draft" })).status, 403);
  assert.equal((await patch("/os/api/agent/ig/IG-01", { postedUrl: "https://www.instagram.com/reel/other" })).status, 403, "a posted link already there stays");
});

test("library: an agent puts files in a folder (made if missing), never over another, and makes folders", async () => {
  const body = new Uint8Array(Buffer.from("# notes\n"));
  const a = await agent("/os/api/agent/library/upload?folder=Inbox/Claude&name=notes.md", { method: "POST", raw: body });
  assert.equal(a.status, 200, JSON.stringify(a.data));
  assert.equal(a.data.path, "Inbox/Claude/notes.md");
  const b = await agent("/os/api/agent/library/upload?folder=Inbox/Claude&name=notes.md", { method: "POST", raw: body });
  assert.equal(b.data.path, "Inbox/Claude/notes-1.md", "never overwrites");
  assert.equal(readFileSync(join(box.library, "Inbox", "Claude", "notes.md"), "utf8"), "# notes\n");
  const m = await post("/os/api/agent/library/folders", { parent: "", name: "IG-01 Bruce Works Intro" });
  assert.equal(m.status, 200, JSON.stringify(m.data));
  assert.ok(existsSync(join(box.library, "IG-01 Bruce Works Intro")));
  const l = await agent("/os/api/agent/library?path=Inbox/Claude");
  assert.equal(l.status, 200);
  assert.deepEqual(l.data.files.map((f: any) => f.name).sort(), ["notes-1.md", "notes.md"]);
  const top = await agent("/os/api/agent/library");
  assert.ok(top.data.folders.some((f: any) => f.name === "IG-01 Bruce Works Intro"));
  assert.equal((await agent("/os/api/agent/library/upload?folder=../outside&name=x.txt", { method: "POST", raw: body })).status >= 400, true, "can't climb out");
});

test("bwos CLI: lists what it can do, adds a site, uploads a file, explains a mistake", async () => {
  const list = await bwos();
  assert.equal(list.code, 0, list.err);
  assert.match(list.out, /you are mira/);
  assert.match(list.out, /bwos ig upload/);
  const add = await bwos("sites", "add", "--group", "helios", "--name", "CLI Site", "--url", "http://192.168.50.12:9999", "--tags", "api,test");
  assert.equal(add.code, 0, add.err);
  assert.deepEqual(JSON.parse(add.out).service.tags, ["api", "test"]);
  const f = join(box.dir, "clip.txt");
  writeFileSync(f, "hello");
  const up = await bwos("library", "upload", "--folder", "Inbox/Mira", f);
  assert.equal(up.code, 0, up.err);
  assert.equal(JSON.parse(up.out).path, "Inbox/Mira/clip.txt");
  const help = await bwos("ig", "update", "--help");
  assert.match(help.out, /--caption/);
  // Content → Ideas: save one, then read it back by tag with its whole note
  const note = "Outlier: 30x the creator's median.\n" + "Hook, why it worked, the Bruce Works version. ".repeat(20);
  const saved = await bwos("content", "idea", "--url", "https://instagram.com/reel/CLIreel_01/?igsh=q", "--title", "CLI Reel", "--note", note, "--tags", "outlier,instagram");
  assert.equal(saved.code, 0, saved.err);
  assert.equal(JSON.parse(saved.out).url, "https://www.instagram.com/reel/CLIreel_01");
  const read = await bwos("content", "ideas", "--tag", "outlier", "--by", "mira", "--limit", "5");
  assert.equal(read.code, 0, read.err);
  const got = JSON.parse(read.out);
  assert.equal(got.ideas.length, 1);
  assert.equal(got.ideas[0].note, note);
  assert.equal(JSON.parse((await bwos("content", "ideas", "--url", "https://www.instagram.com/p/CLIreel_01")).out).ideas[0].title, "CLI Reel");
  assert.match((await bwos("content", "ideas", "--help")).out, /--tag[\s\S]*--q[\s\S]*--by[\s\S]*--url[\s\S]*--limit/);
  const bad = await bwos("sites", "add", "--group", "mira", "--nme", "typo");
  assert.notEqual(bad.code, 0);
  assert.match(bad.err, /doesn't take --nme/);
  const dupe = await bwos("sites", "add", "--group", "helios", "--name", "CLI Site", "--url", "http://192.168.50.12:9998");
  assert.notEqual(dupe.code, 0);
  assert.match(dupe.err, /409/);
});

test("bwos-mcp: started before the OS, it hands over the tools as soon as the OS answers", async () => {
  // Hermes and the OS both start with the computer, and Hermes can be first
  let up = false;
  const os = createServer((_req, res) => {
    if (!up) return res.destroy();
    res.setHeader("content-type", "application/json");
    res.end(JSON.stringify({ agent: "nova", rules: [], actions: [{ name: "jot.add", method: "POST", path: "/os/api/agent/jot", summary: "Save a note." }] }));
  });
  await new Promise<void>((ok) => os.listen(0, "127.0.0.1", ok));
  const url = `http://127.0.0.1:${(os.address() as { port: number }).port}`;
  const mcp = spawn(process.execPath, [join(REPO, "scripts", "bwos-mcp.mjs")], { env: { ...cliEnv(), BWOS_URL: url, BWOS_AGENT_KEY: "k".repeat(32) }, stdio: ["pipe", "pipe", "ignore"] });
  const lines: any[] = [];
  let buf = "";
  mcp.stdout.on("data", (d) => { buf += d; const parts = buf.split("\n"); buf = parts.pop()!; for (const l of parts) if (l.trim()) lines.push(JSON.parse(l)); });
  const seen = async (is: (m: any) => boolean) => {
    for (let i = 0; i < 400; i++) { const hit = lines.find(is); if (hit) return hit; await new Promise((r) => setTimeout(r, 25)); }
    assert.fail("the tool server said nothing");
  };
  const list = async (id: number) => {
    mcp.stdin.write(JSON.stringify({ jsonrpc: "2.0", id, method: "tools/list" }) + "\n");
    return (await seen((m) => m.id === id)).result.tools.map((x: any) => x.name);
  };
  try {
    assert.deepEqual(await list(1), ["bwos_status"]);
    up = true;
    await seen((m) => m.method === "notifications/tools/list_changed");
    assert.deepEqual(await list(2), ["bwos_jot_add"]);
    assert.equal(lines.filter((m) => m.method).length, 1);
  } finally { mcp.kill(); os.closeAllConnections(); os.close(); }
});

test("bwos-mcp: initialize, tools from the catalog, a call that works and one that fails", async () => {
  const mcp = spawn(process.execPath, [join(REPO, "scripts", "bwos-mcp.mjs")], { env: cliEnv(), stdio: ["pipe", "pipe", "pipe"] });
  const replies = new Map<number, any>();
  let buf = "";
  mcp.stdout.on("data", (d) => {
    buf += d;
    let i;
    while ((i = buf.indexOf("\n")) >= 0) { const line = buf.slice(0, i); buf = buf.slice(i + 1); if (line.trim()) { const m = JSON.parse(line); replies.set(m.id, m); } }
  });
  const ask = async (id: number, method: string, params: unknown = {}) => {
    mcp.stdin.write(JSON.stringify({ jsonrpc: "2.0", id, method, params }) + "\n");
    for (let i = 0; i < 200 && !replies.has(id); i++) await new Promise((r) => setTimeout(r, 25));
    return replies.get(id);
  };
  try {
    const init = await ask(1, "initialize", { protocolVersion: "2025-06-18", capabilities: {}, clientInfo: { name: "test", version: "1" } });
    assert.equal(init.result.serverInfo.name, "bruce-works-os");
    assert.match(init.result.instructions, /never destroy/i);
    mcp.stdin.write(JSON.stringify({ jsonrpc: "2.0", method: "notifications/initialized" }) + "\n");
    const tools = (await ask(2, "tools/list")).result.tools;
    for (const n of ["bwos_voice_speak", "bwos_voice_list"]) assert.ok(tools.some((t: any) => t.name === n), n);
    const upload = tools.find((t: any) => t.name === "bwos_ig_upload");
    assert.ok(upload, "bwos_ig_upload");
    assert.ok(upload.inputSchema.required.includes("file"));
    assert.equal(tools.find((t: any) => t.name === "bwos_sites_list").annotations.readOnlyHint, true);
    const ideas = tools.find((t: any) => t.name === "bwos_content_ideas");
    assert.ok(ideas, "bwos_content_ideas");
    assert.equal(ideas.annotations.readOnlyHint, true);
    assert.deepEqual(Object.keys(ideas.inputSchema.properties).sort(), ["by", "limit", "q", "tag", "url"]);
    const who = await ask(3, "tools/call", { name: "bwos_whoami", arguments: {} });
    assert.equal(who.result.isError, false);
    assert.equal(JSON.parse(who.result.content[0].text).agent, "mira");
    const fail = await ask(4, "tools/call", { name: "bwos_sites_add", arguments: { group: "mira", name: "No address" } });
    assert.equal(fail.result.isError, true);
    assert.match(fail.result.content[0].text, /400/);
    assert.equal((await ask(5, "nope/method")).error.code, -32601);
  } finally {
    mcp.kill();
  }
});

test("ig details, profile and grid: the crew fills in growth details and the profile; the grid order and pins stay Bruce's", async () => {
  const c = await post("/os/api/agent/ig", { title: "Grid Test", format: "carousel", caption: "Grid test" });
  assert.equal(c.status, 200, JSON.stringify(c.data));
  const code = c.data.code;
  const d1 = await patch(`/os/api/agent/ig/${code}/details`, { cta: "Book the audit", links: [{ label: "Book the audit", url: "https://example.com/book/" }, "https://example.com/live-demo/"], topics: ["Small business", "Technology"], collaborators: ["@SomeShop", "other.shop"] });
  assert.equal(d1.status, 200, JSON.stringify(d1.data));
  assert.deepEqual(d1.data.changed.sort(), ["collaborators", "cta", "links", "topics"]);
  assert.equal(d1.data.details.links[1].label, "example.com/live-demo", "a bare URL gets a label");
  assert.deepEqual(d1.data.details.collaborators, ["@someshop", "@other.shop"]);
  assert.equal(d1.data.details.by.cta, "mira");
  assert.equal((await patch(`/os/api/agent/ig/${code}/details`, { links: ["example.com"] })).status, 400, "links need http(s)");
  assert.equal((await patch(`/os/api/agent/ig/${code}/details`, { topics: ["a", "b", "c", "d"] })).status, 400, "3 topics at most");
  assert.equal((await patch(`/os/api/agent/ig/${code}/details`, { tags: ["not a handle!"] })).status, 400);
  assert.equal((await patch(`/os/api/agent/ig/${code}/details`, { followers: 10 })).status, 400, "unknown fields are refused");
  assert.equal((await patch(`/os/api/agent/ig/${code}/details`, { cta: "" })).status, 403, "agents don't clear a field");
  const d2 = await patch(`/os/api/agent/ig/${code}/details`, { cta: "Try the live demo", firstComment: "Which job stalls for you?" });
  assert.deepEqual(d2.data.changed.sort(), ["cta", "firstComment"]);
  assert.equal(d2.data.details.topics.length, 2, "fields not sent stay");
  const act = await api.get("/os/api/content/activity?limit=20");
  assert.ok(act.data.some((a: any) => a.action === "ig.details" && /cta was "Book the audit"/.test(a.detail)), "the replaced value is in the log");
  const listed = await agent("/os/api/agent/ig");
  assert.ok(listed.data.posts.find((p: any) => p.code === code).details.includes("firstComment"));
  // The owner can clear a field from the post's Growth details
  const owner = await api.put(`/os/api/ig/${c.data.id}`, { details: { firstComment: "" } });
  assert.equal(owner.status, 200);
  assert.equal(owner.data.details.firstComment, undefined);

  // the profile
  const p1 = await patch("/os/api/agent/ig/profile", { bio: "Private AI command centers.\nBased in Example City.", links: [{ label: "Book the audit", url: "https://example.com/book/" }], highlights: ["Reels", "Builds"] });
  assert.equal(p1.status, 200, JSON.stringify(p1.data));
  assert.equal(p1.data.profile.by.bio, "mira");
  assert.equal((await patch("/os/api/agent/ig/profile", { bio: "x".repeat(151) })).status, 400, "Instagram bios are 150 characters");
  assert.equal((await patch("/os/api/agent/ig/profile", { links: Array.from({ length: 6 }, (_, i) => `https://e.com/${i}`) })).status, 400, "5 links in bio");
  assert.equal((await patch("/os/api/agent/ig/profile", { bio: "" })).status, 403);

  // the grid: the owner's order and pins; agents read it
  const g0 = await api.get("/os/api/ig/grid");
  assert.equal(g0.status, 200);
  assert.ok(g0.data.profile.bio.startsWith("Private AI"));
  const ids = g0.data.posts.map((p: any) => p.id);
  assert.ok(ids.length >= 2);
  const reordered = [...ids].reverse();
  const g1 = await api.put("/os/api/ig/grid", { order: reordered, pinned: [reordered[1]] });
  assert.equal(g1.status, 200, JSON.stringify(g1.data));
  assert.equal(g1.data.posts[0].id, reordered[1], "a pinned post comes first");
  assert.deepEqual(g1.data.posts.slice(1).map((p: any) => p.id), reordered.filter((x: string) => x !== reordered[1]));
  assert.equal((await api.put("/os/api/ig/grid", { order: reordered, pinned: ids.length >= 4 ? ids.slice(0, 4) : ["a", "b", "c", "d"] })).status, 400, "3 pins at most");
  assert.equal((await api.put("/os/api/ig/grid", { order: ["not-a-post"] })).status, 400);
  const fresh = await post("/os/api/agent/ig", { title: "Newest", format: "image" });
  assert.equal((await api.get("/os/api/ig/grid")).data.posts[1].id, fresh.data.id, "a post not placed yet sits right under the pins, like a new post on Instagram");
  const ag = await agent("/os/api/agent/ig/grid");
  assert.equal(ag.status, 200);
  assert.equal(ag.data.posts[0].pinned, true);
  assert.ok(ag.data.posts.some((p: any) => p.code === code && p.details.cta === "Try the live demo"));
  assert.equal((await agent("/os/api/ig/grid", { method: "PUT", body: JSON.stringify({ order: reordered }) })).status, 403, "the order is Bruce's");
  const cli = await bwos("ig", "details", code, "--keywords", "ai for small business,command center");
  assert.equal(cli.code, 0, cli.err);
  assert.match(cli.out, /keywords/);
});

test("ig highlight covers and username: agents upload covers into _profile/ (never over a file) and list them in highlight order", async () => {
  const png = new Uint8Array(await sharp({ create: { width: 1080, height: 1920, channels: 3, background: "#FEB019" } }).png().toBuffer());
  const up1 = await agent("/os/api/agent/ig/profile/upload?name=b.png", { method: "POST", raw: png });
  assert.equal(up1.status, 200, JSON.stringify(up1.data));
  assert.equal(up1.data.rel, "_profile/b.png");
  const up2 = await agent("/os/api/agent/ig/profile/upload?name=b.png", { method: "POST", raw: png });
  assert.equal(up2.data.rel, "_profile/b (2).png", "never over a file");
  assert.ok(existsSync(join(igBw, "_profile", "b.png")));
  assert.equal((await agent("/os/api/agent/ig/profile/upload?name=notes.txt", { method: "POST", raw: new TextEncoder().encode("hi") })).status, 400);
  const p = await patch("/os/api/agent/ig/profile", { handle: "@SampleBrand", highlights: ["Start Here", "Live Demo", "Workflows"], highlightCovers: ["_profile/b.png", "", "_profile/b (2).png"] });
  assert.equal(p.status, 200, JSON.stringify(p.data));
  assert.equal(p.data.profile.handle, "@samplebrand");
  assert.deepEqual(p.data.profile.highlightCovers, ["_profile/b.png", "", "_profile/b (2).png"], "a cover keeps its place");
  assert.equal((await patch("/os/api/agent/ig/profile", { highlightCovers: ["_profile/missing.png"] })).status, 404);
  assert.equal((await patch("/os/api/agent/ig/profile", { highlightCovers: ["../secret.png"] })).status, 400);
  assert.equal((await patch("/os/api/agent/ig/profile", { handle: "not a handle!" })).status, 400);
  const f = await fetch(`${box.base}/os/api/ig/profile/file?rel=${encodeURIComponent("_profile/b.png")}&w=120`, { headers: { cookie: `bwos=${TOKEN}` } });
  assert.equal(f.status, 200);
  assert.match(f.headers.get("content-type") ?? "", /image/);
});

test("ig format: an agent can switch a post's format and shape (logged), but not once it's posted", async () => {
  const c = await post("/os/api/agent/ig", { title: "Format Test", format: "reel" });
  const code = c.data.code;
  const a = await patch(`/os/api/agent/ig/${code}`, { format: "carousel" });
  assert.equal(a.status, 200, JSON.stringify(a.data));
  assert.equal(a.data.format, "carousel");
  assert.equal(a.data.aspect, "4:5", "leaving reel makes it 4:5");
  assert.equal((await patch(`/os/api/agent/ig/${code}`, { aspect: "3:4" })).data.aspect, "3:4");
  const b = await patch(`/os/api/agent/ig/${code}`, { format: "reel" });
  assert.equal(b.data.format, "reel");
  assert.equal(b.data.aspect, "9:16");
  const act = await api.get("/os/api/content/activity?limit=30");
  assert.ok(act.data.some((x: any) => x.action === "ig.format" && x.detail.includes(`${code}: carousel 3:4 → reel 9:16`)), "who switched it is in the log");
  assert.equal((await api.put(`/os/api/ig/${c.data.id}`, { postedUrl: "https://www.instagram.com/reel/fmt" })).status, 200);
  assert.equal((await patch(`/os/api/agent/ig/${code}`, { format: "carousel" })).status, 403, "a posted post's format is Bruce's");
});

test("ig posted link: an agent that posted records the link, which marks the post Posted", async () => {
  const c = await post("/os/api/agent/ig", { title: "Posted Link Test", format: "image" });
  const r = await patch(`/os/api/agent/ig/${c.data.code}`, { postedUrl: "https://www.instagram.com/p/agentposted/" });
  assert.equal(r.status, 200, JSON.stringify(r.data));
  assert.equal(r.data.status, "posted");
  assert.equal(r.data.postedUrl, "https://www.instagram.com/p/agentposted/");
  assert.ok(r.data.postedAt);
  assert.equal((await patch(`/os/api/agent/ig/${c.data.code}`, { postedUrl: "https://www.instagram.com/p/agentposted/" })).status, 200, "the same link again is fine");
});

test("pdf.prepare: an agent makes a flat form fillable into a new file, named from its labels; then fills it; signed PDFs refused; the catalog and the log have it", async () => {
  const { FLAT_FORMS } = await import("./office-pdf-flatforms.ts");
  const flat = await FLAT_FORMS.find((f) => f.name === "table")!.build(), file = join(box.library, "Inbox", "Bruce", "Order form.pdf");
  writeFileSync(file, flat);
  const cat = await agent("/os/api/agent/actions");
  assert.ok(cat.data.actions.some((a: any) => a.name === "pdf.prepare" && a.method === "POST"), "in the catalog");
  const r = await post("/os/api/agent/pdf/prepare", { path: "Inbox/Bruce/Order form.pdf" });
  assert.equal(r.status, 200, JSON.stringify(r.data));
  assert.equal(r.data.written.name, "Order form (fillable).pdf"); assert.match(r.data.written.where, /Inbox\/Bruce/);
  assert.equal(r.data.fields.length, 24);
  const names = r.data.fields.map((f: any) => f.name);
  for (const n of ["Item", "Description 2", "Total Price", "Notes", "Prepared by", "Approved"]) assert.ok(names.includes(n), `${n} in ${names.join(", ")}`);
  assert.equal(r.data.fields.find((f: any) => f.name === "Approved").type, "checkbox");
  assert.deepEqual(new Uint8Array(readFileSync(file)), flat, "the original isn't touched");
  // the new file is a form pdf.fields and pdf.fill read and fill
  const q = `path=${encodeURIComponent("Inbox/Bruce/Order form (fillable).pdf")}`, f = await agent(`/os/api/agent/pdf/fields?${q}`);
  assert.equal(f.data.fields.length, 24);
  const filled = await post("/os/api/agent/pdf/fill", { path: "Inbox/Bruce/Order form (fillable).pdf", values: { Item: "A-1", Description: "Ten boxes of paper", Approved: true } });
  assert.deepEqual(filled.data.set, ["Item", "Description", "Approved"]);
  assert.equal((await post("/os/api/agent/pdf/prepare", { path: "Inbox/Bruce/Order form.pdf" })).data.written.name, "Order form (fillable) 2.pdf", "never over a file");
  // a signed PDF is refused, and a PDF with nothing to fill in writes nothing
  const sd = await PDFDocument.create(); sd.addPage([200, 200]);
  const sig = sd.context.obj({ Type: "Sig", Filter: "Adobe.PPKLite", ByteRange: [0, 10, 20, 10], Contents: PDFString.of("x") });
  sd.context.register(sig); sd.catalog.set(PDFName.of("AcroForm"), sd.context.obj({ Fields: [], SigFlags: 3 }));
  writeFileSync(join(box.library, "Inbox", "Bruce", "Signed flat.pdf"), await sd.save());
  const signed = await post("/os/api/agent/pdf/prepare", { path: "Inbox/Bruce/Signed flat.pdf" });
  assert.equal(signed.status, 409); assert.match(JSON.stringify(signed.data), /digitally signed/);
  const blank = await PDFDocument.create(); blank.addPage([200, 200]).drawText("Nothing to fill in here.", { x: 20, y: 100, size: 10, font: await blank.embedFont(StandardFonts.Helvetica) });
  writeFileSync(join(box.library, "Inbox", "Bruce", "Letter.pdf"), await blank.save());
  const none = await post("/os/api/agent/pdf/prepare", { path: "Inbox/Bruce/Letter.pdf" });
  assert.equal(none.status, 200); assert.equal(none.data.written, null); assert.match(none.data.notes.join(" "), /No places to fill in/);
  const act = await api.get("/os/api/content/activity?limit=30");
  assert.ok(act.data.some((x: any) => x.action === "pdf.prepare" && /made 24 fields in a fillable copy of Order form.pdf/.test(x.detail)), "in the log");
});

test("pdf forms: an agent reads a form's fields with printed labels, fills it into a new file, and is told what was refused and why", async () => {
  const doc = await PDFDocument.create(), p = doc.addPage([400, 400]), font = await doc.embedFont(StandardFonts.Helvetica), form = doc.getForm();
  p.drawText("Full name:", { x: 20, y: 345, size: 11, font }); form.createTextField("f1").addToPage(p, { x: 90, y: 340, width: 200, height: 20 });
  form.createCheckBox("c1").addToPage(p, { x: 20, y: 300, width: 12, height: 12 }); p.drawText("I agree to the terms", { x: 38, y: 302, size: 11, font });
  const dd = form.createDropdown("state"); dd.addOptions(["CA", "NV"]); dd.addToPage(p, { x: 90, y: 250, width: 80, height: 20 }); p.drawText("State", { x: 90, y: 275, size: 11, font });
  const zip = form.createTextField("zip"); zip.setMaxLength(5); zip.addToPage(p, { x: 200, y: 250, width: 80, height: 20 }); zip.acroField.dict.set(PDFName.of("TU"), PDFString.of("ZIP code"));
  const original = await doc.save(), file = join(box.library, "Inbox", "Bruce", "Intake form.pdf");
  writeFileSync(file, original);
  const q = `path=${encodeURIComponent("Inbox/Bruce/Intake form.pdf")}`;
  const f = await agent(`/os/api/agent/pdf/fields?${q}`);
  assert.equal(f.status, 200, JSON.stringify(f.data));
  const by = Object.fromEntries(f.data.fields.map((x: any) => [x.name, x]));
  assert.equal(by.f1.label, "Full name"); assert.equal(by.c1.label, "I agree to the terms"); assert.equal(by.state.label, "State"); assert.equal(by.zip.label, "ZIP code");
  assert.deepEqual(by.state.choices, [{ value: "CA", label: "CA" }, { value: "NV", label: "NV" }]);
  assert.equal(by.zip.maxLength, 5); assert.equal(by.f1.page, 1); assert.equal(f.data.xfa, "none");
  const r = await post("/os/api/agent/pdf/fill", { path: "Inbox/Bruce/Intake form.pdf", values: { f1: "Ada Quill", c1: true, state: "NV", zip: "921011", nope: "x" } });
  assert.equal(r.status, 200, JSON.stringify(r.data));
  assert.deepEqual(r.data.set, ["f1", "c1", "state"]);
  assert.deepEqual(r.data.refused.map((x: any) => x.name).sort(), ["nope", "zip"]);
  assert.match(r.data.refused.find((x: any) => x.name === "zip").why, /at most 5 characters/);
  assert.equal(r.data.written.name, "Intake form (filled).pdf"); assert.match(r.data.written.where, /Inbox\/Bruce/);
  assert.deepEqual(new Uint8Array(readFileSync(file)), original, "the original isn't touched");
  const filled = await PDFDocument.load(readFileSync(join(box.library, "Inbox", "Bruce", "Intake form (filled).pdf")));
  assert.equal(filled.getForm().getTextField("f1").getText(), "Ada Quill");
  assert.equal(filled.getForm().getCheckBox("c1").isChecked(), true);
  assert.equal(filled.getForm().getFields().length, 4, "fields stay fields");
  const again = await post("/os/api/agent/pdf/fill", { path: "Inbox/Bruce/Intake form.pdf", values: { f1: "B" } });
  assert.equal(again.data.written.name, "Intake form (filled) 2.pdf", "never over a file");
  // a signed PDF is refused: filling it would break the signature
  const sd = await PDFDocument.create(); sd.addPage([200, 200]); const sf = sd.getForm().createTextField("x"); sf.addToPage(sd.getPage(0), { x: 10, y: 10, width: 50, height: 20 });
  const sig = sd.context.obj({ Type: "Sig", Filter: "Adobe.PPKLite", ByteRange: [0, 10, 20, 10], Contents: PDFString.of("x") });
  const sigField = sd.context.register(sd.context.obj({ FT: "Sig", T: PDFString.of("Signature1"), V: sd.context.register(sig), Subtype: "Widget", Rect: [100, 100, 150, 120], P: sd.getPage(0).ref }));
  sd.getForm().acroForm.dict.lookup(PDFName.of("Fields"), (await import("@cantoo/pdf-lib")).PDFArray).push(sigField); sd.getPage(0).node.Annots()!.push(sigField);
  writeFileSync(join(box.library, "Inbox", "Bruce", "Signed.pdf"), await sd.save());
  const signed = await post("/os/api/agent/pdf/fill", { path: "Inbox/Bruce/Signed.pdf", values: { x: "y" } });
  assert.equal(signed.status, 409); assert.match(JSON.stringify(signed.data), /digitally signed/);
  assert.equal((await agent(`/os/api/agent/pdf/fields?path=${encodeURIComponent("../secret.pdf")}`)).status >= 400, true);
  // the CLI reads the same catalog
  const cli = await bwos("pdf", "fields", "--path", "Inbox/Bruce/Intake form.pdf");
  assert.equal(cli.code, 0, cli.err); assert.match(cli.out, /Full name/);
  const act = await api.get("/os/api/content/activity?limit=30");
  assert.ok(act.data.some((x: any) => x.action === "pdf.fill" && /filled 3 fields of Intake form.pdf/.test(x.detail)), "the fill is in the log");
});
// ── Voice (server/tts.ts agentSpeak, AGENTS.md §6a): the crew's Studio → Voice takes on the owner's xAI sign-in ──────
const today = async (key = AGENT_KEY) => (await fetch(`${box.base}/os/api/agent/voice`, { headers: { authorization: `Bearer ${key}` } }).then((r) => r.json())).today;
const speak = (body: unknown, key = AGENT_KEY) =>
  fetch(`${box.base}/os/api/agent/voice`, { method: "POST", headers: { authorization: `Bearer ${key}`, "content-type": "application/json" }, body: JSON.stringify(body) })
    .then(async (r) => ({ status: r.status, data: await r.json().catch(() => null) }));
const libMeta = () => JSON.parse(readFileSync(join(box.dir, "data", "library-meta.json"), "utf8"));
const DAY = /\d{4}-\d{2}-\d{2}/.source;

test("voice: an agent's Eve take is spoken on the xAI sign-in through Hermes (never the API key), lands in its own inbox, and is logged without the text", async () => {
  const names = (await agent("/os/api/agent/actions")).data.actions.map((a: any) => a.name);
  for (const n of ["voice.speak", "voice.list"]) assert.ok(names.includes(n), n);
  const list = await agent("/os/api/agent/voice");
  assert.equal(list.status, 200);
  assert.deepEqual([list.data.status.ok, list.data.status.voices.map((v: any) => v.id)], [true, ["eve", "rex"]]);
  assert.doesNotMatch(JSON.stringify(list.data), new RegExp(XAI_KEY));
  assert.deepEqual([list.data.today.you, list.data.today.yourCap, list.data.today.crew, list.data.today.crewCap, list.data.today.left], [0, 200, 0, 300, 200]);
  assert.deepEqual(list.data.takes, []);

  const text = "Here's the plan. [pause] We ship Friday.";
  const r = await speak({ text });
  assert.equal(r.status, 200, JSON.stringify(r.data));
  assert.match(r.data.path, new RegExp(`^Inbox/Mira/${DAY}_here-s-the-plan-we-ship-friday__mira\\.mp3$`));
  assert.equal(statSync(join(box.library, r.data.path)).size, 2048);
  assert.deepEqual([r.data.via, r.data.usd, r.data.chars, r.data.today.you], ["xai-oauth", 0, text.length, text.length]);
  // Hermes' Python, isolated, the voice helper and Hermes' root; Eve by default, the tags passed through; no key near it
  const c = speaks().at(-1);
  assert.deepEqual(c.args.slice(0, 2), ["-I", "-B"]);
  assert.match(c.args[2], /server\/xai-voice\.py$/);
  assert.deepEqual([c.args[3], c.cmd], [HERMES, "speak"]);
  assert.deepEqual([c.input.voice, c.input.language, c.input.speed, c.input.format.codec, c.input.text], ["eve", "en", 1, "mp3", text]);
  assert.equal(c.keyReached, false, "neither XAI_API_KEY nor an xAI base-URL override reaches the helper");
  assert.ok(!existsSync(c.input.out), "the helper's file is cleaned up once it's in the Library");
  assert.equal(X.calls, 0, "the API key was never used");
  // filed like the owner's takes: the words, the voice, who made it and on what, in the Library's details
  const m = libMeta()[r.data.path];
  assert.deepEqual([m.agent, m.preset, m.prompt, m.tool], ["mira", "voice:eve", text, "xAI (sign-in)"]);
  // the activity log: who, where, how many characters, on what; never the words
  const act = (await api.get("/os/api/content/activity?limit=20")).data.find((a: any) => a.action === "voice.speak");
  assert.ok(act, "logged");
  assert.match(act.detail, new RegExp(`into ${r.data.path.replace(/[.]/g, "\\.")}: ${text.length} characters, eve, on the xAI sign-in$`));
  assert.doesNotMatch(act.detail, /We ship Friday|\[pause\]/);
  // the day's count is kept in the data folder (a restart doesn't reset it), without the words
  const kept = readFileSync(join(box.dir, "data", "studio-crew-voice.json"), "utf8");
  assert.equal(JSON.parse(kept).by.mira, text.length);
  assert.doesNotMatch(kept, /We ship Friday/);
  // what isn't a take is refused before xAI is asked, and counts nothing
  const calls = speaks().length;
  assert.equal((await speak({ text: "  " })).status, 400);
  assert.equal((await speak({ text: "x".repeat(20_001) })).status, 413);
  assert.match((await speak({ text: "hi", language: "klingon" })).data.error, /language is one of/);
  assert.match((await speak({ text: "hi", voice: "../../etc" })).data.error, /voice is a voice id/);
  assert.match((await speak({ text: "hi", speed: 3 })).data.error, /speed is 0\.7 to 1\.5/);
  assert.match((await speak({ text: "hi", format: "ogg" })).data.error, /format is mp3 or wav/);
  assert.match((await speak({ text: "hi", project: "Nowhere Inc" })).data.error, /no project "Nowhere Inc"/);
  assert.match((await speak({ text: "hi", folder: "../../outside" })).data.error, /can't save into/);
  assert.equal(speaks().length, calls, "none of those reached xAI");
  assert.equal((await today()).you, text.length);
  // the owner's own door stays the owner's
  assert.equal((await agent("/os/api/tts", { method: "POST", body: JSON.stringify({ text: "hi" }) })).status, 403);
});

test("voice: bwos voice speak --voice eve --text @narration.txt --project nws files the take in the project's Assets/Voice", async () => {
  const narration = join(box.dir, "narration.txt");
  writeFileSync(narration, "Northwind Staffing puts nurses on shifts fast.\n");
  const r = await bwos("voice", "speak", "--voice", "eve", "--text", `@${narration}`, "--project", "nws", "--name", "nws-explainer");
  assert.equal(r.code, 0, r.err);
  const out = JSON.parse(r.out);
  assert.match(out.path, new RegExp(`^~nws/Voice/${DAY}_nws-explainer__mira\\.mp3$`));
  assert.ok(existsSync(join(box.dir, "Clients", "nws", "Assets", "Voice", out.path.split("/").pop())), "in the project's Assets/Voice");
  assert.equal(out.chars, "Northwind Staffing puts nurses on shifts fast.".length);
  // any Library folder works too, a project's Audio for one
  const audio = await bwos("voice", "speak", "--text", "Shift filled.", "--folder", "~nws/Audio", "--name", "nws-short");
  assert.equal(audio.code, 0, audio.err);
  assert.match(JSON.parse(audio.out).path, new RegExp(`^~nws/Audio/${DAY}_nws-short__mira\\.mp3$`));
  const list = JSON.parse((await bwos("voice", "list")).out);
  assert.deepEqual(list.takes.map((t: any) => t.path.split("/").slice(0, 2).join("/")), ["~nws/Audio", "~nws/Voice", "Inbox/Mira"], "newest first, the agent's own");
  assert.equal(list.today.you, list.takes.reduce((s: number, t: any) => s + t.chars, 0));
  // otto has none of mira's
  assert.deepEqual((await (await fetch(`${box.base}/os/api/agent/voice`, { headers: { authorization: `Bearer ${OTTO}` } })).json()).takes, []);
});

test("voice: signed out of xAI on Hermes, a take is refused (409) with how to sign in again, counts nothing, and never falls back to the key", async () => {
  writeFileSync(XCTRL, "signedout");
  try {
    const before = (await today()).you;
    const r = await speak({ text: "hi" });
    assert.equal(r.status, 409);
    assert.match(r.data.error, /^xAI isn't signed in on Hermes \(sign in again with: hermes auth add xai-oauth\)\. Voice never falls back to the xAI API key\./);
    assert.equal((await today()).you, before);
    const own = await api.post("/os/api/tts", { text: "Owner take two." });
    assert.equal(own.status, 409, "the owner's take doesn't fall back either");
    assert.equal(X.calls, 0);
  } finally { writeFileSync(XCTRL, ""); }
});

test("voice: the day's characters are counted before xAI is asked: 429 past your cap or the crew's, a refusal gives them back, a lost take keeps them", async () => {
  let used = (await today()).you;
  // xAI refuses: nothing was spoken, so nothing stays counted
  const no = await speak({ text: "x".repeat(30), voice: "nobody" });
  assert.equal(no.status, 400);
  assert.equal(no.data.error, "xAI said 404: TTS synthesis failed: Voice 'nobody' not found (its 30 characters weren't counted)");
  assert.equal((await today()).you, used);
  // xAI answered with no audio: it may have spoken it, so the characters stay counted (and the log says so)
  const lost = await speak({ text: "y".repeat(10), voice: "mute" });
  assert.equal(lost.status, 502);
  assert.match(lost.data.error, /no audio.*its 10 characters stay counted/);
  assert.equal((await today()).you, used += 10);
  assert.ok((await api.get("/os/api/content/activity?limit=20")).data.some((a: any) => a.action === "voice.speak" && /a 10-character voice take failed after xAI was asked \(xAI sent back no audio/.test(a.detail)));
  // one character past the cap: refused before xAI is asked, with the numbers
  const left = 200 - used, calls = speaks().length;
  const over = await speak({ text: "z".repeat(left + 1) });
  assert.equal(over.status, 429);
  assert.match(over.data.error, new RegExp(`that take is ${left + 1} characters and you've used ${used} of your 200 voice characters for today; the count starts over at midnight \\(America/Los_Angeles\\)\\. Ask Bruce if it can't wait\\.`));
  assert.equal(speaks().length, calls, "xAI wasn't asked");
  // right up to the cap is fine
  const full = await speak({ text: "z".repeat(left) });
  assert.equal(full.status, 200, JSON.stringify(full.data));
  assert.deepEqual([full.data.today.you, full.data.today.left], [200, 0]);
  assert.equal((await speak({ text: "a" })).status, 429);
  // the crew's cap: otto has room of his own, the crew doesn't
  const crew = await speak({ text: "o".repeat(101) }, OTTO);
  assert.equal(crew.status, 429);
  assert.match(crew.data.error, /the crew has used 200 of its 300 voice characters for today/);
  assert.equal((await speak({ text: "o".repeat(100) }, OTTO)).status, 200);
  const t = await today(OTTO);
  assert.deepEqual([t.you, t.crew, t.left], [100, 300, 0]);
  assert.equal((await speak({ text: "o" }, OTTO)).status, 429);
  // The owner's own takes go on the same sign-in, and aren't counted
  const own = await api.post("/os/api/tts", { text: "Owner take." });
  assert.equal(own.status, 200, JSON.stringify(own.data));
  assert.match(own.data.path, new RegExp(`^Inbox/Studio/Voice/${DAY}_owner-take__voice\\.mp3$`));
  assert.deepEqual([own.data.via, own.data.usd], ["xai-oauth", 0]);
  assert.equal(speaks().at(-1).input.text, "Owner take.");
  assert.equal((await api.get("/os/api/tts")).data.via, "xai-oauth");
  assert.equal((await today(OTTO)).crew, 300);
  assert.equal(X.calls, 0, "the API key was never used");
});

test("voice: switched off (Settings → Features), the agent route answers 404 and drops out of the catalog", async () => {
  assert.equal((await api.put("/os/api/features", { voice: false })).status, 200);
  try {
    const r = await speak({ text: "hi" });
    assert.deepEqual([r.status, r.data.error], [404, FEATURE_OFF]);
    assert.equal((await agent("/os/api/agent/voice")).status, 404);
    assert.ok(!(await agent("/os/api/agent/actions")).data.actions.some((a: any) => a.name.startsWith("voice.")));
  } finally {
    assert.equal((await api.put("/os/api/features", { voice: true })).status, 200);
  }
  assert.ok((await agent("/os/api/agent/actions")).data.actions.some((a: any) => a.name === "voice.speak"));
});

test("voice: no agent key is refused; an OS without the xAI sign-in won't let the crew speak on the API key; caps at 0 are refused", async () => {
  assert.equal((await fetch(`${box.base}/os/api/agent/voice`, { method: "POST", body: "{}" })).status, 403);
  for (const [signIn, caps, code, said] of [
    [false, undefined, 503, /this OS has no xAI sign-in through Hermes \(studio\.video\.xai\), and the crew never speaks on the xAI API key; ask Bruce/],
    [true, { agentDaily: 0, crewDaily: 100 }, 403, /the crew doesn't make voice takes on this OS \(studio\.voiceAgents\.agentDaily \/ crewDaily is 0\); ask Bruce/],
  ] as const) {
    const b = await sandbox();
    configure(b, (c) => { if (caps) c.studio.voiceAgents = caps; if (signIn) c.studio.video = { xai: { python: PY, hermes: HERMES } }; });
    const s = await start(b, { XAI_API_KEY: XAI_KEY, BWOS_XAI_API: xaiBase });
    try {
      const r = await fetch(`${b.base}/os/api/agent/voice`, { method: "POST", headers: { authorization: `Bearer ${AGENT_KEY}`, "content-type": "application/json" }, body: JSON.stringify({ text: "hi" }) });
      assert.equal(r.status, code);
      assert.match((await r.json()).error, said);
      assert.equal(X.calls, 0, "the key is never used for the crew");
    } finally { await stop(s); }
  }
});
