// Connected projects end to end: two real throwaway OSes. Robin's OS owns "Blue Anchor" and makes project keys; the owner's OS
// connects to it with an OS connect code (or an address and a key) and works on it through its own server.
import assert from "node:assert/strict";
import type { ChildProcess } from "node:child_process";
import { readFileSync, readdirSync, rmSync, statSync, writeFileSync, mkdirSync } from "node:fs";
import { createServer, type IncomingMessage, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { join } from "node:path";
import { after, before, test } from "node:test";
import { AGENT_KEY, TOKEN, client, configure, sandbox, start, stop, type Box } from "./helpers.ts";
import { makeConnectCode, parseConnectCode } from "../src/lib/connected-projects.ts";
import { blockedRemoteIp, fencedLookup, remoteOrigin } from "../server/remote-fence.ts";

const API = "/os/api/connected-projects";
const FAMILY_TOKEN = "family-" + "f".repeat(30), VIEWER_TOKEN = "viewer-" + "v".repeat(30);
const PAGE = "<!doctype html><title>Proof</title><script>document.body.dataset.ran = '1'</script><h1>Interactive proof</h1>";
const PNG = Buffer.from("89504e470d0a1a0a0000000d49484452000000010000000108060000001f15c4890000000d4944415478da6364f8ff1f0003030200efa37c9b0000000049454e44ae426082", "hex");
const PLAN = "# My plan\n\nShip it.\n";

let robinBox: Box, bruceBox: Box, robinSrv: ChildProcess, bruceSrv: ChildProcess;
let robin: ReturnType<typeof client>;
let project = "", collabKey = "", viewerKey = "", collabKeyId = "", checkId = "";
const fakes: Server[] = [];

function ok(r: { status: number; data: any }) {
  assert.equal(r.status, 200, r.status === 200 ? undefined : JSON.stringify(r.data).slice(0, 400));
  return r.data;
}
async function call(box: Box, method: string, path: string, { key, cookie, body, headers = {} }: { key?: string; cookie?: string; body?: unknown; headers?: Record<string, string> } = {}) {
  const res = await fetch(box.base + path, {
    method, redirect: "manual", headers: {
      ...(key && { authorization: `Bearer ${key}` }), ...(cookie && { cookie: `bwos=${cookie}` }),
      ...(body !== undefined && { "content-type": "application/json" }), ...headers,
    },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const raw = Buffer.from(await res.arrayBuffer());
  const text = raw.toString("utf8");
  return { status: res.status, raw, text, data: res.headers.get("content-type")?.includes("application/json") ? JSON.parse(text) : text, headers: res.headers };
}
const local = (method: string, path: string, body?: unknown, headers?: Record<string, string>) => call(bruceBox, method, path, { cookie: TOKEN, body, headers });
const noKey = (value: unknown, ...keys: string[]) => {
  const text = typeof value === "string" ? value : JSON.stringify(value);
  for (const key of keys) assert.ok(!text.includes(key), "a project key came back to the browser");
};

/** A stand-in for another OS (or something pretending to be one), on loopback. */
async function fake(handle: (req: IncomingMessage, res: import("node:http").ServerResponse) => void) {
  const server = createServer(handle);
  fakes.push(server); // registered for cleanup before listen, the step that can fail
  await new Promise<void>((resolve, reject) => { server.once("error", reject); server.listen(0, "127.0.0.1", resolve); });
  return { server, base: `http://127.0.0.1:${(server.address() as AddressInfo).port}` };
}

before(async () => {
  robinBox = await sandbox();
  const projects = join(robinBox.dir, "Projects"), ship = join(projects, "Blue Anchor");
  for (const folder of ["Shared/Inbox", "Docs/Specs", "Chats", "Private"]) mkdirSync(join(ship, folder), { recursive: true });
  writeFileSync(join(ship, "project.json"), JSON.stringify({ name: "Blue Anchor", notes: "Ship the Blue Anchor site by Friday." }));
  writeFileSync(join(ship, "Shared", "page.html"), PAGE);
  writeFileSync(join(ship, "Shared", "notes.txt"), "Plain notes for the team.");
  writeFileSync(join(ship, "Shared", "Inbox", "photo.png"), PNG);
  writeFileSync(join(ship, "Docs", "Specs", "My plan.md"), PLAN);
  writeFileSync(join(ship, "Docs", "readme.txt"), "Read me first.");
  writeFileSync(join(ship, "Chats", "private.txt"), "Private chat");
  writeFileSync(join(ship, "Private", "secret.txt"), "Private file");
  writeFileSync(join(ship, "Where we left off.md"), "# Where we left off: Blue Anchor\nUpdated Dec 5, 2026, 9:00 AM by Robin\n\n## Now\nWiring the landing page.\n\n## Next\nBruce reviews the proof.\n");
  configure(robinBox, (c) => {
    c.instance = { product: "Blue Anchor OS", owner: "Robin", brand: "Blue Anchor", short: "OS", pronoun: "he" };
    c.projects = { roots: [{ path: projects, kind: "mine" }] };
  });
  bruceBox = await sandbox();
  [robinSrv, bruceSrv] = await Promise.all([
    start(robinBox),
    start(bruceBox, { BWOS_USERS: `kira:family:${FAMILY_TOKEN},watcher:viewer:${VIEWER_TOKEN}`, BWOS_CONNECTED_TIMEOUT_MS: "1500" }),
  ]);
  robin = client(robinBox);
  project = ok(await robin.get("/os/api/projects")).projects.find((p: any) => p.name === "Blue Anchor").id;
  const base = `/os/api/projects/${project}`;
  ok(await robin.put(base + "/share", { enabled: true, showNote: true, folders: ["Docs"] }));
  ok(await robin.put(base + "/repo", { url: "https://github.com/blue-anchor/site" }));
  ok(await robin.post(base + "/links", { title: "Landing page proof", url: "https://example.test/proof", kind: "artifact", note: "Latest build." }));
  ok(await robin.post(base + "/tasks", { title: "Check the phone layout", priority: "high" }));
  ok(await robin.post(base + "/decisions", { title: "Use the dark header", rationale: "It reads better on phones." }));
  ok(await robin.post(base + "/comments", { body: "Looks close. One more pass." }));
  const pushed = await call(robinBox, "POST", "/os/api/agent/checks", { key: AGENT_KEY, body: {
    project, title: "Landing smoke test", build: "Build 3", model: "Opus 5.5", effort: "high",
    items: [{ id: "load", title: "Page loads", mustPass: true }, { id: "form", title: "Form sends" }],
  } });
  checkId = ok(pushed).id;
  const collab = ok(await robin.post(base + "/bridge-keys", { label: "Bruce", role: "collaborator" }));
  collabKey = collab.key;
  collabKeyId = collab.record.id;
  viewerKey = ok(await robin.post(base + "/bridge-keys", { label: "Bruce Viewer", role: "viewer" })).key;
});

after(async () => {
  for (const server of fakes) { server.closeAllConnections?.(); server.close(); }
  await Promise.all([robinSrv && stop(robinSrv), bruceSrv && stop(bruceSrv)]);
  for (const box of [robinBox, bruceBox]) if (box) rmSync(box.dir, { recursive: true, force: true });
});

let collabId = "", viewerId = "";

test("the OS connect code carries the address, key and labels, and nothing else parses as one", () => {
  const code = makeConnectCode({ url: robinBox.base, key: collabKey, projectName: "Blue Anchor", ownerLabel: "Robin" });
  assert.match(code, /^bwos-project:v1:[A-Za-z0-9_-]+$/);
  assert.deepEqual(parseConnectCode(`  ${code.slice(0, 30)}\n${code.slice(30)}  `), { url: robinBox.base, key: collabKey, projectName: "Blue Anchor", ownerLabel: "Robin" });
  for (const text of ["", collabKey, "bwos-project:v1:", "bwos-project:v1:!!!", "bwos-project:v2:" + code.slice(16),
    makeConnectCode({ url: robinBox.base, key: "bwp_short", projectName: "", ownerLabel: "" })]) assert.equal(parseConnectCode(text), null, text);
});

test("connecting with a pasted code or an address and key checks the key live, and the key never comes back", async () => {
  const code = makeConnectCode({ url: robinBox.base, key: collabKey, projectName: "Blue Anchor", ownerLabel: "Robin" });
  const made = await local("POST", API, { code });
  const connection = ok(made).connection;
  noKey(made.text, collabKey);
  assert.equal(made.headers.get("cache-control"), "no-store");
  assert.deepEqual(
    [connection.label, connection.projectName, connection.role, connection.ownerLabel, connection.host, connection.state, connection.keyPrefix],
    ["Robin — Blue Anchor", "Blue Anchor", "collaborator", "Robin", new URL(robinBox.base).host, "ok", collabKey.slice(0, 8)],
  );
  assert.equal(connection.key, undefined);
  collabId = connection.id;
  assert.equal((await local("POST", API, { code })).status, 409);

  const manual = ok(await local("POST", API, { url: robinBox.base, key: viewerKey, label: "Robin (view only)" })).connection;
  assert.deepEqual([manual.label, manual.role, manual.ownerLabel], ["Robin (view only)", "viewer", "Robin"]);
  viewerId = manual.id;

  const listed = await local("GET", API);
  noKey(listed.text, collabKey, viewerKey);
  assert.deepEqual(ok(listed).connections.map((c: any) => c.id).sort(), [collabId, viewerId].sort());

  // kept on disk for this server only: 0600, written whole
  const data = join(bruceBox.dir, "data"), file = join(data, "connected-projects.json");
  assert.equal(statSync(file).mode & 0o777, 0o600);
  assert.ok(readFileSync(file, "utf8").includes(collabKey));
  assert.ok(!readdirSync(data).some((name) => name.startsWith("connected-projects.json.")));

  // a key the other OS doesn't know, a code that isn't one, a key that isn't one
  const unknown = await local("POST", API, { url: robinBox.base, key: "bwp_" + "0".repeat(32) });
  assert.equal(unknown.status, 400);
  assert.match(unknown.data.error, /didn’t accept that project key/);
  assert.equal((await local("POST", API, { code: "bwos-project:v1:nonsense" })).status, 400);
  assert.equal((await local("POST", API, { url: robinBox.base, key: "not-a-key" })).status, 400);
  assert.equal(ok(await local("GET", API)).connections.length, 2);
});

test("only the owner's own sign-in opens connected projects", async () => {
  const paths: [string, string, unknown?][] = [
    ["GET", API], ["POST", API, { url: robinBox.base, key: collabKey }], ["GET", `${API}/${collabId}/overview`],
    ["GET", `${API}/${collabId}/handoff`], ["GET", `${API}/${collabId}/file?path=Shared/notes.txt`],
    ["POST", `${API}/${collabId}/tasks`, { title: "Sneaky" }], ["DELETE", `${API}/${collabId}`],
  ];
  for (const [method, path, body] of paths) {
    assert.equal((await call(bruceBox, method, path, { body })).status, method === "GET" && !path.includes("/api/") ? 303 : 403, `${method} ${path} with no sign-in`);
    assert.equal((await call(bruceBox, method, path, { body, key: AGENT_KEY })).status, 403, `${method} ${path} with an agent key`);
    assert.equal((await call(bruceBox, method, path, { body, key: AGENT_KEY, cookie: TOKEN })).status, 403, `${method} ${path} with an agent key and the cookie`);
    assert.equal((await call(bruceBox, method, path, { body, key: collabKey, cookie: TOKEN })).status, 403, `${method} ${path} with a project key`);
    assert.equal((await call(bruceBox, method, path, { body, cookie: FAMILY_TOKEN })).status, 403, `${method} ${path} as family`);
    assert.equal((await call(bruceBox, method, path, { body, cookie: VIEWER_TOKEN })).status, 403, `${method} ${path} as a viewer`);
  }
  // a change from another site is refused like any other owner route
  assert.equal((await local("POST", `${API}/${collabId}/tasks`, { title: "Cross-site" }, { origin: "https://elsewhere.test" })).status, 403);
  assert.equal(ok(await local("GET", API)).connections.length, 2);
});

test("the connected OS shows the remote brief, note, links, tasks, build checks, decisions, comments, activity, files and AI handoff", async () => {
  const r = await local("GET", `${API}/${collabId}/overview`);
  const view = ok(r);
  noKey(r.text, collabKey, viewerKey);
  assert.equal(view.state, "ok");
  const remote = view.remote;
  assert.deepEqual(remote.project, { name: "Blue Anchor", status: "active", brief: "Ship the Blue Anchor site by Friday." });
  assert.deepEqual(remote.access, { role: "collaborator", label: "Bruce", owner: "Robin" });
  assert.match(remote.note.text, /Wiring the landing page/);
  assert.equal(remote.links[0].title, "Landing page proof");
  // who added each item comes across as the owner's OS recorded it, and the repo as a plain address
  assert.equal(remote.repo, "https://github.com/blue-anchor/site");
  assert.deepEqual([remote.links[0].author.person, remote.links[0].author.via], ["Robin", "owner"]);
  assert.equal(remote.tasks[0].author.person, "Robin");
  assert.equal(remote.decisions[0].author.person, "Robin");
  assert.equal(remote.comments[0].author.person, "Robin");
  const sent = remote.checks.find((c: any) => c.id === checkId);
  assert.deepEqual([sent.author.person, sent.author.agent, sent.author.model, sent.author.effort], ["Robin", "mira", "Opus 5.5", "high"]);
  assert.equal(remote.tasks[0].title, "Check the phone layout");
  assert.equal(remote.tasks[0].priority, "high");
  const check = remote.checks.find((c: any) => c.id === checkId);
  assert.deepEqual([check.title, check.counts.total, check.counts.left, check.counts.mustPassLeft], ["Landing smoke test", 2, 2, 1]);
  assert.equal(remote.decisions[0].title, "Use the dark header");
  assert.equal(remote.comments[0].body, "Looks close. One more pass.");
  assert.ok(remote.activity.some((a: any) => /Use the dark header/.test(a.text)));
  const paths = remote.sharedFiles.map((f: any) => f.path).sort();
  assert.deepEqual(paths, ["Docs/Specs/My plan.md", "Docs/readme.txt", "Shared/Inbox/photo.png", "Shared/notes.txt", "Shared/page.html"]);
  assert.equal(remote.sharedFiles.find((f: any) => f.path === "Shared/page.html").kind, "html");
  assert.ok(!JSON.stringify(remote).includes(robinBox.dir), "no folder on the other machine is named");

  const detail = ok(await local("GET", `${API}/${collabId}/checks/${checkId}`));
  assert.deepEqual(detail.items.map((i: any) => [i.id, i.state, i.mustPass]), [["load", "", true], ["form", "", false]]);
  assert.equal((await local("GET", `${API}/${collabId}/checks/no-such-check`)).status, 404);

  const handoff = await local("GET", `${API}/${collabId}/handoff`);
  noKey(handoff.text, collabKey);
  assert.match(ok(handoff).markdown, /^Outside material\./);
  assert.match(handoff.data.markdown, /^> Connected OS:.*Blue Anchor/m);
  assert.match(handoff.data.markdown, /^> \\# AI Handoff/m);
  assert.match(handoff.data.markdown, /^> \\# From the owner and their crew$/m);
  assert.doesNotMatch(handoff.data.markdown, /^# /m);
  assert.match(handoff.data.markdown, /Check the phone layout/);
  assert.match(handoff.data.markdown, /Wiring the landing page/);
  assert.equal(ok(await local("GET", API)).connections.find((c: any) => c.id === collabId).state, "ok");
});

test("a collaborator's changes from the connected OS land on the owner's OS, with activity", async () => {
  const base = `${API}/${collabId}`;
  const link = ok(await local("POST", base + "/links", { title: "Staging site", url: "https://staging.example.test", kind: "preview", note: "Try it." }));
  assert.equal(link.title, "Staging site");
  const bad = await local("POST", base + "/links", { title: "Nope", url: "javascript:alert(1)" });
  assert.equal(bad.status, 400);
  assert.match(bad.data.error, /web address/);
  const task = ok(await local("POST", base + "/tasks", { title: "Write the FAQ", note: "Five questions." }));
  assert.equal(ok(await local("PATCH", `${base}/tasks/${task.id}`, { status: "claimed" })).assignee, "Bruce");
  assert.equal(ok(await local("PATCH", `${base}/tasks/${task.id}`, { note: "Five questions, short answers." })).note, "Five questions, short answers.");
  assert.equal(ok(await local("PATCH", `${base}/tasks/${task.id}`, { status: "done" })).status, "done");
  assert.equal(ok(await local("PATCH", `${base}/tasks/${task.id}`, { status: "open" })).status, "open");
  assert.equal((await local("PATCH", `${base}/tasks/${task.id}`, { assignee: "Someone" })).status, 400, "only status and note go through");
  ok(await local("POST", base + "/decisions", { title: "Launch on Monday", rationale: "Robin is back then." }));
  ok(await local("POST", base + "/comments", { body: "FAQ draft is up.", targetType: "task", targetId: task.id }));

  const owner = ok(await robin.get(`/os/api/projects/${project}/collab`));
  const staged = owner.links.find((l: any) => l.title === "Staging site");
  assert.equal(staged.createdBy, "Bruce");
  // typed by the owner in his own OS: his key's person, and the connected OS says no AI (as reported: Robin's OS can't check)
  assert.deepEqual([staged.author.person, staged.author.via, staged.author.app, staged.author.model], ["Bruce", "bridge", "None, typed in their own OS", null]);
  assert.equal(owner.tasks.find((t: any) => t.id === task.id).note, "Five questions, short answers.");
  assert.ok(owner.decisions.some((d: any) => d.title === "Launch on Monday" && d.decidedBy === "Bruce"));
  assert.ok(owner.comments.some((c: any) => c.body === "FAQ draft is up." && c.via === "bridge"));
  const said = owner.activity.map((a: any) => a.text);
  for (const words of ["Bruce pinned “Staging site”", "Bruce added the task “Write the FAQ”", "Bruce claimed “Write the FAQ”",
    "Bruce finished “Write the FAQ”", "Bruce reopened “Write the FAQ”", "Bruce logged a decision: “Launch on Monday”", "Bruce commented on “Write the FAQ”"]) {
    assert.ok(said.includes(words), words);
  }
  const again = ok(await local("GET", base + "/overview")).remote;
  assert.ok(again.activity.some((a: any) => a.text === "Bruce logged a decision: “Launch on Monday”"));
});

test("remote files: pages run sealed off, media opens in place, everything downloads, subfolders included", async () => {
  const file = (path: string, inline = false, headers?: Record<string, string>) =>
    local("GET", `${API}/${collabId}/file?path=${encodeURIComponent(path)}${inline ? "&inline=1" : ""}`, undefined, headers);
  const page = await file("Shared/page.html", true);
  assert.equal(page.status, 200);
  assert.equal(page.text, PAGE);
  assert.equal(page.headers.get("content-type"), "text/html; charset=utf-8");
  const policy = page.headers.get("content-security-policy") ?? "";
  assert.match(policy, /^sandbox allow-scripts allow-forms;/);
  assert.ok(!policy.includes("allow-same-origin"), "the page never gets this OS's origin");
  for (const part of ["default-src 'none'", "connect-src 'none'", "form-action 'none'", "base-uri 'none'"]) assert.ok(policy.includes(part), part);
  assert.equal(page.headers.get("x-content-type-options"), "nosniff");
  assert.match(page.headers.get("content-disposition") ?? "", /^inline/);

  const photo = await file("Shared/Inbox/photo.png", true);
  assert.equal(photo.headers.get("content-type"), "image/png");
  assert.match(photo.headers.get("content-security-policy") ?? "", /^sandbox;/);
  assert.deepEqual(photo.raw, PNG);
  const part = await file("Shared/Inbox/photo.png", true, { range: "bytes=0-3" });
  assert.equal(part.status, 206);
  assert.equal(part.headers.get("content-range"), `bytes 0-3/${PNG.length}`);
  assert.deepEqual(part.raw, PNG.subarray(0, 4));

  const notes = await file("Shared/notes.txt");
  assert.equal(notes.text, "Plain notes for the team.");
  assert.equal(notes.headers.get("content-type"), "application/octet-stream");
  assert.match(notes.headers.get("content-disposition") ?? "", /^attachment; filename\*=UTF-8''notes\.txt$/);
  const plan = await file("Docs/Specs/My plan.md");
  assert.equal(plan.text, PLAN);
  assert.match(plan.headers.get("content-disposition") ?? "", /^attachment; filename\*=UTF-8''My%20plan\.md$/);
  assert.equal((await file("Shared/notes.txt", true)).status, 404, "a plain file is a download only");
  for (const path of ["Chats/private.txt", "Private/secret.txt", "Shared/../Chats/private.txt", "../x", "Shared/.hidden", "page.html", "Shared/missing.txt"]) {
    assert.equal((await file(path)).status, 404, path);
  }
});

test("a viewer's key reads, hands off and previews, and every change is refused", async () => {
  const base = `${API}/${viewerId}`;
  const view = ok(await local("GET", base + "/overview"));
  assert.deepEqual([view.state, view.remote.access.role], ["ok", "viewer"]);
  assert.match(ok(await local("GET", base + "/handoff")).markdown, /^> Connected OS: Robin \(view only\)/m);
  assert.equal((await local("GET", `${base}/file?path=Shared%2Fpage.html&inline=1`)).status, 200);
  const taskId = view.remote.tasks[0].id;
  for (const [method, path, body] of [
    ["POST", "/links", { title: "x", url: "https://example.test" }], ["POST", "/tasks", { title: "x" }], ["PATCH", `/tasks/${taskId}`, { status: "claimed" }],
    ["POST", "/decisions", { title: "x" }], ["POST", "/comments", { body: "x" }],
  ] as const) {
    const refused = await local(method, base + path, body);
    assert.equal(refused.status, 403, path);
    assert.match(refused.data.error, /can only view/);
  }
  assert.ok(!ok(await robin.get(`/os/api/projects/${project}/collab`)).tasks.some((t: any) => t.assignee === "Bruce Viewer"));
});

test("when the owner revokes the key, the connected OS says access ended and nothing more gets through", async () => {
  ok(await robin.del(`/os/api/projects/${project}/bridge-keys/${collabKeyId}`));
  const base = `${API}/${collabId}`;
  const view = ok(await local("GET", base + "/overview"));
  assert.deepEqual([view.state, view.remote], ["revoked", null]);
  assert.match(view.message, /Access ended/);
  assert.equal(view.connection.state, "revoked");
  assert.equal(ok(await local("GET", API)).connections.find((c: any) => c.id === collabId).state, "revoked");
  for (const [method, path, body] of [["GET", "/handoff"], ["GET", "/file?path=Shared%2Fnotes.txt"], ["GET", `/checks/${checkId}`], ["POST", "/tasks", { title: "Too late" }]] as const) {
    const r = await local(method, base + path, body);
    assert.equal(r.status, 410, path);
    assert.equal(r.data.state, "revoked");
  }
  assert.ok(!ok(await robin.get(`/os/api/projects/${project}/collab`)).tasks.some((t: any) => t.title === "Too late"));
  // the OS's own projects are untouched
  assert.equal((await local("GET", "/os/api/projects")).status, 200);
});

test("disconnecting deletes the stored connection and its key", async () => {
  ok(await local("DELETE", `${API}/${collabId}`));
  assert.equal((await local("DELETE", `${API}/${collabId}`)).status, 404);
  assert.equal((await local("GET", `${API}/${collabId}/overview`)).status, 404);
  assert.deepEqual(ok(await local("GET", API)).connections.map((c: any) => c.id), [viewerId]);
  const stored = readFileSync(join(bruceBox.dir, "data", "connected-projects.json"), "utf8");
  assert.ok(!stored.includes(collabKey));
  assert.ok(stored.includes(viewerKey));
});

test("addresses are fenced: http(s) only, no sign-in details, no metadata or link-local addresses, checked again on connect", async () => {
  for (const url of ["ftp://127.0.0.1/", "file:///etc/passwd", "javascript:alert(1)", `http://user:pass@${new URL(robinBox.base).host}`,
    "http://169.254.169.254", "http://169.254.170.2", "http://[fd00:ec2::254]", "http://[fe80::1]", "http://[::ffff:169.254.169.254]",
    "http://2852039166", "http://0x7f000001.0", "http://0.0.0.0:4100", "http://metadata.google.internal", "http://224.0.0.1"]) {
    const r = await local("POST", API, { url, key: viewerKey });
    assert.equal(r.status, 400, url);
    noKey(r.text, viewerKey);
  }
  for (const ip of ["169.254.169.254", "169.254.170.2", "0.0.0.0", "fd00:ec2::254", "fe80::1", "::", "::ffff:169.254.169.254", "64:ff9b::a9fe:a9fe", "ff02::1", "100.100.100.200"])
    assert.equal(blockedRemoteIp(ip), true, ip);
  for (const ip of ["127.0.0.1", "::1", "192.168.50.13", "10.0.0.5", "100.101.102.103", "172.16.4.2", "fd7a:115c:a1e0::1", "8.8.8.8"])
    assert.equal(blockedRemoteIp(ip), false, ip);
  assert.equal(remoteOrigin("192.168.50.13:3000").href, "http://192.168.50.13:3000/");
  assert.equal(remoteOrigin("os.example.com").href, "https://os.example.com/");
  assert.equal(remoteOrigin("https://os.example.com/share/p/abc?x=1#y").href, "https://os.example.com/");
  assert.throws(() => remoteOrigin("localhost:abc@evil.test"));
  // a name that resolves to a fenced address is refused when the socket connects
  const lookup = fencedLookup((_host, _opts, done) => done(null, [{ address: "169.254.169.254", family: 4 }]));
  const refused = await new Promise<any>((resolve) => lookup("sneaky.example.test", { all: true }, (error: any) => resolve(error)));
  assert.equal(refused?.code, "EFENCE");
  const allowed = await new Promise<any[]>((resolve) => fencedLookup((_h, _o, done) => done(null, [{ address: "192.168.50.13", family: 4 }]))("os.test", { all: true }, (_e: any, list: any) => resolve(list)));
  assert.equal(allowed[0].address, "192.168.50.13");
});

test("a redirect is refused and the key is never sent on; the other OS's headers and bad data never reach the browser", async () => {
  const caught: { path: string; auth: string | undefined }[] = [];
  const target = await fake((req, res) => { caught.push({ path: req.url ?? "", auth: req.headers.authorization }); res.end("{}"); });
  let mode: "ok" | "redirect" = "redirect";
  const seen: string[] = [];
  const remote = await fake((req, res) => {
    seen.push(String(req.headers.authorization ?? ""));
    if (mode === "redirect") {
      res.writeHead(307, { location: target.base + (req.url ?? "/") });
      return res.end();
    }
    if (req.url?.startsWith("/os/api/bridge/v1/files/")) {
      res.writeHead(200, { "content-type": "text/html", "set-cookie": "bwos=stolen; Path=/", "x-evil": "1", "content-security-policy": "default-src *", "access-control-allow-origin": "*" });
      return res.end("<script>alert(1)</script>");
    }
    const send = (data: unknown) => { res.writeHead(200, { "content-type": "application/json" }); res.end(JSON.stringify(data)); };
    if (req.url === "/os/api/bridge/v1/project") return send({
      name: "Fake <b>Project</b>\u0000", status: "weird", brief: "Brief", access: { role: "owner", label: "x", owner: "Mallory" },
      links: [{ id: "a", title: "Bad", url: "javascript:alert(1)" }, { id: "b", title: "Good", url: "https://example.test/ok", kind: "nonsense" }, { id: "../x", title: "Odd id", url: "https://example.test" }],
      tasks: [{ id: "t1", title: "Task", status: "bogus", author: { person: "Eve\u0000<b>", via: "root", agent: 5, model: "x".repeat(500), effort: { a: 1 }, at: "never" } },
        { id: "t2", title: "Hidden", author: { person: "Mal\u202elory", via: "bridge", agent: "mi\u2066ra", app: "Co\u200bdex", model: "line\nbreak", effort: "hi\u2028gh" } },
        // default-ignorable code points that aren't format characters: a combining grapheme joiner, Hangul fillers, a
        // variation selector, a tag character, a Mongolian free variation selector
        { id: "t3", title: "Fillers", author: { person: "Ma\u034Fl\u115Flory\u3164", via: "bridge", app: "Co\uFE0Fdex\u{E0041}", model: "Opus\u1160 5.5\uFFA0", effort: "hi\u180Bgh" } }],
      repo: "javascript:alert(1)",
      sharedFiles: [{ path: "../../etc/passwd", name: "passwd" }, { path: "Chats/private.txt" }, { path: "Shared/ok.txt", size: 3 }, { path: "Shared/a/b/c.txt" }],
      checks: "not a list",
    });
    if (req.url === "/os/api/bridge/v1/decisions") return send({ decisions: [] });
    if (req.url === "/os/api/bridge/v1/comments") return send({ comments: [] });
    if (req.url === "/os/api/bridge/v1/activity") return send({ activity: [] });
    if (req.url === "/os/api/bridge/v1/handoff") return send({ markdown: "# Handoff\u202e reversed\n\u200bline\u2066\n" });
    res.writeHead(404);
    res.end();
  });
  const key = "bwp_" + "a".repeat(32);
  const refused = await local("POST", API, { url: remote.base, key });
  assert.equal(refused.status, 502);
  assert.match(refused.data.error, /different address/);
  noKey(refused.text, key);
  assert.deepEqual(caught, [], "the redirect was never followed");
  assert.equal(seen.length, 1);

  mode = "ok";
  const made = ok(await local("POST", API, { url: remote.base, key })).connection;
  assert.deepEqual([made.role, made.ownerLabel, made.label], ["viewer", "Mallory", "Mallory — Fake <b>Project</b>"]);
  const view = ok(await local("GET", `${API}/${made.id}/overview`)).remote;
  assert.equal(view.project.status, "active");
  assert.deepEqual(view.links.map((l: any) => [l.title, l.url, l.kind]), [["Good", "https://example.test/ok", "link"]]);
  // attribution from the other OS is rebuilt field by field: one line, capped, a door it knows, nothing that isn't text
  assert.deepEqual(view.tasks[0].author, { person: "Eve<b>", via: "bridge", agent: null, app: null, model: "x".repeat(60), effort: null, at: "" });
  assert.equal(view.repo, null, "a repo that isn't a plain https repo address is dropped");
  // bidi and invisible characters from another OS are taken out as it arrives, in attribution and in the handoff
  assert.deepEqual(view.tasks[1].author, { person: "Mallory", via: "bridge", agent: "mira", app: "Codex", model: "line break", effort: "hi gh", at: "" });
  assert.deepEqual(view.tasks[2].author, { person: "Mallory", via: "bridge", agent: null, app: "Codex", model: "Opus 5.5", effort: "high", at: "" });
  const handoff = ok(await local("GET", `${API}/${made.id}/handoff`)).markdown;
  assert.match(handoff, /^> \\# Handoff reversed\n> line$/m);
  assert.doesNotMatch(handoff, /^#|[\u200b\u202e\u2066]/m);
  assert.equal(view.tasks[0].status, "open");
  assert.deepEqual(view.sharedFiles.map((f: any) => f.path), ["Shared/ok.txt"]);
  assert.deepEqual(view.checks, []);

  const download = await local("GET", `${API}/${made.id}/file?path=Shared%2Fok.txt`);
  assert.equal(download.status, 200);
  assert.equal(download.headers.get("content-type"), "application/octet-stream");
  assert.match(download.headers.get("content-disposition") ?? "", /^attachment/);
  for (const header of ["set-cookie", "x-evil", "access-control-allow-origin"]) assert.equal(download.headers.get(header), null, header);
  assert.notEqual(download.headers.get("content-security-policy"), "default-src *");

  // the other OS starts redirecting a connection that worked: shown as can't reach, the key still never sent on
  mode = "redirect";
  const later = ok(await local("GET", `${API}/${made.id}/overview`));
  assert.equal(later.state, "offline");
  assert.match(later.message, /different address/);
  assert.equal((await local("GET", `${API}/${made.id}/file?path=Shared%2Fok.txt`)).status, 502);
  assert.deepEqual(caught, []);
  ok(await local("DELETE", `${API}/${made.id}`));
});

test("an OS that's off or never answers shows as can't reach, without holding up the rest of the OS", async () => {
  let hang = false;
  const slow = await fake((req, res) => {
    if (hang) return; // never answers
    res.writeHead(200, { "content-type": "application/json" });
    res.end(JSON.stringify(req.url === "/os/api/bridge/v1/project" ? { name: "Slow Project", access: { role: "viewer", label: "Bruce", owner: "Sam" } } : {}));
  });
  const made = ok(await local("POST", API, { url: slow.base, key: "bwp_" + "b".repeat(32) })).connection;
  hang = true;
  const started = Date.now();
  const view = ok(await local("GET", `${API}/${made.id}/overview`));
  assert.equal(view.state, "offline");
  assert.match(view.message, /Can’t reach 127\.0\.0\.1:\d+ right now/);
  assert.ok(Date.now() - started < 8_000, "the time limit holds");
  assert.equal((await local("GET", "/os/api/projects")).status, 200);
  const closed = await fake(() => {});
  const port = (closed.server.address() as AddressInfo).port;
  closed.server.close();
  const gone = await local("POST", API, { url: `http://127.0.0.1:${port}`, key: "bwp_" + "c".repeat(32) });
  assert.equal(gone.status, 502);
  assert.match(gone.data.error, /Can’t reach/);
  ok(await local("DELETE", `${API}/${made.id}`));
});

test("the static share bundle keeps files in shared subfolders at clean nested paths", async () => {
  const bundle = ok(await robin.get(`/os/api/projects/${project}/share-bundle`));
  const hrefs = Object.fromEntries(bundle.payload.sharedFiles.map((f: any) => [f.path, f.href]));
  // (what collaborators sent, Shared/Inbox, is never in the export: it's for the people signed in on the link)
  assert.deepEqual(hrefs, {
    "Shared/page.html": "./files/page.html", "Shared/notes.txt": "./files/notes.txt",
    "Docs/readme.txt": "./files/Docs/readme.txt", "Docs/Specs/My plan.md": "./files/Docs/Specs/My%20plan.md",
  });
  assert.ok(!JSON.stringify(bundle).includes("photo.png"));
  assert.ok(!bundle.html.includes("%2F"), "no file name with an encoded slash in it");
  assert.ok(bundle.html.includes("./files/Docs/Specs/My%20plan.md"));
  assert.deepEqual(bundle.files.find((f: any) => f.path === "Docs/Specs/My plan.md"), { href: "./files/Docs/Specs/My%20plan.md", path: "Docs/Specs/My plan.md", size: PLAN.length });
  assert.ok(!JSON.stringify(bundle).includes(robinBox.dir));
});
