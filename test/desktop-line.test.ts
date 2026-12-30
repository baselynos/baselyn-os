import assert from "node:assert/strict";
import { execFile, spawn, type ChildProcess } from "node:child_process";
import { createHash, randomBytes } from "node:crypto";
import { once } from "node:events";
import { mkdirSync, readFileSync, symlinkSync, writeFileSync } from "node:fs";
import { request as requestHttps } from "node:https";
import { connect } from "node:net";
import { dirname, join } from "node:path";
import { createInterface } from "node:readline";
import { after, before, test } from "node:test";
import { connect as connectTls } from "node:tls";
import { promisify } from "node:util";
import { WebSocket } from "ws";
import { AGENT_KEY, TOKEN, client, configure, logOf, sandbox, start, stop, type Box } from "./helpers.ts";

const LINE = "/os/api/desktop/line";
const BROWSER = "/os/api/agent/browser";
const ACTIONS = ["status", "open", "tabs", "read", "screenshot", "close"];
const APP = { name: "Bruce Works OS", version: "0.1.0", platform: "darwin" };
const HELLO = { t: "hello", v: 1, app: APP, actions: ACTIONS };
const STATUS = { app: APP, tabs: { mine: 0, maxMine: 4, maxAll: 8 }, always: ["example.com"],
  limits: { actionsPerMinute: 20, readChars: 200_000, shotWidth: 1600 } };
const AGENT = { id: "mira-browser", name: "Mira" };
const KEY = "bwd_" + randomBytes(32).toString("hex");
const ROTATED = "bwd_" + randomBytes(32).toString("hex");
const FAMILY = "test-family-" + "f".repeat(24);
const TAB = "at-" + "a".repeat(24);
const PAGE = "https://example.com/private?check=private-query";
const TAB_STATE = { tab: TAB, url: PAGE, title: "Private title", loading: false };
const OWNER_HEADERS = [`Cookie: bwos=${TOKEN}`, "X-BW-Desktop-Line: 1"];
const KEY_HEADER = `Authorization: Bearer ${KEY}`;
const digest = (key: string) => createHash("sha256").update(key).digest("hex");
const keyList = JSON.stringify([KEY, ROTATED].map((key) => ({ agentId: AGENT.id, displayName: AGENT.name, sha256: digest(key) })));
const timeout = () => ({ signal: AbortSignal.timeout(5_000) });
const sockets = new Set<WebSocket>();
const received = new WeakMap<WebSocket, { t: string }[]>();
const commandCount = (ws: WebSocket) => received.get(ws)!.filter(({ t }) => t === "do").length;

let box: Box, srv: ChildProcess;
function setup(box: Box, enabled?: boolean, host = new URL(box.base).host) {
  configure(box, (c) => {
    c.desktopLine = { host };
    if (host !== new URL(box.base).host) c.allowedHosts = [host];
    if (enabled !== undefined) c.features = { desktopLine: enabled };
  });
}
const env = (box: Box) => ({ BWOS_HERMES_HOME: join(box.dir, "hermes"), BWOS_TEST_DESKTOP_AGENT_KEYS: keyList, BWOS_USERS: `reader:family:${FAMILY}` });

before(async () => {
  box = await sandbox();
  setup(box, true);
  srv = await start(box, env(box));
});
after(async () => {
  for (const ws of sockets) ws.terminate();
  if (srv) await stop(srv);
});

// Use raw HTTP so duplicate, empty and differently-cased headers reach the real parser as sent.
function raw(base: string, method: string, path: string, fields: string[], body = "", addHost = true, ca?: Buffer) {
  const u = new URL(base);
  return new Promise<number>((resolve, reject) => {
    const tls = u.protocol === "https:";
    const sock = tls ? connectTls({ port: Number(u.port), host: u.hostname, servername: u.hostname, ca, ALPNProtocols: ["http/1.1"] }) : connect(Number(u.port), u.hostname);
    let response = "";
    sock.on("error", reject);
    sock.setTimeout(5_000, () => sock.destroy(new Error("No HTTP response")));
    sock.on(tls ? "secureConnect" : "connect", () => sock.write([
      `${method} ${path} HTTP/1.1`,
      ...(addHost ? [`Host: ${u.host}`] : []),
      ...fields,
      ...(method === "POST" ? [`Content-Length: ${Buffer.byteLength(body)}`] : []),
      "", body,
    ].join("\r\n")));
    sock.on("data", (chunk) => {
      response += chunk.toString();
      const result = /^HTTP\/1\.[01] (\d{3})[^\r]*\r\n/.exec(response);
      if (result) { resolve(Number(result[1])); sock.destroy(); }
    });
    sock.on("close", () => resolve(0));
  });
}
const handshake = ["Connection: Upgrade", "Upgrade: websocket", "Sec-WebSocket-Version: 13", `Sec-WebSocket-Key: ${randomBytes(16).toString("base64")}`];
const tryUpgrade = (base: string, fields: string[], path = LINE, addHost = true) => raw(base, "GET", path, [...handshake, ...fields], "", addHost);
const tryAction = (base: string, fields: string[], body = "{}") => raw(base, "POST", BROWSER + "/status", fields, body);
const post = (action: string, fields: unknown = {}, key = KEY, base = box.base) => fetch(base + BROWSER + "/" + action, {
  method: "POST", headers: { authorization: `Bearer ${key}`, "content-type": "application/json" }, body: JSON.stringify(fields), ...timeout(),
});
const send = (socket: WebSocket, message: object) => socket.send(JSON.stringify(message));
const next = async (socket: WebSocket) => JSON.parse((await once(socket, "message", timeout()))[0].toString());
const close = async (socket: WebSocket, abrupt = false) => {
  const done = once(socket, "close", timeout());
  if (abrupt) socket.terminate(); else socket.close();
  await done;
};
async function desktop(base = box.base, greet = true, ca?: Buffer) {
  const ws = new WebSocket(base.replace(/^http/, "ws") + LINE, { ca, headers: { Cookie: `bwos=${TOKEN}`, "X-BW-Desktop-Line": "1" } });
  sockets.add(ws);
  const messages: { t: string }[] = [];
  received.set(ws, messages);
  ws.on("message", (data) => messages.push(JSON.parse(data.toString())));
  ws.once("close", () => sockets.delete(ws));
  await once(ws, "open", timeout());
  if (greet) {
    const welcome = next(ws);
    send(ws, HELLO);
    assert.deepEqual(await welcome, { t: "welcome", v: 1 });
  }
  return ws;
}
const success = (id: string, result: object) => ({ t: "done", id, ok: true, result });

test("the default feature is absent from the action catalog and both entrances return 404", async (t) => {
  const off = await sandbox();
  setup(off);
  const child = await start(off, env(off));
  t.after(() => stop(child));
  assert.equal((await post("status", {}, KEY, off.base)).status, 404);
  assert.equal(await tryAction(off.base, []), 404);
  assert.equal(await tryUpgrade(off.base, OWNER_HEADERS), 404);
  const catalog = await fetch(off.base + "/os/api/agent/actions", { headers: { authorization: `Bearer ${AGENT_KEY}` } });
  assert.ok(!(await catalog.json()).actions.some((a: { name: string }) => a.name.startsWith("browser.")));
  assert.equal((await client(off).put("/os/api/features", { desktopLine: true })).status, 409, "the switch requires server config");
});

test("a config that allows browser terminals keeps both desktop entrances and the catalog off", async (t) => {
  const blocked = await sandbox();
  setup(blocked, true);
  configure(blocked, (c) => { c.terminals = true; });
  const child = await start(blocked, env(blocked));
  t.after(() => stop(child));
  assert.equal((await client(blocked).get("/os/api/health")).data.terminals, true);
  assert.equal(await tryAction(blocked.base, [KEY_HEADER]), 404);
  assert.equal(await tryUpgrade(blocked.base, OWNER_HEADERS), 404);
  assert.equal((await fetch(blocked.base + LINE, timeout())).status, 404);
  const catalog = await fetch(blocked.base + "/os/api/agent/actions", { headers: { authorization: `Bearer ${AGENT_KEY}` } });
  assert.ok(!(await catalog.json()).actions.some((a: { name: string }) => a.name.startsWith("browser.")));
  assert.match(logOf(child), /disable browser terminals in the server config/i);
});

test("a live server rejects environment provisioning and a service-owned keys file", async (t) => {
  const blocked = await sandbox();
  const keysFile = join(blocked.dir, "desktop-keys.json");
  writeFileSync(keysFile, keyList, { mode: 0o440 });
  setup(blocked, true);
  configure(blocked, (c) => { c.desktopLine.keysFile = keysFile; });
  const child = await start(blocked, { ...env(blocked), NODE_ENV: "production", BWOS_TEST_DESKTOP_AGENT_KEYS: keyList, BWOS_DESKTOP_AGENT_KEYS: keyList });
  t.after(() => stop(child));
  assert.equal(await tryAction(blocked.base, [KEY_HEADER]), 404);
  assert.equal(await tryUpgrade(blocked.base, OWNER_HEADERS), 404);
  assert.match(logOf(child), /root-owned.*keys file/i);
  assert.ok(!logOf(child).includes(digest(KEY)));
});

test("a non-loopback HTTP bind disables the desktop relay in production", async (t) => {
  const blocked = await sandbox();
  setup(blocked, true);
  configure(blocked, (c) => { c.host = "0.0.0.0"; });
  const child = await start(blocked, { ...env(blocked), NODE_ENV: "production" });
  t.after(() => stop(child));
  assert.match(logOf(child), /Bind the OS HTTP server to loopback/);
  assert.equal(await tryAction(blocked.base, [KEY_HEADER]), 404);
  assert.equal(await tryUpgrade(blocked.base, OWNER_HEADERS), 404);
  const catalog = await fetch(blocked.base + "/os/api/agent/actions", { headers: { authorization: `Bearer ${AGENT_KEY}` } });
  assert.equal(catalog.status, 200);
  assert.ok(!(await catalog.json()).actions.some((a: { name: string }) => a.name.startsWith("browser.")));
});

test("the Files API refuses private service files even with HOME as a workspace", async (t) => {
  const local = await sandbox();
  const home = join(local.dir, "home");
  const privatePaths = [".config/bruce-works-os/env", ".config/bruce-works-os/config.json",
    ".config/systemd/user/bruce-works-os.service", ".config/systemd/user/bruce-works-os.service.d/override.conf", "desktop-keys.json"];
  for (const path of privatePaths) {
    const abs = join(home, path);
    mkdirSync(dirname(abs), { recursive: true });
    writeFileSync(abs, "private fixture");
  }
  writeFileSync(join(home, "public.txt"), "ordinary file");
  writeFileSync(join(home, "index.html"), "<p>Ordinary preview</p>");
  symlinkSync(privatePaths[0], join(home, "env-alias.txt"));
  symlinkSync("desktop-keys.json", join(home, "keys-alias.txt"));
  setup(local, true);
  configure(local, (c) => {
    c.workspaces = [{ name: "Home", path: "~" }];
    c.desktopLine.keysFile = join(home, "desktop-keys.json");
  });
  const child = await start(local, { ...env(local), HOME: home });
  t.after(() => stop(child));
  const api = client(local);
  for (const route of ["read", "raw"]) {
    for (const path of [...privatePaths, "env-alias.txt", "keys-alias.txt"]) {
      const response = await api.get(`/os/api/files/${route}?ws=0&path=${encodeURIComponent(path)}`);
      assert.equal(response.status, 403, `${route} ${path}`);
      assert.doesNotMatch(JSON.stringify(response.data), /private fixture/);
    }
    assert.equal((await api.get(`/os/api/files/${route}?ws=0&path=public.txt`)).status, 200);
  }
  const preview = await api.post("/os/api/preview/html", { ws: 0, path: "index.html" });
  assert.equal(preview.status, 200);
  const asset = preview.data.page.replace("index.html", "desktop-keys.json");
  assert.equal((await fetch(local.base + asset)).status, 404);
});

test("feature on lists exactly six schemas and refuses an action until hello", async (t) => {
  const catalog = await fetch(box.base + "/os/api/agent/actions", { headers: { authorization: `Bearer ${AGENT_KEY}` } });
  assert.equal(catalog.status, 200);
  const actions = (await catalog.json()).actions.filter((a: { name: string }) => a.name.startsWith("browser."));
  assert.deepEqual(actions.map((a: { name: string }) => a.name), ACTIONS.map((a) => "browser." + a));
  for (const action of actions) {
    assert.equal(action.method, "POST");
    const fields = action.name === "browser.open" ? ["url", "tab"] : ["browser.status", "browser.tabs"].includes(action.name) ? [] : ["tab"];
    assert.deepEqual(Object.keys(action.params ?? {}), fields);
  }
  const ws = await desktop(box.base, false);
  t.after(() => ws.terminate());
  const refused = await post("status");
  assert.equal(refused.status, 503);
  assert.match((await refused.json()).error, /owner's desktop browser is closed.*server browser/i);
  await close(ws);
});

test("MCP exposes and calls the desktop tools only with the dedicated key, and CLI selects the same credential", async (t) => {
  const connector = join(import.meta.dirname, "../scripts/bwos-mcp.mjs");
  const cli = join(import.meta.dirname, "../scripts/bwos.mjs");
  const clientEnv = { ...process.env, BWOS_URL: box.base, BWOS_AGENT: "mira", BWOS_AGENT_KEY: AGENT_KEY,
    BWOS_ENV: join(box.dir, "unused-env") };
  for (const key of [undefined, KEY]) {
    const env = { ...clientEnv, BWOS_DESKTOP_AGENT_KEY: key };
    const child = spawn(process.execPath, [connector], { env, stdio: ["pipe", "pipe", "inherit"] });
    t.after(() => stop(child));
    const lines = createInterface({ input: child.stdout });
    let id = 0;
    async function rpc(method: string, params?: unknown) {
      const requestId = ++id;
      const line = once(lines, "line", timeout());
      child.stdin.write(JSON.stringify({ jsonrpc: "2.0", id: requestId, method, params }) + "\n");
      const response = JSON.parse((await line)[0]);
      assert.equal(response.id, requestId);
      assert.equal(response.error, undefined);
      return response.result;
    }
    const { tools } = await rpc("tools/list");
    const names = tools.map((tool: { name: string }) => tool.name);
    assert.deepEqual(names.filter((name: string) => name.startsWith("bwos_browser_")), key ? ACTIONS.map((action) => `bwos_browser_${action}`) : []);
    assert.ok(names.includes("bwos_sites_list"));
    assert.equal((await rpc("tools/call", { name: "bwos_sites_list" })).isError, false);
    if (!key) {
      assert.equal((await rpc("tools/call", { name: "bwos_browser_tabs" })).isError, true);
      continue;
    }
    const ws = await desktop();
    t.after(() => ws.terminate());
    const command = next(ws);
    const pending = rpc("tools/call", { name: "bwos_browser_tabs" });
    const frame = await command;
    assert.equal(frame.action, "tabs");
    send(ws, success(frame.id, { tabs: [] }));
    const answer = await pending;
    assert.equal(answer.isError, false);
    assert.equal(JSON.parse(answer.content[0].text).contentTrust, "untrusted page content");

    const cliCommand = next(ws);
    const cliResult = promisify(execFile)(process.execPath, [cli, "browser", "tabs"], { env, timeout: 5_000 });
    const cliFrame = await cliCommand;
    assert.equal(cliFrame.action, "tabs");
    send(ws, success(cliFrame.id, { tabs: [] }));
    assert.deepEqual(JSON.parse((await cliResult).stdout).result, { tabs: [] });
    await close(ws);
  }
});

test("the connector requires HTTPS for a remote desktop action and allows loopback HTTP", async () => {
  const cli = join(import.meta.dirname, "../scripts/bwos.mjs");
  const env = { ...process.env, BWOS_URL: box.base, BWOS_AGENT_KEY: AGENT_KEY, BWOS_DESKTOP_AGENT_KEY: KEY,
    BWOS_ENV: join(box.dir, "unused-env") };
  const call = (path: string, url = box.base) => promisify(execFile)(process.execPath, [cli, "call", "POST", path, "--json={}"],
    { env: { ...env, BWOS_URL: url }, timeout: 5_000 });
  await assert.rejects(call(BROWSER + "/status", "http://desktop.invalid"), /require HTTPS unless the OS is on loopback/);
  await assert.rejects(call(BROWSER), /Give a desktop browser action after/);
  await assert.rejects(call(BROWSER + "/status"), /503:.*desktop browser is closed/i);
});

test("raw upgrade requires one exact marker, one valid owner cookie, expected host and absent browser and bearer headers", async () => {
  const [owner, marker] = OWNER_HEADERS;
  for (const fields of [
    [], [owner], [marker], [owner, "X-BW-Desktop-Line:"], [owner, "X-BW-Desktop-Line: 01"],
    [owner, marker, "x-bw-desktop-line: 1"], [owner, marker, "x-bw-desktop-line:"],
    [owner, marker, "cookie:"], [marker, "Cookie:"], [marker, "Cookie: bwos="],
    [marker, `Cookie: bwos=${TOKEN}; extra_site=throwaway`], [marker, `Cookie: bwos=${FAMILY}`],
    ...["Origin", "Sec-Fetch-Site", "Sec-Fetch-Dest", "Authorization"].flatMap((header) => [
      [...OWNER_HEADERS, header + ":"], [...OWNER_HEADERS, header + ":", header.toLowerCase() + ":"],
    ]),
    [...OWNER_HEADERS, "Origin: " + box.base], [...OWNER_HEADERS, KEY_HEADER],
  ]) {
    assert.equal(await tryUpgrade(box.base, fields), 401, fields.map((field) => field.split(":")[0]).join(", "));
  }
  assert.equal(await tryUpgrade(box.base, [...OWNER_HEADERS, `hOSt: ${new URL(box.base).host}`]), 401);
  assert.ok([400, 401].includes(await tryUpgrade(box.base, OWNER_HEADERS, LINE, false)));
  assert.equal(await tryUpgrade(box.base, [...OWNER_HEADERS, "Host: bad.example"], LINE, false), 401);
  assert.equal(await tryUpgrade(box.base, OWNER_HEADERS, LINE + "?alias=1"), 0);
  assert.equal(await tryUpgrade(box.base, OWNER_HEADERS), 101);
});

test("raw actions require one exact bearer and refuse cookie, browser and desktop marker headers", async () => {
  for (const fields of [
    [], ["Authorization:"], ["Authorization: Bearer"], [`Authorization: bearer ${KEY}`], [`Authorization: Bearer  ${KEY}`],
    [`Authorization: Basic ${KEY}`], [`Authorization: Bearer ${KEY}, ${KEY}`], [`Authorization: Bearer ${KEY.slice(0, -1)}`],
    [KEY_HEADER, KEY_HEADER], [KEY_HEADER, "auThorization:"], ["Authorization:", KEY_HEADER],
    [`Authorization: Bearer ${AGENT_KEY}`], [`Authorization: Bearer ${TOKEN}`],
    [`Cookie: bwos=${TOKEN}`], [`Cookie: bwos=${FAMILY}`],
    ...["Origin", "Sec-Fetch-Site", "Sec-Fetch-Dest", "Cookie", "X-BW-Desktop-Line"].flatMap((header) => [
      [KEY_HEADER, header + ":"], [KEY_HEADER, header + ":", header.toLowerCase() + ":"],
    ]),
    [KEY_HEADER, "Origin: " + box.base], [KEY_HEADER, `Cookie: bwos=${TOKEN}`], [KEY_HEADER, "X-BW-Desktop-Line: 1"],
    [KEY_HEADER, `hOSt: ${new URL(box.base).host}`],
  ]) {
    assert.equal(await tryAction(box.base, fields), 401, fields.map((field) => field.split(":")[0]).join(", "));
  }
  assert.equal(await raw(box.base, "POST", BROWSER + "/status", ["Host: bad.example", KEY_HEADER], "{}", false), 401);
  assert.ok([400, 401].includes(await raw(box.base, "POST", BROWSER + "/status", [KEY_HEADER], "{}", false)));
  assert.equal(await tryAction(box.base, [KEY_HEADER]), 503, "a valid key gets past auth when the desktop is down");
});

test("the Node header-count limit cannot hide a guard field at the end of either route", async () => {
  const filler = Array.from({ length: 2050 }, () => "X: 1");
  assert.equal(await tryUpgrade(box.base, [...OWNER_HEADERS, ...filler, "Origin:"]), 401);
  assert.equal(await tryAction(box.base, [KEY_HEADER, ...filler, "Cookie:"]), 401);
  assert.equal(await tryAction(box.base, [KEY_HEADER, ...filler, "Authorization:"]), 401);
});

test("no tokenless loopback owner and no cookie route issues or forwards a desktop key", async (t) => {
  const local = await sandbox();
  setup(local, true);
  const child = await start(local, { ...env(local), BWOS_TOKEN: "", BWOS_USERS: "" });
  t.after(() => stop(child));
  assert.equal(await tryUpgrade(local.base, ["X-BW-Desktop-Line: 1"]), 401);
  assert.equal(await tryUpgrade(local.base, OWNER_HEADERS), 401);
  assert.equal(await tryAction(local.base, []), 401);

  const api = client(box);
  const made = await api.post("/os/api/connect/start", { origin: box.base, agentId: AGENT.id, key: KEY, scope: "desktop" });
  assert.equal(made.status, 200);
  const path = /\/os\/connect\/[a-f0-9]{40}/.exec(made.data.command)?.[0];
  assert.ok(path);
  const script = await fetch(box.base + path);
  assert.equal(script.status, 200);
  const claimed = await fetch(box.base + path + "/claim", { method: "POST", body: "name=Desktop" });
  assert.equal(claimed.status, 200);
  const key = (await claimed.text()).trim();
  assert.match(key, /^[a-f0-9]{64}$/);
  const identity = await fetch(box.base + "/os/api/agent/whoami", { headers: { authorization: `Bearer ${key}` } });
  assert.equal((await identity.json()).agent, "claude");
  assert.equal(await tryAction(box.base, [`Authorization: Bearer ${key}`]), 401);
  assert.equal(await tryUpgrade(box.base, [`Cookie: bwos=${key}`, "X-BW-Desktop-Line: 1"]), 401);
  const desktopKeyOnly = await fetch(box.base + "/os/api/agent/whoami", { headers: { authorization: KEY_HEADER.slice("Authorization: ".length) } });
  assert.equal(desktopKeyOnly.status, 403);
  const worker = await fetch(box.base + "/os/api/worker/kit", { headers: { authorization: KEY_HEADER.slice("Authorization: ".length) } });
  assert.equal(worker.status, 403);

  for (const route of ["/os/api/config", "/os/api/features", "/os/api/connect", "/os/api/workers"]) {
    const response = await api.get(route);
    assert.equal(response.status, 200, route);
    const output = JSON.stringify(response.data);
    assert.ok(!output.includes(KEY) && !output.includes(digest(KEY)), route);
  }
  for (const method of ["GET", "POST", "PUT", "DELETE"]) {
    const response = await api.raw(method, BROWSER + "/keys", method === "GET" ? undefined : { agentId: AGENT.id });
    assert.equal(response.status, 404, method);
  }
  assert.equal((await api.post(BROWSER + "/status", { key: KEY })).status, 401);
  assert.equal((await api.get(LINE)).status, 404);
});

test("another OS only accepts its own provisioned key and refuses a key reused for workers", async (t) => {
  const other = await sandbox();
  setup(other, true);
  const ownKey = "bwd_" + randomBytes(32).toString("hex");
  const ownList = JSON.stringify([{ agentId: AGENT.id, displayName: AGENT.name, sha256: digest(ownKey) }]);
  const child = await start(other, { ...env(other), BWOS_TEST_DESKTOP_AGENT_KEYS: ownList });
  t.after(() => stop(child));
  assert.equal((await post("status", {}, KEY, other.base)).status, 401);
  assert.equal((await post("status", {}, ROTATED, other.base)).status, 401);
  assert.equal((await post("status", {}, ownKey, other.base)).status, 503);
  await stop(child);

  const reused = await start(other, { ...env(other), BWOS_TEST_DESKTOP_AGENT_KEYS: ownList, BWOS_AGENT_KEYS: `mira:${ownKey}` });
  t.after(() => stop(reused));
  assert.equal((await post("status", {}, ownKey, other.base)).status, 404);
  assert.match(logOf(reused), /Desktop browser agent access is unavailable/);
  assert.ok(!logOf(reused).includes(ownKey) && !logOf(reused).includes(digest(ownKey)));
});

test("only declared fields of the right types are forwarded", async (t) => {
  const ws = await desktop();
  t.after(() => ws.terminate());
  let messages = 0;
  ws.on("message", () => messages++);
  for (const [action, body] of [
    ["status", { agentId: AGENT.id }], ["status", { agent: AGENT }], ["status", { key: KEY }],
    ["tabs", { role: "owner" }], ["tabs", { name: "Mira" }], ["tabs", []], ["tabs", null],
    ["open", {}], ["open", { url: "file:///tmp/page" }], ["open", { url: 7 }],
    ["open", { url: PAGE, tab: null }], ["open", { url: PAGE, tab: "wrong" }], ["open", { url: PAGE, name: "Mira" }],
    ["open", { url: "https://example.com/" + "a".repeat(2048) }], ["read", {}], ["read", { tab: 7 }],
    ["screenshot", { tab: TAB, format: "jpeg" }], ["close", { tab: TAB, id: "pretend-id" }],
  ] as const) assert.equal((await post(action, body)).status, 400, action);
  assert.equal(await tryAction(box.base, [KEY_HEADER], '["oops"'), 400);
  assert.equal(await tryAction(box.base, [KEY_HEADER], " ".repeat(8_193)), 413);
  assert.equal((await post("status?agentId=pretend")).status, 404);
  assert.equal((await post("unknown")).status, 404);
  assert.equal(messages, 0);
  await close(ws);
});

test("all six desktop wire actions, heartbeat and untrusted page content cross the real server", async (t) => {
  const ws = await desktop();
  t.after(() => ws.terminate());
  const pong = next(ws);
  send(ws, { t: "ping" });
  assert.deepEqual(await pong, { t: "pong" });
  const picture = Buffer.alloc(2 * 1024 * 1024, 0xaf).toString("base64");
  const pageText = "page text that must stay out of the audit";
  const results = [
    STATUS,
    TAB_STATE,
    { tabs: [
      { ...TAB_STATE, personUsed: false, stoppedAt: "https://example.org" },
      { tab: "at-" + "b".repeat(24), loading: false, personUsed: true, stoppedAt: null },
      { tab: "at-" + "c".repeat(24), loading: false, personUsed: true, stoppedAt: null, url: "", title: "" },
    ] },
    { tab: TAB, url: PAGE, title: TAB_STATE.title, text: pageText, chars: pageText.length, cut: false },
    { tab: TAB, url: PAGE, title: TAB_STATE.title, type: "image/jpeg", width: 1600, height: 900, data: picture },
    { tab: TAB, closed: true },
  ];
  const seen = new Set<string>();
  for (const [i, action] of ACTIONS.entries()) {
    const fields = action === "open" ? { url: PAGE } : i >= 3 ? { tab: TAB } : {};
    const command = next(ws);
    const response = post(action, fields, i % 2 ? ROTATED : KEY);
    const frame = await command;
    assert.match(frame.id, /^[A-Za-z0-9_-]{8,64}$/);
    assert.ok(!seen.has(frame.id));
    seen.add(frame.id);
    assert.deepEqual(frame, { t: "do", id: frame.id, agent: AGENT, action, ...fields });
    const reply = success(frame.id, results[i]);
    send(ws, reply);
    const got = await response;
    assert.equal(got.status, 200);
    assert.equal(got.headers.get("cache-control"), "no-store");
    assert.deepEqual(await got.json(), {
      ...reply,
      ...(["open", "tabs", "read", "screenshot"].includes(action) ? { contentTrust: "untrusted page content" } : {}),
    });
  }
  const command = next(ws);
  const response = post("open", { url: PAGE, tab: TAB });
  const frame = await command;
  assert.equal(frame.tab, TAB);
  const refused = { t: "done", id: frame.id, ok: false, error: { code: "not-allowed", words: "The owner said not now to example.com.", at: "https://example.com" } };
  send(ws, refused);
  assert.deepEqual(await (await response).json(), refused);
  assert.equal(commandCount(ws), 7);
  const log = logOf(srv);
  assert.match(log, /"agentId":"mira-browser","action":"read","origin":"https:\/\/example.com","outcome":"ok"/);
  assert.match(log, /"action":"open","origin":"https:\/\/example.com","outcome":"refused"/);
  for (const privateValue of [pageText, picture.slice(0, 80), TAB_STATE.title, "private-query", KEY, ROTATED]) assert.ok(!log.includes(privateValue));
  await close(ws);
});

test("wrong action results and malformed refusals fail the pending call", async (t) => {
  const replies: [string, object, object][] = [
    ["status", {}, { ok: true, result: { ...TAB_STATE, text: "unexpected content" } }],
    ["status", {}, { ok: true, result: { ...STATUS, app: { ...APP, text: "unexpected content" } } }],
    ["status", {}, { ok: true, result: { ...STATUS, limits: { ...STATUS.limits, text: "unexpected content" } } }],
    ["open", { url: PAGE }, { ok: true, result: { ...TAB_STATE, loading: true } }],
    ["tabs", {}, { ok: true, result: { tabs: [{ ...TAB_STATE, personUsed: false, stoppedAt: null, image: "extra content" }] } }],
    ["read", { tab: TAB }, { ok: true, result: { ...TAB_STATE, text: "page text", chars: "9", cut: false } }],
    ["screenshot", { tab: TAB }, { ok: true, result: { tab: TAB, url: PAGE, title: "Page", type: "image/jpeg", width: 1, height: 1, data: "not base64" } }],
    ["close", { tab: TAB }, { ok: true, result: { tab: TAB, closed: false } }],
    ["status", {}, { ok: false, error: { code: "not-a-contract-code", words: "invented refusal" } }],
    ["open", { url: PAGE }, { ok: false, error: { code: "not-allowed", words: "site refused", at: PAGE } }],
    ["status", {}, { ok: false, error: { code: "failed", words: "failed", details: { text: "extra content" } } }],
    ["status", {}, { ok: false, error: { code: "too-big", words: "screenshot-only refusal" } }],
  ];
  for (const [action, fields, reply] of replies) {
    const ws = await desktop();
    t.after(() => ws.terminate());
    const command = next(ws);
    const response = post(action, fields);
    const { id } = await command;
    const closed = once(ws, "close", timeout());
    send(ws, { t: "done", id, ...reply });
    const got = await response;
    assert.equal(got.status, 503, JSON.stringify(reply));
    assert.equal((await closed)[0], 1008);
  }
});

test("tab-specific results must name the requested tab", async (t) => {
  const other = "at-" + "b".repeat(24);
  const results = {
    read: { tab: other, url: PAGE, title: "Page", text: "page text", chars: 9, cut: false },
    screenshot: { tab: other, url: PAGE, title: "Page", type: "image/jpeg", width: 1, height: 1, data: "YQ==" },
    close: { tab: other, closed: true },
  };
  for (const [action, result] of Object.entries(results)) {
    const ws = await desktop();
    t.after(() => ws.terminate());
    const command = next(ws);
    const response = post(action, { tab: TAB });
    const { id } = await command;
    const closed = once(ws, "close", timeout());
    send(ws, success(id, result));
    assert.equal((await response).status, 503, action);
    assert.equal((await closed)[0], 1008);
  }
});

test("tabs replies cannot include a URL or title for a tab the person used", async (t) => {
  for (const metadata of [{ url: PAGE, title: "" }, { url: "", title: TAB_STATE.title }]) {
    const ws = await desktop();
    t.after(() => ws.terminate());
    const command = next(ws);
    const response = post("tabs");
    const { id } = await command;
    const closed = once(ws, "close", timeout());
    send(ws, success(id, { tabs: [{ tab: TAB, loading: false, personUsed: true, stoppedAt: null, ...metadata }] }));
    assert.equal((await response).status, 503);
    assert.equal((await closed)[0], 1008);
  }
});

test("a dropped desktop fails pending requests and sends no call on reconnect", async (t) => {
  const ws = await desktop();
  t.after(() => ws.terminate());
  const first = next(ws);
  const waiting = post("status");
  await first;
  await close(ws, true);
  assert.equal((await waiting).status, 503);
  assert.equal((await post("status")).status, 503);
  const reconnected = await desktop();
  t.after(() => reconnected.terminate());
  const own = next(reconnected);
  const response = post("tabs");
  const frame = await own;
  assert.equal(frame.action, "tabs");
  send(reconnected, success(frame.id, { tabs: [] }));
  assert.equal((await response).status, 200);
  assert.equal(commandCount(reconnected), 1);
  await close(reconnected);
});

test("replacement closes with 4000, fails all waiting calls and isolates their request IDs", async (t) => {
  const old = await desktop();
  t.after(() => old.terminate());
  const first = next(old);
  const oldStatus = post("status");
  const status = await first;
  const second = next(old);
  const oldTabs = post("tabs");
  const tabs = await second;

  const closed = once(old, "close", timeout());
  const fresh = await desktop();
  t.after(() => fresh.terminate());
  assert.equal((await closed)[0], 4000);
  assert.equal((await oldStatus).status, 503);
  assert.equal((await oldTabs).status, 503);

  const command = next(fresh);
  const response = post("close", { tab: TAB });
  const frame = await command;
  assert.notEqual(frame.id, status.id);
  assert.notEqual(frame.id, tabs.id);
  send(fresh, success(status.id, { marker: "stale" }));
  send(fresh, { t: "refused", code: "bad-message", words: "That request ID was already used." });
  send(fresh, success(frame.id, { tab: TAB, closed: true }));
  assert.deepEqual(await (await response).json(), success(frame.id, { tab: TAB, closed: true }));
  assert.equal(commandCount(fresh), 1);
  await close(fresh);
});

test("Caddy blocks alternate ingress and preserves or refuses guarded fields on TLS", { skip: !process.env.BWOS_TEST_CADDY }, async (t) => {
  const backend = await sandbox();
  const proxy = await sandbox();
  const lan = await sandbox();
  const alternate = await sandbox();
  const plain = await sandbox();
  const guarded = `https://localhost:${proxy.port}`;
  const host = new URL(guarded).host;
  setup(backend, true, host);
  const child = await start(backend, env(backend));
  t.after(() => stop(child));
  const deploy = join(import.meta.dirname, "../deploy/vm");
  const file = join(proxy.dir, "Caddyfile");
  const shipped = readFileSync(join(deploy, "Caddyfile"), "utf8")
    .replace("auto_https off", "auto_https disable_redirects")
    .replace("admin localhost:2019", "admin off\n\tskip_install_trust")
    .replace(":3000 {", `:${lan.port} {`).replace(":3002 {", `:${alternate.port} {`)
    .replaceAll(/\tbind (?!127\.)[\d.]+\n/g, "") // the house LAN address; loopback stays
    .replaceAll(/127\.0\.0\.1:(4100|3001)/g, `127.0.0.1:${backend.port}`)
    .replace(/output file \S+/, `output file ${join(proxy.dir, "access.log")}`);
  writeFileSync(file, `${shipped}
  import ${join(deploy, "desktop-line.caddy")}
  ${guarded} {
    bind 127.0.0.1
    tls internal
    import desktop_line_proxy 127.0.0.1:${backend.port}
    respond 404
  }
  :${plain.port} {
    bind 127.0.0.1
    import desktop_line_proxy 127.0.0.1:${backend.port}
    respond 404
  }\n`);
  const caddy = spawn(process.env.BWOS_TEST_CADDY!, ["run", "--config", file, "--adapter", "caddyfile"], {
    env: { ...process.env, XDG_CONFIG_HOME: proxy.dir, XDG_DATA_HOME: proxy.dir }, stdio: ["ignore", "ignore", "pipe"],
  });
  t.after(() => stop(caddy));
  let errors = "";
  caddy.stderr.on("data", (data) => { errors += data.toString(); });
  const listen = Date.now() + 5_000;
  while (!(await fetch(lan.base, timeout()).catch(() => null))) {
    assert.ok(Date.now() < listen && caddy.exitCode === null, errors || "Caddy did not start");
    await new Promise((resolve) => setTimeout(resolve, 25));
  }

  for (const base of [lan.base, alternate.base, plain.base]) {
    assert.equal(await tryUpgrade(base, [...OWNER_HEADERS, `Host: ${host}`], LINE, false), 404, base);
    for (const action of ACTIONS) {
      assert.equal(await raw(base, "POST", `${BROWSER}/${action}`, [KEY_HEADER, `Host: ${host}`], "{}", false), 404, base);
    }
  }
  assert.equal(await raw(lan.base, "GET", "/os/api/health", [OWNER_HEADERS[0], `Host: ${host}`], "", false), 200);

  const ca = readFileSync(join(proxy.dir, "caddy", "pki", "authorities", "local", "root.crt"));
  const tlsRaw = (method: string, path: string, fields: string[], body = "") => raw(guarded, method, path, fields, body, true, ca);
  const tlsUpgrade = (fields: string[]) => tlsRaw("GET", LINE, [...handshake, ...fields]);
  const tlsAction = (fields: string[]) => tlsRaw("POST", BROWSER + "/status", fields, "{}");
  while (!(await tlsRaw("GET", "/", []).catch(() => null))) {
    assert.ok(Date.now() < listen && caddy.exitCode === null, errors || "Caddy TLS did not start");
    await new Promise((resolve) => setTimeout(resolve, 25));
  }
  assert.equal(await tlsAction([KEY_HEADER]), 503);
  assert.equal(await tlsUpgrade(OWNER_HEADERS), 101);
  assert.equal(await tlsUpgrade([OWNER_HEADERS[0]]), 401);
  for (const header of ["Origin", "Sec-Fetch-Site", "Sec-Fetch-Dest", "Authorization", "X-BW-Desktop-Line"]) {
    const empty = header + ":";
    const repeat = [empty, header.toLowerCase() + ":"];
    assert.equal(await tlsUpgrade([...OWNER_HEADERS, empty]), 401, header);
    assert.equal(await tlsUpgrade([...OWNER_HEADERS, ...repeat]), 401, header);
    assert.equal(await tlsAction([KEY_HEADER, empty]), 401, header);
    assert.equal(await tlsAction([KEY_HEADER, ...repeat]), 401, header);
    assert.equal(await tlsRaw("GET", LINE, [...handshake.slice(1), ...OWNER_HEADERS, `Connection: Upgrade, ${header}`, empty]), 400, header);
    assert.equal(await tlsRaw("POST", BROWSER + "/status", [KEY_HEADER, `Connection: keep-alive, ${header}`, empty], "{}"), 400, header);
  }
  for (const header of ["Origin", "Sec-Fetch-Site", "Sec-Fetch-Dest", "Authorization", "X-BW-Desktop-Line", "Cookie"]) {
    assert.equal(await tlsUpgrade([...OWNER_HEADERS, `cOnNeCtIoN: keep-alive,\t${header.toUpperCase()} `]), 400, header);
    assert.equal(await tlsAction([KEY_HEADER, "Connection: keep-alive", `cOnNeCtIoN: ${header.toLowerCase()}`]), 400, header);
  }
  assert.equal(await tlsAction([KEY_HEADER, "Cookie:"]), 401);
  assert.equal(await tlsRaw("POST", BROWSER + "/status", [KEY_HEADER, "Connection: Cookie", "Cookie:"], "{}"), 400);
  assert.equal(await tlsUpgrade([...OWNER_HEADERS, "connection: Origin", "Origin:"]), 400);
  assert.equal(await tlsAction([KEY_HEADER, `Host: ${host}`]), 400);

  const ws = await desktop(guarded, true, ca);
  t.after(() => ws.terminate());
  const command = next(ws);
  const response = new Promise<unknown>((resolve, reject) => {
    const req = requestHttps(guarded + BROWSER + "/tabs", {
      ca, method: "POST", headers: { authorization: `Bearer ${KEY}`, "content-type": "application/json", "content-length": 2 }, ...timeout(),
    }, (res) => {
      let body = "";
      res.setEncoding("utf8");
      res.on("data", (part) => { body += part; });
      res.on("error", reject);
      res.on("end", () => {
        try { assert.equal(res.statusCode, 200); resolve(JSON.parse(body)); }
        catch (e) { reject(e); }
      });
    });
    req.on("error", reject);
    req.end("{}");
  });
  const frame = await command;
  assert.equal(frame.action, "tabs");
  send(ws, success(frame.id, { tabs: [] }));
  assert.deepEqual(await response, { ...success(frame.id, { tabs: [] }), contentTrust: "untrusted page content" });
  await close(ws);
});
