// The secret card against the real server (server/secret-asks.ts, docs/SECRET-CARD.md): an agent asks for a key, the
// owner gives it in a private card, the OS files it with the password-manager hook (a fake here, recording what it got)
// and loads it into the place it was asked for, then tells the agent in its chat (a fake Hermes here). The value must
// reach only the hook's stdin and that one place: never a log, a notice, the request store, the note to the agent, argv
// or a child's environment. Fix pass 1: one save, one outcome (a claim, an operation id the hook gets, "couldn't confirm"
// instead of "nothing was saved"), replacing only as a clear choice, and the note sent by the OS, never as the owner.
import { after, before, test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync, type ChildProcess } from "node:child_process";
import { createServer, type Server } from "node:http";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, renameSync, rmSync, statSync, symlinkSync, unlinkSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { AGENT_KEY, client, configure, logOf, sandbox, start, stop, TOKEN, type Box } from "./helpers.ts";
import { fakeHermes } from "./fake-hermes-state.ts";

// made-up values; not secret-shaped, so redact() can't hide a leak from this test
const MARKER = "ZQXmarker7f3a9c-made-up-value-never-printed";
const AGENT_MARKER = "QJWagent2b8e41-other-fake-one-for-mira-only";
const OTTO_KEY = "otto-key-" + "o".repeat(30);
const REPO = resolve(import.meta.dirname, "..");
const OTHER = "BWOS_CONFIG=/made/up/config.json\n# the OS's secrets\nXAI_API_KEY='made-up-old-xai'\n";
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const until = async <T,>(fn: () => Promise<T> | T, ok: (v: T) => boolean, ms = 15_000) => {
  const end = Date.now() + ms;
  for (;;) { const v = await fn(); if (ok(v)) return v; if (Date.now() > end) throw new Error(`timed out; last: ${JSON.stringify(v).slice(0, 600)}`); await sleep(40); }
};

let box: Box, srv: ChildProcess, api: ReturnType<typeof client>, square: Server, hermes: Server, filerDir: string, filer: string, ENV: NodeJS.ProcessEnv;
const oldLogs: string[] = [];
let mh: ReturnType<typeof fakeHermes>, oh: ReturnType<typeof fakeHermes>;
/** Every message the OS sent an agent's chat, and every chat it made. */
const posted: { profile: string; sid: string; input: string }[] = [];
let made = 0;
const as = (key: string | null, cookie = false, auth?: string) => async (method: string, path: string, body?: unknown) => {
  const headers: Record<string, string> = { "content-type": "application/json" };
  if (key !== null) headers.authorization = `Bearer ${key}`;
  if (auth !== undefined) headers.authorization = auth;
  if (cookie) headers.cookie = `bwos=${TOKEN}`;
  const r = await fetch(box.base + path, { method, headers, body: body === undefined ? undefined : JSON.stringify(body) });
  const text = await r.text();
  let data: any = text;
  try { data = JSON.parse(text); } catch {}
  return { status: r.status, data, text };
};
const otto = as(OTTO_KEY), mira = as(AGENT_KEY), owner = as(null, true);
const runs = () => existsSync(join(filerDir, "runs.jsonl")) ? readFileSync(join(filerDir, "runs.jsonl"), "utf8").trim().split("\n").filter(Boolean).map((l) => JSON.parse(l)) : [];
/** What the fake hook does next: ok (keeps the item, by name and op id, and answers "taken" for a name another op holds),
 *  refuse (4), locked (5), fail (1, nothing kept), commit-fail (keeps it, then 1), hang, or slow:<ms> then ok. */
const filerDoes = (mode: string) => writeFileSync(join(filerDir, "mode"), mode);
const filerHas = (name: string, op = "op-someone-else0000") => {
  const file = join(filerDir, "items.json"), items = existsSync(file) ? JSON.parse(readFileSync(file, "utf8")) : {};
  writeFileSync(file, JSON.stringify({ ...items, [name]: op }));
};
const opOf = (run: { argv: string[] }) => run.argv[run.argv.indexOf("--op") + 1];
const envText = () => readFileSync(join(box.dir, "env"), "utf8");
const card = async (id: string) => (await owner("GET", "/os/api/secrets/asks")).data.waiting.find((x: any) => x.id === id);
const give = (id: string, body: Record<string, unknown>) => owner("POST", `/os/api/secrets/asks/${id}/give`, body);
const ask = async (who: typeof otto, body: Record<string, unknown>) => {
  const r = await who("POST", "/os/api/agent/secrets/asks", body);
  assert.equal(r.status, 200, r.text);
  return r.data;
};
const store = () => new DatabaseSync(join(box.dir, "data", "secret-asks.sqlite"));
/** The note the OS sent for a request (waits for it), and the reply stream it opened, ended. */
async function noteOf(id: string) {
  const p = await until(() => posted.find((x) => x.input.includes(`(Request ${id},`)), (v) => !!v, 40_000);
  (p!.profile === "otto" ? oh : mh).send("run.completed", {}, true);
  return p!;
}
const history = async (profile: string, sid: string) => (await owner("GET", `/os/api/comms/${profile}/sessions/${sid}/messages`)).data;

before(async () => {
  box = await sandbox();
  // the hook lives outside any folder the OS hands agents, and outside a shared scratch folder (server/secret-asks.ts)
  mkdirSync(join(REPO, ".artifacts"), { recursive: true });
  filerDir = mkdtempSync(join(REPO, ".artifacts", "secret-filer-"));
  filer = join(filerDir, "filer.mjs");
  writeFileSync(filer, `#!${process.execPath}
import fs from "node:fs";
const dir = ${JSON.stringify(filerDir)}, argv = process.argv.slice(2);
fs.writeFileSync(dir + "/pid", String(process.pid));
const mode = fs.readFileSync(dir + "/mode", "utf8");
const name = argv[argv.indexOf("--name") + 1], op = argv[argv.indexOf("--op") + 1], replace = argv.includes("--replace");
let stdin = "";
process.stdin.setEncoding("utf8").on("data", (c) => (stdin += c)).on("end", async () => {
  fs.appendFileSync(dir + "/runs.jsonl", JSON.stringify({ argv, env: process.env, stdin }) + "\\n");
  if (mode === "hang") return setInterval(() => {}, 1000);
  if (mode.startsWith("slow:")) await new Promise((r) => setTimeout(r, Number(mode.slice(5))));
  if (mode === "refuse") process.exit(4);
  if (mode === "locked") process.exit(5);
  if (mode === "fail") process.exit(1);
  const file = dir + "/items.json", items = fs.existsSync(file) ? JSON.parse(fs.readFileSync(file, "utf8")) : {};
  // "taken" comes with a mark for the item (C4); Replace must hand that mark back
  const mark = "mark-" + Buffer.from(name).toString("hex").slice(0, 60), given = argv.includes("--mark") ? argv[argv.indexOf("--mark") + 1] : null;
  if (Object.hasOwn(items, name) && items[name] !== op && (!replace || given !== mark)) { process.stdout.write(mark + "\\n"); process.exit(3); }
  items[name] = op;
  fs.writeFileSync(file, JSON.stringify(items));
  if (mode === "commit-fail") process.exit(1);
  process.stdout.write("saved as " + name + "\\n");
  process.exit(0);
});
`, { mode: 0o700 });
  chmodSync(filer, 0o700);
  filerDoes("ok");
  // a stand-in for Square: one harmless read, answered by the key it was given
  square = createServer((req, res) => {
    const auth = req.headers.authorization;
    const code = !req.url?.startsWith("/v2/online-checkout/payment-links") || auth === "Bearer refused-made-up-key" ? 401 : auth === "Bearer forbidden-made-up-key" ? 403 : 200;
    // (a 403 that names the missing permission, as Square's does: any other 403 is only a failed check, fix pass 2 G1)
    res.writeHead(code, { "content-type": "application/json" }).end(code === 200 ? '{"payment_links":[]}' : code === 403 ? '{"errors":[{"code":"INSUFFICIENT_SCOPES"}]}' : '{"errors":[{"code":"UNAUTHORIZED"}]}');
  });
  await new Promise<void>((r) => square.listen(0, "127.0.0.1", () => r()));
  // Hermes: Mira's and Otto's databases and API (Otto's under /p/otto), every message written down as Hermes would
  const hermesHome = join(box.dir, "home", ".hermes");
  mh = fakeHermes(hermesHome);
  oh = fakeHermes(join(hermesHome, "profiles", "otto"));
  mh.session("mira-chat", "api_server", "Mira's chat");
  oh.session("otto-chat", "api_server", "Otto's chat");
  oh.session("otto-discord", "discord", "From Discord");
  hermes = createServer((req, res) => {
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
  const hermesUrl = await new Promise<string>((r) => hermes.listen(0, "127.0.0.1", () => r(`http://127.0.0.1:${(hermes.address() as any).port}`)));
  configure(box, (cfg) => {
    cfg.hermes = { api: hermesUrl, profiles: [{ id: "default", name: "Mira" }, { id: "otto", name: "Otto" }] };
    cfg.secrets = { filer };
    cfg.finance.squareLocation = "LMADEUP";
  });
  writeFileSync(join(box.dir, "env"), OTHER, { mode: 0o600 });
  ENV = { BWOS_AGENT_KEYS: `mira:${AGENT_KEY},otto:${OTTO_KEY}`, BWOS_SQUARE_URL: `http://127.0.0.1:${(square.address() as any).port}`, BWOS_SECRET_FILER_MS: "1500",
    HERMES_KEY_DEFAULT: "hermes-default-" + "d".repeat(24), HERMES_KEY_OTTO: "hermes-otto-" + "o".repeat(24) };
  srv = await start(box, ENV);
  api = client(box);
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

test("the catalog lets agents ask, list and close their own cards without giving or reading a value", async () => {
  const r = await otto("GET", "/os/api/agent/actions");
  const names = r.data.actions.map((a: any) => a.name);
  assert.ok(names.includes("secrets.ask") && names.includes("secrets.list"));
  assert.deepEqual(Object.keys(r.data.actions.find((a: any) => a.name === "secrets.ask").params).sort(), ["env", "name", "place", "talk", "why"]);
  assert.deepEqual(names.filter((n: string) => n.startsWith("secrets.")).sort(), ["secrets.ask", "secrets.close", "secrets.list"]);
  const rules = await otto("GET", "/os/api/agent/whoami");
  assert.match(JSON.stringify(rules.data), /Need a key or password from the owner\? Call `secrets\.ask`\. Never ask them to paste it in chat, and never tell them to use `\/secret` for a key one of the OS's own services needs\./);
});

test("only the requester can withdraw a waiting card, once, without saving or posting as the owner", async () => {
  const a = await ask(otto, { name: "Made up old request", talk: "otto-chat" });
  assert.equal(a.place, null, "a connected password manager remains the default");
  const path = `/os/api/agent/secrets/asks/${a.id}/close`;
  const before = runs().length;
  assert.equal((await mira("POST", path, { agent: "otto" })).status, 404);
  assert.ok(await card(a.id));
  const first = await otto("POST", path, {});
  assert.equal(first.status, 200);
  assert.deepEqual(first.data, { id: a.id, state: "closed" });
  assert.deepEqual((await otto("POST", path, {})).data, first.data);
  assert.equal(await card(a.id), undefined);
  assert.equal((await give(a.id, { value: "made-up-after-withdrawal" })).status, 409);
  assert.equal(runs().length, before);
  const db = store();
  assert.equal((db.prepare("select note from secret_asks where id = ?").get(a.id) as any).note, "");
  db.close();
  assert.equal((await otto("GET", "/os/api/agent/secrets/asks")).data.asks.find((r: any) => r.id === a.id).state, "closed");
});

test("owner routes refuse any Authorization header: a key, a key with the cookie, an empty one; the Vault too", async () => {
  const id = (await ask(otto, { name: "Refusal check", place: "os:voice.xai" })).id;
  const routes: [string, string, unknown?][] = [
    ["GET", "/os/api/secrets/asks"], ["POST", `/os/api/secrets/asks/${id}/give`, { value: MARKER }], ["POST", `/os/api/secrets/asks/${id}/close`, {}],
    ["POST", "/os/api/secrets/give", { token: "made-up-box-token-0001", name: "Made up", place: "os:voice.xai", value: MARKER }],
    ["GET", "/os/api/vault/default"], ["PUT", "/os/api/vault/default/vars", { name: "MADE_UP", value: MARKER }],
  ];
  for (const [method, path, body] of routes) {
    for (const [who, label] of [[as(OTTO_KEY), "key"], [as(OTTO_KEY, true), "key + cookie"], [as(null, true, ""), "empty header + cookie"], [as(null, true, "Basic eA=="), "other scheme + cookie"]] as const) {
      const r = await who(method, path, body);
      assert.ok(r.status === 401 || r.status === 403, `${method} ${path} with ${label}: ${r.status}`);
      assert.ok(!r.text.includes(MARKER));
    }
  }
  assert.equal(runs().length, 0, "nothing was filed");
  assert.equal(envText(), OTHER, "nothing was loaded");
  await owner("POST", `/os/api/secrets/asks/${id}/close`, {});
  await noteOf(id);
});

test("an agent asks: one plain notice with no name, the same ask again is the same, and its list holds no value", async () => {
  const before = (await api.get("/os/api/notify?limit=200")).data.items.length;
  const a = await ask(otto, { name: "Square production token", place: "os:finance.square", why: "Finance makes card links with it", talk: "otto-chat" });
  assert.match(a.id, /^SEC-[0-9A-F]{8}$/);
  assert.equal(a.duplicate, false);
  assert.equal((await ask(otto, { name: "Square production token", place: "os:finance.square" })).id, a.id, "asking again is the same request");
  const notes = (await api.get("/os/api/notify?limit=200")).data.items;
  assert.equal(notes.length, before + 1, "one notice");
  assert.equal(notes[0].title, "Otto is asking for a secret");
  assert.ok(!JSON.stringify(notes[0]).includes("Square production token"), "the notice doesn't carry the name");
  const mine = await otto("GET", "/os/api/agent/secrets/asks");
  const row = mine.data.asks.find((x: any) => x.id === a.id);
  assert.deepEqual(Object.keys(row).sort(), ["id", "name", "outcome", "place", "state"]);
  assert.deepEqual(row.outcome, { filed: "no", loaded: "no" });
  assert.ok(!(await mira("GET", "/os/api/agent/secrets/asks")).data.asks.some((x: any) => x.id === a.id), "Mira never sees Otto's");
  // the card the owner sees
  const c = await card(a.id);
  assert.equal(c.agent, "Otto");
  assert.deepEqual(c.where, ["Filed in the password manager.", "Loaded into Finance (Square).", "Square checks it first. A key Square refuses isn't saved."]);
  assert.equal(c.replaces, null, "no key is set yet");
  assert.deepEqual([c.frozen, c.taken, c.status, c.saving], [false, false, null, false]);
});

test("places: an unknown id, a protected or non-listed name, and the agent place's Vault rules are refused", async () => {
  for (const [body, why] of [
    [{ name: "Made up one", place: "os:nope" }, "an id that isn't on the list"],
    [{ name: "Made up one", place: "os:BWOS_TOKEN" }, "the OS's own sign-in key"],
    [{ name: "Made up one", place: "SQUARE_ACCESS_TOKEN" }, "a bare env name"],
    [{ name: "Made up one", place: "agent" }, "the agent place without an env name"],
    [{ name: "Made up one", place: "agent", env: "HERMES_KEY_OTTO" }, "a protected name"],
    [{ name: "Made up one", place: "agent", env: "DISCORD_BOT_TOKEN" }, "a protected name"],
    [{ name: "Made up one", place: "agent", env: "lower_case" }, "not UPPER_SNAKE"],
    [{ name: "ab", place: "os:voice.xai" }, "a name under 3 characters"],
    [{ name: "x".repeat(81), place: "os:voice.xai" }, "a name over 80"],
    [{ name: "--replace", place: "os:voice.xai" }, "a name that reads as an option"],
  ] as const) {
    const r = await otto("POST", "/os/api/agent/secrets/asks", body);
    assert.equal(r.status, 400, `${why}: ${r.text}`);
    assert.ok(typeof r.data.error === "string" && !/at |Error:|\{/.test(r.data.error), `${why}: plain words (${r.data.error})`);
  }
});

test("the owner gives it: filed by the hook (name, op id; the value on stdin only), loaded, and the OS tells the agent in its chat", async () => {
  const a = (await otto("GET", "/os/api/agent/secrets/asks")).data.asks.find((x: any) => x.name === "Square production token");
  assert.equal((await api.get("/os/api/finance/studio?check")).data.square, false, "Square isn't connected yet");
  const r = await give(a.id, { value: MARKER, agent: "otto", talk: "otto-chat" });
  assert.equal(r.status, 200, r.text);
  assert.deepEqual(Object.keys(r.data).sort(), ["id", "name", "say", "state"], "nothing to send: the OS tells the agent itself");
  assert.equal(r.data.state, "saved");
  assert.equal(r.data.say, 'Saved as "Square production token". Filed in the password manager. Loaded into Finance (Square). Square accepted it.');
  // the hook: the name and the request's op id as its arguments, the value on stdin, a bare environment
  const run = runs().at(-1);
  assert.deepEqual(run.argv.slice(0, 3), ["--name", "Square production token", "--op"]);
  assert.match(opOf(run), /^op-[0-9a-f]{16}$/);
  assert.equal(run.argv.length, 4);
  assert.equal(run.stdin, MARKER);
  // (FAKE_* stand-in settings pass to every child in tests only: server/child-env.ts)
  assert.deepEqual(Object.keys(run.env).filter((k) => !["PATH", "HOME", "LANG"].includes(k) && !k.startsWith("FAKE_")), [], "nothing but PATH, HOME and LANG");
  assert.ok(!JSON.stringify(run.argv).includes(MARKER) && !JSON.stringify(run.env).includes(MARKER), "never argv or env");
  // the env file: one line added, every other line as it was, mode 600
  assert.equal(envText(), `${OTHER}SQUARE_ACCESS_TOKEN='${MARKER}'\n`);
  assert.equal(statSync(join(box.dir, "env")).mode & 0o777, 0o600);
  // the running OS has it at once (server/square.ts reads secret() live)
  assert.equal((await api.get("/os/api/finance/studio?check")).data.square, true);
  const agentView = (await otto("GET", "/os/api/agent/secrets/asks")).data.asks.find((x: any) => x.id === a.id);
  assert.deepEqual(agentView, { id: a.id, name: "Square production token", place: "os:finance.square", state: "saved", outcome: { filed: "yes", loaded: "yes" } });
  // the note: the OS's own message in the chat the request came from, the name and where it went, never the value
  const note = await noteOf(a.id);
  assert.deepEqual([note.profile, note.sid], ["otto", "otto-chat"]);
  assert.match(note.input, /^\[Secret note — from Bruce Works OS\]\n/);
  assert.ok(note.input.includes(r.data.say));
  assert.ok(note.input.includes(`The value never entered this chat; don't ask for it to be pasted. (Request ${a.id}, saved)`));
  assert.ok(!note.input.includes(MARKER.slice(0, 12)));
  // the owner's chat shows a receipt row, never the owner saying it
  const turns = await history("otto", "otto-chat");
  const mine = turns.filter((t: any) => t.role === "user");
  assert.equal(mine.length, 1);
  assert.equal(mine[0].content, "", "no words of the owner's");
  assert.deepEqual(mine[0].secret, { say: r.data.say, id: a.id, kind: "saved" });
  // given again (a phone's repeated give, a second tab): the recorded outcome, and nothing runs again
  const again = await give(a.id, { value: MARKER, agent: "otto" });
  assert.equal(again.status, 200);
  assert.deepEqual(again.data, { state: "saved", id: a.id, name: "Square production token", say: r.data.say, again: true });
  assert.equal(runs().length, 1);
  assert.equal(posted.filter((p) => p.input.includes(`(Request ${a.id},`)).length, 1, "told once");
});

test("the agent place: the Vault's write; the note says where, in a new chat when the request named none", async () => {
  const a = await ask(mira, { name: "Made up service login", place: "agent", env: "MADE_UP_SERVICE_KEY" });
  const c = await card(a.id);
  assert.deepEqual(c.where, ["Filed in the password manager.", "Loaded into Mira's own settings."]);
  const r = await give(a.id, { value: AGENT_MARKER, agent: "default" });
  assert.equal(r.status, 200, r.text);
  assert.equal(r.data.say, 'Saved as "Made up service login". Filed in the password manager. Loaded into Mira\'s own settings.');
  assert.match(readFileSync(join(box.dir, "home", ".hermes", ".env"), "utf8"), new RegExp(`^MADE_UP_SERVICE_KEY=${AGENT_MARKER}$`, "m"));
  const note = await noteOf(a.id);
  assert.equal(note.profile, "default");
  assert.match(note.sid, /^made-\d+$/, "a chat the OS made for it");
  assert.ok(note.input.includes("It's in your own settings as MADE_UP_SERVICE_KEY."));
  assert.ok(!note.input.includes(AGENT_MARKER.slice(0, 12)));
});

test("a request for one agent can't be given from another agent's chat", async () => {
  const a = await ask(otto, { name: "Otto only key", place: "os:voice.xai" });
  const r = await give(a.id, { value: "made-up-value", agent: "default" });
  assert.equal(r.status, 409);
  assert.equal(r.data.error, "This request is Otto's. Give it in Otto's chat.");
  assert.equal(runs().filter((x) => x.argv[1] === "Otto only key").length, 0);
  assert.equal((await card(a.id)).saving, false, "given back as it was");
  await owner("POST", `/os/api/secrets/asks/${a.id}/close`, {});
  await noteOf(a.id);
});

test("Square: a refused key and a key that can't make links are never saved; a set key needs the replace warning seen", async () => {
  const a = await ask(otto, { name: "Square second token", place: "os:finance.square" });
  const before = runs().length, env = envText();
  assert.equal((await card(a.id)).replaces, "This replaces the Square key this OS uses now.");
  // the key was set after this card said so? the save asks for one more press, with the warning (nothing runs)
  const unseen = await give(a.id, { value: "made-up-new-square" });
  assert.equal(unseen.status, 409);
  assert.equal(unseen.data.error, "This replaces the Square key this OS uses now. Nothing was saved yet. Press Replace key to overwrite it.");
  assert.equal(unseen.data.replaces, "This replaces the Square key this OS uses now.");
  const no = await give(a.id, { value: "refused-made-up-key", warned: true });
  assert.equal(no.status, 400);
  assert.equal(no.data.error, "Square refused this key. Nothing was saved. Check the key and try again.");
  assert.equal(no.data.refused, true);
  const cant = await give(a.id, { value: "forbidden-made-up-key", warned: true });
  assert.equal(cant.status, 400);
  assert.equal(cant.data.error, "This key can't make payment links, which Finance needs. Nothing was saved.");
  const lines = await give(a.id, { value: "made-up\nsecond line", warned: true });
  assert.equal(lines.status, 400);
  assert.equal(lines.data.error, "Finance (Square) takes it on one line. Paste it without line breaks. Nothing was saved.");
  assert.equal(runs().length, before);
  assert.equal(envText(), env);
  const c = await card(a.id);
  assert.deepEqual([c.filed, c.frozen, c.saving], ["no", false, false], "nothing happened: still a fresh card");
  await owner("POST", `/os/api/secrets/asks/${a.id}/close`, {});
  await noteOf(a.id);
});

test("Square's address: its own https one, and a stand-in only under the test runner", () => {
  const read = (env: Record<string, string>) => spawnSync(process.execPath, ["--input-type=module", "-e",
    `const { squareBase } = await import(${JSON.stringify(join(REPO, "server", "square.ts"))}); process.stdout.write(squareBase());`],
  { encoding: "utf8", env: { PATH: process.env.PATH ?? "", HOME: join(box.dir, "home"), BWOS_CONFIG: join(box.dir, "config.json"), BWOS_DATA: join(box.dir, "data-square"), ...env } }).stdout;
  assert.equal(read({ NODE_ENV: "production", BWOS_SQUARE_URL: "http://127.0.0.1:9" }), "https://connect.squareup.com");
  assert.equal(read({ BWOS_SQUARE_URL: "http://127.0.0.1:9" }), "https://connect.squareup.com");
  assert.equal(read({ NODE_ENV: "test", BWOS_SQUARE_URL: "http://127.0.0.1:9" }), "http://127.0.0.1:9");
});

test("line breaks are refused for every place, never stripped; the env file's own refusals too", async () => {
  const xai = await ask(otto, { name: "Line rules xai", place: "os:voice.xai" });
  const agent = await ask(mira, { name: "Line rules agent", place: "agent", env: "MADE_UP_LINES_KEY" });
  const none = await ask(mira, { name: "Line rules file only" });
  const before = runs().length;
  for (const value of ["made-up\nnext", "made-up\rnext", "made-up\r\n"]) {
    assert.equal((await give(xai.id, { value, warned: true })).data.error, "Studio → Voice (xAI) takes it on one line. Paste it without line breaks. Nothing was saved.");
    assert.equal((await give(agent.id, { value, agent: "default" })).data.error, "Mira's own settings takes it on one line. Paste it without line breaks. Nothing was saved.");
    assert.equal((await give(none.id, { value, agent: "default" })).data.error, "The password manager takes it on one line. Paste it without line breaks. Nothing was saved.");
  }
  for (const value of ["﻿made-up", "made-up﷐", "made-up￿", "made-up\u0001"]) {
    const r = await give(xai.id, { value, warned: true });
    assert.equal(r.status, 400, JSON.stringify(value));
    assert.equal(r.data.error, "Studio → Voice (xAI) can't hold one of the characters in it. Nothing was saved.");
  }
  assert.equal((await give(agent.id, { value: "made-up-${HOME}", agent: "default" })).data.error, "Mira's own settings can't hold one of the characters in it. Nothing was saved.");
  assert.equal(runs().length, before, "nothing ran");
  for (const id of [xai.id, agent.id, none.id]) { await owner("POST", `/os/api/secrets/asks/${id}/close`, {}); await noteOf(id); }
});

test("a taken name is never overwritten quietly: Replace it only right after \"taken\" for that name, or a new name", async () => {
  filerHas("Taken name");
  const a = await ask(otto, { name: "Taken name", place: "os:voice.xai" });
  const early = await give(a.id, { value: "made-up-xai-1", replace: true, warned: true });
  assert.equal(early.status, 409);
  assert.equal(early.data.error, "Replace it only works right after the password manager says the name is taken. Nothing was saved.");
  const before = runs().length;
  const r = await give(a.id, { value: "made-up-xai-1", warned: true });
  assert.equal(r.status, 409);
  assert.equal(r.data.error, 'Something is already saved as "Taken name". Nothing was saved yet.');
  assert.deepEqual([r.data.taken, r.data.replaceable, r.data.id], [true, true, a.id]);
  assert.equal(runs().length, before + 1);
  assert.doesNotMatch(envText(), /made-up-xai-1/, "nothing loaded");
  const c = await card(a.id);
  assert.deepEqual([c.taken, c.frozen, c.filed], [true, false, "no"]);
  // Replace it under another name than the one that was taken: refused
  const other = await give(a.id, { value: "made-up-xai-1", name: "Taken name two", replace: true, warned: true });
  assert.equal(other.status, 409);
  assert.equal(other.data.error, "Replace it only works right after the password manager says the name is taken. Nothing was saved.");
  // a plain Save (Enter) is never a replace: the hook says taken again
  const plain = await give(a.id, { value: "made-up-xai-1", warned: true });
  assert.equal(plain.status, 409);
  assert.ok(!runs().at(-1).argv.includes("--replace"));
  const replaced = await give(a.id, { value: "made-up-xai-1", replace: true, warned: true });
  assert.equal(replaced.status, 200, replaced.text);
  assert.deepEqual(runs().at(-1).argv.slice(-3), ["--replace", "--mark", "mark-" + Buffer.from("Taken name").toString("hex")], "the mark it gave with taken");
  assert.deepEqual(runs().at(-1).argv.slice(0, 2), ["--name", "Taken name"]);
  assert.match(envText(), /^XAI_API_KEY='made-up-xai-1'$/m);
  assert.equal(envText().match(/XAI_API_KEY/g)!.length, 1, "the old line went");
  await noteOf(a.id);
});

test("a new name after \"taken\" files under it; a name the hook may not replace offers only a new name; a refusal changes nothing", async () => {
  filerHas("Second taken");
  const a = await ask(otto, { name: "Second taken", place: "os:voice.xai" });
  assert.equal((await give(a.id, { value: "made-up-xai-6", warned: true })).status, 409);
  const renamed = await give(a.id, { value: "made-up-xai-6", name: "Second taken fresh", warned: true });
  assert.equal(renamed.status, 200, renamed.text);
  assert.equal(renamed.data.name, "Second taken fresh");
  assert.deepEqual(runs().at(-1).argv.slice(0, 2), ["--name", "Second taken fresh"]);
  await noteOf(a.id);

  const b = await ask(otto, { name: "Shared elsewhere", place: "os:voice.xai" });
  filerDoes("locked");
  const locked = await give(b.id, { value: "made-up-xai-7", warned: true });
  assert.equal(locked.status, 409);
  assert.equal(locked.data.error, 'Something is already saved as "Shared elsewhere", and it can\'t be replaced from here. Save it under a new name. Nothing was saved yet.');
  assert.deepEqual([locked.data.taken, locked.data.replaceable], [true, false]);
  const tryReplace = await give(b.id, { value: "made-up-xai-7", replace: true, warned: true });
  assert.equal(tryReplace.status, 409, "Replace it isn't offered after that");
  filerDoes("refuse");
  const refused = await give(b.id, { value: "made-up-xai-7", warned: true });
  assert.equal(refused.status, 502);
  assert.equal(refused.data.error, "The password manager refused it. Nothing was saved.");
  const c = await card(b.id);
  assert.deepEqual([c.filed, c.frozen], ["no", false], "nothing was filed: the name can still change");
  filerDoes("ok");
  assert.doesNotMatch(envText(), /made-up-xai-7/);
  await owner("POST", `/os/api/secrets/asks/${b.id}/close`, {});
  await noteOf(b.id);
});

test("the hook writes and then fails, or hangs: \"couldn't confirm\", never \"nothing was saved\"; the name is frozen; the retry uses the same op", async () => {
  const a = await ask(otto, { name: "Hook trouble", place: "os:voice.xai" });
  const env = envText();
  filerDoes("commit-fail");
  const r = await give(a.id, { value: "made-up-xai-2", warned: true });
  assert.equal(r.status, 502);
  assert.equal(r.data.error, 'Couldn\'t confirm it was filed in the password manager. Look there for "Hook trouble". Nothing was loaded. Press Try again to finish it under the same name.');
  assert.deepEqual([r.data.unknown, r.data.id], [true, a.id]);
  assert.equal(envText(), env);
  const first = runs().at(-1);
  let c = await card(a.id);
  assert.deepEqual([c.filed, c.frozen, c.status], ["unknown", true, r.data.error]);
  assert.deepEqual((await otto("GET", "/os/api/agent/secrets/asks")).data.asks.find((x: any) => x.id === a.id).outcome, { filed: "unknown", loaded: "no" });
  // a day goes by: a request that may be in the password manager doesn't run out
  const db = store();
  db.prepare("update secret_asks set created_at = ? where id = ?").run(new Date(Date.now() - 25 * 3600_000).toISOString(), a.id);
  db.close();
  assert.ok(await card(a.id), "still waiting");
  // its name can't change any more
  const renamed = await give(a.id, { value: "made-up-xai-2", name: "Hook trouble two", warned: true });
  assert.equal(renamed.status, 409);
  assert.equal(renamed.data.error, 'This may already be in the password manager as "Hook trouble", so it keeps that name.');
  // a hook that hangs: killed at the time limit, and the same words
  filerDoes("hang");
  const started = Date.now();
  const hung = await give(a.id, { value: "made-up-xai-2", warned: true });
  assert.equal(hung.status, 502);
  assert.equal(hung.data.error, r.data.error);
  assert.ok(Date.now() - started < 10_000);
  const pid = Number(readFileSync(join(filerDir, "pid"), "utf8"));
  assert.throws(() => process.kill(pid, 0), /ESRCH/, "killed at the time limit");
  // the retry finishes it: the same name and op id, so the hook's own item takes the value, then it loads
  filerDoes("ok");
  const retry = await give(a.id, { value: "made-up-xai-2", warned: true });
  assert.equal(retry.status, 200, retry.text);
  assert.equal(opOf(runs().at(-1)), opOf(first));
  assert.deepEqual(runs().at(-1).argv.slice(0, 2), ["--name", "Hook trouble"]);
  assert.match(envText(), /^XAI_API_KEY='made-up-xai-2'$/m);
  c = await card(a.id);
  assert.equal(c, undefined, "saved: no longer a card");
  await noteOf(a.id);
});

test("a hook that's writable by others, or that leads into an agent's folder, is never run", async () => {
  const a = await ask(otto, { name: "Unsafe hook", place: "os:voice.xai" });
  const before = runs().length;
  chmodSync(filer, 0o722);
  const loose = await give(a.id, { value: "made-up-xai-3", warned: true });
  chmodSync(filer, 0o700);
  assert.equal(loose.status, 503);
  assert.equal(loose.data.error, "The password manager hook on this OS isn't set up safely, so it wasn't run. Nothing was saved.");
  // the hook's path leading into a Hermes home (a link to a copy there)
  const inside = join(box.dir, "home", ".hermes", "filer");
  writeFileSync(inside, readFileSync(filer), { mode: 0o700 });
  renameSync(filer, filer + ".real");
  symlinkSync(inside, filer);
  const agentFolder = await give(a.id, { value: "made-up-xai-3", warned: true });
  unlinkSync(filer);
  renameSync(filer + ".real", filer);
  rmSync(inside);
  assert.equal(agentFolder.status, 503);
  assert.equal(runs().length, before, "neither was run");
  await owner("POST", `/os/api/secrets/asks/${a.id}/close`, {});
  await noteOf(a.id);
});

test("filed, then the load fails: the request stays open, and the retry files again under the same op, then loads", async () => {
  const a = await ask(otto, { name: "Load trouble", place: "os:voice.xai" });
  const before = runs().length, envFile = join(box.dir, "env"), real = join(box.dir, "env.real");
  renameSync(envFile, real);
  symlinkSync(real, envFile); // the OS won't write through a link
  const r = await give(a.id, { value: "made-up-xai-4", warned: true });
  unlinkSync(envFile);
  renameSync(real, envFile);
  assert.equal(r.status, 500);
  assert.match(r.data.error, /^Filed it in the password manager, but couldn't load it into Studio → Voice \(xAI\)\..* Try again\.$/);
  assert.ok(!/Nothing was saved/.test(r.data.error));
  assert.equal(runs().length, before + 1);
  const c = await card(a.id);
  assert.deepEqual([c.filed, c.loaded, c.frozen], ["yes", "failed", true]);
  assert.equal((await otto("POST", `/os/api/agent/secrets/asks/${a.id}/close`, {})).status, 409);
  assert.equal(c.status, 'Filed in the password manager as "Load trouble", but not loaded into Studio → Voice (xAI) yet. Try again to finish it.');
  const retry = await give(a.id, { value: "made-up-xai-4", warned: true });
  assert.equal(retry.status, 200, retry.text);
  assert.equal(runs().length, before + 2, "filed again, so what's filed and what's loaded are the value typed now");
  assert.equal(opOf(runs().at(-1)), opOf(runs().at(-2)), "under the same op id: the hook updates its own item");
  assert.match(envText(), /^XAI_API_KEY='made-up-xai-4'$/m);
  await noteOf(a.id);
});

test("one save at a time: Not now and expiry lose to a save under way; two saves at once give one outcome", async () => {
  const a = await ask(otto, { name: "Race with not now", place: "os:voice.xai" });
  filerDoes("slow:1200");
  const going = give(a.id, { value: "made-up-race-1", warned: true });
  await until(() => card(a.id), (c) => c?.saving === true);
  assert.equal((await otto("POST", `/os/api/agent/secrets/asks/${a.id}/close`, {})).status, 409);
  const closing = await owner("POST", `/os/api/secrets/asks/${a.id}/close`, {});
  assert.equal(closing.status, 409);
  assert.equal(closing.data.error, "A save for this request is under way, so it can't be set aside now.");
  // a day goes by while it's being saved: it doesn't run out under the save
  const db = store();
  db.prepare("update secret_asks set created_at = ? where id = ?").run(new Date(Date.now() - 25 * 3600_000).toISOString(), a.id);
  db.close();
  await otto("GET", "/os/api/agent/secrets/asks"); // (every read looks for requests that ran out)
  const saved = await going;
  assert.equal(saved.status, 200, saved.text);
  assert.equal((await otto("GET", "/os/api/agent/secrets/asks")).data.asks.find((x: any) => x.id === a.id).state, "saved");
  assert.deepEqual((await otto("POST", `/os/api/agent/secrets/asks/${a.id}/close`, {})).data, { id: a.id, state: "saved" });
  const late = await owner("POST", `/os/api/secrets/asks/${a.id}/close`, {});
  assert.deepEqual(late.data, { message: 'Already saved as "Race with not now".', state: "saved", say: saved.data.say });
  await noteOf(a.id);

  // two Saves at once: the first claims it, the second is refused on arrival (never queued behind it, fix pass 2 B1)
  const b = await ask(otto, { name: "Race with itself", place: "os:voice.xai" });
  const before = runs().length;
  const [one, two] = await Promise.all([give(b.id, { value: "made-up-race-2", warned: true }), give(b.id, { value: "made-up-race-3", warned: true })]);
  filerDoes("ok");
  assert.deepEqual([one.status, two.status].sort(), [200, 409]);
  assert.equal(runs().length, before + 1, "the hook ran once");
  const [first, second] = one.status === 200 ? [one, two] : [two, one];
  assert.equal(second.data.error, "A save is already under way. Wait for it to finish.");
  assert.match(envText(), new RegExp(`^XAI_API_KEY='${first === one ? "made-up-race-2" : "made-up-race-3"}'$`, "m"), "the first one's value");
  const again = await give(b.id, { value: "made-up-race-4", warned: true });
  assert.deepEqual([again.status, again.data.again, again.data.say], [200, true, first.data.say], "saved already: the recorded outcome");
  await noteOf(b.id);
});

test("the OS stops while a save is running: the next start shows it interrupted, and the retry finishes it", async () => {
  const a = await ask(otto, { name: "Interrupted save", place: "os:voice.xai" });
  filerDoes("hang");
  const before = runs().length;
  const going = give(a.id, { value: "made-up-crash", warned: true }).catch(() => null);
  await until(() => runs().length, (n) => n > before, 1000);
  oldLogs.push(logOf(srv));
  srv.kill("SIGKILL");
  await new Promise((r) => srv.once("exit", r));
  await going;
  const pid = Number(readFileSync(join(filerDir, "pid"), "utf8"));
  try { process.kill(-pid, "SIGKILL"); } catch {}
  srv = await start(box, ENV);
  const c = await card(a.id);
  assert.deepEqual([c.saving, c.frozen, c.filed], [false, true, "unknown"]);
  assert.equal(c.status, 'A save was interrupted. Couldn\'t confirm it was filed in the password manager. Look there for "Interrupted save". Try again to finish it under the same name.');
  filerDoes("ok");
  const retry = await give(a.id, { value: "made-up-crash", warned: true });
  assert.equal(retry.status, 200, retry.text);
  assert.equal(opOf(runs().at(-1)), opOf(runs()[before]), "the same op id");
  assert.equal((await card(a.id)), undefined);
  await noteOf(a.id);
});

test("the owner starts one: a box token makes it one request (a retry, a repeated give); its choices hold until something happens", async () => {
  const fileOnly = await owner("POST", "/os/api/secrets/give", { token: "made-up-box-token-0002", name: "Made up bank-side note", value: "made-up-file-only" });
  assert.equal(fileOnly.status, 200, fileOnly.text);
  assert.equal(fileOnly.data.say, 'Saved as "Made up bank-side note". Filed in the password manager.');
  const again = await owner("POST", "/os/api/secrets/give", { token: "made-up-box-token-0002", name: "Made up bank-side note", value: "made-up-file-only" });
  assert.equal(again.data.again, true, "the same box: the recorded outcome");
  for (const token of [undefined, "short", "has spaces in it here!"]) {
    const r = await owner("POST", "/os/api/secrets/give", { token, name: "Made up no token", value: "made-up" });
    assert.equal(r.status, 400);
    assert.equal(r.data.error, "Open the box again and type the value there. Nothing was saved.");
  }
  // refused first (a line break), then the box's place changed: the second save goes where the box says now
  const t = "made-up-box-token-0003";
  const first = await owner("POST", "/os/api/secrets/give", { token: t, name: "MADE_UP_BOX_KEY for Mira", place: "os:voice.xai", value: "made-up\nbox", warned: true });
  assert.equal(first.status, 400);
  const second = await owner("POST", "/os/api/secrets/give", { token: t, name: "MADE_UP_BOX_KEY for Mira", place: "agent", env: "MADE_UP_BOX_KEY", agent: "default", talk: "mira-chat", value: "made-up-box-value" });
  assert.equal(second.status, 200, second.text);
  assert.equal(second.data.say, 'Saved as "MADE_UP_BOX_KEY for Mira". Filed in the password manager. Loaded into Mira\'s own settings.');
  assert.match(readFileSync(join(box.dir, "home", ".hermes", ".env"), "utf8"), /^MADE_UP_BOX_KEY=made-up-box-value$/m);
  assert.doesNotMatch(envText(), /made-up-box-value/);
  const note = await noteOf(second.data.id);
  assert.deepEqual([note.profile, note.sid], ["default", "mira-chat"]);
  // "Tell Mira it was saved" left unticked: no note
  const quiet = await owner("POST", "/os/api/secrets/give", { token: "made-up-box-token-0004", name: "MADE_UP_QUIET_KEY for Mira", place: "agent", env: "MADE_UP_QUIET_KEY", agent: "default", talk: "mira-chat", tell: false, value: "made-up-quiet" });
  assert.equal(quiet.status, 200, quiet.text);
  await sleep(1500);
  assert.equal(posted.filter((p) => p.input.includes(`(Request ${quiet.data.id},`)).length, 0);
});

test("requests: the cap of 5, Not now (the agent told once, by the OS), expiry after a day", async () => {
  const ids: string[] = [];
  for (let n = 1; n <= 5; n++) ids.push((await ask(mira, { name: `Made up key ${n}`, place: "os:voice.xai", talk: "mira-chat" })).id);
  const sixth = await mira("POST", "/os/api/agent/secrets/asks", { name: "Made up key 6", place: "os:voice.xai" });
  assert.equal(sixth.status, 429);
  assert.match(sixth.data.error, /^You already have 5 requests waiting/);
  const closed = await owner("POST", `/os/api/secrets/asks/${ids[0]}/close`, {});
  assert.deepEqual(closed.data, { message: "Set aside." });
  const twice = await owner("POST", `/os/api/secrets/asks/${ids[0]}/close`, {});
  assert.deepEqual(twice.data, { message: "It isn't waiting any more." });
  const note = await noteOf(ids[0]);
  assert.deepEqual([note.profile, note.sid], ["default", "mira-chat"]);
  assert.ok(note.input.includes('Set aside: "Made up key 1". Nothing was saved.'));
  assert.ok(note.input.includes(`Bruce set it aside; don't ask for it in chat. (Request ${ids[0]}, set aside)`));
  const turns = await history("default", "mira-chat");
  assert.deepEqual(turns.filter((t: any) => t.secret?.id === ids[0]).map((t: any) => [t.content, t.secret.kind]), [["", "set aside"]]);
  await sleep(500);
  assert.equal(posted.filter((p) => p.input.includes(`(Request ${ids[0]},`)).length, 1, "told once");
  // a day goes by for the second one
  const db = store();
  db.prepare("update secret_asks set created_at = ? where id = ?").run(new Date(Date.now() - 25 * 3600_000).toISOString(), ids[1]);
  db.close();
  assert.equal((await mira("GET", "/os/api/agent/secrets/asks")).data.asks.find((x: any) => x.id === ids[1]).state, "expired");
  const late = await give(ids[1], { value: "made-up-late" });
  assert.equal(late.status, 409);
  assert.equal(late.data.error, "This request ran out after a day. Ask Mira to ask again.");
  for (const id of ids.slice(2)) { await owner("POST", `/os/api/secrets/asks/${id}/close`, {}); await noteOf(id); }
});

test("a body that isn't JSON, too big, or a value out of range: refused in fixed words that never echo it", async () => {
  const id = (await ask(otto, { name: "Body checks", place: "os:voice.xai" })).id;
  const raw = (body: string) => fetch(`${box.base}/os/api/secrets/asks/${id}/give`, { method: "POST", headers: { cookie: `bwos=${TOKEN}`, "content-type": "application/json" }, body }).then(async (r) => ({ status: r.status, text: await r.text() }));
  const broken = await raw(`{"value":"${MARKER}`);
  assert.equal(broken.status, 400);
  assert.ok(!broken.text.includes(MARKER.slice(0, 10)), broken.text);
  const big = await raw(JSON.stringify({ value: MARKER + "x".repeat(17_000) }));
  assert.equal(big.status, 413);
  assert.ok(!big.text.includes(MARKER.slice(0, 10)));
  for (const value of ["", "x".repeat(8193), 42]) {
    const r = await give(id, { value, warned: true });
    assert.equal(r.status, 400, JSON.stringify(value).slice(0, 20));
  }
  // never trimmed: spaces at both ends are part of the value
  const spaced = await give(id, { value: "  made-up spaced  ", warned: true });
  assert.equal(spaced.status, 200, spaced.text);
  assert.match(envText(), /^XAI_API_KEY='  made-up spaced  '$/m);
  await noteOf(id);
});

test("the value appears nowhere but the one place it went: every file under the OS's folder, its output, the notices, the notes", async () => {
  const hits: string[] = [];
  const pieces = (m: string) => Array.from({ length: m.length - 11 }, (_, i) => m.slice(i, i + 12));
  const walk = (dir: string) => {
    for (const e of readdirSync(dir, { withFileTypes: true })) {
      const path = join(dir, e.name);
      if (e.isDirectory()) walk(path);
      else if (e.isFile()) {
        const text = readFileSync(path).toString("latin1"), utf16 = readFileSync(path).toString("utf16le");
        for (const [m, home] of [[MARKER, join(box.dir, "env")], [AGENT_MARKER, join(box.dir, "home", ".hermes", ".env")]]) {
          // the place it went, and the copies kept of that file when it changed next
          if (path === home || path.startsWith(home + ".bak-bwos-") || path.startsWith(join(box.dir, "env.bak-bwos-")) || path.startsWith(join(box.dir, "home", ".hermes", ".env.bak-bwos-"))) continue;
          if (pieces(m).some((p) => text.includes(p) || utf16.includes(p))) hits.push(path);
        }
      }
    }
  };
  walk(box.dir);
  assert.deepEqual(hits, [], "no copy or part of either value anywhere else (the agents' chat databases included)");
  const out = [...oldLogs, logOf(srv)].join("\n");
  for (const m of [MARKER, AGENT_MARKER]) for (const p of pieces(m)) assert.ok(!out.includes(p), "never in the server's output");
  const notes = JSON.stringify((await api.get("/os/api/notify?limit=500")).data);
  for (const m of [MARKER, AGENT_MARKER]) assert.ok(!notes.includes(m.slice(0, 12)), "never in a notice");
  for (const m of [MARKER, AGENT_MARKER]) assert.ok(!JSON.stringify(posted).includes(m.slice(0, 12)), "never in a note to an agent");
});

test("with the owner sign-in off, the owner routes say it must be on first", async () => {
  const off = await sandbox();
  const child = await start(off, { BWOS_TOKEN: "" });
  try {
    const r = await fetch(`${off.base}/os/api/secrets/asks`);
    assert.equal(r.status, 403);
    assert.equal((await r.json()).error, "Secrets can only be handed over with the owner sign-in on. Turn it on first.");
    const g = await fetch(`${off.base}/os/api/secrets/give`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ name: "Made up", value: "made-up" }) });
    assert.equal(g.status, 403);
  } finally { await stop(child); rmSync(off.dir, { recursive: true, force: true }); }
});

test("without a manager an agent defaults to its own Hermes vault, and an explicit OS destination stays sealed", async () => {
  const bare = await sandbox();
  writeFileSync(join(bare.dir, "env"), OTHER, { mode: 0o600 });
  configure(bare, (cfg) => { cfg.hermes = { api: "http://127.0.0.1:9", profiles: [{ id: "otto", name: "Otto" }] }; });
  mkdirSync(join(bare.dir, "home", ".hermes", "profiles", "otto"), { recursive: true, mode: 0o700 });
  const child = await start(bare, { BWOS_AGENT_KEYS: `otto:${OTTO_KEY},mira:${AGENT_KEY}` });
  const call = async (method: string, path: string, body?: unknown, key?: string) => {
    const r = await fetch(bare.base + path, { method, headers: { "content-type": "application/json", ...(key ? { authorization: `Bearer ${key}` } : { cookie: `bwos=${TOKEN}` }) }, body: body === undefined ? undefined : JSON.stringify(body) });
    return { status: r.status, data: await r.json() };
  };
  try {
    const fallback = await call("POST", "/os/api/agent/secrets/asks", { name: "Example maps key" }, OTTO_KEY);
    assert.equal(fallback.status, 200);
    assert.equal(fallback.data.place, "agent");
    assert.match(fallback.data.env, /^VAULT_EXAMPLE_MAPS_KEY/);
    const again = await call("POST", "/os/api/agent/secrets/asks", { name: "Example maps key" }, OTTO_KEY);
    assert.equal(again.data.id, fallback.data.id);
    const item = (await call("GET", "/os/api/secrets/asks")).data.waiting.find((x: any) => x.id === fallback.data.id);
    assert.equal(item.read, "Otto will be able to read this value.");
    assert.match(item.where[0], /Otto's own settings/);
    const value = "fake-only-otto-maps";
    const saved = await call("POST", `/os/api/secrets/asks/${item.id}/give`, { value });
    assert.equal(saved.status, 200);
    const profile = join(bare.dir, "home", ".hermes", "profiles", "otto", ".env");
    assert.ok(readFileSync(profile, "utf8").includes(fallback.data.env + "="));
    assert.ok(readFileSync(profile, "utf8").includes(value));
    assert.ok(!JSON.stringify((await call("GET", "/os/api/agent/secrets/asks", undefined, OTTO_KEY)).data).includes(value));
    const named = await call("POST", "/os/api/agent/secrets/asks", { name: "Maps", env: "MADE_UP_MAPS_KEY" }, OTTO_KEY);
    assert.equal(named.data.env, "MADE_UP_MAPS_KEY");
    assert.equal((await call("POST", "/os/api/agent/secrets/asks", { name: "Nope", env: "HERMES_RESERVED" }, OTTO_KEY)).status, 400);
    assert.equal((await call("POST", "/os/api/agent/secrets/asks", { name: "No profile" }, AGENT_KEY)).status, 400);
    const boxed = await call("POST", "/os/api/secrets/give", { token: "made-up-box-token-0005", name: "Made up file only", value: "made-up" });
    assert.equal(boxed.status, 400);
    assert.match(boxed.data.error, /^This OS has no password manager connected/);
    const a = await call("POST", "/os/api/agent/secrets/asks", { name: "Made up voice key", place: "os:voice.xai" }, OTTO_KEY);
    assert.equal(a.status, 200);
    const list = await call("GET", "/os/api/secrets/asks");
    assert.equal(list.data.filer, false);
    assert.deepEqual(list.data.waiting.find((x: any) => x.id === a.data.id).where, ["Loaded into Studio → Voice (xAI).", "Not filed anywhere else: this OS has no password manager connected."]);
    // (the env file already has an xAI key, read from the file: the owner was warned)
    assert.equal(list.data.waiting.find((x: any) => x.id === a.data.id).replaces, "This replaces the xAI key this OS uses now.");
    const r = await call("POST", `/os/api/secrets/asks/${a.data.id}/give`, { value: "made-up-no-filer", warned: true });
    assert.equal(r.status, 200);
    assert.equal(r.data.say, 'Saved as "Made up voice key". Loaded into Studio → Voice (xAI).');
    assert.match(readFileSync(join(bare.dir, "env"), "utf8"), /^XAI_API_KEY='made-up-no-filer'$/m);
  } finally { await stop(child); rmSync(bare.dir, { recursive: true, force: true }); }
});
