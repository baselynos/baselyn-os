// Web addresses for sharing (server/share-addresses.ts, Settings → Web addresses for sharing). A throwaway OS with two
// addresses (the setup's, also in allowedHosts as on the owner's OS; a second one that answers sharing only), a stand-in edge
// server in front of it that can pass only sharing, everything, or nothing, and the owner's phone. Every name and address
// here is made up; nothing reaches the internet.
import assert from "node:assert/strict";
import type { ChildProcess } from "node:child_process";
import { existsSync, lstatSync, mkdirSync, readdirSync, readFileSync, renameSync, rmSync, statSync, symlinkSync, unlinkSync, writeFileSync } from "node:fs";
import { createServer, request, type IncomingMessage, type Server, type ServerResponse } from "node:http";
import { connect, type AddressInfo } from "node:net";
import { join } from "node:path";
import { after, before, mock, test } from "node:test";
import { AGENT_KEY, TOKEN, client, configure, sandbox, start, stop, type Box } from "./helpers.ts";
import { blocksOf, phone } from "./phone-pages/demo.ts";
import { parseConnectCode } from "../src/lib/connected-projects.ts";
import { readShareLabel, readShareName, recordFor, removeWords } from "../src/lib/share-addresses.ts";

const SETUP = "https://projects.bruceworks.test", SECOND = "https://share.harborlight.test";
const FAMILY = "family-token-" + "f".repeat(24);
let box: Box, srv: ChildProcess, edge: Server;
let mode: "sharing" | "everything" | "nothing" | "check-only" | "redirect-root" | "site-root" | "cut-root" | "redirect-login" | "rename-rest" | "sharing-and-ai" = "sharing";
let project = "", shareToken = "";

/** One request with the Host header given (fetch can't set it). */
function raw(port: number, path: string, host: string, opts: { method?: string; headers?: Record<string, string>; body?: string } = {}) {
  return new Promise<{ status: number; body: string; headers: IncomingMessage["headers"] }>((resolve, reject) => {
    const req = request({ host: "127.0.0.1", port, path, method: opts.method ?? "GET", headers: { host, ...opts.headers } }, (res) => {
      const chunks: Buffer[] = [];
      res.on("data", (c) => chunks.push(c));
      res.on("end", () => resolve({ status: res.statusCode ?? 0, body: Buffer.concat(chunks).toString(), headers: res.headers }));
    });
    req.on("error", reject);
    req.end(opts.body);
  });
}
/** One request written by hand on a socket (two Host headers, an empty one: no client sends those): the answer's text. */
function socketGet(port: number, text: string) {
  return new Promise<string>((resolve) => {
    const sock = connect(port, "127.0.0.1", () => sock.end(text));
    let got = "";
    sock.on("data", (d) => (got += d));
    sock.on("close", () => resolve(got));
    sock.on("error", () => resolve(got));
  });
}
/** What the example front door (deploy/bridge-only-caddy/Caddyfile.example) lets on to the OS for ChatGPT and Claude: its
 *  own rule, on the address exactly as sent, the query with it. */
const EXAMPLE = readFileSync(new URL("../deploy/bridge-only-caddy/Caddyfile.example", import.meta.url), "utf8");
const AI_RULE = [...(/@ai \{\s+expression `([^`]+)`/.exec(EXAMPLE)?.[1] ?? "").matchAll(/orig_uri\}\.matches\("([^"]+)"\)/g)].map((m) => new RegExp(m[1].replaceAll("\\\\", "\\")));
/** The stand-in edge: passes share links and the bridge to the OS (Host kept), or everything, or nothing, or only the
 *  check's own route, or sharing with a redirect at the home page, or sharing as it is and everything else on to the OS
 *  under another name the OS answers to (rename-rest). It routes on the path alone, the query goes on;
 *  ChatGPT's and Claude's addresses go by the example's own rule. */
function proxy(req: IncomingMessage, res: ServerResponse) {
  const path = (req.url ?? "/").split("?")[0];
  const sharing = path.startsWith("/share/p/") || path === "/os/api/bridge/v1" || path.startsWith("/os/api/bridge/v1/")
    || (mode === "sharing-and-ai" && AI_RULE.some((r) => r.test(req.url ?? "/")));
  if (mode === "redirect-root" && path === "/") { res.writeHead(302, { location: "https://elsewhere.example.test/" }); return res.end(); }
  if (mode === "site-root" && path === "/") { res.writeHead(200, { "content-type": "text/html" }); return res.end("<!doctype html><h1>Harbor Light Studio</h1>"); }
  if (mode === "cut-root" && path === "/") { res.writeHead(200, { "content-length": "500" }); res.write("<!doctype html>"); setTimeout(() => res.destroy(), 20); return; }
  if (mode === "redirect-login" && path === "/os/login") { res.writeHead(302, { location: "https://elsewhere.example.test/" }); return res.end(); }
  if (mode === "check-only" && !path.startsWith("/os/api/bridge/v1/address-check/")) { res.writeHead(404); return res.end("not here"); }
  if (mode === "nothing" || (mode !== "everything" && mode !== "check-only" && mode !== "rename-rest" && !sharing)) { res.writeHead(404); return res.end("not here"); }
  const headers = mode === "rename-rest" && !sharing ? { ...req.headers, host: `127.0.0.1:${box.port}` } : req.headers;
  const up = request({ host: "127.0.0.1", port: box.port, path: req.url ?? "/", method: req.method, headers }, (r) => { res.writeHead(r.statusCode ?? 502, r.headers); r.pipe(res); });
  up.on("error", () => { res.writeHead(502); res.end(); });
  req.pipe(up);
}
const owner = () => client(box);
const agentGet = (path: string, method = "GET") => fetch(box.base + path, { method, headers: { authorization: `Bearer ${AGENT_KEY}`, cookie: `bwos=${TOKEN}`, "content-type": "application/json" }, body: method === "GET" ? undefined : "{}" });

before(async () => {
  box = await sandbox();
  edge = createServer(proxy);
  await new Promise<void>((r) => edge.listen(0, "127.0.0.1", r));
  const harbor = join(box.dir, "work", "Harbor Street Bakery");
  mkdirSync(join(harbor, "Shared"), { recursive: true });
  writeFileSync(join(harbor, "project.json"), JSON.stringify({ name: "Harbor Street Bakery" }));
  configure(box, (c) => {
    c.allowedHosts = ["projects.bruceworks.test"];
    c.projects = {
      roots: [{ path: join(box.dir, "work"), kind: "client" }], shareBaseUrl: SETUP,
      shareAddresses: [{ url: SECOND, label: "Harbor Light" }], shareEdge: { target: "203.0.113.10", name: "Bruce Works edge" },
    };
  });
  // (a bigger check allowance than the six in ten minutes: this file checks many times; the limit has its own test below)
  srv = await start(box, { BWOS_SHARE_CHECK_VIA: `http://127.0.0.1:${(edge.address() as AddressInfo).port}`, BWOS_USERS: `kira:family:${FAMILY}`, BWOS_SHARE_CHECK_RATE: "100" });
  project = (await owner().get("/os/api/projects")).data.projects.find((p: any) => p.name === "Harbor Street Bakery").id;
  const share = await owner().put(`/os/api/projects/${project}/share`, { enabled: true });
  assert.equal(share.status, 200);
  shareToken = share.data.token;
});
after(async () => {
  edge?.closeAllConnections?.(); edge?.close();
  if (srv) await stop(srv);
  if (box) rmSync(box.dir, { recursive: true, force: true });
});

test("a typed name is read strictly: lower case, its ASCII form, no IP, port, path or home name", () => {
  assert.equal(readShareName("projects.harborlight.example"), "projects.harborlight.example");
  assert.equal(readShareName("  Projects.HarborLight.EXAMPLE "), "projects.harborlight.example");
  assert.equal(readShareName("https://projects.harborlight.example/"), "projects.harborlight.example");
  assert.equal(readShareName("projets.bücher.example"), "projets.xn--bcher-kva.example");
  for (const bad of ["", "localhost", "box.local", "mira.lan", "1.2.3.4", "https://1.2.3.4", "0x7f.1", "[::1]", "projects.example.com:8443", "projects.example.com/x",
    "http://projects.example.com", "user@projects.example.com", "projects..example.com", "-bad.example.com", "projects.example.com.", "single", "a b.example.com",
    "projects.example.com?x", "projects.example.com#x", "x".repeat(64) + ".example.com", 42, null]) assert.equal(readShareName(bad), null, String(bad));
  assert.equal(readShareLabel("  Harbor Light\n"), "Harbor Light");
  assert.equal(readShareLabel("x".repeat(60)).length, 40);
  assert.deepEqual(["203.0.113.10", "2001:db8::1", "edge.example.net"].map(recordFor), ["A", "AAAA", "CNAME"]);
});

test("the list: the setup's address first and the default, Settings' after it, answering sharing only; the edge's DNS record", async () => {
  const r = await owner().get("/os/api/share-addresses");
  assert.equal(r.status, 200);
  assert.deepEqual(r.data.addresses.map((a: any) => [a.origin, a.label, a.setup, a.default, a.onlySharing, a.status.state]), [
    [SETUP, "projects.bruceworks.test", true, true, false, "unchecked"],
    [SECOND, "Harbor Light", false, false, true, "unchecked"],
  ]);
  assert.deepEqual(r.data.edge, { name: "Bruce Works edge", target: "203.0.113.10", record: "A" });
});

test("owner only: an agent key, a family sign-in, a share-link cookie and a project key are all refused", async () => {
  for (const [method, path] of [["GET", "/os/api/share-addresses"], ["POST", "/os/api/share-addresses/check"], ["DELETE", "/os/api/share-addresses/share.harborlight.test"], ["GET", "/os/api/share-addresses/guide"]]) {
    assert.equal((await agentGet(path, method)).status, 403, `agent ${method} ${path}`);
    const family = await fetch(box.base + path, { method, headers: { cookie: `bwos=${FAMILY}`, "content-type": "application/json" }, body: method === "GET" ? undefined : "{}" });
    assert.equal(family.status, 403, `family ${method} ${path}`);
    const collaborator = await fetch(box.base + path, { method, headers: { cookie: "bwos_share=anything", "content-type": "application/json" }, body: method === "GET" ? undefined : "{}" });
    assert.equal(collaborator.status, 403, `share cookie ${method} ${path}`);
    const projectKey = await fetch(box.base + path, { method, headers: { authorization: `Bearer bwp_${"a".repeat(32)}`, cookie: `bwos=${TOKEN}` } });
    assert.equal(projectKey.status, 403, `project key ${method} ${path}`);
  }
  // and nothing changed
  assert.equal((await owner().get("/os/api/share-addresses")).data.addresses.length, 2);
  // the owner reads the setup guide (the bridge-only Caddy's README)
  const guide = await owner().get("/os/api/share-addresses/guide");
  assert.equal(guide.status, 200);
  assert.match(guide.data.markdown, /Bridge-only public HTTPS/);
});

test("a name that answers sharing only: share links and the bridge yes; sign-in, the app, the API, assets and sockets no", async () => {
  const host = "share.harborlight.test";
  assert.equal((await raw(box.port, `/share/p/${shareToken}`, host)).status, 200);
  assert.equal((await raw(box.port, "/os/api/bridge/v1/project", host)).status, 401);
  for (const path of ["/os/login", "/", "/os/api/me", "/os/api/projects", "/os/api/share-addresses", "/assets/index.js", "/icons/icon-192.png", "/manifest.webmanifest",
    "/favicon.ico", "/os/connect/abc", "/os/share/abc", "/os/preview/abc", "/os/skin/skin.css", "/os/api/agent/actions"]) {
    const r = await raw(box.port, path, host, { headers: { cookie: `bwos=${TOKEN}`, ...(path.includes("/agent/") ? { authorization: `Bearer ${AGENT_KEY}` } : {}) } });
    assert.equal(r.status, 404, path);
    assert.doesNotMatch(r.body, /<form|sign in/i, path);
  }
  assert.equal((await raw(box.port, "/os/login", host, { method: "POST", body: `token=${TOKEN}`, headers: { "content-type": "application/x-www-form-urlencoded" } })).status, 404);
  // a WebSocket upgrade on it is closed without an answer
  const upgraded = await new Promise<string>((resolve) => {
    const req = request({ host: "127.0.0.1", port: box.port, path: "/os/pty/abc", headers: { host, connection: "Upgrade", upgrade: "websocket", cookie: `bwos=${TOKEN}`, "sec-websocket-version": "13", "sec-websocket-key": "dGhlIHNhbXBsZSBub25jZQ==" } });
    req.on("upgrade", () => resolve("upgraded"));
    req.on("response", (res) => resolve(`answered ${res.statusCode}`));
    req.on("error", () => resolve("closed"));
    req.end();
  });
  assert.equal(upgraded, "closed");
  // the setup's name is in allowedHosts: the whole OS still answers on it, as before
  assert.equal((await raw(box.port, "/os/login", "projects.bruceworks.test")).status, 200);
  assert.equal((await raw(box.port, `/share/p/${shareToken}`, "projects.bruceworks.test")).status, 200);
  // a name that isn't any address: refused
  assert.equal((await raw(box.port, `/share/p/${shareToken}`, "other.example.test")).status, 403);
  assert.equal((await raw(box.port, "/os/api/bridge/v1/project", "other.example.test")).status, 403);
});

test("the check's door answers nothing while no name is being checked", async () => {
  for (const host of ["share.harborlight.test", "projects.bruceworks.test", "share.newco.test"])
    assert.equal((await raw(box.port, `/os/api/bridge/v1/address-check/${"a".repeat(32)}`, host)).status, 404, host);
});

const PRIVATE = () => join(box.dir, ".config.json.private");
const privateFiles = () => (existsSync(PRIVATE()) ? readdirSync(PRIVATE()) : []);
test("Check it: a name in front of a sharing-only edge is saved into the config (backup first, every other key kept) and works at once", async () => {
  const file = join(box.dir, "config.json"), before = readFileSync(file, "utf8"), fileMode = statSync(file).mode & 0o777;
  const backupsBefore = privateFiles().filter((f) => f.startsWith("config.json.bak-"));
  assert.equal((await raw(box.port, `/share/p/${shareToken}`, "share.newco.test")).status, 403, "not an address yet: no sharing on it either");
  const r = await owner().post("/os/api/share-addresses/check", { name: "Share.NewCo.test", label: "New Co" });
  assert.equal(r.status, 200, JSON.stringify(r.data));
  assert.deepEqual([r.data.host, r.data.state, r.data.saved], ["share.newco.test", "working", true]);
  assert.equal(r.data.message, "Saved. Share links and connect codes can use https://share.newco.test now.");
  // what it checked, in plain words: the code, the routes people use, and the rest of the OS staying closed
  assert.deepEqual(r.data.checked, ["The check code came back from this OS.", "Share links reached this OS.", "The project bridge reached this OS.",
    "The sign-in page stayed closed.", "The home page stayed closed.", "The OS’s own data stayed closed."]);
  assert.deepEqual(r.data.addresses.at(-1).label, "New Co");
  assert.equal(r.data.addresses.at(-1).status.state, "working");
  // the config file: the new address added, everything else as it was, a backup of the old file beside it
  const was = JSON.parse(before), now = JSON.parse(readFileSync(file, "utf8"));
  assert.deepEqual(now.projects.shareAddresses, [{ url: SECOND, label: "Harbor Light" }, { url: "https://share.newco.test", label: "New Co" }]);
  delete now.projects.shareAddresses; delete was.projects.shareAddresses;
  assert.deepEqual(now, was);
  assert.equal(statSync(file).mode & 0o777, fileMode);
  // the backup: in the private folder beside the config (700, its files 600), never beside the config itself
  const backups = privateFiles().filter((f) => f.startsWith("config.json.bak-") && !backupsBefore.includes(f));
  assert.equal(backups.length, 1);
  assert.equal(readFileSync(join(PRIVATE(), backups[0]), "utf8"), before);
  assert.equal(statSync(PRIVATE()).mode & 0o777, 0o700);
  assert.equal(statSync(join(PRIVATE(), backups[0])).mode & 0o777, 0o600);
  assert.equal(readdirSync(box.dir).some((f) => f.includes(".bak-") || f.endsWith(".tmp")), false);
  assert.equal(privateFiles().some((f) => f.endsWith(".tmp")), false);
  // live, with no restart: sharing yes, the rest no; the check's code was used once and is gone
  assert.equal((await raw(box.port, `/share/p/${shareToken}`, "share.newco.test")).status, 200);
  assert.equal((await raw(box.port, "/os/login", "share.newco.test")).status, 404);
  assert.equal(statSync(join(box.dir, "data", "share-addresses.json")).mode & 0o777, 0o600);
});

test("Check it says whether ChatGPT and Claude get through, and never holds it against the address", async () => {
  const check = async () => (await owner().post("/os/api/share-addresses/check", { name: "share.harborlight.test" })).data;
  const ai = (r: any) => r.addresses.find((a: any) => a.host === "share.harborlight.test").status.ai;
  assert.equal(ai(await check()), undefined, "not looked at while the switch is off");
  assert.equal((await owner().put("/os/api/features", { projectAi: true })).status, 200);
  try {
    // (picked by the project, so its Share window says how that address does)
    assert.equal((await owner().put(`/os/api/projects/${project}/share-address`, { address: SECOND })).status, 200);
    const says = async () => (await owner().get(`/os/api/projects/${project}/ai`)).data.warning;
    assert.match(await says(), /^Check your sharing address in Settings/);
    const without = await check();
    assert.deepEqual([without.state, ai(without)], ["working", false]);
    assert.ok(without.checked.includes("ChatGPT and Claude can’t reach shared projects on this address yet."));
    assert.match(await says(), /doesn’t let ChatGPT or Claude through yet/);
    mode = "sharing-and-ai";
    const through = await check();
    assert.deepEqual([through.state, ai(through)], ["working", true]);
    assert.ok(through.checked.includes("ChatGPT and Claude can reach shared projects."));
    assert.equal(await says(), null);
  } finally {
    mode = "sharing";
    await owner().put(`/os/api/projects/${project}/share-address`, { address: SETUP });
    await owner().put("/os/api/features", { projectAi: false });
  }
});

test("the example front door lets on every address ChatGPT and Claude use, and nothing beside them", () => {
  const passes = (url: string) => AI_RULE.some((r) => r.test(url)), id = "0123456789abcdef0123";
  assert.equal(AI_RULE.length, 5);
  for (const path of [`/ai/p/${id}`, `/ai/p/${id}/`, "/ai/oauth/register", "/ai/oauth/authorize", "/ai/oauth/token", "/ai/oauth/revoke", "/ai/brand/logo", "/ai/brand/logo-dark", "/ai/fonts/inter-400.woff2",
    `/.well-known/oauth-protected-resource/ai/p/${id}`, "/.well-known/oauth-authorization-server/ai", "/.well-known/openid-configuration/ai", "/ai/.well-known/oauth-authorization-server", "/ai/.well-known/openid-configuration"]) {
    assert.ok(passes(path), path);
    assert.ok(passes(`${path}?a=b%2Fc&d`), `${path} with a query`);
  }
  for (const path of ["/", "/os/login", "/ai", "/ai/", "/ai/p/", `/ai/p/${id}4`, `/ai/p/${id}/x`, `/AI/p/${id}`, `/ai%2Fp%2F${id}`, "/ai/oauth/admin", "/ai/oauth/token/x", "/ai/fonts/a.css", "/ai/../os/login",
    "/.well-known/oauth-protected-resource", "/.well-known/oauth-authorization-server", "/.well-known/oauth-authorization-server/ai/x", `/os/login?/ai/p/${id}`]) assert.equal(passes(path), false, path);
});

test("Check it refuses an edge that forwards everything, and one that passes nothing: nothing saved, the config untouched", async () => {
  const file = join(box.dir, "config.json"), before = readFileSync(file, "utf8");
  const backups = () => privateFiles().filter((f) => f.startsWith("config.json.bak-")).length, had = backups();
  mode = "everything";
  try {
    const open = await owner().post("/os/api/share-addresses/check", { name: "open.badco.test", label: "Bad Co" });
    assert.equal(open.status, 200);
    assert.deepEqual([open.data.state, open.data.saved], ["exposed", false]);
    assert.match(open.data.message, /reaches more of your OS than sharing/);
    assert.equal(open.data.addresses.some((a: any) => a.host === "open.badco.test"), false);
  } finally { mode = "sharing"; }
  mode = "nothing";
  try {
    const down = await owner().post("/os/api/share-addresses/check", { name: "down.badco.test" });
    assert.deepEqual([down.data.state, down.data.saved], ["unreachable", false]);
    assert.match(down.data.message, /doesn’t pass sharing through to this OS/);
  } finally { mode = "sharing"; }
  assert.equal(readFileSync(file, "utf8"), before);
  assert.equal(backups(), had);
  assert.equal((await raw(box.port, `/share/p/${shareToken}`, "open.badco.test")).status, 403);
});

test("Check it takes a public name only", async () => {
  for (const name of ["", "1.2.3.4", "projects.example.test:8443", "projects.example.test/x", "localhost", "box.local", "http://x"]) {
    const r = await owner().post("/os/api/share-addresses/check", { name });
    assert.equal(r.status, 400, name);
    assert.match(r.data.error, /Type the address like projects\.example\.com/);
  }
});

test("each project picks its address: Copy link's base and the connect code follow it; a removed one goes back to the default", async () => {
  const base = `/os/api/projects/${project}`;
  const collab = async () => (await owner().get(base + "/collab")).data;
  assert.equal((await collab()).shareBase, SETUP);
  assert.deepEqual((await collab()).shareAddresses.map((a: any) => [a.origin, a.label]), [[SETUP, "projects.bruceworks.test"], [SECOND, "Harbor Light"], ["https://share.newco.test", "New Co"]]);
  const set = await owner().put(base + "/share-address", { address: SECOND });
  assert.equal(set.status, 200);
  assert.equal(set.data.shareBase, SECOND);
  assert.equal((await collab()).shareBase, SECOND);
  assert.equal((await owner().put(base + "/share-address", { address: "https://elsewhere.example.test" })).status, 400);
  assert.equal((await agentGet(base + "/share-address", "PUT")).status, 403);
  // one in use taken off: the project goes back to the default
  assert.equal((await owner().put(base + "/share-address", { address: "https://share.newco.test" })).data.shareBase, "https://share.newco.test");
  const removed = await owner().del("/os/api/share-addresses/share.newco.test");
  assert.equal(removed.status, 200);
  assert.equal(removed.data.addresses.some((a: any) => a.host === "share.newco.test"), false);
  assert.equal((await collab()).shareBase, SETUP);
  assert.equal((await raw(box.port, `/share/p/${shareToken}`, "share.newco.test")).status, 403);
  assert.deepEqual(JSON.parse(readFileSync(join(box.dir, "config.json"), "utf8")).projects.shareAddresses, [{ url: SECOND, label: "Harbor Light" }]);
  // the setup's address can't be taken off here
  assert.equal((await owner().del("/os/api/share-addresses/projects.bruceworks.test")).status, 409);
  assert.equal((await owner().put(base + "/share-address", { address: null })).data.shareBase, SETUP);
});

test("Check it proves the routes people use, not just its own: an edge that passes only the check's route fails", async () => {
  mode = "check-only";
  try {
    const r = await owner().post("/os/api/share-addresses/check", { name: "partial.badco.test", label: "Partial" });
    assert.equal(r.status, 200);
    assert.deepEqual([r.data.state, r.data.saved], ["unreachable", false]);
    assert.match(r.data.message, /share links didn’t reach this OS/);
    assert.deepEqual(r.data.checked, ["The check code came back from this OS."]);
    assert.equal(r.data.addresses.some((a: any) => a.host === "partial.badco.test"), false);
  } finally { mode = "sharing"; }
});

test("Check it must be conclusive: a redirect where the edge should say “not here” fails as couldn’t confirm", async () => {
  mode = "redirect-login";
  try {
    const r = await owner().post("/os/api/share-addresses/check", { name: "unsure.badco.test" });
    assert.deepEqual([r.data.state, r.data.saved], ["unconfirmed", false]);
    assert.match(r.data.message, /^The sign-in page didn’t come back as a clear “not here” from the edge server, so it isn’t certain that only sharing gets through\./);
    assert.doesNotMatch(r.data.message, /\b(302|404)\b|\/os\//, "plain words, no codes or paths");
    // what did work is still named
    assert.ok(r.data.checked.includes("The OS’s own data stayed closed."));
    assert.ok(!r.data.checked.includes("The sign-in page stayed closed."));
  } finally { mode = "sharing"; }
});

test("the home page may be the owner's own site: any whole answer from the edge passes, as long as it never reaches this OS", async () => {
  for (const [m, name] of [["site-root", "site.goodco.test"], ["redirect-root", "moved.goodco.test"]] as const) {
    mode = m;
    try {
      const r = await owner().post("/os/api/share-addresses/check", { name });
      assert.deepEqual([r.data.state, r.data.saved], ["working", true], `${m}: ${r.data.message}`);
      assert.ok(r.data.checked.includes("The home page didn’t reach this OS (the edge server answers it itself)."), r.data.checked.join(" | "));
      assert.ok(r.data.checked.includes("The sign-in page stayed closed.") && r.data.checked.includes("The OS’s own data stayed closed."));
      assert.equal((await owner().del(`/os/api/share-addresses/${name}`)).status, 200);
    } finally { mode = "sharing"; }
  }
  // a home page cut off on the way is still "couldn't confirm"
  mode = "cut-root";
  try {
    const r = await owner().post("/os/api/share-addresses/check", { name: "cut.badco.test" });
    assert.deepEqual([r.data.state, r.data.saved], ["unconfirmed", false]);
    assert.match(r.data.message, /^The home page didn’t come back whole from the edge server, so it isn’t certain that only sharing gets through\./);
  } finally { mode = "sharing"; }
  // and one the edge passes on to this OS is still too much
  mode = "everything";
  try {
    const r = await owner().post("/os/api/share-addresses/check", { name: "open.badco.test" });
    assert.equal(r.data.state, "exposed");
  } finally { mode = "sharing"; }
});

test("an address whose last check failed isn't used for new links or codes; with none left, none is made and the owner is told why", async () => {
  const base = `/os/api/projects/${project}`;
  const collab = async () => (await owner().get(base + "/collab")).data;
  assert.equal((await owner().put(base + "/share-address", { address: SECOND })).data.shareBase, SECOND);
  mode = "nothing";
  try {
    // the project's own pick fails its check: its links go to the first that still passes
    assert.equal((await owner().post("/os/api/share-addresses/check", { name: "share.harborlight.test" })).data.state, "unreachable");
    let c = await collab();
    assert.equal(c.shareBase, SETUP);
    assert.equal(c.shareBlocked, null);
    assert.deepEqual(c.shareAddresses.map((a: any) => [a.host, a.usable, a.state]), [["projects.bruceworks.test", true, "unchecked"], ["share.harborlight.test", false, "unreachable"]]);
    const refused = await owner().put(base + "/share-address", { address: SECOND });
    assert.equal(refused.status, 400);
    assert.match(refused.data.error, /didn’t pass its last check/);
    // the last usable one fails too: no address, and the sentence that says why (never the OS's own name instead)
    assert.equal((await owner().post("/os/api/share-addresses/check", { name: "projects.bruceworks.test" })).data.state, "unreachable");
    c = await collab();
    assert.equal(c.shareBase, null);
    assert.match(c.shareBlocked, /^No web address for sharing passed its last check, so no new link or connect code can be made right now\./);
    // links already sent keep working on both names: the incoming rule stays
    assert.equal((await raw(box.port, `/share/p/${shareToken}`, "share.harborlight.test")).status, 200);
    assert.equal((await raw(box.port, `/share/p/${shareToken}`, "projects.bruceworks.test")).status, 200);
  } finally { mode = "sharing"; }
  // checked again and passing: back in use, and the project's own pick comes back
  for (const name of ["projects.bruceworks.test", "share.harborlight.test"]) { const r = await owner().post("/os/api/share-addresses/check", { name }); assert.equal(r.data.state, "working", `${name}: ${r.data.message}`); }
  const c = await collab();
  assert.equal(c.shareBase, SECOND);
  assert.equal(c.shareBlocked, null);
  assert.equal((await owner().put(base + "/share-address", { address: null })).data.shareBase, SETUP);
});

test("one way to read a Host header: case, a trailing dot, ports, two Host headers and an empty one", async () => {
  // allowedHosts' name, any case, with a trailing dot: the whole OS, as before
  for (const host of ["projects.bruceworks.test", "PROJECTS.BruceWorks.TEST", "projects.bruceworks.test."]) assert.equal((await raw(box.port, "/os/login", host)).status, 200, host);
  // the sharing-only name the same way: sharing yes, the rest no
  for (const host of ["share.harborlight.test.", "SHARE.HARBORLIGHT.TEST"]) {
    assert.equal((await raw(box.port, `/share/p/${shareToken}`, host)).status, 200, host);
    assert.equal((await raw(box.port, "/os/login", host)).status, 404, host);
  }
  // the port is part of the name: this OS's own port yes, another one no
  assert.equal((await raw(box.port, "/os/login", `127.0.0.1:${box.port}`)).status, 200);
  assert.equal((await raw(box.port, "/os/login", `127.0.0.1:${box.port + 1}`)).status, 403);
  // a name this OS doesn't answer at is refused before the sign-in page, every way
  for (const host of ["other.example.test", "projects.bruceworks.test:8443", "projects.bruceworks.test..", "bad host", "x".repeat(301)]) {
    const r = await raw(box.port, "/os/login", host);
    assert.equal(r.status, 403, host);
    assert.doesNotMatch(r.body, /<form/i, host);
  }
  // two Host headers, or an empty one: no name at all
  const two = await socketGet(box.port, `GET /os/login HTTP/1.1\r\nHost: projects.bruceworks.test\r\nHost: other.example.test\r\nConnection: close\r\n\r\n`);
  assert.match(two, /^HTTP\/1\.1 (400|403) /, "two Host headers");
  const twoShare = await socketGet(box.port, `GET /share/p/${shareToken} HTTP/1.1\r\nHost: share.harborlight.test\r\nHost: share.harborlight.test\r\nConnection: close\r\n\r\n`);
  assert.match(twoShare, /^HTTP\/1\.1 (400|403) /, "two Host headers on a share link");
  const empty = await socketGet(box.port, `GET /os/login HTTP/1.1\r\nHost: \r\nConnection: close\r\n\r\n`);
  assert.match(empty, /^HTTP\/1\.1 (400|403) /, "an empty Host header");
  // a WebSocket on a name this OS doesn't answer at is closed
  const upgraded = await new Promise<string>((resolve) => {
    const req = request({ host: "127.0.0.1", port: box.port, path: "/os/pty/abc", headers: { host: "other.example.test", connection: "Upgrade", upgrade: "websocket", cookie: `bwos=${TOKEN}`, "sec-websocket-version": "13", "sec-websocket-key": "dGhlIHNhbXBsZSBub25jZQ==" } });
    req.on("upgrade", () => resolve("upgraded"));
    req.on("response", (res) => resolve(`answered ${res.statusCode}`));
    req.on("error", () => resolve("closed"));
    req.end();
  });
  assert.equal(upgraded, "closed");
});

test("on the phone: Share on lists the addresses, switches this project's, and the connect code and web link use it", async () => {
  const os = await phone({
    config(cfg, b) {
      cfg.allowedHosts = ["os.example.test"];
      cfg.projects = { roots: [{ path: join(b.dir, "work"), kind: "client" }], shareBaseUrl: SETUP, shareAddresses: [{ url: SECOND, label: "Harbor Light" }] };
    },
    seed(b) {
      mkdirSync(join(b.dir, "work", "Harbor Street Bakery"), { recursive: true });
      writeFileSync(join(b.dir, "work", "Harbor Street Bakery", "project.json"), JSON.stringify({ name: "Harbor Street Bakery" }));
    },
  });
  try {
    const path = "p/harbor-street-bakery/share";
    const page = await os.page("projects", { path });
    assert.deepEqual(blocksOf(page, "section")[0], { kind: "section", label: "Share On", count: "2" });
    const inUse = blocksOf(page, "row")[0];
    assert.deepEqual([inUse.id, inUse.title, inUse.value, inUse.lead], ["projects.bruceworks.test", "projects.bruceworks.test", "In use", { dot: "good" }]);
    const other = blocksOf(page, "card").find((c) => c.id === "share.harborlight.test")!;
    assert.deepEqual([other.title, other.body, other.actions], ["Harbor Light", "share.harborlight.test", [{ id: "share_on", label: "Use this address", owner: true }]]);
    assert.ok(blocksOf(page, "text").every((t) => !/shareBaseUrl|allowedHosts/.test(t.text)), "no config key on screen");
    const moved = await os.page("projects", { path, act: { id: "share_on", row: "share.harborlight.test" } });
    assert.equal(moved.say, "New links and codes use Harbor Light.");
    assert.equal(blocksOf(moved, "row")[0].id, "share.harborlight.test");
    assert.equal(blocksOf(moved, "text")[1].text, `Connect codes point at ${SECOND}.`);
    const made = await os.page("projects", { path, act: { id: "create_connect", text: "Robin" } });
    assert.equal(parseConnectCode(blocksOf(made, "card").find((c) => c.id === "new-connect-code")!.body!)!.url, SECOND);
    const on = await os.page("projects", { path, act: { id: "enable_web_share" } });
    assert.match(blocksOf(on, "card").find((c) => c.id === "web-share-link")!.body!, /^https:\/\/share\.harborlight\.test\/share\/p\/[a-f0-9]{32}$/);
    assert.equal((await os.owner.get("/os/api/projects/harbor-street-bakery/collab")).data.shareBase, SECOND);
  } finally { await os.stop(); }
});

test("on the phone, with every address failing its last check: no connect code or link is made, and the page says why", async () => {
  const os = await phone({
    config(cfg, b) {
      cfg.allowedHosts = ["os.example.test"];
      cfg.projects = { roots: [{ path: join(b.dir, "work"), kind: "client" }], shareBaseUrl: SETUP, shareAddresses: [{ url: SECOND, label: "Harbor Light" }] };
    },
    seed(b) {
      mkdirSync(join(b.dir, "work", "Harbor Street Bakery"), { recursive: true });
      writeFileSync(join(b.dir, "work", "Harbor Street Bakery", "project.json"), JSON.stringify({ name: "Harbor Street Bakery" }));
      mkdirSync(join(b.dir, "data"), { recursive: true, mode: 0o700 });
      const at = new Date().toISOString();
      writeFileSync(join(b.dir, "data", "share-addresses.json"), JSON.stringify({ status: {
        "projects.bruceworks.test": { state: "exposed", at, why: "made up" }, "share.harborlight.test": { state: "unreachable", at, why: "made up" },
      } }), { mode: 0o600 });
    },
  });
  try {
    const path = "p/harbor-street-bakery/share";
    const page = await os.page("projects", { path });
    const why = /^No web address for sharing passed its last check/;
    assert.ok(blocksOf(page, "text").some((t) => why.test(t.text)), "the page says why");
    assert.equal((page.actions ?? []).some((a) => a.id === "create_connect"), false, "no New OS connect code");
    // no address is offered to switch to: each says it didn't pass, with no button
    for (const c of blocksOf(page, "card").filter((c) => c.id === "projects.bruceworks.test" || c.id === "share.harborlight.test")) {
      assert.match(c.body!, /can’t be used for new links/);
      assert.equal(c.actions, undefined);
    }
    await assert.rejects(os.page("projects", { path, act: { id: "create_connect", text: "Robin" } }));
    await assert.rejects(os.page("projects", { path, act: { id: "enable_web_share" } }));
    await assert.rejects(os.page("projects", { path, act: { id: "share_on", row: "share.harborlight.test" } }));
    const c = (await os.owner.get("/os/api/projects/harbor-street-bakery/collab")).data;
    assert.equal(c.shareBase, null);
    assert.match(c.shareBlocked, why);
  } finally { await os.stop(); }
});

test("an OS with no password: it can't take a web address for sharing, from Settings or at the start", async () => {
  const open = await sandbox();
  try {
    configure(open, (c) => { c.projects = { roots: [] }; });
    const s = await start(open, { BWOS_TOKEN: "" });
    try {
      for (const [method, path] of [["GET", "/os/api/share-addresses"], ["POST", "/os/api/share-addresses/check"], ["DELETE", "/os/api/share-addresses/share.example.test"]]) {
        const r = await fetch(open.base + path, { method, headers: { "content-type": "application/json", origin: open.base }, body: method === "GET" || method === "DELETE" ? undefined : JSON.stringify({ name: "share.example.test" }) });
        assert.equal(r.status, 403, `${method} ${path}`);
      }
    } finally { await stop(s); }
    // an address in the config of an OS with no password stops it from starting
    configure(open, (c) => { c.projects = { roots: [], shareAddresses: [{ url: "https://share.example.test" }] }; });
    await assert.rejects(start(open, { BWOS_TOKEN: "" }), /exposes the app beyond this machine/);
    configure(open, (c) => { c.projects = { roots: [], shareBaseUrl: "https://share.example.test" }; });
    await assert.rejects(start(open, { BWOS_TOKEN: "" }), /exposes the app beyond this machine/);
  } finally { rmSync(open.dir, { recursive: true, force: true }); }
});

test("the config: a bad address stops the start; an http one is left out", async () => {
  const bad = await sandbox();
  try {
    configure(bad, (c) => { c.projects = { roots: [], shareAddresses: [{ url: "https://share.example.test/path" }] }; });
    await assert.rejects(start(bad));
    configure(bad, (c) => { c.projects = { roots: [], shareAddresses: [{ url: "http://share.example.test", label: "Plain" }, { url: "https://ok.example.test" }] }; });
    const s = await start(bad);
    try {
      const r = await client(bad).get("/os/api/share-addresses");
      assert.deepEqual(r.data.addresses.map((a: any) => [a.origin, a.default]), [["https://ok.example.test", true]]);
    } finally { await stop(s); }
  } finally { rmSync(bad.dir, { recursive: true, force: true }); }
});

// ── in this process: the check's door, its deadline, what it calls and the config write ──
// One stand-in edge that plays this OS behind a sharing-only edge (the check's door, the mark on share links and the
// bridge, "not here" for the rest), with ways to misbehave. The module is loaded once, on a sandbox whose config file is
// a link to the real one (so a moved config can be tested), and every test here shares it. These run last: the
// environment set here would reach an OS started after them.
type Mod = typeof import("../server/share-addresses.ts");
let mod: Mod, here: { dir: string; file: string; real: string }, door: Server;
let doorMode: "os" | "hang-login" | "big-proof" | "cut-proof" | "odd-proof" | "held" = "os";
let trace: Record<string, number> | null = null, expire = false, held: (() => void) | null = null;
async function inProcess() {
  if (mod) return mod;
  const box2 = await sandbox();
  const file = join(box2.dir, "config.json"), real = join(box2.dir, "config.real.json");
  renameSync(file, real);
  symlinkSync(real, file);
  here = { dir: box2.dir, file, real };
  door = createServer((req, res) => {
    const url = new URL(req.url ?? "/", "http://x"), path = url.pathname, host = String(req.headers.host);
    // (the check's route, share links and the bridge are "this OS", which notes each call's one-time value; the rest is
    // the edge turning it away)
    if (path.startsWith(mod.CHECK_PATH) || path.startsWith("/share/p/") || path.startsWith("/os/api/bridge/v1/")) mod.noteNonce(url.searchParams, true);
    if (path.startsWith(mod.CHECK_PATH)) {
      const code = path.slice(mod.CHECK_PATH.length);
      if (doorMode === "big-proof") { res.writeHead(200, { "content-type": "application/json" }); return res.end(JSON.stringify({ answer: "a".repeat(48), pad: "x".repeat(5000) })); }
      if (doorMode === "cut-proof") { res.writeHead(200, { "content-length": "100" }); res.write('{"ans'); setTimeout(() => res.destroy(), 20); return; }
      if (doorMode === "odd-proof") { res.writeHead(200, { "content-type": "application/json" }); return res.end(JSON.stringify({ answer: "é".repeat(48) })); }
      const answer = () => {
        if (trace) {
          if (expire) mock.timers.tick(5 * 60_000 + 1);
          trace.wrongCode = mod.answerCheck(host, "GET", "b".repeat(32)).status;
          trace.otherName = mod.answerCheck("share.other.test", "GET", code).status;
          trace.post = mod.answerCheck(host, "POST", code).status;
        }
        const r = mod.answerCheck(host, "GET", code);
        if (trace) { trace.first = r.status; trace.again = mod.answerCheck(host, "GET", code).status; }
        res.writeHead(r.status, { "content-type": "application/json" }); res.end(JSON.stringify(r.body));
      };
      if (doorMode === "held") { held = answer; return; }
      return answer();
    }
    // share links and the bridge reach "this OS", which marks its answer while the name is being checked
    if (path.startsWith("/share/p/") || path.startsWith("/os/api/bridge/v1/")) {
      const mark = mod.stampFor(host, path);
      res.writeHead(path.startsWith("/share/") ? 404 : 401, mark ? { [mod.CHECK_HEADER]: mark } : {});
      return res.end();
    }
    if (doorMode === "hang-login" && path === "/os/login") return; // never answers
    res.writeHead(404); res.end("not here");
  });
  await new Promise<void>((r) => door.listen(0, "127.0.0.1", r));
  Object.assign(process.env, { BWOS_CONFIG: file, BWOS_DATA: join(box2.dir, "data"), NODE_ENV: "test", BWOS_SHARE_CHECK_VIA: `http://127.0.0.1:${(door.address() as AddressInfo).port}` });
  delete process.env.BWOS_SHARE_CHECK_RATE;
  mod = await import("../server/share-addresses.ts");
  return mod;
}
after(() => {
  door?.closeAllConnections?.(); door?.close();
  if (here) rmSync(here.dir, { recursive: true, force: true });
});
const configText = () => readFileSync(here.real, "utf8");
const addresses = () => JSON.parse(configText()).projects?.shareAddresses;

test("the check's door: its code, once, for that name only, for five minutes; the config written through the link", async () => {
  await inProcess();
  mod.resetForTests();
  trace = {};
  mock.timers.enable({ apis: ["Date"], now: Date.now() });
  try {
    expire = true;
    const late = await mod.check({ name: "share.inproc.test" });
    assert.deepEqual([late.state, trace.first], ["unreachable", 404]);
    expire = false;
    const ok = await mod.check({ name: "share.inproc.test", label: "In Process" });
    assert.deepEqual(trace, { wrongCode: 404, otherName: 404, post: 404, first: 200, again: 404 });
    assert.deepEqual([ok.state, ok.saved], ["working", true]);
    assert.deepEqual(addresses(), [{ url: "https://share.inproc.test", label: "In Process" }]);
    assert.ok(lstatSync(here.file).isSymbolicLink(), "the config's link is kept: the real file is written");
    // after the check, the name's door is shut again, and its answers aren't marked any more
    assert.equal(mod.answerCheck("share.inproc.test", "GET", "a".repeat(32)).status, 404);
    assert.equal(mod.stampFor("share.inproc.test", "/share/p/x"), null);
    assert.equal(mod.sharingOnly("share.inproc.test"), true);
    assert.equal(mod.originFor(null), "https://share.inproc.test");
  } finally { mock.timers.reset(); trace = null; }
});

test("backups and the temporary file go in a private folder the OS's file guard covers", async () => {
  await inProcess();
  const { blocked } = await import("../server/blocked.ts");
  assert.equal(mod.PRIVATE, join(here.dir, ".config.real.json.private"));
  assert.equal(statSync(mod.PRIVATE).mode & 0o777, 0o700);
  const files = readdirSync(mod.PRIVATE);
  assert.ok(files.some((f) => f.startsWith("config.real.json.bak-")));
  for (const f of files) assert.equal(statSync(join(mod.PRIVATE, f)).mode & 0o777, 0o600, f);
  assert.ok(blocked(mod.PRIVATE), "the folder");
  assert.ok(blocked(join(mod.PRIVATE, files[0])), "a backup");
  assert.ok(blocked(join(mod.PRIVATE, "config.real.json.abcdef.tmp")), "a temporary file");
});

test("a config changed by hand since the start, or moved, is never written over: nothing is saved, and the owner is told plainly", async () => {
  await inProcess();
  mod.resetForTests();
  const before = configText();
  // the address lines edited by hand
  const edited = JSON.parse(before);
  edited.projects.shareAddresses = [{ url: "https://by.hand.test", label: "By hand" }];
  writeFileSync(here.real, JSON.stringify(edited, null, 2));
  await assert.rejects(mod.check({ name: "share.second.test" }), (e: any) => e.code === 409 && /changed by hand since the OS started/.test(e.message));
  assert.deepEqual(addresses(), [{ url: "https://by.hand.test", label: "By hand" }]);
  assert.throws(() => mod.remove("share.inproc.test"), (e: any) => e.code === 409);
  writeFileSync(here.real, before);
  // the config link pointed at another file: refused the same way
  const other = join(here.dir, "config.other.json");
  writeFileSync(other, before);
  unlinkSync(here.file); symlinkSync(other, here.file);
  try {
    await assert.rejects(mod.check({ name: "share.second.test" }), (e: any) => e.code === 409);
    assert.equal(readFileSync(other, "utf8"), before);
  } finally { unlinkSync(here.file); symlinkSync(here.real, here.file); }
  // back as it was: it saves again
  assert.equal((await mod.check({ name: "share.second.test", label: "Second" })).saved, true);
  assert.deepEqual(addresses().map((a: any) => a.url), ["https://share.inproc.test", "https://share.second.test"]);
});

test("one hard deadline: a name that never answers ends the check in time, and the check slot frees", async () => {
  await inProcess();
  mod.resetForTests();
  process.env.BWOS_SHARE_CHECK_MS = "800";
  doorMode = "hang-login";
  try {
    const started = Date.now();
    const r = await mod.check({ name: "slow.inproc.test" });
    assert.ok(Date.now() - started < 5000, `took ${Date.now() - started} ms`);
    assert.deepEqual([r.state, r.saved], ["unconfirmed", false]);
    assert.match(r.message, /^The sign-in page didn’t come back/);
  } finally { doorMode = "os"; delete process.env.BWOS_SHARE_CHECK_MS; }
  // the slot is free: the next check runs (and passes)
  assert.equal((await mod.check({ name: "share.second.test" })).state, "working");
});

test("a broken, oversized or odd answer to the check code is a failure, never a crash", async () => {
  await inProcess();
  mod.resetForTests();
  for (const [m, why] of [["big-proof", /cut off or far too long/], ["cut-proof", /cut off or far too long/], ["odd-proof", /not as this OS/]] as const) {
    doorMode = m;
    try {
      const r = await mod.check({ name: "odd.inproc.test" });
      assert.deepEqual([r.state, r.saved], ["unreachable", false], m);
      assert.match(r.message, why, m);
    } finally { doorMode = "os"; }
  }
});

test("the check calls public internet addresses only: a name that resolves to this machine or the home network is refused", async () => {
  await inProcess();
  mod.resetForTests();
  const via = process.env.BWOS_SHARE_CHECK_VIA;
  delete process.env.BWOS_SHARE_CHECK_VIA; // the real https path, with a made-up DNS answer (nothing is called)
  try {
    for (const addrs of [["10.0.0.5"], ["127.0.0.1"], ["192.168.50.13"], ["100.101.102.103"], ["::1"], ["fd00::5"], ["169.254.169.254"], ["8.8.8.8", "192.168.1.1"]]) {
      mod.resetForTests();
      mod.useResolverForTests((_host, _opts, cb) => cb(null, addrs.map((address) => ({ address, family: address.includes(":") ? 6 : 4 }))));
      const r = await mod.check({ name: "inside.inproc.test" });
      assert.deepEqual([r.state, r.message], ["unreachable", "That name points at an address that isn’t on the public internet, so this OS won’t call it."], addrs.join(","));
    }
  } finally { mod.useResolverForTests(undefined); process.env.BWOS_SHARE_CHECK_VIA = via; }
  // and the lookup on its own
  const { fencedLookup } = await import("../server/remote-fence.ts");
  const ask = (addrs: string[]) => new Promise<string>((resolve) => fencedLookup((_h, _o, cb) => cb(null, addrs.map((address) => ({ address, family: 4 }))), { publicOnly: true })("x.test", { all: true }, (e: any) => resolve(e ? "refused" : "ok")));
  assert.equal(await ask(["8.8.8.8"]), "ok");
  assert.equal(await ask(["8.8.8.8", "10.1.1.1"]), "refused");
  assert.equal(await ask(["203.0.113.9"]), "refused");
});

test("an address being checked can't be removed; the remove confirmation says what stops and where projects go", async () => {
  await inProcess();
  mod.resetForTests();
  doorMode = "held";
  const checking = mod.check({ name: "share.second.test" });
  try {
    for (let i = 0; i < 100 && !held; i++) await new Promise((r) => setTimeout(r, 10));
    assert.ok(held, "the check reached the door");
    assert.throws(() => mod.remove("share.second.test"), (e: any) => e.code === 409 && /being checked right now/.test(e.message));
  } finally { doorMode = "os"; held?.(); held = null; }
  assert.equal((await checking).state, "working");
  assert.ok(addresses().some((a: any) => a.url === "https://share.second.test"));
  mod.remove("share.second.test");
  assert.ok(!addresses().some((a: any) => a.url === "https://share.second.test"));
  // the words (src/lib/share-addresses.ts removeWords): the address, at once, and which address takes over
  const at = (host: string, state: string, dflt = false) => ({ origin: `https://${host}`, host, label: host, setup: false, default: dflt, onlySharing: true, status: { state, at: null, why: null } }) as any;
  const all = [at("one.example.com", "working", true), at("two.example.com", "unreachable"), at("three.example.com", "unchecked")];
  assert.equal(removeWords(all[0], all), "Remove one.example.com? Share links and connected OSes that use one.example.com stop working right away. Projects that use it switch to three.example.com, which becomes the default.");
  assert.equal(removeWords(all[2], all), "Remove three.example.com? Share links and connected OSes that use three.example.com stop working right away. Projects that use it switch to one.example.com, the default.");
  assert.match(removeWords(all[0], all.slice(0, 2)), /No other address passed its last check/);
  assert.match(removeWords(all[0], all.slice(0, 1)), /go back to this OS’s own address/);
  // a name that's also one of the OS's own (allowedHosts): removing it leaves new links, but the OS still answers
  // everything on it, and turning a link off is what stops it (review round 2)
  const own = { ...all[0], onlySharing: false };
  const words = removeWords(own, [own, all[2]]);
  assert.equal(words, "Remove one.example.com? New links and connect codes stop using it. Projects that use it switch to three.example.com, which becomes the default. It is also one of this OS’s own names, so the OS still answers everything on one.example.com, and links already sent on it keep working. To stop a link, turn it off or make a new one in the project’s Share window.");
  assert.ok(!/stop working right away/.test(words));
});

test("Check it is rate-limited on its own count: six checks, failed ones included, then a refusal", async () => {
  await inProcess();
  mod.resetForTests();
  doorMode = "odd-proof"; // every one fails, and still counts
  try {
    for (let i = 0; i < 6; i++) assert.equal((await mod.check({ name: "busy.inproc.test" })).state, "unreachable", `check ${i + 1}`);
    await assert.rejects(mod.check({ name: "busy.inproc.test" }), (e: any) => e.code === 429);
  } finally { doorMode = "os"; mod.resetForTests(); }
});

test("a Host header read one way", async () => {
  const { hostText, hostOf } = await import("../server/host-name.ts");
  assert.equal(hostText("Projects.Example.COM"), "projects.example.com");
  assert.equal(hostText("projects.example.com."), "projects.example.com");
  assert.equal(hostText("192.168.50.13:3000"), "192.168.50.13:3000");
  assert.equal(hostText("os.local.example.net:03000"), "os.local.example.net:3000");
  assert.equal(hostText("[::1]:4100"), "[::1]:4100");
  for (const bad of ["", " ", "a b", "x:0", "x:65536", "x:", "..", "a..b", "a/b", "a@b", "x".repeat(301), 42, null, undefined]) assert.equal(hostText(bad), null, String(bad));
  const req = (raw: string[]) => ({ headers: {}, rawHeaders: raw }) as any;
  assert.equal(hostOf(req(["Host", "Share.Example.com."])), "share.example.com");
  assert.equal(hostOf(req(["Host", "a.example", "host", "b.example"])), null);
  assert.equal(hostOf(req(["Host", ""])), null);
  assert.equal(hostOf(req(["Accept", "x"])), null);
});

test("an edge that passes the rest of the OS on under another name is still caught: each call's one-time value comes back", async () => {
  // the edge passes share links and the bridge as they are, and /os/login, / and /os/api/me on to this OS under a name
  // it answers to (127.0.0.1:<port>): the name being checked never arrives, the one-time values do (review round 2)
  mode = "rename-rest";
  try {
    const r = await owner().post("/os/api/share-addresses/check", { name: "share.harborlight.test" });
    assert.equal(r.data.state, "exposed", r.data.message);
  } finally { mode = "sharing"; }
  // a one-time value that isn't a check's own opens nothing: the refusal for an unknown name stays
  assert.equal((await raw(box.port, `/os/api/me?bwos-address-check=${"a".repeat(32)}`, "elsewhere.example.test")).status, 403);
  const again = await owner().post("/os/api/share-addresses/check", { name: "share.harborlight.test" });
  assert.equal(again.data.state, "working", again.data.message);
});

test("the check's results: kept in memory too; an unreadable record means check again, and isn't used for new links", async () => {
  await inProcess();
  mod.resetForTests();
  const statusFile = join(here.dir, "data", "share-addresses.json");
  const ok = await mod.check({ name: "share.memory.test" });
  assert.equal(ok.state, "working");
  // the record on disk is gone: a result this OS worked out since it started still holds (it isn't "not checked")
  doorMode = "hang-login";
  process.env.BWOS_SHARE_CHECK_MS = "1500";
  try {
    const failed = await mod.check({ name: "share.memory.test" });
    assert.equal(failed.state, "unconfirmed");
  } finally { doorMode = "os"; delete process.env.BWOS_SHARE_CHECK_MS; }
  rmSync(statusFile, { force: true });
  assert.equal(mod.list().addresses.find((a: any) => a.host === "share.memory.test").status.state, "unconfirmed");
  assert.equal(mod.usable("https://share.memory.test"), false, "a failed result is never forgotten into a usable one");
  // after a restart (memory empty) with no record at all: not checked yet, and usable, as before the record existed
  mod.forgetForTests();
  assert.equal(mod.list().addresses.find((a: any) => a.host === "share.memory.test").status.state, "unchecked");
  assert.equal(mod.usable("https://share.memory.test"), true);
  // a record that can't be read (damaged): check again, not used for new links, and the owner is told why
  writeFileSync(statusFile, "{ not json", { mode: 0o600 });
  let entry = mod.list().addresses.find((a: any) => a.host === "share.memory.test");
  assert.equal(entry.status.state, "recheck");
  assert.match(entry.status.why, /couldn’t read how its last check went/);
  assert.ok(mod.list().addresses.every((a: any) => a.status.state === "recheck"), "every address without a result in memory");
  assert.equal(mod.originFor(null), null);
  assert.match(mod.blocked(), /^No web address for sharing passed its last check/);
  // one that isn't what this OS writes counts the same
  writeFileSync(statusFile, JSON.stringify({ status: { "share.memory.test": { state: "fine", at: null, why: null } } }), { mode: 0o600 });
  assert.equal(mod.list().addresses.find((a: any) => a.host === "share.memory.test").status.state, "recheck");
  // a record that can't be written (a folder in its place): the result still holds, and the owner is told it wasn't saved
  rmSync(statusFile, { force: true });
  mkdirSync(statusFile);
  try {
    const kept = await mod.check({ name: "share.memory.test" });
    assert.equal(kept.state, "working");
    assert.match(kept.message, /couldn’t save that result on its disk/);
    entry = mod.list().addresses.find((a: any) => a.host === "share.memory.test");
    assert.equal(entry.status.state, "working");
    assert.equal(mod.usable("https://share.memory.test"), true);
  } finally { rmSync(statusFile, { recursive: true, force: true }); }
  mod.remove("share.memory.test");
});

test("an upgraded OS with only projects.shareBaseUrl and no record of checks keeps making links exactly as before", async () => {
  const b = await sandbox();
  const shop = join(b.dir, "work", "Corner Bakery");
  mkdirSync(join(shop, "Shared"), { recursive: true });
  writeFileSync(join(shop, "project.json"), JSON.stringify({ name: "Corner Bakery" }));
  configure(b, (c) => {
    c.allowedHosts = ["projects.bruceworks.test"];
    c.projects = { roots: [{ path: join(b.dir, "work"), kind: "client" }], shareBaseUrl: SETUP };
  });
  const s2 = await start(b);
  try {
    const me = client(b);
    const id = (await me.get("/os/api/projects")).data.projects.find((p: any) => p.name === "Corner Bakery").id;
    assert.equal(existsSync(join(b.dir, "data", "share-addresses.json")), false, "no record of checks yet");
    const share = await me.put(`/os/api/projects/${id}/share`, { enabled: true });
    assert.equal(share.status, 200, JSON.stringify(share.data));
    const c = (await me.get(`/os/api/projects/${id}/collab`)).data;
    assert.deepEqual([c.shareBase, c.shareBlocked], [SETUP, null]);
    assert.deepEqual(c.shareAddresses.map((a: any) => [a.host, a.usable, a.state]), [["projects.bruceworks.test", true, "unchecked"]]);
    assert.equal((await raw(b.port, `/share/p/${share.data.token}`, "projects.bruceworks.test")).status, 200);
    // a new link (Make new link) is made the same way
    assert.equal((await me.put(`/os/api/projects/${id}/share`, { enabled: true, rotate: true })).status, 200);
  } finally { await stop(s2); rmSync(b.dir, { recursive: true, force: true }); }
});

test("no new link while every address failed its last check; turning a link off still works", async () => {
  const b = await sandbox();
  const shop = join(b.dir, "work", "Corner Bakery");
  mkdirSync(join(shop, "Shared"), { recursive: true });
  writeFileSync(join(shop, "project.json"), JSON.stringify({ name: "Corner Bakery" }));
  configure(b, (c) => {
    c.allowedHosts = ["projects.bruceworks.test"];
    c.projects = { roots: [{ path: join(b.dir, "work"), kind: "client" }], shareBaseUrl: SETUP };
  });
  mkdirSync(join(b.dir, "data"), { recursive: true, mode: 0o700 });
  writeFileSync(join(b.dir, "data", "share-addresses.json"), JSON.stringify({ status: {
    "projects.bruceworks.test": { state: "unreachable", at: new Date().toISOString(), why: "made up" } } }), { mode: 0o600 });
  const s2 = await start(b);
  try {
    const me = client(b);
    const id = (await me.get("/os/api/projects")).data.projects.find((p: any) => p.name === "Corner Bakery").id;
    const why = /^No web address for sharing passed its last check, so no new link or connect code can be made right now\./;
    const made = await me.put(`/os/api/projects/${id}/share`, { enabled: true });
    assert.equal(made.status, 409);
    assert.match(made.data.error, why);
    assert.equal((await me.get(`/os/api/projects/${id}/collab`)).data.share, null, "nothing was made");
    // a link made before (the record says so now: the address failed since) stays, can be changed and turned off, but
    // Make new link and turning it back on make no new one
    writeFileSync(join(b.dir, "data", "share-addresses.json"), JSON.stringify({ status: {} }), { mode: 0o600 });
    const first = await me.put(`/os/api/projects/${id}/share`, { enabled: true });
    assert.equal(first.status, 200);
    writeFileSync(join(b.dir, "data", "share-addresses.json"), JSON.stringify({ status: {
      "projects.bruceworks.test": { state: "exposed", at: new Date().toISOString(), why: "made up" } } }), { mode: 0o600 });
    const rotated = await me.put(`/os/api/projects/${id}/share`, { enabled: true, rotate: true });
    assert.equal(rotated.status, 409);
    assert.match(rotated.data.error, why);
    assert.equal((await me.put(`/os/api/projects/${id}/share`, { enabled: true, showFiles: false })).data.token, first.data.token, "changing what it shows keeps the link");
    assert.equal((await me.put(`/os/api/projects/${id}/share`, { enabled: false })).status, 200);
    assert.equal((await me.put(`/os/api/projects/${id}/share`, { enabled: true })).status, 409, "turning it on again would make a new link");
  } finally { await stop(s2); rmSync(b.dir, { recursive: true, force: true }); }
});

test("an address written with a trailing dot answers its own links: the config's names are read like a request's", async () => {
  const b = await sandbox();
  const shop = join(b.dir, "work", "Corner Bakery");
  mkdirSync(join(shop, "Shared"), { recursive: true });
  writeFileSync(join(shop, "project.json"), JSON.stringify({ name: "Corner Bakery" }));
  configure(b, (c) => {
    c.allowedHosts = ["os.example.test"];
    c.projects = { roots: [{ path: join(b.dir, "work"), kind: "client" }], shareBaseUrl: "https://share.dotted.test." };
  });
  const s2 = await start(b);
  try {
    const me = client(b);
    const id = (await me.get("/os/api/projects")).data.projects.find((p: any) => p.name === "Corner Bakery").id;
    const token = (await me.put(`/os/api/projects/${id}/share`, { enabled: true })).data.token;
    for (const name of ["share.dotted.test", "share.dotted.test.", "SHARE.Dotted.test"]) {
      assert.equal((await raw(b.port, `/share/p/${token}`, name)).status, 200, name);
      assert.equal((await raw(b.port, "/os/login", name)).status, 404, `${name}: sharing only`);
    }
  } finally { await stop(s2); rmSync(b.dir, { recursive: true, force: true }); }
});
