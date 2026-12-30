// The secret card, fix pass 2 (B, C, D, G1) against the real server (server/secret-asks.ts, docs/SECRET-CARD.md): one
// save at a time per request with no queue (B1), a retry tied to what was started (B2), the hook held under the settings
// file's kernel lock so one that outlives the OS blocks a retry (B3), loading recorded before the write (B4), answers that
// say what really happened (B5), the replace warning's words and where they're read from (C1, C2), a key checked again
// at the write (C3), the hook's mark on Replace (C4), the hook's environment and interpreter (D1, D2), running exactly
// the checked file (D4, D5), and Square's 403 (G1). Everything here is a stand-in: the hook, Hermes, Square. Values are
// made up.
import { after, before, test } from "node:test";
import assert from "node:assert/strict";
import { type ChildProcess } from "node:child_process";
import { createServer, type Server } from "node:http";
import { appendFileSync, chmodSync, copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { AGENT_KEY, configure, logOf, sandbox, start, stop, TOKEN, type Box } from "./helpers.ts";
import { fakeHermes } from "./fake-hermes-state.ts";

const OTTO_KEY = "otto-key-" + "o".repeat(30);
const REPO = resolve(import.meta.dirname, "..");
const OTHER = "BWOS_CONFIG=/made/up/config.json\n# the OS's secrets\nXAI_API_KEY='made-up-old-xai'\n";
const HOOK_PATH = "/usr/sbin:/usr/bin:/sbin:/bin";
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const until = async <T,>(fn: () => Promise<T> | T, ok: (v: T) => boolean, ms = 15_000) => {
  const end = Date.now() + ms;
  for (;;) { const v = await fn(); if (ok(v)) return v; if (Date.now() > end) throw new Error(`timed out; last: ${JSON.stringify(v).slice(0, 600)}`); await sleep(40); }
};
const alive = (pid: number) => { try { process.kill(pid, 0); return true; } catch { return false; } };

let box: Box, srv: ChildProcess, square: Server, hermes: Server, hermesUrl = "", filerDir: string, filer: string, ENV: NodeJS.ProcessEnv, knobs: string;
let mh: ReturnType<typeof fakeHermes>, oh: ReturnType<typeof fakeHermes>;
const oldLogs: string[] = [];
const posted: { profile: string; sid: string; input: string }[] = [];
let made = 0;
const at = (base: () => string, key: string | null, cookie = false) => async (method: string, path: string, body?: unknown) => {
  const headers: Record<string, string> = { "content-type": "application/json" };
  if (key !== null) headers.authorization = `Bearer ${key}`;
  if (cookie) headers.cookie = `bwos=${TOKEN}`;
  const r = await fetch(base() + path, { method, headers, body: body === undefined ? undefined : JSON.stringify(body) });
  const text = await r.text();
  let data: any = text;
  try { data = JSON.parse(text); } catch {}
  return { status: r.status, data, text };
};
const otto = at(() => box.base, OTTO_KEY), mira = at(() => box.base, AGENT_KEY), owner = at(() => box.base, null, true);
const runs = () => existsSync(join(filerDir, "runs.jsonl")) ? readFileSync(join(filerDir, "runs.jsonl"), "utf8").trim().split("\n").filter(Boolean).map((l) => JSON.parse(l)) : [];
/** What the stand-in hook does next: ok, fail (1), hang, slow:<ms> then ok, slowfail:<ms> (keeps the item, waits, then 1),
 *  badmark (answers "taken" with a mark that isn't one). "Taken" comes with the item's mark: its id and revision. */
const filerDoes = (mode: string) => writeFileSync(join(filerDir, "mode"), mode);
const itemsFile = () => join(filerDir, "items.json");
const items = () => existsSync(itemsFile()) ? JSON.parse(readFileSync(itemsFile(), "utf8")) : {};
const filerHas = (name: string) => writeFileSync(itemsFile(), JSON.stringify({ ...items(), [name]: { op: "op-someone-else0000", id: `item-${Object.keys(items()).length + 1}`, rev: 1 } }));
const bump = (name: string) => { const all = items(); all[name].rev += 1; writeFileSync(itemsFile(), JSON.stringify(all)); };
const markOf = (name: string) => `${items()[name].id}:${items()[name].rev}`;
const opOf = (run: { argv: string[] }) => run.argv[run.argv.indexOf("--op") + 1];
const envPath = () => join(box.dir, "env");
const envText = () => readFileSync(envPath(), "utf8");
const miraEnv = () => join(box.dir, "home", ".hermes", ".env");
const card = async (id: string, who = owner) => (await who("GET", "/os/api/secrets/asks")).data.waiting.find((x: any) => x.id === id);
const give = (id: string, body: Record<string, unknown>, who = owner) => who("POST", `/os/api/secrets/asks/${id}/give`, body);
const ask = async (who: typeof otto, body: Record<string, unknown>) => {
  const r = await who("POST", "/os/api/agent/secrets/asks", body);
  assert.equal(r.status, 200, r.text);
  return r.data;
};
const knob = (k: Record<string, unknown> | null) => (k ? writeFileSync(knobs, JSON.stringify(k)) : rmSync(knobs, { force: true }));
async function noteOf(id: string) {
  const p = await until(() => posted.find((x) => x.input.includes(`(Request ${id},`)), (v) => !!v, 40_000);
  (p!.profile === "otto" ? oh : mh).send("run.completed", {}, true);
  return p!;
}
const HOOK = (tag: string) => `#!${process.execPath}
import fs from "node:fs";
const dir = ${JSON.stringify("@DIR@")}, argv = process.argv.slice(2);
fs.writeFileSync(dir + "/pid", String(process.pid));
const mode = fs.readFileSync(dir + "/mode", "utf8");
const name = argv[argv.indexOf("--name") + 1], op = argv[argv.indexOf("--op") + 1], replace = argv.includes("--replace");
const mark = argv.includes("--mark") ? argv[argv.indexOf("--mark") + 1] : null;
process.stdin.resume().on("data", () => {}).on("end", async () => {
  fs.appendFileSync(dir + "/runs.jsonl", JSON.stringify({ argv, env: process.env, who: ${JSON.stringify(tag)} }) + "\\n");
  if (mode === "hang") return setInterval(() => {}, 1000);
  if (mode === "fail") process.exit(1);
  if (mode === "badmark") { process.stdout.write("not a mark!\\n"); process.exit(3); }
  if (mode.startsWith("slow:")) await new Promise((r) => setTimeout(r, Number(mode.slice(5))));
  const file = dir + "/items.json", items = fs.existsSync(file) ? JSON.parse(fs.readFileSync(file, "utf8")) : {};
  const it = Object.hasOwn(items, name) ? items[name] : null, markOf = (i) => i.id + ":" + i.rev;
  if (it && it.op !== op && (!replace || mark !== markOf(it))) { process.stdout.write(markOf(it) + "\\n"); process.exit(3); }
  items[name] = { op, id: it ? it.id : "item-" + (Object.keys(items).length + 1), rev: it ? it.rev + 1 : 1 };
  fs.writeFileSync(file, JSON.stringify(items));
  if (mode.startsWith("slowfail:")) { await new Promise((r) => setTimeout(r, Number(mode.slice(9)))); process.exit(1); }
  process.stdout.write("saved as " + name + "\\n");
  process.exit(0);
});
`;
const hookText = (tag = "checked") => HOOK(tag).replace("@DIR@", filerDir);

/** Hermes for both boxes: Mira's and Otto's databases and API, every message written down as Hermes would. */
function hermesServer() {
  return createServer((req, res) => {
    let url = req.url ?? "", profile = "default";
    const p = /^\/p\/([^/]+)(\/.*)$/.exec(url);
    if (p) { profile = decodeURIComponent(p[1]); url = p[2]; }
    const fh = profile === "otto" ? oh : mh;
    const stream = req.method === "POST" ? /^\/api\/sessions\/([^/]+)\/chat\/stream$/.exec(url) : null;
    if (stream) {
      let raw = "";
      req.on("data", (c) => (raw += c));
      req.on("end", () => {
        const sid = decodeURIComponent(stream[1]), input = String(JSON.parse(raw || "{}").input ?? "");
        posted.push({ profile, sid, input });
        fh.say(sid, "user", input);
      });
    }
    if (req.method === "POST" && url === "/api/sessions") {
      req.resume();
      const id = `made-${++made}`;
      fh.session(id);
      res.writeHead(200, { "content-type": "application/json" });
      return res.end(JSON.stringify({ id }));
    }
    fh.handle(req, res, url);
  });
}
const crew = (cfg: any) => { cfg.hermes = { api: hermesUrl, profiles: [{ id: "default", name: "Mira" }, { id: "otto", name: "Otto" }] }; };

before(async () => {
  box = await sandbox();
  mkdirSync(join(REPO, ".artifacts"), { recursive: true });
  filerDir = mkdtempSync(join(REPO, ".artifacts", "secret-fix2-"));
  filer = join(filerDir, "filer.mjs");
  writeFileSync(filer, hookText(), { mode: 0o700 });
  chmodSync(filer, 0o700);
  filerDoes("ok");
  square = createServer((req, res) => {
    const auth = req.headers.authorization;
    if (auth === "Bearer refused-made-up-key") return res.writeHead(401, { "content-type": "application/json" }).end('{"errors":[{"code":"UNAUTHORIZED"}]}');
    if (auth === "Bearer forbidden-made-up-key")
      return res.writeHead(403, { "content-type": "application/json" }).end('{"errors":[{"category":"AUTHENTICATION_ERROR","code":"INSUFFICIENT_SCOPES","detail":"ZQXsquare-scope-detail"}]}');
    if (auth === "Bearer forbidden-other-made-up-key")
      return res.writeHead(403, { "content-type": "application/json" }).end('{"errors":[{"category":"AUTHENTICATION_ERROR","code":"FORBIDDEN","detail":"ZQXsquare-other-detail"}]}');
    res.writeHead(200, { "content-type": "application/json" }).end('{"payment_links":[]}');
  });
  await new Promise<void>((r) => square.listen(0, "127.0.0.1", () => r()));
  const hermesHome = join(box.dir, "home", ".hermes");
  mh = fakeHermes(hermesHome);
  oh = fakeHermes(join(hermesHome, "profiles", "otto"));
  mh.session("mira-chat", "api_server", "Mira's chat");
  oh.session("otto-chat", "api_server", "Otto's chat");
  hermes = hermesServer();
  hermesUrl = await new Promise<string>((r) => hermes.listen(0, "127.0.0.1", () => r(`http://127.0.0.1:${(hermes.address() as any).port}`)));
  configure(box, (cfg) => { crew(cfg); cfg.secrets = { filer }; cfg.finance.squareLocation = "LMADEUP"; });
  writeFileSync(envPath(), OTHER, { mode: 0o600 });
  knobs = join(box.dir, "knobs.json");
  ENV = { BWOS_AGENT_KEYS: `mira:${AGENT_KEY},otto:${OTTO_KEY}`, BWOS_SQUARE_URL: `http://127.0.0.1:${(square.address() as any).port}`, BWOS_SECRET_FILER_MS: "6000",
    BWOS_TEST_SECRET_KNOBS: knobs, HERMES_KEY_DEFAULT: "hermes-default-" + "d".repeat(24), HERMES_KEY_OTTO: "hermes-otto-" + "o".repeat(24) };
  srv = await start(box, ENV);
});
after(async () => {
  if (srv) await stop(srv);
  square?.close();
  for (const h of [mh, oh]) { for (const s of h?.streams ?? []) s.destroy(); }
  hermes?.closeAllConnections?.();
  hermes?.close();
  mh?.close(); oh?.close();
  if (filerDir) rmSync(filerDir, { recursive: true, force: true });
});

test("B1: a second Save while one runs is refused on arrival, never queued: the hook ran once", async () => {
  const a = await ask(otto, { name: "Two saves at once", place: "os:voice.xai" });
  filerDoes("slowfail:1500");
  const n = runs().length;
  const first = give(a.id, { value: "made-up-b1", warned: true });
  await until(() => card(a.id), (c) => c?.saving === true);
  const second = await give(a.id, { value: "made-up-b1", warned: true });
  assert.equal(second.status, 409, second.text);
  assert.equal(second.data.error, "A save is already under way. Wait for it to finish.");
  const one = await first;
  assert.equal(one.status, 502, one.text);
  assert.equal(one.data.unknown, true);
  await sleep(2500);
  assert.equal(runs().length, n + 1, "the hook ran once");
  // finished by a later Save; then a request already saved answers with its recorded result and runs nothing
  filerDoes("ok");
  const ok = await give(a.id, { value: "made-up-b1", warned: true });
  assert.equal(ok.status, 200, ok.text);
  const again = await give(a.id, { value: "made-up-b1", warned: true });
  assert.deepEqual([again.status, again.data.again, again.data.say], [200, true, ok.data.say]);
  assert.equal(runs().length, n + 2);
  await noteOf(a.id);
  // B5: a card still on screen whose Not now comes back "already saved" answers with the saved receipt
  const late = await owner("POST", `/os/api/secrets/asks/${a.id}/close`, {});
  assert.deepEqual([late.status, late.data.state, late.data.say], [200, "saved", ok.data.say]);
});

test("B2: a retry is tied to what was started: another place, agent or setting name is refused before the value is used", async () => {
  filerDoes("fail");
  const start1 = { token: "made-up-fix2-token-0001", name: "Bound box", place: "os:voice.xai", agent: "default", talk: "mira-chat", warned: true };
  const first = await owner("POST", "/os/api/secrets/give", { ...start1, value: "made-up-b2" });
  assert.equal(first.status, 502, first.text);
  const n = runs().length, env0 = envText();
  for (const change of [{ place: "agent", env: "MADE_UP_BOUND_KEY" }, { agent: "otto" }, { place: "" }, { place: "os:finance.square" }]) {
    const r = await owner("POST", "/os/api/secrets/give", { ...start1, ...change, value: "made-up-b2" });
    assert.equal(r.status, 409, `${JSON.stringify(change)}: ${r.text}`);
    assert.equal(r.data.error, "This save was started for Studio → Voice (xAI). It may already be filed there. Finish it there, or press Not now and start again.");
  }
  assert.equal(runs().length, n, "the hook didn't run");
  assert.equal(envText(), env0, "nothing was loaded");
  // an agent place: another setting name is another place
  const start2 = { token: "made-up-fix2-token-0002", name: "MADE_UP_BOUND_A for Mira", place: "agent", env: "MADE_UP_BOUND_A", agent: "default", talk: "mira-chat" };
  assert.equal((await owner("POST", "/os/api/secrets/give", { ...start2, value: "made-up-b2a" })).status, 502);
  const other = await owner("POST", "/os/api/secrets/give", { ...start2, env: "MADE_UP_BOUND_B", value: "made-up-b2a" });
  assert.equal(other.status, 409, other.text);
  assert.equal(other.data.error, "This save was started for MADE_UP_BOUND_A in Mira's own settings. It may already be filed there. Finish it there, or press Not now and start again.");
  assert.equal(runs().length, n + 1);
  // the same choices finish it
  filerDoes("ok");
  const done = await owner("POST", "/os/api/secrets/give", { ...start1, value: "made-up-b2" });
  assert.equal(done.status, 200, done.text);
  assert.match(envText(), /^XAI_API_KEY='made-up-b2'$/m);
  await noteOf(done.data.id);
});

test("B3: a hook that outlives the OS keeps the lock: after a restart a retry is refused with the uncertain words, and no second hook runs", async () => {
  const a = await ask(otto, { name: "Outlived hook", place: "os:voice.xai" });
  filerDoes("hang");
  const n = runs().length;
  const going = give(a.id, { value: "made-up-b3", warned: true }).catch(() => null);
  await until(() => runs().length, (k) => k > n, 5000);
  const pid = Number(readFileSync(join(filerDir, "pid"), "utf8"));
  oldLogs.push(logOf(srv));
  srv.kill("SIGKILL");
  await new Promise((r) => srv.once("exit", r));
  await going;
  srv = await start(box, ENV);
  try {
    assert.ok(alive(pid), "the old hook is still running");
    const retry = await give(a.id, { value: "made-up-b3", warned: true });
    assert.notEqual(retry.status, 200, retry.text);
    assert.equal(retry.data.error, 'Couldn\'t confirm it was filed in the password manager. Look there for "Outlived hook". Nothing was loaded. Press Try again to finish it under the same name.');
    assert.equal(runs().length, n + 1, "no second hook ran while the first holds the lock");
    assert.ok(alive(pid), "the old hook was left running");
    assert.doesNotMatch(envText(), /made-up-b3/);
  } finally { try { process.kill(-pid, "SIGKILL"); } catch {} }
  await until(() => alive(pid), (v) => !v);
  filerDoes("ok");
  const done = await give(a.id, { value: "made-up-b3", warned: true });
  assert.equal(done.status, 200, done.text);
  assert.equal(opOf(runs().at(-1)), opOf(runs()[n]), "the same op id");
  await noteOf(a.id);
});

test("B4: loading is recorded as started before the write: after a restart it reads as uncertain, never runs out, and a retry finishes it under the same name", async () => {
  const b2 = await sandbox();
  configure(b2, (cfg) => crew(cfg)); // no password manager on this one
  writeFileSync(join(b2.dir, "env"), OTHER, { mode: 0o600 });
  const k2 = join(b2.dir, "knobs.json");
  writeFileSync(k2, JSON.stringify({ dieAfterLoad: true }));
  const env2 = { ...ENV, BWOS_TEST_SECRET_KNOBS: k2 };
  let s2 = await start(b2, env2);
  const o2 = at(() => b2.base, OTTO_KEY), own2 = at(() => b2.base, null, true);
  try {
    const a = await ask(o2, { name: "Half loaded", place: "os:voice.xai" });
    const lost = await give(a.id, { value: "made-up-b4", warned: true }, own2).then(() => "answered", () => "lost");
    assert.equal(lost, "lost", "the OS stopped right after the write");
    await until(() => s2.exitCode !== null || s2.signalCode !== null, Boolean);
    rmSync(k2);
    s2 = await start(b2, env2);
    const c = await card(a.id, own2);
    assert.equal(c.status, "A save was interrupted while loading it into Studio → Voice (xAI). Couldn't confirm it was loaded. Try again to finish it under the same name.");
    assert.equal(c.frozen, true);
    // a day and more goes by: it doesn't run out (something may be loaded)
    const db = new DatabaseSync(join(b2.dir, "data", "secret-asks.sqlite"));
    db.prepare("update secret_asks set created_at = ? where id = ?").run(new Date(Date.now() - 50 * 3600_000).toISOString(), a.id);
    db.close();
    assert.ok(await card(a.id, own2), "still waiting after two days");
    const renamed = await give(a.id, { value: "made-up-b4", name: "Another name" }, own2);
    assert.equal(renamed.status, 409, renamed.text);
    const done = await give(a.id, { value: "made-up-b4" }, own2);
    assert.equal(done.status, 200, done.text);
    assert.equal(done.data.say, 'Saved as "Half loaded". Loaded into Studio → Voice (xAI).');
    const lines = readFileSync(join(b2.dir, "env"), "utf8").split("\n").filter((l) => l.startsWith("XAI_API_KEY="));
    assert.deepEqual(lines, ["XAI_API_KEY='made-up-b4'"]);
    await noteOf(a.id);
  } finally { await stop(s2); rmSync(b2.dir, { recursive: true, force: true }); }
});

test("C3 + B5: a key that turns up between the card and the write: nothing is written, and the answer says what was done so far", async () => {
  writeFileSync(envPath(), "BWOS_CONFIG=/made/up/config.json\n", { mode: 0o600 });
  try {
    const a = await ask(otto, { name: "Raced key", place: "os:voice.xai" });
    assert.equal((await card(a.id)).replaces, null, "no key there yet");
    filerDoes("slow:1500");
    const n = runs().length;
    const going = give(a.id, { value: "made-up-c3" });
    await until(() => runs().length, (k) => k > n, 5000);
    // someone sets the key meanwhile (by hand, a script)
    writeFileSync(envPath(), "BWOS_CONFIG=/made/up/config.json\nXAI_API_KEY='made-up-someone-else'\n", { mode: 0o600 });
    const r = await going;
    assert.equal(r.status, 409, r.text);
    assert.equal(r.data.replaces, "This replaces the xAI key this OS uses now.");
    assert.equal(r.data.error, "This replaces the xAI key this OS uses now. Filed in the password manager. Not loaded yet. Press Replace key to overwrite it.");
    assert.match(envText(), /^XAI_API_KEY='made-up-someone-else'$/m, "nothing written over it");
    assert.equal((await card(a.id)).replaces, "This replaces the xAI key this OS uses now.");
    filerDoes("ok");
    const ok = await give(a.id, { value: "made-up-c3", warned: true });
    assert.equal(ok.status, 200, ok.text);
    assert.match(envText(), /^XAI_API_KEY='made-up-c3'$/m);
    await noteOf(a.id);
    // B5: a card still on screen whose Not now comes back "already saved" answers with the saved receipt
    const late = await owner("POST", `/os/api/secrets/asks/${a.id}/close`, {});
    assert.deepEqual([late.status, late.data.state, late.data.say], [200, "saved", ok.data.say]);
  } finally { writeFileSync(envPath(), OTHER, { mode: 0o600 }); }
  // the agent's own settings: the same, checked again at the write
  const b = await ask(mira, { name: "Raced agent key", place: "agent", env: "MADE_UP_RACED_KEY" });
  filerDoes("slow:1500");
  const n = runs().length;
  const going = give(b.id, { value: "made-up-c3-agent" });
  await until(() => runs().length, (k) => k > n, 5000);
  appendFileSync(miraEnv(), "MADE_UP_RACED_KEY=made-up-someone-elses\n");
  const r = await going;
  assert.equal(r.status, 409, r.text);
  assert.equal(r.data.replaces, "This replaces MADE_UP_RACED_KEY in Mira's own settings.");
  assert.deepEqual(readFileSync(miraEnv(), "utf8").split("\n").filter((l) => l.startsWith("MADE_UP_RACED_KEY=")), ["MADE_UP_RACED_KEY=made-up-someone-elses"]);
  filerDoes("ok");
  assert.equal((await owner("POST", `/os/api/secrets/asks/${b.id}/close`, {})).status, 200);
  await noteOf(b.id);
});

test("C1 + C2: the warning names what it replaces, and whether a key is there is read from the file, not from memory", async () => {
  writeFileSync(envPath(), OTHER + "SQUARE_ACCESS_TOKEN='made-up-square-by-hand'\n", { mode: 0o600 });
  try {
    const sq = await ask(otto, { name: "Square by hand", place: "os:finance.square" });
    assert.equal((await card(sq.id)).replaces, "This replaces the Square key this OS uses now.");
    writeFileSync(envPath(), "BWOS_CONFIG=/made/up/config.json\n", { mode: 0o600 });
    const xai = await ask(otto, { name: "No xAI key", place: "os:voice.xai" });
    assert.equal((await card(xai.id)).replaces, null, "not in the file: no warning, whatever the running OS holds");
    appendFileSync(miraEnv(), "MADE_UP_SET_KEY=made-up-already\n");
    const ag = await ask(mira, { name: "Agent key already set", place: "agent", env: "MADE_UP_SET_KEY" });
    assert.equal((await card(ag.id)).replaces, "This replaces MADE_UP_SET_KEY in Mira's own settings.");
    for (const id of [sq.id, xai.id, ag.id]) { assert.equal((await owner("POST", `/os/api/secrets/asks/${id}/close`, {})).status, 200); await noteOf(id); }
  } finally { writeFileSync(envPath(), OTHER, { mode: 0o600 }); }
});

test("C4: a taken name comes with the hook's mark; Replace hands it back, and an item changed since is taken again with its new mark", async () => {
  filerDoes("ok");
  filerHas("Marked item");
  const a = await ask(otto, { name: "Marked item", place: "os:voice.xai" });
  const first = await give(a.id, { value: "made-up-c4", warned: true });
  assert.equal(first.status, 409, first.text);
  assert.deepEqual([first.data.taken, first.data.replaceable], [true, true]);
  assert.ok(!runs().at(-1).argv.includes("--mark"));
  assert.ok(!first.text.includes(markOf("Marked item")), "the mark stays on the OS");
  const seen = markOf("Marked item");
  bump("Marked item"); // the item changes in the password manager before Replace is pressed
  const second = await give(a.id, { value: "made-up-c4", replace: true, warned: true });
  assert.deepEqual(runs().at(-1).argv.slice(-3), ["--replace", "--mark", seen]);
  assert.equal(second.status, 409, second.text);
  assert.deepEqual([second.data.taken, second.data.replaceable], [true, true]);
  assert.doesNotMatch(envText(), /made-up-c4/);
  const third = await give(a.id, { value: "made-up-c4", replace: true, warned: true });
  assert.deepEqual(runs().at(-1).argv.slice(-3), ["--replace", "--mark", markOf("Marked item").replace(/:\d+$/, ":2")]);
  assert.equal(third.status, 200, third.text);
  assert.match(envText(), /^XAI_API_KEY='made-up-c4'$/m);
  await noteOf(a.id);
  // "taken" with no mark the OS can keep: only a new name is offered, and Replace is refused
  filerDoes("badmark");
  const b = await ask(otto, { name: "Unmarked item", place: "os:voice.xai" });
  const t = await give(b.id, { value: "made-up-c4b", warned: true });
  assert.deepEqual([t.status, t.data.taken, t.data.replaceable], [409, true, false]);
  const n = runs().length;
  const rep = await give(b.id, { value: "made-up-c4b", replace: true, warned: true });
  assert.equal(rep.status, 409);
  assert.equal(runs().length, n, "the hook isn't asked to replace without a mark");
  filerDoes("ok");
  assert.equal((await owner("POST", `/os/api/secrets/asks/${b.id}/close`, {})).status, 200);
  await noteOf(b.id);
});

test("D1: the hook gets a fixed PATH and nothing but PATH, HOME and LANG", async () => {
  filerDoes("ok");
  const a = await ask(otto, { name: "Hook environment", place: "os:voice.xai" });
  const r = await give(a.id, { value: "made-up-d1", warned: true });
  assert.equal(r.status, 200, r.text);
  const env = runs().at(-1).env;
  assert.deepEqual(Object.keys(env).sort(), ["HOME", "LANG", "PATH"]);
  assert.equal(env.PATH, HOOK_PATH);
  await noteOf(a.id);
});

test("D2: the hook's interpreter is checked like the hook itself; /usr/bin/env with one name is allowed", async () => {
  const UNSAFE = "The password manager hook on this OS isn't set up safely, so it wasn't run. Nothing was saved.";
  const dir = mkdtempSync(join(REPO, ".artifacts", "secret-interp-"));
  const loose = join(dir, "loose"), open = join(dir, "open");
  mkdirSync(open);
  copyFileSync("/bin/true", join(dir, "groupwritable"));
  chmodSync(join(dir, "groupwritable"), 0o775);
  copyFileSync("/bin/true", join(open, "interp"));
  chmodSync(join(open, "interp"), 0o755);
  chmodSync(open, 0o777);
  copyFileSync("/bin/true", loose);
  chmodSync(loose, 0o755);
  const a = await ask(otto, { name: "Checked interpreter", place: "os:voice.xai" });
  try {
    for (const first of [`#!${join(dir, "groupwritable")}`, `#!${join(open, "interp")}`, "#!/usr/bin/env -S node --no-warnings", "#!/usr/bin/env node extra"]) {
      writeFileSync(filer, `${first}\n// made up\n`, { mode: 0o700 });
      const n = runs().length;
      const r = await give(a.id, { value: "made-up-d2", warned: true });
      assert.equal(r.status, 503, `${first}: ${r.text}`);
      assert.equal(r.data.error, UNSAFE);
      assert.equal(runs().length, n);
    }
    // /usr/bin/env and one plain name: found on the hook's own PATH (python3, which sits there on every machine that
    // can run the reference hook; node often lives outside the hook's fixed PATH, as on the suite machine)
    writeFileSync(filer, "#!/usr/bin/env python3\nimport sys\nsys.stdin.buffer.read()\nprint('saved as made up')\n", { mode: 0o700 });
    const ok = await give(a.id, { value: "made-up-d2", warned: true });
    assert.equal(ok.status, 200, ok.text);
    await noteOf(a.id);
  } finally {
    writeFileSync(filer, hookText(), { mode: 0o700 });
    chmodSync(open, 0o700);
    rmSync(dir, { recursive: true, force: true });
  }
});

test("D4: where the checked file can't be run exactly (no /proc/self/fd, not Linux), nothing is sent", async () => {
  filerDoes("ok");
  const a = await ask(otto, { name: "No exact run", place: "os:voice.xai" });
  knob({ noExactRun: true });
  try {
    const n = runs().length;
    const r = await give(a.id, { value: "made-up-d4", warned: true });
    assert.equal(r.status, 503, r.text);
    assert.equal(r.data.error, "This computer can't run the password manager hook exactly as it was checked, so it wasn't run. Nothing was sent.");
    assert.equal(runs().length, n);
    const c = await card(a.id);
    assert.deepEqual([c.filed, c.frozen, c.status], ["no", false, null]);
  } finally { knob(null); }
  assert.equal((await owner("POST", `/os/api/secrets/asks/${a.id}/close`, {})).status, 200);
  await noteOf(a.id);
});

test("D5: a hook swapped at its path after the check: the checked file is the one that runs", async () => {
  filerDoes("ok");
  const a = await ask(otto, { name: "Swapped hook", place: "os:voice.xai" });
  const paused = join(box.dir, "paused");
  knob({ pauseMs: 2000, paused });
  // (Python reads the script through /proc/self/fd/3 as it is; Node would look up the file's own path, gone after a swap)
  const py = (tag: string) => `#!/usr/bin/python3 -I
import json, sys
sys.stdin.read()
with open(${JSON.stringify(join(filerDir, "runs.jsonl"))}, "a") as f:
    f.write(json.dumps({"argv": sys.argv[1:], "env": {}, "who": ${JSON.stringify(tag)}}) + "\\n")
`;
  writeFileSync(filer, py("checked"), { mode: 0o700 });
  const swap = join(filerDir, "swap.py");
  writeFileSync(swap, py("swapped"), { mode: 0o700 });
  try {
    const going = give(a.id, { value: "made-up-d5", warned: true });
    await until(() => existsSync(paused), Boolean, 10_000);
    renameSync(swap, filer); // another file at the hook's path, after it was checked
    const r = await going;
    assert.equal(r.status, 200, r.text);
    assert.equal(runs().at(-1).who, "checked");
    assert.ok(!runs().some((x: any) => x.who === "swapped"));
  } finally { knob(null); writeFileSync(filer, hookText(), { mode: 0o700 }); chmodSync(filer, 0o700); }
  await noteOf(a.id);
});


test("G1: Square's 403 is a failed check unless Square names the missing permission; Square's own words never show", async () => {
  const a = await ask(otto, { name: "Square check", place: "os:finance.square" });
  const n = runs().length;
  const other = await give(a.id, { value: "forbidden-other-made-up-key" });
  assert.equal(other.status, 502, other.text);
  assert.equal(other.data.error, "Couldn't check the key with Square. Nothing was saved. Try again.");
  const scope = await give(a.id, { value: "forbidden-made-up-key" });
  assert.equal(scope.status, 400, scope.text);
  assert.equal(scope.data.error, "This key can't make payment links, which Finance needs. Nothing was saved.");
  for (const r of [other, scope]) assert.ok(!r.text.includes("ZQXsquare"));
  assert.equal(runs().length, n, "nothing was filed");
  assert.ok(!oldLogs.concat(logOf(srv)).some((l) => l.includes("ZQXsquare")));
  assert.equal((await owner("POST", `/os/api/secrets/asks/${a.id}/close`, {})).status, 200);
  await noteOf(a.id);
});
