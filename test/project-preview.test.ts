// Publish Preview end to end: a real throwaway OS publishes one shared web page to a stand-in preview host that speaks
// bruceworks-preview 1.1.0's owner API exactly (bearer token checked against its SHA-256, X-Preview-Mode checked, the
// same HTML check, 201 / 200 / 404 / 410 answers), pins the link, takes it down again. A second OS has no preview host.
// With BWOS_TEST_PREVIEW_REPO set to a bruceworks-preview checkout (and python3 on PATH), the last test runs the same
// publish and take-down against the real servers too.
import assert from "node:assert/strict";
import { spawn, type ChildProcess } from "node:child_process";
import { createHash, randomBytes } from "node:crypto";
import { chmodSync, existsSync, mkdirSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http";
import type { AddressInfo } from "node:net";
import { join } from "node:path";
import { after, before, test } from "node:test";
import { AGENT_KEY, TOKEN, configure, logOf, sandbox, start, stop, type Box } from "./helpers.ts";

const OWNER_TOKEN = "preview-owner-" + "t".repeat(40);
const VIEWER_TOKEN = "viewer-" + "v".repeat(30), FAMILY_TOKEN = "family-" + "f".repeat(30);
const PUBLIC = "https://preview.example.test";
const PAGE = "<!doctype html><html><body><button onclick=\"this.textContent='ok'\">Try</button><script>1</script></body></html>";
const REPORT = "﻿\n<html><body><h1>Docs report</h1></body></html>";

type Put = { headers: IncomingMessage["headers"]; body: Buffer; token: string };
/** bruceworks-preview 1.1.0's owner API, as a stand-in on loopback. */
function previewHost() {
  const pages = new Map<string, { label: string; until: string; mode: string; down: boolean }>();
  const puts: Put[] = [], deletes: string[] = [];
  const hash = createHash("sha256").update(OWNER_TOKEN).digest("hex");
  let older = false; // answer as 1.0.0 did: no mode, every page static
  const send = (res: ServerResponse, code: number, data: unknown) => {
    res.writeHead(code, { "content-type": "application/json" });
    res.end(JSON.stringify(data));
  };
  const server = createServer(async (req, res) => {
    const chunks: Buffer[] = [];
    for await (const chunk of req) chunks.push(chunk as Buffer);
    const body = Buffer.concat(chunks), auth = String(req.headers.authorization ?? "");
    if (!auth.startsWith("Bearer ") || createHash("sha256").update(auth.slice(7).trim()).digest("hex") !== hash) return send(res, 401, { error: "bad token" });
    if (req.method === "GET" && req.url === "/owner/v1/previews")
      return send(res, 200, { previews: [...pages].map(([token, p]) => ({ token, label: p.label, until: p.until, state: p.down ? "down" : "live", mode: p.mode })) });
    if (req.method === "POST" && req.url === "/owner/v1/previews") {
      const given = req.headers["x-preview-mode"];
      const mode = older ? "static" : given === undefined ? "static" : String(given).trim().toLowerCase();
      if (mode !== "static" && mode !== "interactive") return send(res, 400, { error: "X-Preview-Mode must be static or interactive" });
      const label = String(req.headers["x-preview-label"] ?? ""), until = String(req.headers["x-preview-until"] ?? "");
      if (!label || !/^\d{4}-\d{2}-\d{2}$/.test(until)) return send(res, 400, { error: "needs X-Preview-Label and X-Preview-Until" });
      if (!body.length || body.length > 8 * 1024 * 1024) return send(res, 413, { error: "a page is 1 byte to 8 MB" });
      const head = (body[0] === 0xef && body[1] === 0xbb && body[2] === 0xbf ? body.subarray(3) : body).toString("latin1").trimStart().slice(0, 15).toLowerCase();
      if (!head.startsWith("<!doctype html") && !head.startsWith("<html")) return send(res, 400, { error: "a page is one HTML document" });
      const token = randomBytes(24).toString("base64url");
      pages.set(token, { label, until, mode, down: false });
      puts.push({ headers: req.headers, body, token });
      return send(res, 201, { token, path: `/p/${token}`, url: `https://preview.example.com/p/${token}`, until, ...(older ? {} : { mode }) });
    }
    const down = /^\/owner\/v1\/previews\/([A-Za-z0-9_-]{32})$/.exec(req.url ?? "");
    if (req.method === "DELETE" && down) {
      deletes.push(down[1]);
      const page = pages.get(down[1]);
      if (!page) return send(res, 404, { error: "no such preview" });
      page.down = true;
      return send(res, 200, { token: down[1], state: "down" });
    }
    send(res, 404, { error: "no such route" });
  });
  return { server, pages, puts, deletes, setOlder: (on: boolean) => { older = on; } };
}

let box: Box, plainBox: Box, srv: ChildProcess, plainSrv: ChildProcess;
let host: ReturnType<typeof previewHost>, hostBase = "", envFile = "", project = "", base = "";
const servers: Server[] = [];
const seen: string[] = []; // every answer the browser got, to check no token or owner address is in any of them

async function call(b: Box, method: string, path: string, { key, cookie = TOKEN, body }: { key?: string; cookie?: string | null; body?: unknown } = {}) {
  const res = await fetch(b.base + path, {
    method, redirect: "manual", headers: {
      ...(key && { authorization: `Bearer ${key}` }), ...(cookie && { cookie: `bwos=${cookie}` }),
      ...(body !== undefined && { "content-type": "application/json" }),
    },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const text = await res.text();
  seen.push(text);
  return { status: res.status, text, data: res.headers.get("content-type")?.includes("application/json") ? JSON.parse(text) : text };
}
const owner = (method: string, path: string, body?: unknown) => call(box, method, path, { body });
function ok(r: { status: number; data: any }) {
  assert.equal(r.status, 200, r.status === 200 ? undefined : JSON.stringify(r.data).slice(0, 300));
  return r.data;
}
const pacific = (days: number) => {
  const today = new Intl.DateTimeFormat("en-CA", { timeZone: "America/Los_Angeles", year: "numeric", month: "2-digit", day: "2-digit" }).format(new Date());
  const at = new Date(`${today}T12:00:00Z`);
  at.setUTCDate(at.getUTCDate() + days);
  return at.toISOString().slice(0, 10);
};

before(async () => {
  host = previewHost();
  await new Promise<void>((resolve) => host.server.listen(0, "127.0.0.1", resolve));
  servers.push(host.server);
  hostBase = `http://127.0.0.1:${(host.server.address() as AddressInfo).port}`;

  box = await sandbox();
  const alpha = join(box.dir, "Projects", "Alpha");
  for (const folder of ["Shared/Inbox", "Chats", "Docs", "Private"]) mkdirSync(join(alpha, folder), { recursive: true });
  writeFileSync(join(alpha, "project.json"), JSON.stringify({ name: "Alpha Build", notes: "Private brief." }));
  writeFileSync(join(alpha, "Shared", "page.html"), PAGE);
  writeFileSync(join(alpha, "Shared", "notes.txt"), "Plain notes.");
  writeFileSync(join(alpha, "Shared", "fragment.html"), "<div>Only part of a page</div>");
  writeFileSync(join(alpha, "Shared", "big.html"), "<!doctype html>" + "x".repeat(8 * 1024 * 1024));
  writeFileSync(join(alpha, "Shared", "Inbox", "upload.htm"), PAGE);
  symlinkSync(join(alpha, "Shared", "page.html"), join(alpha, "Shared", "alias.html"));
  writeFileSync(join(alpha, "Chats", "chat.html"), PAGE);
  writeFileSync(join(alpha, "Private", "secret.html"), PAGE);
  writeFileSync(join(alpha, "Docs", "report.html"), REPORT);
  envFile = join(box.dir, "home", "preview.env");
  mkdirSync(join(box.dir, "home"), { recursive: true });
  writeFileSync(envFile, `# Mira's preview.env\nPREVIEW_OWNER_URL=${hostBase}\nPREVIEW_OWNER_TOKEN=${OWNER_TOKEN}\nexport PREVIEW_PUBLIC="${PUBLIC}"\n`, { mode: 0o600 });
  chmodSync(envFile, 0o600);
  configure(box, (c) => { c.projects = { roots: [{ path: join(box.dir, "Projects"), kind: "client" }], preview: { envFile } }; });

  plainBox = await sandbox();
  const beta = join(plainBox.dir, "Projects", "Beta", "Shared");
  mkdirSync(beta, { recursive: true });
  writeFileSync(join(beta, "page.html"), PAGE);
  configure(plainBox, (c) => { c.projects = { roots: [{ path: join(plainBox.dir, "Projects"), kind: "mine" }] }; });

  [srv, plainSrv] = await Promise.all([
    start(box, { BWOS_USERS: `watcher:viewer:${VIEWER_TOKEN},kira:family:${FAMILY_TOKEN}` }),
    start(plainBox),
  ]);
  project = ok(await owner("GET", "/os/api/projects")).projects.find((p: any) => p.name === "Alpha Build").id;
  base = `/os/api/projects/${project}`;
});

after(async () => {
  for (const server of servers) { server.closeAllConnections?.(); server.close(); }
  await Promise.all([srv && stop(srv), plainSrv && stop(plainSrv)]);
  for (const b of [box, plainBox]) if (b) rmSync(b.dir, { recursive: true, force: true });
});

test("a web page in Shared publishes as an interactive preview, pins its link and logs it", async () => {
  const collab = ok(await owner("GET", base + "/collab"));
  assert.equal(collab.previewConfigured, true);
  assert.deepEqual(collab.previews, []);

  const row = ok(await owner("POST", base + "/previews", { folder: "Shared", file: "page.html" }));
  assert.equal(host.puts.length, 1);
  const put = host.puts[0];
  assert.equal(put.headers["x-preview-mode"], "interactive");
  assert.equal(put.headers["x-preview-label"], "Alpha Build - page.html"); // the header is ASCII; the OS keeps the dash
  assert.equal(put.headers["x-preview-until"], pacific(30));
  assert.equal(put.body.toString("utf8"), PAGE);
  assert.match(String(put.headers["content-type"]), /^text\/html/);
  assert.deepEqual({ ...row, publishedAt: "", linkId: "" }, {
    token: put.token, url: `${PUBLIC}/p/${put.token}`, folder: "Shared", file: "page.html", label: "Alpha Build — page.html",
    until: pacific(30), mode: "interactive", publishedAt: "", publishedBy: "Bruce", takenDownAt: null, linkId: "", state: "live",
  });

  const after = ok(await owner("GET", base + "/collab"));
  assert.deepEqual(after.previews.map((p: any) => [p.file, p.state]), [["page.html", "live"]]);
  const link = after.links.find((l: any) => l.id === row.linkId);
  assert.deepEqual([link.kind, link.title, link.url], ["preview", "Alpha Build — page.html", row.url]);
  // the pinned link says who added it, like every link the owner pins by hand
  assert.deepEqual([link.author?.person, link.author?.via], ["Bruce", "owner"]);
  assert.match(after.activity[0].text, /^Bruce published a preview of “page\.html” and pinned its link$/);

  // one live preview a page: publishing it again waits for a take down
  assert.equal((await owner("POST", base + "/previews", { folder: "Shared", file: "page.html" })).status, 409);
  assert.equal(host.puts.length, 1);
});

test("the pinned preview link reaches a connected project and the share page; the rest of the project doesn't", async () => {
  const key = ok(await owner("POST", base + "/bridge-keys", { label: "Robin", role: "viewer" })).key;
  const live = ok(await owner("GET", base + "/collab")).previews[0];
  const remote = ok(await call(box, "GET", "/os/api/bridge/v1/project", { key, cookie: null }));
  assert.ok(remote.links.some((l: any) => l.kind === "preview" && l.url === live.url));
  const share = ok(await owner("PUT", base + "/share", { enabled: true, showLinks: true }));
  const page = await call(box, "GET", `/share/p/${share.token}`, { cookie: null });
  assert.equal(page.status, 200);
  assert.ok(page.text.includes(live.url));
  ok(await owner("PUT", base + "/share", { enabled: false }));
});

test("an opted-in folder's page publishes; static when Interactive is off; no pin when Pin is off", async () => {
  // Docs isn't shared yet: it can't be published
  assert.equal((await owner("POST", base + "/previews", { folder: "Docs", file: "report.html" })).status, 404);
  ok(await owner("PUT", base + "/share", { enabled: true, folders: ["Docs"] }));
  const links = ok(await owner("GET", base + "/collab")).links.length;
  const row = ok(await owner("POST", base + "/previews", { folder: "Docs", file: "report.html", label: "Docs Report", days: 7, interactive: false, pinLink: false }));
  const put = host.puts.at(-1)!;
  assert.equal(put.headers["x-preview-mode"], "static");
  assert.equal(put.headers["x-preview-until"], pacific(7));
  assert.equal(put.body.toString("utf8"), REPORT);
  assert.deepEqual([row.mode, row.linkId, row.label], ["static", null, "Docs Report"]);
  assert.equal(ok(await owner("GET", base + "/collab")).links.length, links);
  // a plain subfolder of Shared counts too
  const inbox = ok(await owner("POST", base + "/previews", { folder: "Shared/Inbox", file: "upload.htm" }));
  assert.equal(inbox.folder, "Shared/Inbox");
  ok(await owner("PUT", base + "/share", { enabled: false, folders: [] }));
});

test("only whole web pages from shared places, up to 8 MB, never through a link", async () => {
  const before = host.puts.length;
  const refused = async (input: unknown, status: number) => {
    const r = await owner("POST", base + "/previews", input);
    assert.equal(r.status, status, JSON.stringify(input) + " " + r.text);
    assert.doesNotMatch(r.data.error ?? "", /ENOENT|EFENCE|\/owner\/|preview\.env|\/Projects\//);
  };
  await refused({ folder: "Shared", file: "notes.txt" }, 400);
  await refused({ folder: "Shared", file: "big.html" }, 413);
  await refused({ folder: "Shared", file: "alias.html" }, 404);
  await refused({ folder: "Shared", file: "fragment.html" }, 400);
  await refused({ folder: "Chats", file: "chat.html" }, 404);
  await refused({ folder: "Private", file: "secret.html" }, 404);
  await refused({ folder: "Shared/../Chats", file: "chat.html" }, 404);
  await refused({ folder: "Shared", file: "../Chats/chat.html" }, 404);
  await refused({ folder: "Shared", file: ".hidden.html" }, 404);
  await refused({ folder: "Shared", file: "page.html", days: 0 }, 400);
  await refused({ folder: "Shared", file: "page.html", days: 91 }, 400);
  await refused({ folder: "Shared", file: "page.html", interactive: "yes" }, 400);
  await refused({ file: "page.html" }, 400);
  assert.equal(host.puts.length, before);
});

test("only the owner's own sign-in publishes or takes down: never an agent key, a project key, a viewer or family", async () => {
  const before = host.puts.length;
  const bridgeKey = ok(await owner("POST", base + "/bridge-keys", { label: "Joel", role: "collaborator" })).key;
  const input = { folder: "Docs", file: "report.html" };
  const live = ok(await owner("GET", base + "/collab")).previews.find((p: any) => p.state === "live");
  const tries = [
    { key: AGENT_KEY, cookie: null }, { key: AGENT_KEY }, { key: bridgeKey, cookie: null }, { key: bridgeKey },
    { cookie: VIEWER_TOKEN }, { cookie: FAMILY_TOKEN }, { cookie: null },
  ];
  for (const who of tries) {
    for (const [method, path] of [["POST", base + "/previews"], ["DELETE", `${base}/previews/${live.token}`], ["GET", base + "/collab"]]) {
      const r = await call(box, method, path, { ...who, body: method === "POST" ? input : undefined });
      assert.ok(r.status === 401 || r.status === 403 || r.status === 404, `${method} ${path} ${JSON.stringify(who)} → ${r.status}`);
    }
  }
  assert.equal(host.puts.length, before);
  assert.equal(host.deletes.length, 0);
  // the agent route to the same project has no preview door
  assert.equal((await call(box, "POST", `/os/api/agent/projects/${project}/previews`, { key: AGENT_KEY, cookie: null, body: input })).status, 404);
});

test("Take Down calls the preview host, marks it down, removes the pinned link and logs it; twice is fine", async () => {
  const live = ok(await owner("GET", base + "/collab")).previews.find((p: any) => p.file === "page.html" && p.state === "live");
  const row = ok(await owner("DELETE", `${base}/previews/${live.token}`));
  assert.deepEqual(host.deletes, [live.token]);
  assert.equal(host.pages.get(live.token)!.down, true);
  assert.equal(row.state, "down");
  assert.ok(row.takenDownAt);
  assert.equal(row.linkId, null);
  const after = ok(await owner("GET", base + "/collab"));
  assert.ok(!after.links.some((l: any) => l.url === live.url));
  assert.equal(after.previews.find((p: any) => p.token === live.token).state, "down");
  assert.match(after.activity[0].text, /^Bruce took down the preview of “page\.html”$/);
  // again: nothing sent, nothing logged twice
  ok(await owner("DELETE", `${base}/previews/${live.token}`));
  assert.equal(host.deletes.length, 1);
  assert.equal(ok(await owner("GET", base + "/collab")).activity[0].text, after.activity[0].text);
  // a page the preview host has already lost (404) still comes down here
  const again = ok(await owner("POST", base + "/previews", { folder: "Shared", file: "page.html" }));
  host.pages.delete(again.token);
  assert.equal(ok(await owner("DELETE", `${base}/previews/${again.token}`)).state, "down");
  assert.equal((await owner("DELETE", `${base}/previews/${"x".repeat(32)}`)).status, 404);
});

test("an older preview server that can't run interactive pages: the static copy is taken straight back down", async () => {
  host.setOlder(true);
  try {
    const r = await owner("POST", base + "/previews", { folder: "Shared", file: "page.html" });
    assert.equal(r.status, 409);
    assert.match(r.data.error, /older version/);
    const token = host.puts.at(-1)!.token;
    assert.equal(host.pages.get(token)!.down, true);
    assert.ok(!ok(await owner("GET", base + "/collab")).previews.some((p: any) => p.token === token));
  } finally { host.setOlder(false); }
});

test("credentials come from the mode-600 env file, read each time; never in an answer or the log", async () => {
  chmodSync(envFile, 0o644);
  try {
    assert.equal(ok(await owner("GET", base + "/collab")).previewConfigured, false);
    assert.equal((await owner("POST", base + "/previews", { folder: "Shared", file: "page.html" })).status, 503);
  } finally { chmodSync(envFile, 0o600); }
  assert.equal(ok(await owner("GET", base + "/collab")).previewConfigured, true);
  // a wrong token: the preview server says no, in plain words, with nothing of the setup in them
  writeFileSync(envFile, `PREVIEW_OWNER_URL=${hostBase}\nPREVIEW_OWNER_TOKEN=wrong-${OWNER_TOKEN}\nPREVIEW_PUBLIC=${PUBLIC}\n`, { mode: 0o600 });
  try {
    const r = await owner("POST", base + "/previews", { folder: "Shared", file: "page.html" });
    assert.equal(r.status, 502);
    assert.match(r.data.error, /didn’t accept this OS/);
  } finally {
    writeFileSync(envFile, `PREVIEW_OWNER_URL=${hostBase}\nPREVIEW_OWNER_TOKEN=${OWNER_TOKEN}\nPREVIEW_PUBLIC=${PUBLIC}\n`, { mode: 0o600 });
  }
  for (const text of [...seen, logOf(srv)]) {
    assert.ok(!text.includes(OWNER_TOKEN), "the owner token reached an answer or the log");
    assert.ok(!text.includes(hostBase) && !text.includes(hostBase.replace("http://", "")), "the owner address reached an answer or the log");
  }
});

test("an OS without a preview host: not offered, and the routes answer 503 with nothing sent", async () => {
  const beta = ok(await call(plainBox, "GET", "/os/api/projects")).projects.find((p: any) => p.name === "Beta").id;
  const collab = ok(await call(plainBox, "GET", `/os/api/projects/${beta}/collab`));
  assert.equal(collab.previewConfigured, false);
  assert.deepEqual(collab.previews, []);
  const before = host.puts.length;
  assert.equal((await call(plainBox, "POST", `/os/api/projects/${beta}/previews`, { body: { folder: "Shared", file: "page.html" } })).status, 503);
  assert.equal((await call(plainBox, "DELETE", `/os/api/projects/${beta}/previews/${"a".repeat(32)}`)).status, 503);
  assert.equal(host.puts.length, before);
});

// ── The real bruceworks-preview, when it's checked out beside this repo ──
const REAL = process.env.BWOS_TEST_PREVIEW_REPO ?? "";
test("against the real bruceworks-preview 1.1.0: publish interactive, served under the sandbox policy, take down → 410",
  { skip: !REAL || !existsSync(join(REAL, "app", "preview.py")) ? "set BWOS_TEST_PREVIEW_REPO to a bruceworks-preview checkout" : false }, async () => {
    const data = join(box.dir, "preview-data");
    mkdirSync(data);
    const ports = await Promise.all([0, 0].map(() => new Promise<number>((resolve) => {
      const s = createServer().listen(0, "127.0.0.1", () => { const port = (s.address() as AddressInfo).port; s.close(() => resolve(port)); });
    })));
    const hash = createHash("sha256").update(OWNER_TOKEN).digest("hex");
    const py = (kind: string, port: number) => spawn("python3", ["-m", "app.preview", kind, "--host", "127.0.0.1", "--port", String(port), "--data", data], {
      cwd: REAL, env: { PATH: process.env.PATH, OWNER_TOKEN_SHA256: hash, OWNER_ALLOW: "127.0.0.1", PUBLIC_ORIGIN: `http://127.0.0.1:${ports[0]}` }, stdio: "ignore",
    });
    const kids = [py("public", ports[0]), py("owner", ports[1])];
    try {
      for (let i = 0; i < 100; i++) {
        try { if ((await fetch(`http://127.0.0.1:${ports[1]}/owner/v1/healthz`)).ok && (await fetch(`http://127.0.0.1:${ports[0]}/healthz`)).ok) break; } catch {}
        await new Promise((r) => setTimeout(r, 100));
      }
      writeFileSync(envFile, `PREVIEW_OWNER_URL=http://127.0.0.1:${ports[1]}\nPREVIEW_OWNER_TOKEN=${OWNER_TOKEN}\n`, { mode: 0o600 });
      const row = ok(await owner("POST", base + "/previews", { folder: "Shared", file: "page.html" }));
      assert.equal(row.mode, "interactive");
      assert.equal(row.url, `http://127.0.0.1:${ports[0]}/p/${row.token}`);
      const served = await fetch(row.url);
      assert.equal(served.status, 200);
      assert.equal(await served.text(), PAGE);
      assert.match(served.headers.get("content-security-policy") ?? "", /^sandbox allow-scripts allow-forms; default-src 'none'; script-src 'unsafe-inline';/);
      assert.equal(served.headers.get("x-frame-options"), "DENY");
      assert.equal(ok(await owner("DELETE", `${base}/previews/${row.token}`)).state, "down");
      assert.equal((await fetch(row.url)).status, 410);
    } finally {
      for (const kid of kids) kid.kill();
      writeFileSync(envFile, `PREVIEW_OWNER_URL=${hostBase}\nPREVIEW_OWNER_TOKEN=${OWNER_TOKEN}\nPREVIEW_PUBLIC=${PUBLIC}\n`, { mode: 0o600 });
    }
  });
