// What a request reads of a shared folder or of a whole chat never holds the OS's one thread (server/share-fs.ts,
// server/hermes-mirror.ts): while it's waited for, nobody else could even sign in (second review, 2026-12-26: opening a
// Library file and reading a chat's history each held everyone for as long as the disk took). Here every read made on
// that thread is written down, and what only shows something must have made none.
import { after, before, test } from "node:test";
import assert from "node:assert/strict";
import type { ChildProcess } from "node:child_process";
import { execFileSync } from "node:child_process";
import { mkdirSync, readdirSync, readFileSync, readlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { client, configure, homes, sandbox, start, stop, TOKEN, type Box } from "./helpers.ts";
import { fakeHermes, now } from "./fake-hermes-state.ts";
import { square } from "./phone-pages/library.ts";

const HOOK = `
import fs from "node:fs";
import { DatabaseSync } from "node:sqlite";
import { syncBuiltinESMExports } from "node:module";
import { isMainThread } from "node:worker_threads";
const { HELD_LOG: log, HELD_UNDER: under } = process.env, open = new Map();
if (isMainThread && log) {
  const append = fs.appendFileSync, tell = (op, what) => append(log, op + " " + what + "\\n");
  const on = (p) => (typeof p === "number" ? open.has(p) : String(p).startsWith(under));
  const wrap = (of, name) => { const real = of[name]; of[name] = Object.assign(function (p, ...a) {
    const mine = on(p);
    if (mine) tell(name, typeof p === "number" ? open.get(p) : p);
    const out = real.call(this, p, ...a);
    if (mine && name === "openSync") open.set(out, String(p));
    if (name === "closeSync") open.delete(p);
    return out;
  }, real); };
  const native = fs.realpathSync.native;
  for (const name of ["openSync", "closeSync", "readSync", "readFileSync", "statSync", "lstatSync", "fstatSync", "existsSync", "readdirSync", "accessSync", "readlinkSync", "realpathSync"]) wrap(fs, name);
  fs.realpathSync.native = native; wrap(fs.realpathSync, "native");
  syncBuiltinESMExports();
  const prepare = DatabaseSync.prototype.prepare;
  DatabaseSync.prototype.prepare = function (sql, ...a) {
    if (/codex_message_items|from messages where session_id = \\?.*order by id/s.test(sql)) tell("chat", sql.replace(/\\s+/g, " ").slice(0, 90));
    return prepare.call(this, sql, ...a);
  };
}
`;

let box: Box, srv: ChildProcess, api: ReturnType<typeof client>, hermes: ReturnType<typeof fakeHermes>, log: string, root: string, note: string, page: string;
const filed = () => join(box.dir, "data", "project-chats.json");
before(async () => {
  box = await sandbox();
  root = join(box.dir, "nas", "ventures");
  log = join(box.dir, "held.log");
  const hook = join(box.dir, "held.mjs"), at = join(root, "Sample"), home = homes(box).BWOS_HERMES_HOME;
  writeFileSync(hook, HOOK); writeFileSync(log, "");
  for (const d of ["Assets", "Docs", "Web"]) mkdirSync(join(at, d), { recursive: true });
  writeFileSync(join(at, "Assets", "plate.png"), await square("#f5b301"));
  writeFileSync(note = join(at, "Docs", "note.md"), "# A note");
  writeFileSync(page = join(at, "Web", "page.html"), "<link rel=stylesheet href=style.css><p>Hello");
  writeFileSync(join(at, "Web", "style.css"), "p { color: red }");
  hermes = fakeHermes(home);
  hermes.session("one");
  hermes.say("one", "user", "Where is it?", now() - 60);
  hermes.say("one", "assistant", `Here: MEDIA:${note}`, now() - 50);
  const url = await hermes.listen();
  configure(box, (c) => { c.hermes = { api: url, profiles: [{ id: "default", name: "Ada" }] }; c.projects = { roots: [{ path: root, kind: "mine" }] }; c.features = { ...c.features, appLine: true }; });
  // a project chat filed under a continuation's id, as an OS before 2026-12-05 could leave it
  hermes.session("root"); hermes.continued("child", "root"); hermes.say("child", "assistant", "Carried on.");
  mkdirSync(join(box.dir, "data"), { recursive: true, mode: 0o700 });
  writeFileSync(filed(), JSON.stringify({ "default/child": { project: "sample", profile: "default", session: "child", createdAt: "2026-01-23T15:00:00Z" } }));
  srv = await start(box, { HERMES_KEY_DEFAULT: "k".repeat(30), NODE_OPTIONS: `--import ${hook}`, HELD_LOG: log, HELD_UNDER: join(box.dir, "nas") });
  api = client(box);
  await api.get("/os/api/projects");
});
after(async () => { if (srv) await stop(srv); hermes?.close(); });

/** What was read on the OS's one thread while this went on. */
async function held(run: () => Promise<unknown>) {
  writeFileSync(log, "");
  await run();
  return [...new Set(readFileSync(log, "utf8").split("\n").filter(Boolean))];
}
const ok = async (path: string, says?: RegExp) => { const r = await api.get(path); assert.equal(r.status, 200, `${path}: ${JSON.stringify(r.data)}`); if (says) assert.match(JSON.stringify(r.data), says); return r.data; };
const q = encodeURIComponent;

test("opening a file on a share holds nobody: the Library's, a project's, a linked one, and their previews", async () => {
  const asks: [string, () => Promise<unknown>][] = [
    ["a Library file", () => ok("/os/api/library/file?path=~sample/plate.png")],
    ["its small picture", () => ok("/os/api/library/thumb?path=~sample/plate.png")],
    ["a Library folder", () => ok("/os/api/library/list?folder=~sample", /plate/)],
    ["a project's folder", () => ok("/os/api/files/list?ws=p:sample&path=Docs", /note\.md/)],
    ["a project's note", () => ok(`/os/api/files/read?ws=p:sample&path=${q("Docs/note.md")}`, /A note/)],
    ["the same, raw", () => ok(`/os/api/files/raw?ws=p:sample&path=${q("Docs/note.md")}`, /A note/)],
    ["what a preview says of it", () => ok(`/os/api/preview/info?ws=p:sample&path=${q("Docs/note.md")}`, /Sample → Docs/)],
    ["a linked document", () => ok(`/os/api/doc?path=${q(note)}`, /A note/)],
    ["the same, from its chat", () => ok(`/os/api/doc/raw?path=${q(note)}&from=crew:default:one`, /A note/)],
    ["a picture an agent names", () => ok(`/os/api/media?path=${q(join(root, "Sample", "Assets", "plate.png"))}`)],
    ["a page and its style", async () => {
      const made = await api.post("/os/api/preview/html", { doc: page });
      assert.equal(made.status, 200, JSON.stringify(made.data));
      assert.match(await (await fetch(box.base + made.data.page)).text(), /Hello/);
    }],
    ["the projects", () => ok("/os/api/projects?fresh=1", /Sample/)],
  ];
  // (of the share: a background job may be reading the agent's chats meanwhile, and that's the next test's)
  for (const [what, run] of asks) assert.deepEqual((await held(run)).filter((x) => !x.startsWith("chat ")), [], what);
});

test("a chat's history is read off to the side, notes and all", async () => {
  assert.deepEqual(await held(() => ok("/os/api/comms/default/sessions/one/messages", /Where is it/)), []);
});

test("reading a project's chat, or having it ready before it's opened, leaves its filing as it is", async () => {
  const was = readFileSync(filed(), "utf8");
  for (const headers of [{ "x-bwos-ahead": "1" }, {}]) {
    const r = await api.raw("GET", "/os/api/comms/default/sessions/child/messages", undefined, headers);
    assert.equal(r.status, 200);
    assert.equal(readFileSync(filed(), "utf8"), was);
  }
  // the list of a project's chats, asked for, is where the two ids become one
  assert.match(JSON.stringify((await api.get("/os/api/project-chats")).data), /"session":"root"/);
  assert.deepEqual(Object.keys(JSON.parse(readFileSync(filed(), "utf8"))), ["default/root"]);
});

test("whoever leaves while their file is being opened leaves nothing open behind, and the OS stays up", async () => {
  const { page: at } = (await api.post("/os/api/preview/html", { ws: "p:sample", path: "Web/page.html", fit: true })).data;
  const paths = [at, at.replace("page.html", "style.css"), at.replace("page.html", "__bwos-fit.js"), "/os/api/projects/sample/file?path=Docs%2Fnote.md"];
  // (each is let go of at another moment of its first few milliseconds)
  await Promise.all(Array.from({ length: 12 }, async (_, k) => {
    for (let i = 0; i < 60; i++) {
      const stop = new AbortController(), t = setTimeout(() => stop.abort(), ((i * 7 + k) % 24) / 4);
      await fetch(box.base + paths[i % paths.length], { signal: stop.signal, headers: { cookie: `bwos=${TOKEN}`, ...(i % 3 ? {} : { range: "bytes=0-9" }) } }).then((r) => r.arrayBuffer()).catch(() => {});
      clearTimeout(t);
    }
  }));
  const left = () => (process.platform === "linux"
    ? readdirSync(`/proc/${srv.pid}/fd`).flatMap((fd) => { try { return [readlinkSync(`/proc/${srv.pid}/fd/${fd}`)]; } catch { return []; } })
    : execFileSync("lsof", ["-Fn", "-p", String(srv.pid)]).toString().split("\n")).filter((x) => /page\.html|style\.css|chat-page-fit\.js|note\.md/.test(x));
  // (a slow machine is still working through them, and may open one more just after a look that found none: all of them are
  // let go of in the end, for three looks in a row)
  let none = 0;
  for (const end = Date.now() + 15_000; Date.now() < end && none < 3;) {
    none = left().length ? 0 : none + 1;
    await new Promise((r) => setTimeout(r, 200));
  }
  assert.equal(none, 3, `still open: ${left().join(", ")}`);
  assert.equal((await api.get("/os/api/health")).status, 200);
});
