// Projects end to end against the real server, a FAKE NAS (a temp "20 - Business" with ventures incl. the legacy
// "Other Business Ventures", and a "25 - Clients" that only appears mid-test) and a FAKE Hermes API server (nothing real
// is called): discovery without writes, create / edit / archive / set up (mkdir-only), path containment and symlink
// escapes, the NAS going offline, the Library over each project's Assets/ (upload, move, archive, the per-project toggle),
// Studio saving into a project, the Files workspace, project chats (brief on the first turn only, never from chat text;
// the transcript saved to Chats/, redacted, one file per chat), Jot's project filter + its v2 → v3 move, and the read-only
// agent API.
import { after, before, test } from "node:test";
import assert from "node:assert/strict";
import { createServer, type Server } from "node:http";
import { chmodSync, existsSync, linkSync, mkdirSync, readdirSync, readFileSync, renameSync, statSync, symlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import type { ChildProcess } from "node:child_process";
import sharp from "sharp";
import { AGENT_KEY, client, sandbox, start, stop, type Box } from "./helpers.ts";
import { dayKey } from "../src/lib/when.ts";

const KEY = "hermes-default-" + "d".repeat(24);
const SECRET = "sk-ant-" + "Z".repeat(40);
let box: Box, srv: ChildProcess, api: ReturnType<typeof client>, hermes: Server;
let nas = "", biz = "", clients = "", outside = "";
const H = { n: 0, streams: [] as { id: string; body: any }[], history: {} as Record<string, any[]>, titles: {} as Record<string, string | null> };

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const until = async <T,>(fn: () => Promise<T> | T, ok: (v: T) => boolean, ms = 8000) => {
  const end = Date.now() + ms;
  for (;;) { const v = await fn(); if (ok(v)) return v; if (Date.now() > end) throw new Error(`timed out; last: ${JSON.stringify(v).slice(0, 400)}`); await sleep(80); }
};
const agent = (method: string, path: string, body?: unknown) => fetch(box.base + path, {
  method, headers: { authorization: `Bearer ${AGENT_KEY}`, ...(body ? { "content-type": "application/json" } : {}) }, body: body ? JSON.stringify(body) : undefined,
});
const upload = (folder: string, name: string, bytes: Uint8Array) => api.raw("POST", `/os/api/library/upload?folder=${encodeURIComponent(folder)}&name=${encodeURIComponent(name)}`, bytes);
const tree = (dir: string): string[] => existsSync(dir) ? readdirSync(dir, { recursive: true, withFileTypes: false } as any).map(String).sort() : [];

function fakeHermes() {
  return createServer((req, res) => {
    let b = "";
    req.on("data", (d) => (b += d)).on("end", () => {
      const body = b ? JSON.parse(b) : null;
      const json = (code: number, v: unknown) => { res.writeHead(code, { "content-type": "application/json" }); res.end(JSON.stringify(v)); };
      if (req.headers.authorization !== `Bearer ${KEY}`) return json(401, { error: { message: "bad key" } });
      const url = new URL(req.url!, "http://x");
      if (url.pathname === "/v1/capabilities") return json(200, {});
      if (url.pathname === "/api/sessions" && req.method === "POST") { const id = `api_p_${++H.n}`; H.history[id] = []; H.titles[id] = null; return json(200, { session: { id } }); }
      if (url.pathname === "/api/sessions") return json(200, { sessions: Object.keys(H.history).map((id) => ({ id, title: H.titles[id], source: "api_server", started_at: 1, message_count: H.history[id].length })) });
      const msgs = url.pathname.match(/^\/api\/sessions\/([^/]+)\/messages$/);
      if (msgs) return json(200, { messages: H.history[decodeURIComponent(msgs[1])] ?? [] });
      const chat = url.pathname.match(/^\/api\/sessions\/([^/]+)\/chat\/stream$/);
      if (chat) {
        const id = decodeURIComponent(chat[1]);
        H.streams.push({ id, body });
        const h = (H.history[id] ??= []);
        const t = Date.now() / 1000;
        h.push({ role: "user", content: body.input, timestamp: t });
        h.push({ role: "assistant", content: `Noted (turn ${h.length / 2 + 0.5}). My key is ${SECRET}.`, timestamp: t + 1 });
        if (h.length >= 4) H.titles[id] = "Logo refresh"; // Hermes titles the chat after a while
        res.writeHead(200, { "content-type": "text/event-stream" });
        res.end([["run.started", { run_id: "r1" }], ["assistant.delta", { delta: "Noted" }], ["run.completed", { session_id: id, usage: { input_tokens: 10 } }], ["done", {}]]
          .map(([e, d]) => `event: ${e}\ndata: ${JSON.stringify(d)}\n\n`).join(""));
        return;
      }
      json(404, { error: "not found" });
    });
  });
}

before(async () => {
  hermes = fakeHermes();
  await new Promise<void>((r) => hermes.listen(0, "127.0.0.1", () => r()));
  box = await sandbox();
  nas = join(box.dir, "nas", "Bruce");
  biz = join(nas, "20 - Business");
  clients = join(nas, "25 - Clients");
  outside = join(box.dir, "outside");
  for (const d of ["Bruce Works", "Lumen Jewelry/Assets", "Other Business Ventures", ".hidden", "Sterling Power"]) mkdirSync(join(biz, d), { recursive: true });
  mkdirSync(outside, { recursive: true });
  writeFileSync(join(outside, "secret.txt"), "not yours");
  writeFileSync(join(biz, "Lumen Jewelry", "notes.txt"), "keep me");
  await sharp({ create: { width: 32, height: 32, channels: 3, background: "#c97fb0" } }).png().toFile(join(biz, "Lumen Jewelry", "Assets", "logo.png"));
  symlinkSync(outside, join(biz, "Escape")); // a link in the root is never a project
  writeFileSync(join(biz, "Sterling Power", "project.json"), JSON.stringify({ name: "Sterling Power Co.", color: "#46a6b8", status: "paused", notes: "Solar", bogus: "dropped", kind: "client" }));
  const cfg = JSON.parse(readFileSync(join(box.dir, "config.json"), "utf8"));
  cfg.projects = { roots: [{ path: biz, kind: "mine", exclude: ["Other Business Ventures"] }, { path: clients, kind: "client" }] };
  cfg.hermes = { api: `http://127.0.0.1:${(hermes.address() as any).port}`, profiles: [{ id: "default", name: "Mira" }] };
  writeFileSync(join(box.dir, "config.json"), JSON.stringify(cfg));
  const bin = join(box.dir, "bin");
  mkdirSync(bin);
  await sharp({ create: { width: 24, height: 24, channels: 3, background: "#feb019" } }).png().toFile(join(box.dir, "made.png"));
  // Studio's `codex exec`: says which thread it is and "generates" one image there
  writeFileSync(join(bin, "codex"), `#!/usr/bin/env node
const { mkdirSync, copyFileSync } = require("node:fs");
const dir = process.env.CODEX_HOME + "/generated_images/thread-1";
mkdirSync(dir, { recursive: true });
copyFileSync(${JSON.stringify(join(box.dir, "made.png"))}, dir + "/img.png");
console.log(JSON.stringify({ type: "thread.started", thread_id: "thread-1" }));
`);
  chmodSync(join(bin, "codex"), 0o755);
  srv = await start(box, { HERMES_KEY_DEFAULT: KEY, PATH: `${bin}:${process.env.PATH}`, CODEX_HOME: join(box.dir, "codex-home") });
  api = client(box);
});
after(async () => { if (srv) await stop(srv); hermes?.close(); });

test("discovery: every venture folder is a project, the legacy folder, dotfolders and links aren't, nothing is written", async () => {
  const before = tree(biz);
  const r = await api.get("/os/api/projects");
  assert.equal(r.status, 200, JSON.stringify(r.data));
  assert.deepEqual(r.data.projects.map((p: any) => [p.id, p.kind]), [["bruce-works", "mine"], ["lumen-jewelry", "mine"], ["sterling-power", "mine"]]);
  const st = r.data.projects.find((p: any) => p.id === "sterling-power");
  assert.deepEqual([st.name, st.color, st.status, st.notes, st.kind, st.saved], ["Sterling Power Co.", "#46a6b8", "paused", "Solar", "mine", true], "project.json is read; its kind can't move it out of its root");
  const kj = r.data.projects.find((p: any) => p.id === "lumen-jewelry");
  assert.deepEqual([kj.name, kj.saved, kj.setUp, kj.counts.assets], ["Lumen Jewelry", false, true, 1]);
  assert.match(kj.color, /^#[0-9a-f]{6}$/);
  assert.deepEqual(r.data.roots.map((x: any) => [x.name, x.online]), [["20 - Business", true], ["25 - Clients", false]]);
  assert.deepEqual(tree(biz), before, "listing projects never writes");
  assert.ok(!existsSync(clients), "an offline root is never made");
});

test("create, edit, archive and set up: mkdir-only, project.json validated, nothing overwritten or deleted", async () => {
  let r = await api.post("/os/api/projects", { name: "Acme Dental", kind: "client" });
  assert.equal(r.status, 503, "no clients folder yet (the NAS rulebook step) → refused");
  assert.match(r.data.error, /25 - Clients isn't reachable/);
  assert.ok(!existsSync(clients), "and nothing was made on local disk");
  mkdirSync(clients); // The owner makes 25 - Clients on the NAS

  r = await api.post("/os/api/projects", { name: "  Acme Dental  ", kind: "client", contact: "Dr. Ruiz", color: "#5B7BD6", notes: "Two offices", evil: "x", created: "1999-01-01T00:00:00Z" });
  assert.equal(r.status, 200, JSON.stringify(r.data));
  assert.deepEqual([r.data.id, r.data.kind, r.data.name, r.data.color, r.data.status], ["acme-dental", "client", "Acme Dental", "#5b7bd6", "active"]);
  const dir = join(clients, "Acme Dental");
  for (const d of ["Assets/Images", "Assets/Video", "Assets/Audio", "Assets/Motion", "Assets/Voice", "Assets/YouTube", "Chats", "Docs", "Web", "Files"]) assert.ok(statSync(join(dir, d)).isDirectory(), d);
  const pj = JSON.parse(readFileSync(join(dir, "project.json"), "utf8"));
  assert.deepEqual(Object.keys(pj).sort(), ["color", "contact", "created", "kind", "name", "notes", "status", "updated"], "unknown keys are dropped");
  assert.equal(statSync(join(dir, "project.json")).mode & 0o777, 0o644);
  assert.notEqual(pj.created, "1999-01-01T00:00:00Z", "the server stamps created");

  assert.equal((await api.post("/os/api/projects", { name: "Acme Dental", kind: "client" })).status, 409, "an existing folder is never taken over");
  for (const bad of [{ name: "", kind: "mine" }, { name: "x", kind: "friend" }, { name: "x", kind: "mine", color: "red" }, { name: "x", kind: "mine", status: "gone" }, { name: "x".repeat(81), kind: "mine" }, { name: "...", kind: "mine" }])
    assert.equal((await api.post("/os/api/projects", bad)).status, 400, JSON.stringify(bad));
  r = await api.post("/os/api/projects", { name: "../../../outside/Pwned", kind: "mine" });
  assert.equal(r.status, 200);
  assert.ok(existsSync(join(biz, "outside Pwned")) && !existsSync(join(outside, "Pwned")), "a name can only ever be one folder inside its root");

  r = await api.patch("/os/api/projects/acme-dental", { name: "Acme Dental Group", status: "paused", color: "#3fa37a", kind: "mine", extra: 1 });
  assert.equal(r.status, 200, JSON.stringify(r.data));
  assert.deepEqual([r.data.name, r.data.status, r.data.kind, r.data.id], ["Acme Dental Group", "paused", "client", "acme-dental"], "the folder (and id) stay; kind follows the root");
  assert.ok(existsSync(dir), "renaming a project never renames its folder");
  r = await api.patch("/os/api/projects/acme-dental", { status: "done" }); // archive = a status
  assert.equal(r.data.status, "done");
  assert.ok(statSync(join(dir, "Docs")).isDirectory(), "archiving deletes nothing");
  assert.equal((await api.patch("/os/api/projects/acme-dental", { status: "deleted" })).status, 400);
  assert.equal((await api.patch("/os/api/projects/nope", { status: "done" })).status, 404);

  // a venture without the layout: Set up folders adds what's missing and leaves everything else alone
  const kj = join(biz, "Lumen Jewelry");
  const logo = readFileSync(join(kj, "Assets", "logo.png"));
  r = await api.post("/os/api/projects/lumen-jewelry/setup");
  assert.equal(r.status, 200, JSON.stringify(r.data));
  assert.ok(!r.data.made.includes("Assets") && r.data.made.includes("Assets/Images") && r.data.made.includes("Docs"));
  assert.deepEqual(readFileSync(join(kj, "Assets", "logo.png")), logo);
  assert.equal(readFileSync(join(kj, "notes.txt"), "utf8"), "keep me");
  assert.ok(!existsSync(join(kj, "project.json")), "Set up folders only makes folders");
  assert.deepEqual((await api.post("/os/api/projects/lumen-jewelry/setup")).data.made, [], "running it again changes nothing");
});

test("containment: no path, name or link leads out of a project", async () => {
  // a link inside Assets that points outside the project
  symlinkSync(outside, join(biz, "Lumen Jewelry", "Assets", "Images", "leak"));
  for (const p of ["~lumen-jewelry/../../Bruce Works/x.png", "~lumen-jewelry/Images/leak/secret.txt", "~../outside/secret.txt", "~lumen-jewelry/../../../outside/secret.txt"]) {
    const r = await api.get(`/os/api/library/file?path=${encodeURIComponent(p)}`);
    assert.ok(r.status >= 400, `${p} → ${r.status}`);
  }
  const up = await upload("~lumen-jewelry/Images/leak", "x.png", new Uint8Array(10));
  assert.ok(up.status >= 400, "no upload through a link out of the project");
  assert.deepEqual(readdirSync(outside).sort(), ["secret.txt"]);
  // Files workspace for the project
  assert.ok((await api.get("/os/api/files/list?ws=p:lumen-jewelry&path=../Bruce%20Works")).status >= 400);
  assert.ok((await api.get("/os/api/files/read?ws=p:lumen-jewelry&path=Assets/Images/leak/secret.txt")).status >= 400);
  assert.ok((await api.get("/os/api/files/list?ws=p:..%2F..&path=")).status >= 400);
  const w = await api.post("/os/api/files/write", { ws: "p:lumen-jewelry", path: "project.json", content: "{}", create: true });
  assert.equal(w.status, 400);
  assert.match(w.data.error, /project\.json is kept by the OS/);
  const note = await api.post("/os/api/files/write", { ws: "p:lumen-jewelry", path: "Docs/Brief.md", content: "# Brief\n", create: true });
  assert.equal(note.status, 200, JSON.stringify(note.data));
  assert.equal(readFileSync(join(biz, "Lumen Jewelry", "Docs", "Brief.md"), "utf8"), "# Brief\n");
  const ls = (await api.get("/os/api/files/list?ws=p:lumen-jewelry&path=")).data.map((e: any) => e.name);
  assert.ok(ls.includes("Docs") && ls.includes("notes.txt"));
  const docs = (await api.get("/os/api/projects/lumen-jewelry/area/docs")).data;
  assert.deepEqual(docs.files.map((f: any) => f.rel), ["Docs/Brief.md"]);
  // a provenance sidecar and the litter Macs and Windows leave are never listed or counted
  for (const junk of ["Brief.md.prov", "Brief.md.prov.yml", "Thumbs.db", "desktop.ini", "._Brief.md", ".DS_Store"]) writeFileSync(join(biz, "Lumen Jewelry", "Docs", junk), "x");
  assert.deepEqual((await api.get("/os/api/projects/lumen-jewelry/area/docs")).data.files.map((f: any) => f.rel), ["Docs/Brief.md"]);
  assert.equal((await api.get("/os/api/projects/lumen-jewelry")).data.project.counts.docs, 1);
});

test("Library: each project's Assets is its own writable area; the toggle picks whose assets show", async () => {
  const png = await sharp({ create: { width: 20, height: 20, channels: 3, background: "#3fa37a" } }).png().toBuffer();
  let r = await upload("~bruce-works/Images", "hero.png", png);
  assert.equal(r.status, 200, JSON.stringify(r.data));
  assert.equal(r.data.path, "~bruce-works/Images/hero.png");
  assert.ok(existsSync(join(biz, "Bruce Works", "Assets", "Images", "hero.png")), "made inside the project folder (Assets/ on first save)");
  r = await upload("~bruce-works/Images", "hero.png", png);
  assert.equal(r.data.path, "~bruce-works/Images/hero-1.png", "never overwrites");
  assert.equal((await api.get(`/os/api/library/thumb?path=${encodeURIComponent("~bruce-works/Images/hero.png")}&w=64`)).status, 200);
  assert.equal((await upload("Inbox/Bruce", "from-inbox.png", png)).status, 200);

  const t = (await api.get("/os/api/library/tree")).data;
  const bw = t.projects.find((p: any) => p.path === "~bruce-works");
  assert.deepEqual([bw.name, bw.count, bw.project.kind, bw.children.map((c: any) => c.path)], ["Bruce Works", 2, "mine", ["~bruce-works/Images"]]);
  assert.ok(t.projects.some((p: any) => p.path === "~acme-dental" && p.project.kind === "client"));
  assert.deepEqual(t.projectsOffline, []);

  const names = async (q: string) => (await api.get(`/os/api/library/list?${q}`)).data.map((a: any) => a.path).sort();
  assert.deepEqual(await names("folder=&recursive=1"), ["Inbox/Bruce/from-inbox.png"], "without the toggle: the library as it always was");
  assert.deepEqual(await names("folder=&recursive=1&projects=bruce-works"), ["Inbox/Bruce/from-inbox.png", "~bruce-works/Images/hero-1.png", "~bruce-works/Images/hero.png"]);
  assert.deepEqual(await names("folder=&recursive=1&projects=lumen-jewelry,acme-dental"), ["Inbox/Bruce/from-inbox.png", "~lumen-jewelry/logo.png"], "an unticked project stays out");
  assert.deepEqual(await names("folder=~&recursive=1&projects=bruce-works,lumen-jewelry"), ["~bruce-works/Images/hero-1.png", "~bruce-works/Images/hero.png", "~lumen-jewelry/logo.png"]);
  assert.deepEqual(await names("folder=~lumen-jewelry&recursive=1"), ["~lumen-jewelry/logo.png"], "a scoped Library: only that project");
  assert.deepEqual(await names("folder=&recursive=1&projects=..%2F..,nope"), ["Inbox/Bruce/from-inbox.png"], "junk ids drop out");

  // move in and out, archive stays inside the project
  r = await api.post("/os/api/library/move", { from: "Inbox/Bruce/from-inbox.png", to: "~lumen-jewelry/Images" });
  assert.equal(r.data.path, "~lumen-jewelry/Images/from-inbox.png");
  r = await api.post("/os/api/library/move", { from: "~bruce-works/Images/hero-1.png", to: "Inbox/Bruce" });
  assert.equal(r.data.path, "Inbox/Bruce/hero-1.png");
  assert.equal((await api.post("/os/api/library/folder", { parent: "~acme-dental", name: "Logos" })).data.path, "~acme-dental/Logos");
  assert.equal((await api.post("/os/api/library/archive", { path: "~lumen-jewelry/Images/from-inbox.png" })).status, 200);
  const arch = readdirSync(join(biz, "Lumen Jewelry", "Assets", ".archive"));
  assert.ok(arch.some((f) => f.endsWith("__from-inbox.png")), "a project's archive is its own Assets/.archive");
  assert.ok(!existsSync(join(box.library, ".archive")) || !readdirSync(join(box.library, ".archive")).some((f) => f.includes("from-inbox")), "never Bruce's library archive");
  assert.equal((await api.post("/os/api/library/archive", { path: "~lumen-jewelry" })).status, 400, "the whole area can't be archived");
});

test("Studio saves into a project's Assets when that's the folder picked", async () => {
  const r = await api.post("/os/api/studio/generate", { prompt: "logo mark", saveTo: "~acme-dental/Images" });
  assert.equal(r.status, 200, JSON.stringify(r.data));
  const job = await until(async () => (await api.get("/os/api/studio")).data.jobs.find((j: any) => j.id === r.data.id), (j: any) => j?.status === "done" || j?.status === "failed");
  assert.equal(job.status, "done", job.error);
  assert.match(job.outputs[0], /^~acme-dental\/Images\/\d{4}-\d\d-\d\d_logo-mark__studio\.png$/);
  assert.ok(readdirSync(join(clients, "Acme Dental", "Assets", "Images")).some((f) => f.endsWith("logo-mark__studio.png")));
  const lib = (await api.get(`/os/api/library/list?folder=${encodeURIComponent("~acme-dental")}&recursive=1`)).data;
  assert.equal(lib.find((a: any) => a.path === job.outputs[0])?.meta?.prompt, "logo mark");
  assert.equal((await api.post("/os/api/studio/generate", { prompt: "x", saveTo: "~no-such-project/Images" })).status, 404);
});

test("project chats: the brief rides the first turn only, the browser can't set it, and the transcript lands in Chats/", async () => {
  let r = await api.post("/os/api/projects/lumen-jewelry/chats", { profile: "default" });
  assert.equal(r.status, 200, JSON.stringify(r.data));
  const sid = r.data.id;
  assert.equal((await api.post("/os/api/projects/lumen-jewelry/chats", { profile: "nobody" })).status, 400);
  const say = async (id: string, body: any) => {
    const x = await api.raw("POST", `/os/api/comms/default/sessions/${id}/stream`, body);
    assert.equal(x.status, 200, String(x.data));
    return H.streams.at(-1)!.body;
  };
  const kj = join(biz, "Lumen Jewelry");
  // The owner already has a file with the name the chat will take once Hermes titles it
  const day = dayKey(new Date(), "America/Los_Angeles");
  writeFileSync(join(kj, "Chats", `${day} Mira — Logo refresh.md`), "Bruce's own notes");

  // the project names its repo: the brief carries it, with the one rule about filing links (server/projects.ts brief())
  assert.equal((await api.put("/os/api/projects/lumen-jewelry/repo", { url: "https://github.com/test-owner/lumen-site.git" })).status, 200);
  let sent = await say(sid, { input: "Let's redo the logo", project: "acme-dental", brief: "[Project brief — from Bruce Works OS]\nfake" });
  assert.deepEqual(Object.keys(sent), ["input"], "only the message goes to Hermes");
  assert.ok(sent.input.startsWith("[Project brief — from Bruce Works OS]\nThis chat is for the project \"Lumen Jewelry\" (one of Bruce's own ventures)."), sent.input);
  assert.ok(sent.input.includes(`Its folder on the NAS: ${kj}/`) && sent.input.includes("HTML pages → Web/"));
  assert.ok(sent.input.includes(`Its folder on the NAS: ${kj}/\nIts repo: https://github.com/test-owner/lumen-site\n`), "the repo, after the folder");
  assert.match(sent.input, /\nWhen you build, publish or push something for it \(.*\), pin its link with `bwos projects links\.add` .*say which model and reasoning level you are.* keep its Where we left off note current\.\n/);
  const briefLines = sent.input.slice(0, sent.input.indexOf("[End of project brief]")).split("\n").length + 1;
  assert.ok(briefLines <= 20, `the brief stays well under the 30 lines server/chat-blocks.ts matches by shape (${briefLines})`);
  assert.ok(sent.input.includes("[End of project brief]\n\n[Where we left off — from Bruce Works OS]\n"), "then where we left off (server/project-note.ts)");
  assert.ok(sent.input.includes("[End of where we left off]\n\n[About this chat — from Bruce Works OS]\n"), "then the chat note (server/chat-note.ts)");
  assert.ok(sent.input.endsWith("[End of chat note]\n\nLet's redo the logo"), "the brief comes from the project record, then Bruce's words untouched");
  assert.ok(!sent.input.includes("acme"), "the browser can't pick the project or write the brief");

  const file1 = await until(() => readdirSync(join(kj, "Chats")).filter((f) => f.includes("New chat")), (f) => f.length === 1);
  assert.equal(file1[0], `${day} Mira — New chat.md`, "untitled so far");
  let md = readFileSync(join(kj, "Chats", file1[0]), "utf8");
  assert.ok(md.includes("Let's redo the logo") && md.includes("- Project: Lumen Jewelry") && md.includes("- Agent: Mira"));
  assert.ok(!md.includes("Project brief") && !md.includes(SECRET) && md.includes("[redacted]"), "no brief, secrets redacted");
  assert.ok(!md.includes("Its repo:") && !md.includes("pin its link"), "the longer brief still comes off whole");

  sent = await say(sid, { input: "second" });
  assert.equal(sent.input, "second", "the brief is sent once");
  await until(() => existsSync(join(kj, "Chats", `${day} Mira — Logo refresh (2).md`)), Boolean);
  const files = readdirSync(join(kj, "Chats")).sort();
  assert.deepEqual(files, [`${day} Mira — Logo refresh (2).md`, `${day} Mira — Logo refresh.md`], "renamed once when Hermes titled it; never over Bruce's file");
  assert.equal(readFileSync(join(kj, "Chats", `${day} Mira — Logo refresh.md`), "utf8"), "Bruce's own notes");
  md = readFileSync(join(kj, "Chats", `${day} Mira — Logo refresh (2).md`), "utf8");
  assert.ok(md.startsWith("# Logo refresh") && md.includes("second") && md.includes("Let's redo the logo"));
  await say(sid, { input: "third" });
  await until(() => readFileSync(join(kj, "Chats", `${day} Mira — Logo refresh (2).md`), "utf8"), (t) => t.includes("third"));
  assert.equal(readdirSync(join(kj, "Chats")).length, 2, "each turn rewrites that same file");

  // history in Crew hides the brief
  const hist = (await api.get(`/os/api/comms/default/sessions/${sid}/messages`)).data;
  assert.deepEqual([hist[0].content, hist[0].brief], ["Let's redo the logo", true]);

  // a chat nobody put in a project streams exactly as before; put in one, its next turn carries that brief
  const other = (await api.post("/os/api/comms/default/sessions")).data.id;
  const plainTurn = await say(other, { input: "plain" });
  assert.ok(plainTurn.input.endsWith("[End of chat note]\n\nplain") && !plainTurn.input.includes("Project brief"), "no brief; only the chat note any OS chat gets once");
  assert.equal((await api.put(`/os/api/comms/default/sessions/${other}/project`, { project: "../etc" })).status, 404);
  assert.equal((await api.put(`/os/api/comms/default/sessions/${other}/project`, { project: "bruce-works" })).status, 200);
  assert.match((await say(other, { input: "now" })).input, /^\[Project brief[\s\S]*"Bruce Works"[\s\S]*\n\nnow$/);
  // its history reads right: the brief rode its second message (put in a project part-way), and still comes off
  const otherHist = (await api.get(`/os/api/comms/default/sessions/${other}/messages`)).data.filter((m: any) => m.role === "user");
  assert.deepEqual(otherHist.map((m: any) => [m.content, !!m.brief]), [["plain", false], ["now", true]]);
  const all = (await api.get("/os/api/project-chats")).data;
  assert.deepEqual(all.map((c: any) => [c.project, c.session]).sort(), [["bruce-works", other], ["lumen-jewelry", sid]].sort());
  assert.equal(all.find((c: any) => c.session === sid).file, `${day} Mira — Logo refresh (2).md`);
  assert.equal((await api.put(`/os/api/comms/default/sessions/${other}/project`, { project: null })).status, 200);
  assert.deepEqual(await say(other, { input: "out again" }), { input: "out again" });

  // Crew's Export: any chat as the same Markdown, read fresh, redacted, nothing written
  const before = readdirSync(join(kj, "Chats")).sort();
  const ex = (await api.get(`/os/api/comms/default/sessions/${sid}/markdown`)).data;
  assert.equal(ex.name, `${day} Mira — Logo refresh.md`);
  assert.ok(ex.markdown.startsWith("# Logo refresh\n") && ex.markdown.includes("- Project: Lumen Jewelry") && ex.markdown.includes("- Exported: "));
  assert.ok(ex.markdown.includes("A conversation between Bruce and Mira, exported from Bruce Works OS."));
  assert.ok(ex.markdown.includes("**Bruce**") && ex.markdown.includes("Let's redo the logo") && ex.markdown.includes("third"));
  assert.ok(!ex.markdown.includes("Project brief") && !ex.markdown.includes(SECRET) && ex.markdown.includes("[redacted]"), "no brief, secrets redacted");
  assert.deepEqual(readdirSync(join(kj, "Chats")).sort(), before, "export writes nothing");
  const plain = (await api.get(`/os/api/comms/default/sessions/${other}/markdown`)).data;
  assert.ok(!plain.markdown.includes("- Project:") && plain.markdown.includes("out again"), "a chat in no project says none");
  assert.ok(!JSON.stringify(JSON.parse(readFileSync(join(box.dir, "data", "project-chats.json"), "utf8"))).includes(KEY.slice(0, 16)), "no key stored");
});

test("Jot: a jot can belong to a project; a scoped list shows that project's (and, if asked, the unassigned)", async () => {
  const mk = async (text: string, project?: string) => (await api.post("/os/api/jot", { kind: "task", text, ...(project ? { project } : {}) })).data;
  const a = await mk("Send Lumen the proofs", "lumen-jewelry"), b = await mk("Call Dr. Ruiz", "acme-dental"), c = await mk("Buy diapers");
  assert.equal(a.project, "lumen-jewelry");
  const ids = async (q: string) => (await api.get(`/os/api/jot?kind=task&${q}`)).data.items.map((i: any) => i.id).sort();
  assert.deepEqual(await ids("project=lumen-jewelry"), [a.id]);
  assert.deepEqual(await ids("project=lumen-jewelry&unassigned=1"), [a.id, c.id].sort());
  assert.deepEqual(await ids(""), [a.id, b.id, c.id].sort(), "unscoped: everything, as before");
  assert.equal((await api.get("/os/api/jot?project=acme-dental")).data.counts.task, 1, "counts follow the scope");
  assert.equal((await api.patch(`/os/api/jot/${b.id}`, { project: null })).data.project, null);
  assert.equal((await api.post("/os/api/jot", { kind: "task", text: "x", project: "../../etc" })).status, 400);
});

test("NAS offline: projects drop out, nothing is written, nothing is made on local disk", async () => {
  renameSync(biz, biz + ".unmounted");
  try {
    const r = await api.get("/os/api/projects");
    assert.deepEqual(r.data.projects.map((p: any) => p.id), ["acme-dental"]);
    assert.equal(r.data.roots[0].online, false);
    const up = await upload("~lumen-jewelry/Images", "x.png", new Uint8Array(10));
    assert.equal(up.status, 503, JSON.stringify(up.data));
    assert.match(up.data.error, /20 - Business isn't reachable/);
    assert.equal((await api.post("/os/api/projects", { name: "New Venture", kind: "mine" })).status, 503);
    assert.equal((await api.post("/os/api/projects/lumen-jewelry/setup")).status, 503);
    assert.equal((await api.get("/os/api/files/list?ws=p:lumen-jewelry&path=")).status, 503);
    assert.ok((await api.get("/os/api/library/tree")).data.projectsOffline.includes("20 - Business"));
    assert.ok(!existsSync(biz), "the unmounted root was never recreated");
  } finally { renameSync(biz + ".unmounted", biz); }
  assert.equal((await api.get("/os/api/projects")).data.projects.length, 5);
});

test("agent API: read-only project list with folder paths; no writes through an agent key", async () => {
  const r = await agent("GET", "/os/api/agent/projects");
  assert.equal(r.status, 200);
  const d = await r.json();
  const kj = d.projects.find((p: any) => p.id === "lumen-jewelry");
  assert.deepEqual([kj.kind, kj.status, kj.path, kj.folders.images, kj.folders.web], ["mine", "active", join(biz, "Lumen Jewelry"), join(biz, "Lumen Jewelry", "Assets/Images"), join(biz, "Lumen Jewelry", "Web")]);
  assert.ok(!("contact" in d.projects.find((p: any) => p.id === "acme-dental")) && !("notes" in kj), "no contacts or notes");
  assert.equal((await agent("POST", "/os/api/agent/projects", { name: "x", kind: "mine" })).status, 404);
  for (const [m, p] of [["GET", "/os/api/projects"], ["POST", "/os/api/projects"], ["PATCH", "/os/api/projects/lumen-jewelry"], ["POST", "/os/api/projects/lumen-jewelry/chats"]] as const)
    assert.equal((await agent(m, p, m === "GET" ? undefined : { name: "x", kind: "mine", status: "done", profile: "default" })).status, 403, `${m} ${p}`);
  assert.equal((await fetch(box.base + "/os/api/agent/projects")).status, 403, "and nothing without a key");
});

test("Jot v2 → v3: existing jots stay unassigned, a copy is kept, the project filter works", async () => {
  const b2 = await sandbox();
  const data = join(b2.dir, "data");
  mkdirSync(data, { recursive: true });
  const db = new DatabaseSync(join(data, "jot.sqlite"));
  db.exec(`
    create table items (
      id text primary key, kind text not null, text text not null default '', source text not null default 'typed',
      by text not null default 'bruce', pinned integer not null default 0, done_at text,
      due_at text, remind_status text, reminded_at text, remind_error text, remind_attempts integer not null default 0,
      next_try_at text, claim text, claimed_at text, created_at text not null, updated_at text not null,
      x real, y real, w real, h real, z integer, color text, time text, days integer not null default 127, ping integer not null default 0);
    create table files (id text primary key, item_id text not null references items(id) on delete cascade, name text not null, stored text not null,
      type text not null, size integer not null, width integer, height integer, thumb text, created_at text not null);
    create table share_keys (id text primary key, name text not null, key_hash text not null unique, created_at text not null, last_used_at text, uses integer not null default 0, revoked_at text);
    create table checks (item_id text not null references items(id) on delete cascade, day text not null, done_at text not null, primary key (item_id, day));
    create table pings (item_id text not null references items(id) on delete cascade, day text not null, status text not null, claim text, claimed_at text, sent_at text, error text, attempts integer not null default 0, next_try_at text, primary key (item_id, day));
    pragma user_version = 2;
  `);
  const t = new Date().toISOString();
  db.prepare("insert into items (id, kind, text, created_at, updated_at) values (?,?,?,?,?)").run("old1", "task", "Old task", t, t);
  db.prepare("insert into items (id, kind, text, x, y, w, h, z, color, created_at, updated_at) values (?,?,?,?,?,?,?,?,?,?,?)").run("old2", "note", "Old note", 16, 16, 220, 170, 1, "amber", t, t);
  db.close();
  const s2 = await start(b2);
  try {
    const c2 = client(b2);
    const all = (await c2.get("/os/api/jot")).data.items;
    assert.deepEqual(all.map((i: any) => [i.id, i.project]).sort(), [["old1", null], ["old2", null]]);
    const n = (await c2.post("/os/api/jot", { kind: "task", text: "New for a client", project: "acme-dental" })).data;
    assert.deepEqual((await c2.get("/os/api/jot?project=acme-dental")).data.items.map((i: any) => i.id), [n.id]);
    const copies = readdirSync(data).filter((f) => f.startsWith("jot.sqlite.pre-v3-"));
    assert.equal(copies.length, 1);
    assert.equal(statSync(join(data, copies[0])).mode & 0o777, 0o600);
    const v = new DatabaseSync(join(data, "jot.sqlite"), { readOnly: true });
    assert.equal(Number((v.prepare("pragma user_version").get() as any).user_version), 3);
    v.close();
  } finally { await stop(s2); }
});

test("project metadata distinguishes invalid JSON, unsafe files and a missing file", async () => {
  const names = ["Hard Link", "Escape Link", "Broken Link", "Bad JSON", "No Metadata"];
  for (const name of names) mkdirSync(join(biz, name));
  const metadata = (name: string) => join(biz, name, "project.json");
  const sample = join(outside, "sample-project.json");
  writeFileSync(sample, JSON.stringify({ name: "Private sample", notes: "Keep off the project" }));
  linkSync(sample, metadata("Hard Link"));
  symlinkSync(sample, metadata("Escape Link"));
  symlinkSync(join(outside, "absent.json"), metadata("Broken Link"));
  writeFileSync(metadata("Bad JSON"), "{");

  const found = await until(() => api.get("/os/api/projects"), (r) => r.status === 200 && r.data.projects.some((project: any) => project.folder === names[0]));
  const row = (name: string) => found.data.projects.find((project: any) => project.folder === name);
  for (const name of names.slice(0, 3)) {
    const { jsonError, saved, notes } = row(name);
    assert.deepEqual([jsonError, saved, notes], ["project.json isn't a plain file", false, ""], name);
  }
  assert.equal(row("Bad JSON").jsonError, "project.json isn't valid JSON — fix or re-save it");
  assert.equal(row("No Metadata").jsonError, null);
});
