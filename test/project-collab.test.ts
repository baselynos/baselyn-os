import assert from "node:assert/strict";
import { execFile, spawn, type ChildProcess } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, linkSync, mkdirSync, readFileSync, readdirSync, renameSync, rmSync, statSync, symlinkSync, writeFileSync } from "node:fs";
import { request } from "node:http";
import { join } from "node:path";
import { createInterface } from "node:readline";
import { after, before, test } from "node:test";
import { promisify } from "node:util";
import { AGENT_KEY, TOKEN, client, configure, sandbox, sandboxEnv, start, stop, type Box } from "./helpers.ts";

const OWNER = "/os/api/projects/alpha";
const AGENT = "/os/api/agent/projects/alpha";
const BRIDGE = "/os/api/bridge/v1";
const FILE_NAME = "Team plan #1.txt";
const FILE_TEXT = "A file for the team.";
const VIEWER_TOKEN = "viewer-" + "v".repeat(30);
const linkInput = { title: "Review the design", url: "https://example.test/design", kind: "design" };
const items = [{ id: "launch", title: "Open the app", mustPass: true }, { id: "load", title: "Load documents" }];
const sharedCheck = { title: "Alpha smoke test", build: "Build 1", items };
const privateCheck = { ...sharedCheck, id: "beta-check", title: "Beta internal check", project: "beta" };
const SCRIPT = join(import.meta.dirname, "..", "scripts");

let box: Box, srv: ChildProcess, owner: ReturnType<typeof client>, projects: string;
const team = { BWOS_USERS: `test-viewer:viewer:${VIEWER_TOKEN}` };

before(async () => {
  box = await sandbox();
  projects = join(box.dir, "Projects");
  for (const name of ["Alpha", "Beta"]) {
    for (const folder of ["Shared", "Chats", "Docs", "Files"]) mkdirSync(join(projects, name, folder), { recursive: true });
  }
  const alpha = join(projects, "Alpha"), beta = join(projects, "Beta");
  writeFileSync(join(alpha, "project.json"), JSON.stringify({
    name: "Alpha & <Partners>", notes: "Project brief <script>alert(\"brief\")</script>", contact: "Private contact",
  }));
  writeFileSync(join(alpha, "Shared", FILE_NAME), FILE_TEXT);
  writeFileSync(join(alpha, "Shared", "page.html"), "<script>alert('download')</script>");
  writeFileSync(join(alpha, "Shared", ".hidden"), "Hidden file");
  writeFileSync(join(alpha, "Chats", "private.txt"), "Private Alpha chats");
  writeFileSync(join(beta, "Shared", "beta.txt"), "Private Beta file");
  mkdirSync(join(alpha, "Shared", "nested"));
  symlinkSync(join(alpha, "Chats", "private.txt"), join(alpha, "Shared", "chat-alias.txt"));
  symlinkSync(join(beta, "Shared", "beta.txt"), join(alpha, "Shared", "beta-alias.txt"));
  symlinkSync(join(alpha, "Shared", FILE_NAME), join(alpha, "Shared", "internal-alias.txt"));
  linkSync(join(alpha, "Chats", "private.txt"), join(alpha, "Shared", "chat-hardlink.txt"));
  const other = join(box.dir, "Other Projects");
  mkdirSync(join(other, "Alpha", "Shared"), { recursive: true });
  writeFileSync(join(other, "Alpha", "project.json"), JSON.stringify({ name: "Different Alpha project" }));
  writeFileSync(join(other, "Alpha", "Shared", "other.txt"), "Another project’s shared file");
  configure(box, (c) => {
    c.projects = { roots: [{ path: projects, kind: "mine" }, { path: other, kind: "client" }] };
  });
  const data = join(box.dir, "data"), at = "2026-12-04T00:00:00.000Z";
  mkdirSync(data);
  writeFileSync(join(data, "project-checks.json"), JSON.stringify([{
    id: "alpha-legacy", project: "alpha", title: "Existing Alpha checklist", build: "", summary: "", notes: [],
    items: [{ id: "old", title: "Existing check", group: "General", state: "pass", note: "", updatedAt: at, updatedBy: "owner" }],
    status: "open", createdAt: at, createdBy: "mira", updatedAt: at, updatedBy: "owner",
  }]));
  srv = await start(box, team);
  owner = client(box);
  const project = ok(await owner.get(OWNER)).project;
  assert.equal(project.jsonError, null);
  assert.equal(project.name, "Alpha & <Partners>");
});
after(async () => {
  if (srv) await stop(srv);
  if (box) rmSync(box.dir, { recursive: true, force: true });
});

async function call(method: string, path: string, { key, cookie, body }: { key?: string; cookie?: string; body?: unknown } = {}) {
  const res = await fetch(box.base + path, {
    method, redirect: "manual", headers: {
      ...(key && { authorization: `Bearer ${key}` }), ...(cookie && { cookie: `bwos=${cookie}` }),
      ...(body !== undefined && { "content-type": "application/json" }),
    },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const raw = await res.text();
  return { status: res.status, data: res.headers.get("content-type")?.includes("application/json") ? JSON.parse(raw) : raw, headers: res.headers };
}
const agent = (method: string, path: string, body?: unknown) => call(method, path, { key: AGENT_KEY, body });
const bridge = (key: string, method: string, path: string, body?: unknown) => call(method, BRIDGE + path, { key, body });
function ok(r: { status: number; data: any }) {
  assert.equal(r.status, 200, r.status === 200 ? undefined : JSON.stringify(r.data).slice(0, 300));
  return r.data;
}
const mint = async (label: string, role: "viewer" | "collaborator", project = OWNER) =>
  ok(await owner.post(project + "/bridge-keys", { label, role }));

/** Compare the original fields while asserting the agent's additive attribution separately. */
// The provenance a bridge read adds (who wrote it, who last edited it, who made it): checked by name where it matters.
function withoutSource({ source: _source, lastEditor: _editor, noteSource: _note, creator: _creator, priorSource: _prior, ...item }: Record<string, unknown>) {
  return item;
}

test("owners and their agents pin public web addresses, list them per project, and only owners remove them", async () => {
  const link = ok(await owner.post(OWNER + "/links", linkInput));
  assert.equal(link.project, "alpha");
  assert.equal(link.kind, "design");
  assert.equal(link.createdBy, "Bruce");
  for (const url of ["javascript:alert(1)", "data:text/html,<b>x</b>", "file:///tmp/x", "//example.test", "java\tscript:alert(1)", "https://a:b@example.test"]) {
    assert.equal((await owner.post(OWNER + "/links", { ...linkInput, url })).status, 400, url);
  }
  assert.equal((await agent("POST", AGENT + "/links", { ...linkInput, url: "javascript:alert(1)" })).status, 400);
  const artifact = ok(await agent("POST", "/os/api/agent/projects/Alpha%20%26%20%3CPartners%3E/links",
    { title: "Claude proof", url: "https://claude.ai/public/artifacts/test", kind: "artifact", note: "For review.", project: "beta" }));
  assert.equal(artifact.createdBy, "mira");
  assert.equal(artifact.project, "alpha");
  const listed = ok(await agent("GET", AGENT + "/links")).links;
  assert.deepEqual(listed.map((row: any) => row.source.kind), ["crew", "owner"]);
  assert.deepEqual(listed.map(withoutSource), [artifact, link]);
  assert.deepEqual(ok(await owner.get(OWNER + "/collab")).links, [artifact, link]);
  assert.deepEqual(ok(await agent("GET", "/os/api/agent/projects/beta/links")).links, []);
  assert.equal((await owner.del("/os/api/projects/beta/links/" + link.id)).status, 404);
  assert.equal((await agent("DELETE", AGENT + "/links/" + link.id)).status, 404);
  assert.equal((await agent("DELETE", OWNER + "/links/" + link.id)).status, 403);
  ok(await owner.del(OWNER + "/links/" + link.id));
  assert.deepEqual(ok(await owner.get(OWNER + "/collab")).links, [artifact]);
});

test("shared task lifecycle, assignee isolation, validation, and concurrent different-field saves", async () => {
  const task = ok(await owner.post(OWNER + "/tasks", { title: "Review on a phone", priority: "high" }));
  const path = OWNER + "/tasks/" + task.id, agentPath = AGENT + "/tasks/" + task.id;
  assert.deepEqual([task.status, task.assignee, task.priority], ["open", null, "high"]);
  const mine = ok(await agent("POST", AGENT + "/tasks", { title: "Review on a laptop", createdBy: "Bruce", status: "done" }));
  assert.equal(mine.status, "open");
  assert.equal(mine.createdBy, "mira");
  assert.equal((await agent("PATCH", agentPath, { assignee: "Bruce" })).status, 403);
  assert.equal((await agent("PATCH", agentPath, { status: "ready" })).status, 400);
  assert.equal((await owner.patch("/os/api/projects/beta/tasks/" + task.id, { note: "Different project" })).status, 404);
  assert.equal(ok(await agent("PATCH", agentPath, { status: "claimed" })).assignee, "mira");
  assert.equal(ok(await agent("PATCH", agentPath, { status: "open" })).assignee, null);
  const [assigned, memo] = await Promise.all([
    owner.patch(path, { assignee: "Robin" }), owner.patch(path, { note: "Check the narrow layout." }),
  ]);
  ok(assigned); ok(memo);
  const saved = ok(await agent("GET", AGENT + "/tasks")).tasks.find((row: any) => row.id === task.id);
  assert.deepEqual([saved.status, saved.assignee, saved.note], ["claimed", "Robin", "Check the narrow layout."]);
  assert.equal((await agent("PATCH", agentPath, { status: "done" })).status, 409);
  assert.equal(ok(await owner.patch(path, { status: "done" })).assignee, "Robin");
  assert.equal(ok(await owner.patch(path, { status: "open" })).assignee, null);
  assert.equal((await agent("DELETE", agentPath)).status, 404);
  ok(await owner.del(path));
  assert.equal((await owner.patch(path, { status: "done" })).status, 404);
  assert.deepEqual(ok(await agent("GET", AGENT + "/tasks")).tasks.map(withoutSource), [mine]);
});

test("only the owner can manage sharing and keys, which are stored private and revealed once", async () => {
  for (const [method, path, body] of [
    ["GET", "/collab"], ["GET", "/share-bundle"], ["POST", "/bridge-keys", { label: "No", role: "viewer" }],
    ["PUT", "/share", { enabled: true }], ["DELETE", "/bridge-keys/any"],
  ] as const) {
    assert.equal((await call(method, OWNER + path, { body, cookie: VIEWER_TOKEN })).status, 403);
    assert.equal((await agent(method, OWNER + path, body)).status, 403);
    assert.equal((await call(method, OWNER + path, { body, key: AGENT_KEY, cookie: TOKEN })).status, 403);
    assert.equal((await agent(method, AGENT + path, body)).status, 404);
  }
  assert.equal((await owner.raw("PUT", OWNER + "/share", { enabled: true }, { origin: "https://somewhere.test" })).status, 403);
  const created = await owner.post(OWNER + "/bridge-keys", { label: "Read-only reviewer", role: "viewer" });
  assert.equal(created.headers.get("cache-control"), "no-store");
  const { key, record } = ok(created);
  assert.match(key, /^bwp_[a-f0-9]{32}$/);
  assert.equal(record.lastUsedAt, null);
  assert.equal(record.tokenHash, undefined);
  assert.equal(record.token, undefined);
  assert.equal(record.tokenPrefix, key.slice(0, 8));
  assert.equal(record.project, "alpha");
  const dataDir = join(box.dir, "data"), file = join(dataDir, "project-collab.json"), raw = readFileSync(file, "utf8");
  const hash = createHash("sha256").update(key).digest("hex");
  assert.ok(raw.includes(hash));
  assert.ok(!raw.includes(key));
  assert.equal(statSync(file).mode & 0o777, 0o600);
  assert.ok(!readdirSync(dataDir).some((name) => name.startsWith("project-collab.json.")));
  const info = ok(await owner.get(OWNER + "/collab"));
  assert.ok(!JSON.stringify(info).includes(hash));
  assert.ok(!JSON.stringify(info).includes(key));
  assert.deepEqual(info.bridgeKeys, [record]);
  assert.deepEqual(ok(await owner.get("/os/api/projects/beta/collab")).bridgeKeys, []);
  assert.equal((await owner.del("/os/api/projects/beta/bridge-keys/" + record.id)).status, 404);

  for (const path of ["/os/api/health", "/os/api/projects", OWNER + "/collab", "/os/api/agent/actions", "/os/api/jot", "/os/api/checks", "/os/api/worker/jobs"]) {
    assert.equal((await call("GET", path, { key })).status, 403, path);
    assert.equal((await call("GET", path, { key, cookie: TOKEN })).status, 403, path);
  }
  assert.equal((await call("PUT", OWNER + "/share", { key, cookie: TOKEN, body: { enabled: true } })).status, 403);
  assert.equal((await call("GET", BRIDGE + "/project", { cookie: TOKEN })).status, 401);
  assert.equal((await bridge(AGENT_KEY, "GET", "/project")).status, 401);
  const overview = ok(await bridge(key, "GET", "/project"));
  assert.equal(overview.name, "Alpha & <Partners>");
  assert.ok(overview.checks.some((run: any) => run.id === "alpha-legacy"), "legacy checks are available within their original project");
  assert.ok(ok(await owner.get(OWNER + "/collab")).bridgeKeys[0].lastUsedAt);
  for (const [method, path] of [["POST", "/tasks"], ["PATCH", "/tasks/any"], ["POST", "/links"], ["POST", "/checks"]]) {
    const denied = await bridge(key, method, path, {});
    assert.equal(denied.status, 403);
    assert.match(denied.data.error, /collaborator access/);
  }
  ok(await owner.del(OWNER + "/bridge-keys/" + record.id));
  const revoked = await bridge(key, "GET", "/project");
  assert.equal(revoked.status, 401);
  assert.match(revoked.data.error, /revoked/);
});

test("collaborators can add links, claim tasks, and push checks while their project stays fixed", async () => {
  const { key } = await mint("Robin", "collaborator");
  const betaTask = ok(await owner.post("/os/api/projects/beta/tasks", { title: "Beta is private" }));
  ok(await agent("POST", "/os/api/agent/checks", privateCheck));
  const task = ok(await bridge(key, "POST", "/tasks", { title: "Take the handoff", project: "beta", createdBy: "Someone else" }));
  assert.deepEqual([task.project, task.createdBy], ["alpha", "Robin"]);
  assert.equal((await bridge(key, "PATCH", "/tasks/" + betaTask.id, { status: "done" })).status, 404);
  const claimed = ok(await bridge(key, "PATCH", "/tasks/" + task.id, { status: "claimed", note: "I’ll take it." }));
  assert.deepEqual([claimed.status, claimed.assignee, claimed.updatedBy], ["claimed", "Robin", "Robin"]);
  assert.equal((await bridge(key, "PATCH", "/tasks/" + task.id, { assignee: "Bruce" })).status, 403);
  assert.equal(ok(await bridge(key, "PATCH", "/tasks/" + task.id, { status: "done" })).status, "done");
  assert.equal(ok(await bridge(key, "PATCH", "/tasks/" + task.id, { status: "open" })).assignee, null);
  const pinned = ok(await bridge(key, "POST", "/links", { ...linkInput, project: "beta", createdBy: "Bruce" }));
  assert.deepEqual([pinned.project, pinned.createdBy], ["alpha", "Robin"]);
  assert.equal((await bridge(key, "POST", "/bridge-keys", { label: "Someone else", role: "viewer" })).status, 404);
  assert.equal((await bridge(key, "PUT", "/share", { enabled: true })).status, 404);

  const run = ok(await bridge(key, "POST", "/checks?project=beta", { ...sharedCheck, project: "beta" }));
  assert.deepEqual([run.project, run.createdBy], ["alpha", "Robin"]);
  assert.equal((await bridge(key, "GET", "/checks/beta-check")).status, 404);
  assert.equal((await bridge(key, "POST", "/checks", { ...sharedCheck, id: "beta-check" })).status, 404);
  assert.equal((await bridge(key, "POST", "/checks", { ...sharedCheck, id: "unknown-check" })).status, 404);
  assert.deepEqual(ok(await owner.get("/os/api/checks/beta-check")).title, privateCheck.title);
  const checked = ok(await owner.patch(`/os/api/checks/${run.id}/items/launch`, { state: "pass", note: "Bruce verified this." }));
  const updated = ok(await bridge(key, "POST", "/checks", { ...sharedCheck, id: run.id, items: [items[1]] }));
  assert.equal(updated.id, run.id);
  assert.deepEqual(updated.items.find((item: any) => item.id === "launch"), checked.items[0]);
  const detail = ok(await bridge(key, "GET", "/checks/" + run.id));
  assert.equal(detail.source.name, "Robin");
  assert.equal(detail.creator.name, "Robin");
  assert.equal(detail.creator.outside, true);
  assert.deepEqual(withoutSource(detail), withoutSource(updated));
  const checks = ok(await bridge(key, "GET", "/checks?project=beta")).runs;
  assert.equal(checks.find((r: any) => r.id === run.id).counts.passed, 1);
  assert.ok(checks.every((r: any) => !("items" in r) && !("projectPath" in r) && r.id !== "beta-check"));
  assert.deepEqual(ok(await bridge(key, "GET", "/project?project=beta")).checks, checks);
  assert.equal(ok(await owner.get(OWNER + "/collab")).share, null);
});

test("revoking a bridge key also stops a write whose request body is still arriving", async () => {
  const { key, record } = await mint("Slow client", "collaborator");
  const payload = JSON.stringify({ title: "A revoked request must never add this" });
  const response = Promise.withResolvers<number>();
  const req = request(box.base + BRIDGE + "/tasks", { method: "POST", headers: {
    authorization: `Bearer ${key}`, "content-type": "application/json", "content-length": Buffer.byteLength(payload),
  } }, (res) => { res.resume(); response.resolve(res.statusCode!); });
  req.on("error", response.reject);
  req.flushHeaders();
  ok(await owner.del(OWNER + "/bridge-keys/" + record.id));
  req.end(payload);
  assert.equal(await response.promise, 401);
  assert.ok(!ok(await owner.get(OWNER + "/collab")).tasks.some((task: any) => task.title.includes("revoked request")));
});

test("shared file requests only open plain files directly in Shared, with attachment headers", async () => {
  const { key } = await mint("File reviewer", "viewer");
  const { sharedFiles } = ok(await bridge(key, "GET", "/project"));
  assert.deepEqual(sharedFiles.map((f: any) => f.name), ["page.html", FILE_NAME]);
  assert.equal(sharedFiles.find((f: any) => f.name === FILE_NAME).size, Buffer.byteLength(FILE_TEXT));
  const good = await bridge(key, "GET", "/files/" + encodeURIComponent(FILE_NAME));
  assert.equal(ok(good), FILE_TEXT);
  assert.match(good.headers.get("content-disposition") ?? "", /attachment.*Team%20plan%20%231\.txt/);
  assert.equal(good.headers.get("x-content-type-options"), "nosniff");
  assert.equal((await bridge(key, "HEAD", "/files/page.html")).data, "");
  assert.equal((await bridge(key, "GET", "/files/page.html")).headers.get("content-type"), "application/octet-stream");
  for (const name of ["chat-alias.txt", "beta-alias.txt", "internal-alias.txt", "chat-hardlink.txt", ".hidden", "nested", "beta.txt",
    "..%2FChats%2Fprivate.txt", "..%5CChats%5Cprivate.txt", "%2Fprivate.txt", "%00", "%252e%252e%2Fprivate.txt"]) {
    assert.equal((await bridge(key, "GET", "/files/" + name)).status, 404, name);
  }
  const response = await new Promise<number>((resolve, reject) => {
    const req = request(new URL(box.base), { path: BRIDGE + "/files/%2e%2e/project", headers: { authorization: `Bearer ${key}` } },
      (res) => { res.resume(); resolve(res.statusCode!); });
    req.on("error", reject);
    req.end();
  });
  assert.equal(response, 400);

  const shared = join(projects, "Alpha", "Shared"), backup = shared + "-backup";
  renameSync(shared, backup);
  try {
    symlinkSync(join(projects, "Beta", "Shared"), shared);
    assert.deepEqual(ok(await bridge(key, "GET", "/project")).sharedFiles, []);
    assert.equal((await bridge(key, "GET", "/files/beta.txt")).status, 404);
  } finally {
    rmSync(shared, { force: true });
    renameSync(backup, shared);
  }
});

test("public viewer and bundle use a narrow, escaped payload; hide sections and retire old links immediately", async () => {
  const xss = '<img src=x onerror="alert(1)">';
  ok(await owner.post(OWNER + "/links", { title: xss, url: "https://example.test/?one=1&two=2", note: "<svg onload=alert(1)>", kind: "preview" }));
  const open = ok(await owner.post(OWNER + "/tasks", { title: "Show collaborators the build", note: "<script>task</script>" }));
  ok(await owner.patch(OWNER + "/tasks/" + open.id, { assignee: "Joel" }));
  ok(await owner.post("/os/api/jot", { kind: "note", text: "Private owner jot marker", project: "alpha" }));
  assert.equal((await call("GET", "/share/p/" + "0".repeat(32))).status, 404);
  const share = ok(await owner.put(OWNER + "/share", { enabled: true }));
  assert.match(share.token, /^[a-f0-9]{32}$/);
  const path = "/share/p/" + share.token;
  const page = await call("GET", path);
  const html: string = ok(page);
  assert.equal(page.headers.get("x-robots-tag"), "noindex, nofollow");
  assert.equal(page.headers.get("referrer-policy"), "same-origin");
  assert.match(page.headers.get("cache-control") ?? "", /no-store/);
  const style = html.match(/<style>([\s\S]*?)<\/style>/)?.[1];
  assert.ok(style);
  const csp = page.headers.get("content-security-policy");
  assert.ok(csp?.includes("default-src 'none'"));
  assert.ok(csp.includes("sha256-" + createHash("sha256").update(style).digest("base64")));
  assert.match(html, /Alpha &amp; &lt;Partners&gt;/);
  assert.match(html, /Project brief &lt;script&gt;/);
  assert.match(html, /&lt;img src=x onerror=&quot;alert\(1\)&quot;&gt;/);
  assert.match(html, /\?one=1&amp;two=2/);
  assert.match(html, /&lt;script&gt;task&lt;\/script&gt;/);
  assert.match(html, /Project Tasks/);
  assert.match(html, /Joel/);
  assert.match(html, /<span class="meter" role="img" aria-label="\d+ passed, \d+ failed, \d+ left">/);
  for (const privateText of ["<script>", "<img ", "Private contact", "Private Alpha chats", "Private owner jot marker", privateCheck.title, projects, "chat-alias.txt"]) {
    assert.ok(!html.includes(privateText), privateText);
  }
  // an expanded build check shows each check's result and note (Pass / Fail / Left)
  const smoke = html.slice(html.indexOf("Alpha smoke test"));
  assert.match(smoke.slice(0, smoke.indexOf("</details>")), /badge pass">Pass<\/span><span>Open the app[\s\S]*Bruce verified this\./);
  const dl = path + "/files/" + encodeURIComponent(FILE_NAME);
  assert.equal(ok(await call("GET", dl)), FILE_TEXT);
  assert.equal((await call("GET", path + "/files/chat-alias.txt")).status, 404);
  assert.equal((await call("GET", path + "/files/..%2FChats%2Fprivate.txt")).status, 404);
  assert.equal((await call("POST", path, { body: {} })).status, 405);

  const bundle = ok(await owner.get(OWNER + "/share-bundle"));
  assert.deepEqual(Object.keys(bundle.payload).sort(), ["checks", "links", "project", "sharedFiles", "tasks"]);
  assert.equal(bundle.payload.sharedFiles.find((f: any) => f.name === FILE_NAME).href, "./files/" + encodeURIComponent(FILE_NAME));
  assert.ok(bundle.html.includes("./files/" + encodeURIComponent(FILE_NAME)));
  assert.ok(!JSON.stringify(bundle).includes(share.token));
  assert.ok(!JSON.stringify(bundle).includes(projects));
  assert.equal(bundle.headers["x-robots-tag"], "noindex, nofollow");

  const hidden = ok(await owner.put(OWNER + "/share", { enabled: true, showLinks: false, showTasks: false, showFiles: false, showChecks: false }));
  assert.equal(hidden.token, share.token);
  const minimal = ok(await call("GET", path));
  for (const section of ["Pinned Artifacts", "Project Tasks", "Shared Files", "Build Checks"]) assert.ok(!minimal.includes(section), section);
  assert.equal((await call("GET", dl)).status, 404);

  const replacement = ok(await owner.put(OWNER + "/share", { enabled: true, rotate: true, showFiles: true }));
  assert.notEqual(replacement.token, share.token);
  assert.equal((await call("GET", dl)).status, 410);
  assert.equal((await call("GET", path)).status, 410);
  const replacementPath = "/share/p/" + replacement.token;
  assert.equal((await call("GET", replacementPath)).status, 200);
  ok(await owner.put(OWNER + "/share", { enabled: false }));
  const gone = await call("GET", replacementPath);
  assert.equal(gone.status, 410);
  assert.equal(gone.headers.get("x-robots-tag"), "noindex, nofollow");
  assert.equal((await call("GET", replacementPath + "/files/" + encodeURIComponent(FILE_NAME))).status, 410);
  const reenabled = ok(await owner.put(OWNER + "/share", { enabled: true }));
  assert.notEqual(reenabled.token, replacement.token);
  assert.equal((await call("GET", replacementPath)).status, 410);
});

test("Bruce's agents discover all five actions and can call a nested action through bwos", async () => {
  const actions = ok(await agent("GET", "/os/api/agent/actions")).actions.filter((a: any) => /^projects\.(links|tasks)\./.test(a.name));
  assert.deepEqual(actions.map((a: any) => a.name), [
    "projects.links.list", "projects.links.add", "projects.tasks.list", "projects.tasks.add", "projects.tasks.update",
  ]);
  const { stdout } = await promisify(execFile)(process.execPath,
    [join(SCRIPT, "bwos.mjs"), "projects", "tasks.add", "Alpha & <Partners>", "--title", "Check the handoff"],
    { env: { ...sandboxEnv(box), BWOS_URL: box.base, BWOS_AGENT: "mira", BWOS_AGENT_KEY: AGENT_KEY } });
  const task = JSON.parse(stdout);
  assert.deepEqual([task.project, task.title, task.createdBy], ["alpha", "Check the handoff", "mira"]);
});

async function withMcp(key: string, run: (rpc: (method: string, params?: object) => Promise<any>) => Promise<void>, base = box.base) {
  const mcp = spawn(process.execPath, [join(SCRIPT, "bwos-project-mcp.mjs")], {
    env: { ...sandboxEnv(box), BWOS_BRIDGE_URL: base, BWOS_BRIDGE_KEY: key }, stdio: ["pipe", "pipe", "ignore"],
  });
  const closed = new Promise<void>((resolve) => mcp.once("close", () => resolve()));
  const lines = createInterface({ input: mcp.stdout }), replies = lines[Symbol.asyncIterator]();
  let id = 0;
  try {
    await run(async (method, params = {}) => {
      mcp.stdin.write(JSON.stringify({ jsonrpc: "2.0", id: ++id, method, params }) + "\n");
      const line = await replies.next();
      assert.equal(line.done, false);
      const reply = JSON.parse(line.value);
      assert.equal(reply.jsonrpc, "2.0");
      assert.equal(reply.id, id);
      assert.equal(reply.error, undefined);
      return reply.result;
    });
  } finally {
    lines.close();
    mcp.kill();
    await closed;
  }
}

test("standalone MCP initializes over stdio, lists its nineteen tools, and makes real scoped calls", { timeout: 12_000 }, async () => {
  const { key } = await mint("Joel", "collaborator");
  await withMcp(key, async (rpc) => {
    const init = await rpc("initialize", { protocolVersion: "2025-06-18", capabilities: {}, clientInfo: { name: "test", version: "1" } });
    assert.equal(init.serverInfo.name, "bwos-project-mcp");
    assert.equal(init.protocolVersion, "2025-06-18");
    assert.deepEqual((await rpc("tools/list")).tools.map((t: any) => t.name), [
      "project_overview", "project_tasks_list", "project_task_add", "project_task_update", "project_task_poke",
      "project_links_list", "project_link_add", "project_checks_list", "project_checks_get", "project_checks_push",
      "get_handoff", "list_decisions", "add_decision", "list_activity", "list_comments", "add_comment", "list_pings", "ping", "list_shared_files",
    ]);
    const tool = async (name: string, args: object = {}) => {
      const result = await rpc("tools/call", { name, arguments: args });
      assert.equal(result.isError, false, result.content[0].text);
      return JSON.parse(result.content[0].text);
    };
    assert.equal((await tool("project_overview")).name, "Alpha & <Partners>");
    const task = await tool("project_task_add", { title: "MCP handoff", project: "beta" });
    const claimed = await tool("project_task_update", { taskId: task.id, status: "claimed", note: "Ready for review." });
    assert.equal(claimed.assignee, "Joel");
    const listed = (await tool("project_tasks_list")).tasks.find((r: any) => r.id === task.id);
    assert.equal(listed.source.role, "Collaborator");
    assert.equal(listed.noteSource.name, "Joel");
    assert.equal(listed.creator.name, "Joel");
    assert.deepEqual(withoutSource(listed), withoutSource(claimed));
    assert.deepEqual(Object.keys(await tool("project_task_poke", { taskId: task.id, message: "I can do this today." })).sort(), ["at", "seen"]);
    const link = await tool("project_link_add", { ...linkInput, title: "MCP design" });
    assert.deepEqual(withoutSource((await tool("project_links_list")).links.find((r: any) => r.id === link.id)), link);
    const run = await tool("project_checks_push", { title: "MCP build", items });
    assert.ok((await tool("project_checks_list")).runs.some((r: any) => r.id === run.id));
    assert.deepEqual(withoutSource(await tool("project_checks_get", { runId: run.id })), run);
  });
});

test("standalone MCP gives useful viewer, revoked and unreachable errors", { timeout: 12_000 }, async () => {
  const { key, record } = await mint("MCP viewer", "viewer");
  const read = (rpc: Parameters<Parameters<typeof withMcp>[1]>[0]) => rpc("tools/call", { name: "project_overview" });
  await withMcp(key, async (rpc) => {
    assert.equal((await read(rpc)).isError, false);
    const r = await rpc("tools/call", { name: "project_task_add", arguments: { title: "Viewer write" } });
    assert.equal(r.isError, true);
    assert.match(r.content[0].text, /collaborator access/);
    ok(await owner.del(OWNER + "/bridge-keys/" + record.id));
    const revoked = await read(rpc);
    assert.equal(revoked.isError, true);
    assert.match(revoked.content[0].text, /revoked/);
  });
  await withMcp(key, async (rpc) => {
    const disconnected = await read(rpc);
    assert.equal(disconnected.isError, true);
    assert.match(disconnected.content[0].text, /reach the project/);
  }, "http://127.0.0.1:9");
});

// ── Shared Projects v2: previews, the share page's collaborators, folders, the AI handoff, decisions and activity ──
let shareToken = "", robinCookie = "";
const sharePage = () => "/share/p/" + shareToken;
const PIN = "harbor-4821";
const execFileP = promisify(execFile);
const agentEnv = () => ({ env: { ...sandboxEnv(box), BWOS_URL: box.base, BWOS_AGENT: "mira", BWOS_AGENT_KEY: AGENT_KEY } });

async function getPage(path: string, cookie = "") {
  const res = await fetch(box.base + path, { redirect: "manual", headers: cookie ? { cookie } : {} });
  return { status: res.status, html: await res.text(), headers: res.headers };
}
async function postForm(path: string, fields: Record<string, string>, cookie = "", headers: Record<string, string> = {}) {
  const res = await fetch(box.base + path, {
    method: "POST", redirect: "manual", body: new URLSearchParams(fields).toString(),
    // what a browser sends with a form from the page itself (server/project-collab.ts sameOrigin)
    headers: { "content-type": "application/x-www-form-urlencoded", "sec-fetch-site": "same-origin", ...(cookie && { cookie }), ...headers },
  });
  const setCookie = res.headers.get("set-cookie") ?? "";
  return { status: res.status, location: res.headers.get("location") ?? "", setCookie, cookie: setCookie.split(";")[0], html: await res.text() };
}
async function postFile(path: string, name: string, data: string, cookie: string) {
  const form = new FormData();
  form.append("file", new Blob([data]), name);
  const res = await fetch(box.base + path, { method: "POST", redirect: "manual", headers: { cookie, "sec-fetch-site": "same-origin" }, body: form });
  return { status: res.status, location: res.headers.get("location") ?? "", html: await res.text() };
}
async function signIn(name: string, pin: string, page = sharePage()) {
  const r = await postForm(page + "/sign-in", { name, pin });
  assert.equal(r.status, 303, r.html.slice(0, 300));
  return r.cookie;
}
const smokeRun = async () => ok(await owner.get("/os/api/checks?project=alpha")).runs.find((r: any) => r.title === sharedCheck.title);

test("shared files open in place: images, video, sound and PDFs sandboxed, AI-made pages sealed off, everything else a download", async () => {
  const shared = join(projects, "Alpha", "Shared");
  writeFileSync(join(shared, "calc.html"), "<!doctype html><button onclick=\"fetch('/os/api/projects')\">Add</button>");
  writeFileSync(join(shared, "photo.png"), Buffer.from([0x89, 0x50, 0x4e, 0x47, 1, 2, 3, 4]));
  writeFileSync(join(shared, "clip.mp4"), Buffer.alloc(1000, 7));
  writeFileSync(join(shared, "sheet.pdf"), "%PDF-1.4 test");
  const share = ok(await owner.put(OWNER + "/share", { enabled: true, showFiles: true, showLinks: true, showTasks: true, showChecks: true }));
  shareToken = share.token;
  const page = await getPage(sharePage());
  assert.equal(page.status, 200);
  assert.match(page.html, new RegExp(`href="${sharePage()}/view/calc\\.html"`));
  assert.match(page.html, /Interactive Page/);
  assert.ok(!page.html.includes("<script") && !page.html.includes("<iframe"));

  const view = await getPage(sharePage() + "/view/calc.html");
  assert.equal(view.status, 200);
  assert.match(view.html, /<iframe src="[^"]+\/raw\/calc\.html" title="calc\.html" sandbox="allow-scripts allow-forms"/);
  assert.ok(!view.html.includes("allow-same-origin"));
  assert.match(view.headers.get("content-security-policy") ?? "", /frame-src 'self'/);
  assert.match(view.html, /\/files\/calc\.html" download>Download/);
  for (const raw of [await call("GET", sharePage() + "/raw/calc.html"), await owner.get(OWNER + "/shared-file?path=Shared%2Fcalc.html&inline=1")]) {
    assert.equal(raw.status, 200);
    assert.equal(raw.headers.get("content-type"), "text/html; charset=utf-8");
    const csp = raw.headers.get("content-security-policy") ?? "";
    assert.match(csp, /^sandbox allow-scripts allow-forms;/);
    assert.ok(!csp.includes("allow-same-origin"));
    for (const rule of ["default-src 'none'", "script-src 'unsafe-inline'", "connect-src 'none'", "form-action 'none'", "base-uri 'none'", "img-src data: blob:"]) {
      assert.ok(csp.includes(rule), rule);
    }
    assert.match(raw.headers.get("content-disposition") ?? "", /^inline/);
    assert.equal(raw.headers.get("x-content-type-options"), "nosniff");
  }
  const image = await call("GET", sharePage() + "/raw/photo.png");
  assert.equal(image.headers.get("content-type"), "image/png");
  assert.match(image.headers.get("content-security-policy") ?? "", /^sandbox; default-src 'none'/);
  const part = await fetch(box.base + sharePage() + "/raw/clip.mp4", { headers: { range: "bytes=10-19" } });
  assert.equal(part.status, 206);
  assert.equal(part.headers.get("content-range"), "bytes 10-19/1000");
  assert.equal((await part.arrayBuffer()).byteLength, 10);
  assert.equal((await call("GET", sharePage() + "/raw/sheet.pdf")).headers.get("content-type"), "application/pdf");
  assert.match((await getPage(sharePage() + "/view/clip.mp4")).html, /<video controls preload="metadata" playsinline src="[^"]+\/raw\/clip\.mp4"/);
  assert.match((await getPage(sharePage() + "/view/photo.png")).html, /<img src="[^"]+\/raw\/photo\.png" alt="photo\.png">/);

  const download = await call("GET", sharePage() + "/files/calc.html");
  assert.equal(download.headers.get("content-type"), "application/octet-stream");
  assert.match(download.headers.get("content-disposition") ?? "", /^attachment/);
  for (const path of ["/raw/" + encodeURIComponent(FILE_NAME), "/view/" + encodeURIComponent(FILE_NAME), "/raw/chat-alias.txt", "/view/chat-hardlink.txt",
    "/raw/Chats%2Fprivate.txt", "/raw/..%2FChats%2Fprivate.txt", "/raw/.hidden"]) {
    assert.equal((await call("GET", sharePage() + path)).status, 404, path);
  }
  assert.equal((await owner.get(OWNER + "/shared-file?path=Chats%2Fprivate.txt")).status, 404);
  assert.equal((await owner.get(OWNER + "/shared-file?path=Shared%2Fchat-alias.txt&inline=1")).status, 404);
  assert.equal((await agent("GET", OWNER + "/shared-file?path=Shared%2Fcalc.html&inline=1")).status, 403);
  assert.equal((await call("GET", OWNER + "/shared-file?path=Shared%2Fcalc.html", { cookie: VIEWER_TOKEN })).status, 403);
});

test("the owner can give the share link an end date; once it passes, every route on the link answers 410 Gone", async () => {
  assert.equal((await owner.put(OWNER + "/share", { enabled: true, expiresAt: "2001-01-01T00:00:00.000Z" })).status, 400);
  assert.equal((await owner.put(OWNER + "/share", { enabled: true, expiresAt: "soon" })).status, 400);
  const later = new Date(Date.now() + 7 * 86_400_000).toISOString();
  const share = ok(await owner.put(OWNER + "/share", { enabled: true, expiresAt: later }));
  assert.deepEqual([share.expiresAt, share.token], [later, shareToken]);
  assert.equal((await getPage(sharePage())).status, 200);

  const file = join(box.dir, "data", "project-collab.json"), store = JSON.parse(readFileSync(file, "utf8"));
  store.scopes.find((s: any) => s.share?.token === shareToken).share.expiresAt = new Date(Date.now() - 1_000).toISOString();
  writeFileSync(file, JSON.stringify(store));
  for (const path of ["", "/files/" + encodeURIComponent(FILE_NAME), "/view/calc.html", "/raw/calc.html"]) {
    const gone = await getPage(sharePage() + path);
    assert.equal(gone.status, 410, path);
    assert.match(gone.html, /This share link has expired\./);
    assert.equal(gone.headers.get("x-robots-tag"), "noindex, nofollow");
  }
  assert.equal((await postForm(sharePage() + "/sign-in", { name: "Robin", pin: "anything" })).status, 410);
  // an ended link brought back (its date cleared) is a new link: the old address stays gone (review round 2, T3)
  const reopened = ok(await owner.put(OWNER + "/share", { enabled: true, expiresAt: null }));
  assert.equal(reopened.expiresAt, null);
  assert.notEqual(reopened.token, shareToken);
  assert.equal((await getPage(sharePage())).status, 410);
  shareToken = reopened.token;
  assert.equal((await getPage(sharePage())).status, 200);
  assert.ok(ok(await owner.get(OWNER + "/collab")).activity.some((e: any) => e.text.startsWith("Bruce set the share link to end ")));
});

test("the collaborator PIN is kept only as a hash; signing in sets a cookie for this one link that nothing else accepts; wrong guesses are limited", async () => {
  assert.equal((await owner.put(OWNER + "/share", { enabled: true, collaboratorEnabled: true })).status, 400);
  assert.equal((await owner.put(OWNER + "/share", { enabled: true, pin: "12345" })).status, 400);
  assert.equal((await owner.put(OWNER + "/share", { enabled: true, pin: " padded-pin " })).status, 400);
  const share = ok(await owner.put(OWNER + "/share", { enabled: true, pin: PIN, collaboratorEnabled: true }));
  assert.deepEqual([share.hasPin, share.collaboratorEnabled], [true, true]);
  for (const field of ["pin", "secret", "pinVersion"]) assert.equal(share[field], undefined, field);
  const raw = readFileSync(join(box.dir, "data", "project-collab.json"), "utf8");
  assert.ok(!raw.includes(PIN));
  const stored = JSON.parse(raw).scopes.find((s: any) => s.share?.token === shareToken).share;
  assert.match(stored.pin.hash, /^[a-f0-9]{64}$/);
  assert.match(stored.pin.salt, /^[a-f0-9]{32}$/);
  const overview = JSON.stringify(ok(await owner.get(OWNER + "/collab")));
  assert.ok(!overview.includes(stored.pin.hash) && !overview.includes(stored.secret));

  const page = (await getPage(sharePage())).html;
  assert.match(page, /Collaborator Sign-In/);
  assert.ok(!page.includes("Signed in as"));
  const wrong = await postForm(sharePage() + "/sign-in", { name: "Robin", pin: "not-the-pin" });
  assert.equal(wrong.status, 401);
  assert.match(wrong.html, /That PIN didn’t match/);
  assert.equal(wrong.setCookie, "");
  assert.equal((await postForm(sharePage() + "/sign-in", { name: "Bruce", pin: PIN })).status, 400);
  assert.equal((await postForm(sharePage() + "/sign-in", { name: "Robin", pin: PIN }, "", { origin: "https://elsewhere.test" })).status, 403);
  const good = await postForm(sharePage() + "/sign-in", { name: "Robin", pin: PIN });
  assert.equal(good.status, 303);
  assert.equal(good.location, sharePage() + "?done=signed-in#top");
  assert.match(good.setCookie, new RegExp(`^bwos_share=[^;]+; HttpOnly; SameSite=Lax; Path=${sharePage()}; Max-Age=\\d+$`));
  robinCookie = good.cookie;
  const mine = await getPage(sharePage() + "?done=signed-in", robinCookie);
  assert.match(mine.html, /Signed in as <strong>Robin<\/strong>/);
  assert.match(mine.html, /You’re signed in as a collaborator\./);

  // the cookie opens nothing else: not the OS, not the bridge, not another project's link
  for (const cookie of [robinCookie, robinCookie.replace("bwos_share=", "bwos=")]) {
    for (const path of ["/os/api/projects", OWNER + "/collab", OWNER + "/handoff", "/os/api/checks", "/os/api/jot"]) {
      const r = await fetch(box.base + path, { headers: { cookie } });
      assert.ok([401, 403].includes(r.status), `${path} answered ${r.status}`);
    }
    assert.equal((await fetch(box.base + BRIDGE + "/project", { headers: { cookie } })).status, 401);
  }
  const beta = ok(await owner.put("/os/api/projects/beta/share", { enabled: true, pin: "beta-pin-77", collaboratorEnabled: true }));
  const betaPage = "/share/p/" + beta.token;
  assert.ok(!(await getPage(betaPage, robinCookie)).html.includes("Signed in as"));
  assert.equal((await postForm(betaPage + "/tasks", { title: "Crossed over" }, robinCookie)).status, 401);
  assert.ok(!ok(await owner.get("/os/api/projects/beta/collab")).tasks.some((t: any) => t.title === "Crossed over"));
  const forged = "bwos_share=" + Buffer.from(JSON.stringify({ n: "Joel", v: stored.pinVersion, e: Date.now() + 60_000 })).toString("base64url")
    + "." + robinCookie.split(".").at(-1);
  assert.equal((await postForm(sharePage() + "/tasks", { title: "Forged" }, forged)).status, 401);

  // five wrong PINs from one address shut that link's door, even for the right PIN, until the window ends
  for (let i = 0; i < 5; i++) assert.equal((await postForm(betaPage + "/sign-in", { name: "Guess", pin: "wrong-pin-" + i })).status, 401);
  const shut = await postForm(betaPage + "/sign-in", { name: "Guess", pin: "beta-pin-77" });
  assert.equal(shut.status, 429);
  assert.match(shut.html, /Too many wrong tries/);
  assert.equal(shut.setCookie, "");
  assert.equal((await postForm(sharePage() + "/sign-in", { name: "Robin", pin: PIN })).status, 303);
});

test("a signed-in collaborator adds, claims, finishes and reopens tasks, comments, and leaves tester notes beside the owner's results", async () => {
  const add = await postForm(sharePage() + "/tasks", { title: "Shoot the jobsite photos", note: "Front and side." }, robinCookie);
  assert.equal(add.status, 303);
  assert.equal(add.location, sharePage() + "?done=task-added#tasks");
  const find = async () => ok(await owner.get(OWNER + "/collab")).tasks.find((t: any) => t.title === "Shoot the jobsite photos");
  let task = await find();
  assert.deepEqual([task.createdBy, task.status, task.note], ["Robin", "open", "Front and side."]);
  const step = (action: string, extra: Record<string, string> = {}) => postForm(`${sharePage()}/tasks/${task.id}`, { action, ...extra }, robinCookie);
  assert.equal((await step("claim")).status, 303);
  assert.deepEqual([(await find()).status, (await find()).assignee], ["claimed", "Robin"]);
  assert.match((await getPage(sharePage(), robinCookie)).html, /value="done"><button>Mark Done/);
  assert.equal((await step("note", { note: "Two angles done." })).status, 303);
  assert.equal((await step("done")).status, 303);
  assert.equal((await find()).status, "done");
  assert.equal((await step("reopen")).status, 303);
  task = await find();
  assert.deepEqual([task.status, task.assignee, task.note], ["open", null, "Two angles done."]);
  assert.equal((await step("rename")).status, 400);
  ok(await owner.patch(OWNER + "/tasks/" + task.id, { assignee: "Joel" }));
  const taken = await step("done");
  assert.equal(taken.status, 409);
  assert.match(taken.html, /already assigned/);

  assert.equal((await postForm(sharePage() + "/tasks", { title: "Anonymous" })).status, 401);
  assert.equal((await postForm(`${sharePage()}/tasks/${task.id}`, { action: "done" })).status, 401);
  assert.equal((await call("GET", sharePage() + "/tasks")).status, 405);
  assert.equal((await postForm(sharePage() + "/tasks", { title: "Cross-site" }, robinCookie, { origin: "https://elsewhere.test" })).status, 403);
  assert.equal((await postForm(sharePage() + "/tasks", { title: "x".repeat(181) }, robinCookie)).status, 400);
  assert.ok(!ok(await owner.get(OWNER + "/collab")).tasks.some((t: any) => ["Anonymous", "Cross-site"].includes(t.title)));

  const commented = await postForm(sharePage() + "/comments", { body: "Looks right from the street.", target: `task:${task.id}` }, robinCookie);
  assert.equal(commented.status, 303);
  const comment = ok(await owner.get(OWNER + "/collab")).comments[0];
  assert.deepEqual([comment.by, comment.via, comment.targetType, comment.targetId, comment.body], ["Robin", "link", "task", task.id, "Looks right from the street."]);
  assert.equal((await postForm(sharePage() + "/comments", { body: "Elsewhere", target: "task:not-a-task" }, robinCookie)).status, 404);

  const run = await smokeRun(), before = ok(await owner.get("/os/api/checks/" + run.id));
  const noted = await postForm(`${sharePage()}/checks/${run.id}/notes`, { body: "Opened fine on my Pixel.", item: "launch", state: "fail" }, robinCookie);
  assert.equal(noted.status, 303);
  assert.equal(noted.location, `${sharePage()}?done=tester-note#check-${run.id}`);
  assert.deepEqual(ok(await owner.get("/os/api/checks/" + run.id)), before);
  const tester = ok(await owner.get(OWNER + "/collab")).comments[0];
  assert.deepEqual([tester.targetType, tester.targetId, tester.itemId, tester.by, tester.via], ["check", run.id, "launch", "Robin", "link"]);
  assert.equal((await postForm(`${sharePage()}/checks/${run.id}/notes`, { body: "x", item: "no-such-check" }, robinCookie)).status, 404);
  assert.equal((await postForm(`${sharePage()}/checks/beta-check/notes`, { body: "x" }, robinCookie)).status, 404);

  const html = (await getPage(sharePage(), robinCookie)).html;
  // the card up to the end of its section (its tester notes carry their own "added by" <details>)
  const card = html.slice(html.indexOf(`id="check-${run.id}"`)), body = card.slice(0, card.indexOf("</section>"));
  assert.match(body, /<h4>Tester Notes<\/h4>[\s\S]*Opened fine on my Pixel\./);
  assert.match(body, /badge left">Left<\/span><span>Load documents/);
  assert.match(body, /Add Tester Note/);
  assert.ok(!(await getPage(sharePage())).html.includes("Add Tester Note"));
});

test("collaborators add files to Shared/Inbox only: a taken name gets (2), a link is never written through, hidden names and big files are refused", async () => {
  const alpha = join(projects, "Alpha"), inbox = join(alpha, "Shared", "Inbox");
  const first = await postFile(sharePage() + "/upload", "site photo.png", "first", robinCookie);
  assert.equal(first.status, 303, first.html.slice(0, 200));
  assert.equal(first.location, sharePage() + "?done=uploaded#files");
  assert.equal((await postFile(sharePage() + "/upload", "site photo.png", "second", robinCookie)).status, 303);
  assert.equal(readFileSync(join(inbox, "site photo.png"), "utf8"), "first");
  assert.equal(readFileSync(join(inbox, "site photo (2).png"), "utf8"), "second");
  assert.equal((await postFile(sharePage() + "/upload", "../../Chats/evil.txt", "evil", robinCookie)).status, 303);
  assert.equal(readFileSync(join(inbox, "evil.txt"), "utf8"), "evil");
  assert.ok(!readdirSync(join(alpha, "Chats")).includes("evil.txt"));
  for (const name of [".env", "..", "...hidden"]) assert.equal((await postFile(sharePage() + "/upload", name, "x", robinCookie)).status, 400, name);
  assert.equal((await postFile(sharePage() + "/upload", "empty.txt", "", robinCookie)).status, 400);
  assert.equal((await postFile(sharePage() + "/upload", "nobody.txt", "x", "")).status, 401);

  symlinkSync(join(alpha, "Chats", "planted.txt"), join(inbox, "notes.txt"));
  assert.equal((await postFile(sharePage() + "/upload", "notes.txt", "safe", robinCookie)).status, 303);
  assert.ok(!existsSync(join(alpha, "Chats", "planted.txt")));
  assert.equal(readFileSync(join(inbox, "notes (2).txt"), "utf8"), "safe");
  const kept = inbox + "-kept";
  renameSync(inbox, kept);
  symlinkSync(join(alpha, "Chats"), inbox);
  try {
    assert.equal((await postFile(sharePage() + "/upload", "sneaky.txt", "x", robinCookie)).status, 409);
    assert.ok(!readdirSync(join(alpha, "Chats")).includes("sneaky.txt"));
  } finally {
    rmSync(inbox);
    renameSync(kept, inbox);
  }
  const big = await new Promise<number>((resolve, reject) => {
    const req = request(box.base + sharePage() + "/upload", { method: "POST", headers: {
      cookie: robinCookie, "sec-fetch-site": "same-origin", "content-type": "multipart/form-data; boundary=x", "content-length": String(26 * 1024 * 1024),
    } }, (res) => { res.resume(); resolve(res.statusCode!); req.destroy(); });
    req.on("error", reject);
    req.flushHeaders();
  });
  assert.equal(big, 413);
  ok(await owner.put(OWNER + "/share", { enabled: true, showFiles: false }));
  assert.equal((await postFile(sharePage() + "/upload", "hidden.txt", "x", robinCookie)).status, 404);
  ok(await owner.put(OWNER + "/share", { enabled: true, showFiles: true }));

  const collab = ok(await owner.get(OWNER + "/collab"));
  assert.ok(collab.sharedFiles.some((f: any) => f.path === "Shared/Inbox/site photo (2).png" && f.folder === "Shared/Inbox" && f.kind === "image"));
  assert.ok(collab.activity.some((e: any) => e.text === "Robin (name typed on the share page) uploaded “site photo (2).png” to Shared / Inbox"));
  // what collaborators sent is for the people signed in on the link: listed and opened only for them
  assert.match((await getPage(sharePage(), robinCookie)).html, /<p class="folder">Shared \/ Inbox<\/p>/);
  assert.equal(await (await fetch(box.base + sharePage() + "/files/" + encodeURIComponent("Shared/Inbox/site photo (2).png"), { headers: { cookie: robinCookie } })).text(), "second");
  const signedOut = (await getPage(sharePage())).html;
  const leak = Math.max(signedOut.indexOf('<p class="folder">Shared / Inbox</p>'), signedOut.indexOf("site photo.png"), signedOut.indexOf("site photo (2).png"));
  assert.ok(leak < 0, `not before signing in: …${signedOut.slice(Math.max(0, leak - 400), leak + 200)}…`);
  assert.equal((await fetch(box.base + sharePage() + "/files/" + encodeURIComponent("Shared/Inbox/site photo (2).png"))).status, 404);

  ok(await owner.put(OWNER + "/share", { enabled: true, pin: "new-pin-2468" }));
  assert.equal((await postForm(sharePage() + "/tasks", { title: "After the PIN changed" }, robinCookie)).status, 401);
  robinCookie = await signIn("Robin", "new-pin-2468");
  assert.ok(ok(await owner.get(OWNER + "/collab")).activity.some((e: any) => e.text === "Bruce changed the collaborator PIN"));
});

test("the owner can share other top-level folders; Chats, Finance, Private, hidden folders and links are always refused", async () => {
  const alpha = join(projects, "Alpha");
  mkdirSync(join(alpha, "Assets", "Images"), { recursive: true });
  mkdirSync(join(alpha, "Assets", "Private"), { recursive: true });
  for (const name of ["Finance", "Private", ".git", "Deliverables"]) mkdirSync(join(alpha, name), { recursive: true });
  writeFileSync(join(alpha, "Assets", "brand.webp"), "webp");
  writeFileSync(join(alpha, "Assets", "Images", "front.jpg"), "jpg");
  writeFileSync(join(alpha, "Assets", "Private", "secret.txt"), "no");
  writeFileSync(join(alpha, "Finance", "ledger.csv"), "money");
  writeFileSync(join(alpha, ".git", "config"), "git");
  writeFileSync(join(alpha, "Deliverables", "final.pdf"), "%PDF");
  symlinkSync(join(projects, "Beta", "Shared"), join(alpha, "Linked"));

  const choices = ok(await owner.get(OWNER + "/collab")).folderChoices;
  assert.deepEqual(choices.find((c: any) => c.name === "Chats"), { name: "Chats", blocked: true });
  assert.deepEqual(choices.find((c: any) => c.name === "Finance"), { name: "Finance", blocked: true });
  assert.deepEqual(choices.find((c: any) => c.name === "Assets"), { name: "Assets", blocked: false });
  assert.ok(!choices.some((c: any) => [".git", "Linked", "Shared"].includes(c.name)));
  for (const folders of [["Chats"], ["Finance"], ["finance"], ["Private"], [".git"], ["Linked"], ["../Beta"], ["Assets/Images"], ["Missing"], "Assets"]) {
    assert.equal((await owner.put(OWNER + "/share", { enabled: true, folders })).status, 400, JSON.stringify(folders));
  }
  const share = ok(await owner.put(OWNER + "/share", { enabled: true, folders: ["Deliverables", "Assets", "Shared"] }));
  assert.deepEqual(share.folders, ["Assets", "Deliverables"]);

  const html = (await getPage(sharePage(), robinCookie)).html;
  for (const group of ["Shared", "Shared / Inbox", "Assets", "Assets / Images", "Deliverables"]) assert.ok(html.includes(`<p class="folder">${group}</p>`), group);
  assert.ok(!(await getPage(sharePage())).html.includes(`<p class="folder">Shared / Inbox</p>`), "the Inbox only for someone signed in");
  for (const hidden of ["ledger.csv", "secret.txt", "beta.txt", "private.txt", "config"]) assert.ok(!html.includes(hidden), hidden);
  assert.equal(await (await fetch(box.base + sharePage() + "/files/" + encodeURIComponent("Assets/Images/front.jpg"))).text(), "jpg");
  for (const rel of ["Chats/private.txt", "Finance/ledger.csv", "Assets/Private/secret.txt", "Linked/beta.txt", "Assets/../Chats/private.txt",
    "Deliverables/../../Beta/Shared/beta.txt", ".git/config", "Private/x.txt"]) {
    assert.equal((await call("GET", sharePage() + "/files/" + encodeURIComponent(rel))).status, 404, rel);
  }
  const { key } = await mint("Folder reviewer", "viewer");
  const listed = ok(await bridge(key, "GET", "/files"));
  assert.deepEqual(listed.folders, ["Shared", "Assets", "Deliverables"]);
  assert.ok(listed.files.some((f: any) => f.path === "Assets/Images/front.jpg" && f.href === BRIDGE + "/files/" + encodeURIComponent("Assets/Images/front.jpg")));
  assert.ok(!listed.files.some((f: any) => /Chats|Finance|Private|Linked|\.git/.test(f.path)));
  assert.equal(ok(await bridge(key, "GET", "/files/" + encodeURIComponent("Deliverables/final.pdf"))), "%PDF");

  renameSync(join(alpha, "Deliverables"), join(alpha, "Deliverables-real"));
  symlinkSync(join(alpha, "Chats"), join(alpha, "Deliverables"));
  try {
    assert.ok(!ok(await bridge(key, "GET", "/files")).files.some((f: any) => f.folder.startsWith("Deliverables")));
    assert.equal((await bridge(key, "GET", "/files/" + encodeURIComponent("Deliverables/private.txt"))).status, 404);
    assert.equal((await call("GET", sharePage() + "/files/" + encodeURIComponent("Deliverables/private.txt"))).status, 404);
  } finally {
    rmSync(join(alpha, "Deliverables"));
    renameSync(join(alpha, "Deliverables-real"), join(alpha, "Deliverables"));
  }
});

test("the AI handoff gathers the running note, open work and failures first for the owner, bwos and the bridge, never private paths", { timeout: 20_000 }, async () => {
  const alpha = join(projects, "Alpha");
  writeFileSync(join(alpha, "Where we left off.md"), "# Where we left off: Alpha\nUpdated Dec 4, 2026, 9:00 PM by Mira\n\n## Now\nWiring the share page.\n\n## Next\nAsk Robin to test uploads.\n");
  const run = await smokeRun();
  ok(await owner.patch(`/os/api/checks/${run.id}/items/load`, { state: "fail", note: "Spinner never stops." }));
  ok(await owner.post(OWNER + "/decisions", { title: "Ship uploads behind a PIN", rationale: "Robin and Joel need to add photos." }));

  const { handoff: h, markdown } = ok(await owner.get(OWNER + "/handoff"));
  assert.equal(h.project.name, "Alpha & <Partners>");
  assert.match(h.leftOff.text, /Wiring the share page\./);
  assert.equal(h.leftOff.updatedBy, "Mira");
  assert.ok(h.tasks.length && h.tasks.every((t: any) => t.status !== "done"));
  assert.equal(h.checks[0].id, run.id);
  assert.equal(h.checks[0].failed.length, 1);
  assert.deepEqual([h.checks[0].failed[0].title, h.checks[0].failed[0].note], ["Load documents", "Spinner never stops."]);
  assert.ok(h.decisions.some((d: any) => d.title === "Ship uploads behind a PIN"));
  const uploaded = h.sharedFiles.find((f: any) => f.path === "Shared/Inbox/site photo.png");
  assert.equal(uploaded.source.kind, "collaborator");
  assert.equal(uploaded.source.outside, true);
  const latest = ok(await agent("GET", "/os/api/agent/projects/alpha/files/latest?n=50&copies=all")).files;
  const fromLatest = latest.find((f: any) => f.path === uploaded.path);
  assert.deepEqual(fromLatest?.source, uploaded.source);
  assert.ok(h.activity.length > 0);
  for (const part of ["# AI Handoff\n> Alpha &amp; &lt;Partners&gt;", "## Where We Left Off", "> Wiring the share page.", "## Open Tasks", "## Open Build Checks",
    "Failed:", "Spinner never stops.", "## Pinned Links", "## Recent Decisions", "Ship uploads behind a PIN", "## Latest Activity", "## Shared Files"]) {
    assert.ok(markdown.includes(part), part);
  }
  const privateBits = [projects, "Private Alpha chats", "Chats/", "ledger.csv", "secret.txt", "Private contact"];
  for (const text of privateBits) assert.ok(!JSON.stringify(h).includes(text) && !markdown.includes(text), text);
  assert.equal((await agent("GET", OWNER + "/handoff")).status, 403);

  const cli = JSON.parse((await execFileP(process.execPath, [join(SCRIPT, "bwos.mjs"), "projects", "handoff", "--project", "alpha"], agentEnv())).stdout);
  assert.match(cli.markdown, /## Where We Left Off\n/);
  assert.equal(cli.handoff.leftOff.updatedBy, "Mira");
  assert.equal(cli.handoff.checks[0].id, run.id);

  const { key } = await mint("Handoff reader", "viewer");
  await withMcp(key, async (rpc) => {
    const tool = async (name: string, args: object = {}) => {
      const result = await rpc("tools/call", { name, arguments: args });
      assert.equal(result.isError, false, result.content[0].text);
      return JSON.parse(result.content[0].text);
    };
    const first = await tool("get_handoff");
    assert.equal(first.handoff.leftOff, null);
    assert.ok(!first.markdown.includes("Where We Left Off"));
    assert.deepEqual(first.handoff.checks.map((c: any) => c.id), h.checks.map((c: any) => c.id));
    ok(await owner.put(OWNER + "/share", { enabled: true, showNote: true }));
    const second = await tool("get_handoff");
    assert.match(second.handoff.leftOff.text, /Ask Robin to test uploads\./);
    for (const t of [first, second]) for (const text of privateBits) assert.ok(!JSON.stringify(t).includes(text), text);
    const files = await tool("list_shared_files");
    assert.ok(files.files.some((f: any) => f.path === "Assets/Images/front.jpg"));
  });
  assert.match((await getPage(sharePage())).html, /Where We Left Off[\s\S]*Wiring the share page\./);
  ok(await owner.put(OWNER + "/share", { enabled: true, showNote: false }));
  assert.ok(!(await getPage(sharePage())).html.includes("Wiring the share page."));
});

test("decisions, comments and the activity feed through the owner, bwos agents and bridge keys", { timeout: 30_000 }, async () => {
  const decision = ok(await owner.post(OWNER + "/decisions", { title: "Use the NAS for drafts", rationale: "Keeps it local." }));
  assert.deepEqual([decision.decidedBy, decision.archivedAt, decision.project], ["Bruce", null, "alpha"]);
  assert.equal((await owner.post(OWNER + "/decisions", { title: "" })).status, 400);
  const byCli = JSON.parse((await execFileP(process.execPath, [join(SCRIPT, "bwos.mjs"), "projects", "decisions.add", "alpha", "--title", "Mira drafts the copy"], agentEnv())).stdout);
  assert.deepEqual([byCli.decidedBy, byCli.project], ["mira", "alpha"]);
  const link = ok(await agent("GET", AGENT + "/links")).links[0];
  const viaAgent = ok(await agent("POST", AGENT + "/comments", { body: "Copy is in Docs.", targetType: "link", targetId: link.id }));
  assert.deepEqual([viaAgent.via, viaAgent.by], ["crew", "mira"]);
  const betaTask = ok(await owner.get("/os/api/projects/beta/collab")).tasks[0];
  assert.equal((await agent("POST", AGENT + "/comments", { body: "x", targetType: "task", targetId: betaTask.id })).status, 404);
  assert.equal((await agent("POST", AGENT + "/comments", { body: "x", targetType: "anything" })).status, 400);
  assert.equal((await agent("DELETE", AGENT + "/decisions/" + decision.id)).status, 404);
  assert.equal((await agent("PATCH", OWNER + "/decisions/" + decision.id, { archived: true })).status, 403);

  const { key: viewer } = await mint("Decision viewer", "viewer");
  const { key: writer } = await mint("Decision writer", "collaborator");
  assert.equal((await bridge(viewer, "POST", "/decisions", { title: "Viewer decision" })).status, 403);
  assert.equal((await bridge(viewer, "POST", "/comments", { body: "Viewer comment" })).status, 403);
  const bridged = ok(await bridge(writer, "POST", "/decisions", { title: "Joel owns the reel", decidedBy: "Bruce", project: "beta" }));
  assert.deepEqual([bridged.decidedBy, bridged.project], ["Decision writer", "alpha"]);
  const run = await smokeRun();
  const note = ok(await bridge(writer, "POST", "/comments", { body: "Tester note from the bridge", targetType: "check", targetId: run.id, itemId: "launch" }));
  assert.equal(note.via, "bridge");
  assert.equal((await bridge(writer, "POST", "/comments", { body: "x", targetType: "check", targetId: "beta-check" })).status, 404);

  ok(await owner.patch(OWNER + "/decisions/" + decision.id, { archived: true }));
  const listed = ok(await bridge(viewer, "GET", "/decisions")).decisions;
  assert.ok(!listed.some((d: any) => d.id === decision.id) && listed.some((d: any) => d.id === bridged.id));
  assert.ok(ok(await agent("GET", AGENT + "/decisions")).decisions.every((d: any) => !d.archivedAt));
  assert.ok(ok(await owner.get(OWNER + "/collab")).decisions.find((d: any) => d.id === decision.id).archivedAt);
  ok(await owner.del(OWNER + "/decisions/" + bridged.id));
  ok(await owner.del(OWNER + "/comments/" + note.id));
  assert.ok(!ok(await bridge(viewer, "GET", "/comments")).comments.some((c: any) => c.id === note.id));
  assert.ok(ok(await agent("GET", AGENT + "/comments")).comments.some((c: any) => c.id === viaAgent.id));

  const closed = (await getPage(sharePage())).html;
  assert.ok(!closed.includes("Mira drafts the copy") && !closed.includes("Copy is in Docs."));
  assert.ok((await getPage(sharePage(), robinCookie)).html.includes("Mira drafts the copy"));
  ok(await owner.put(OWNER + "/share", { enabled: true, showDecisions: true, showComments: true }));
  const open = (await getPage(sharePage())).html;
  assert.ok(open.includes("Mira drafts the copy") && open.includes("Copy is in Docs.") && !open.includes("Use the NAS for drafts"));
  assert.ok(!open.includes("Post Comment"));

  const activity = ok(await bridge(viewer, "GET", "/activity")).activity;
  const typed = "Robin (name typed on the share page)";
  for (const words of [
    // a name typed on the share page's PIN sign-in always says so (a project key's label, "Robin" below, is the owner's own)
    "Bruce turned on the share link", "Bruce set a collaborator PIN", "Bruce turned on collaborator sign-in", `${typed} signed in on the share link`,
    `${typed} added the task “Shoot the jobsite photos”`, `${typed} claimed “Shoot the jobsite photos”`, `${typed} finished “Shoot the jobsite photos”`,
    `${typed} reopened “Shoot the jobsite photos”`, "Bruce assigned “Shoot the jobsite photos” to Joel", `${typed} commented on “Shoot the jobsite photos”`,
    `${typed} left a tester note on “Open the app” in “Alpha smoke test”`, "Bruce logged a decision: “Use the NAS for drafts”",
    "mira logged a decision: “Mira drafts the copy”", "Decision writer logged a decision: “Joel owns the reel”",
    "Bruce archived the decision “Use the NAS for drafts”", "mira commented on “" + link.title + "”", "Robin sent the build checks “Alpha smoke test”",
  ]) assert.ok(activity.some((e: any) => e.text === words), words);
  const cli = JSON.parse((await execFileP(process.execPath, [join(SCRIPT, "bwos.mjs"), "projects", "activity", "alpha"], agentEnv())).stdout);
  assert.deepEqual(cli.activity, activity);
  const catalog = ok(await agent("GET", "/os/api/agent/actions")).actions.map((a: any) => a.name);
  for (const name of ["projects.handoff", "projects.decisions.list", "projects.decisions.add", "projects.comments.list", "projects.comments.add", "projects.activity"]) {
    assert.ok(catalog.includes(name), name);
  }

  for (let i = 0; i < 205; i++) ok(await owner.post(OWNER + "/comments", { body: `Bulk ${i}` }));
  const capped = ok(await owner.get(OWNER + "/collab")).activity;
  assert.equal(capped.length, 200);
  assert.equal(capped[0].text, "Bruce commented on the project");
});

test("a project slug moving to another folder cannot carry old credentials, tasks, links or checks with it", async () => {
  const { key } = await mint("Scope reviewer", "viewer");
  const share = ok(await owner.put(OWNER + "/share", { enabled: true }));
  const path = "/share/p/" + share.token;
  assert.equal(ok(await bridge(key, "GET", "/project")).name, "Alpha & <Partners>");
  assert.equal((await call("GET", path)).status, 200);

  await stop(srv);
  renameSync(join(projects, "Alpha"), join(projects, "Moved Alpha"));
  rmSync(join(box.dir, "data", "project-ids.json")); // (ids stay with their folders, server/projects.ts: only an OS that lost this file gives this one to another)
  srv = await start(box, team);
  assert.equal((await bridge(key, "GET", "/project")).status, 404);
  assert.equal((await call("GET", path)).status, 410);

  const { key: otherKey } = await mint("Other project reviewer", "viewer");
  const project = ok(await bridge(otherKey, "GET", "/project"));
  assert.equal(project.name, "Different Alpha project");
  assert.deepEqual(project.links, []);
  assert.deepEqual(project.tasks, []);
  assert.deepEqual(project.checks, []);
  assert.deepEqual(project.sharedFiles.map((f: any) => f.name), ["other.txt"]);
});
