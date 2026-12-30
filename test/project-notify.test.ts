// Project notifications and pings (server/project-collab.ts "Pings and what a change raises", server/notify.ts project
// prefs, server/connected-projects.ts the watcher, server/app-line/push.ts). In process: a device's choice, the prefs,
// the bell's cap, the phone line's mapping and a project link's shape. End to end: two real throwaway OSes. Robin's OS
// owns "Blue Anchor" (project keys for the owner, Kira and a viewer) and two folders both named "Beta" in two roots; the owner's OS
// connects to it and watches it.
import assert from "node:assert/strict";
import type { ChildProcess } from "node:child_process";
import { createHash, randomUUID } from "node:crypto";
import { mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { createServer, request, type IncomingMessage, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { join } from "node:path";
import { after, before, test } from "node:test";
import { AGENT_KEY, TOKEN, client, configure, sandbox, start, stop, useSandbox, type Box } from "./helpers.ts";

// ── In process: this test's own data dir for notify.ts ───────────────
const local = await sandbox();
useSandbox(local);
const N = await import("../server/notify.ts"); // after the env above: config.ts reads it on import
const { pushForNotification } = await import("../server/app-line/push.ts");
const { projectLinkOf } = await import("../src/lib/connected-projects.ts");

const BRIDGE = "/os/api/bridge/v1";
const VIEWER = "viewer-token-" + "v".repeat(24);
let robinBox: Box, bruceBox: Box, robinSrv: ChildProcess, bruceSrv: ChildProcess;
let robin: ReturnType<typeof client>;
let project = "", ref = "", base = "", shareToken = "", clientsA = "";
let bruceKey = "", bruceKeyId = "", kiraKey = "", kiraKeyId = "", viewerKey = "", spareKey = "", spareKeyId = "";
let connId = "", oldConnId = "";
const fakes: Server[] = [];
const PIN = "ships-4821";
const SAME = { "sec-fetch-site": "same-origin" }; // what a browser says about a form from the page itself
const wait = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

function ok(r: { status: number; data: any }) {
  assert.equal(r.status, 200, r.status === 200 ? undefined : JSON.stringify(r.data).slice(0, 400));
  return r.data;
}
async function call(box: Box, method: string, path: string, { key, cookie, body }: { key?: string; cookie?: string; body?: unknown } = {}) {
  const res = await fetch(box.base + path, {
    method, redirect: "manual", headers: {
      ...(key && { authorization: `Bearer ${key}` }), ...(cookie && { cookie: `bwos=${cookie}` }), ...(body !== undefined && { "content-type": "application/json" }),
    },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const text = await res.text();
  return { status: res.status, text, data: res.headers.get("content-type")?.includes("application/json") ? JSON.parse(text) : text, location: res.headers.get("location") ?? "" };
}
const bridge = (key: string, method: string, path: string, body?: unknown) => call(robinBox, method, BRIDGE + path, { key, body });
const owner = (method: string, path: string, body?: unknown) => call(robinBox, method, path, { cookie: TOKEN, body });
const bruce = (method: string, path: string, body?: unknown) => call(bruceBox, method, path, { cookie: TOKEN, body });
/** The projects notices on an OS, newest first. */
async function notices(box: Box) {
  return (ok(await call(box, "GET", "/os/api/notify?limit=200", { cookie: TOKEN })).items as any[]).filter((n) => n.category === "projects");
}
const clearAll = (box: Box) => call(box, "POST", "/os/api/notify/clear", { cookie: TOKEN, body: { all: true } });
const setMode = async (mode: string) => ok(await owner("PUT", `${base}/notify`, { mode }));
const watch = async () => ok(await bruce("POST", "/os/api/connected-projects/watch"));
const pageUrl = () => `/?project=${project}&ref=${ref}`;
async function shareSignIn(name: string, pin = PIN) {
  const sign = await fetch(robinBox.base + `/share/p/${shareToken}/sign-in`, {
    method: "POST", redirect: "manual", headers: { "content-type": "application/x-www-form-urlencoded", ...SAME }, body: new URLSearchParams({ name, pin }).toString(),
  });
  assert.equal(sign.status, 303);
  return (sign.headers.get("set-cookie") ?? "").split(";")[0];
}
const sharePing = (cookie: string, fields: Record<string, string>) => fetch(robinBox.base + `/share/p/${shareToken}/ping`, {
  method: "POST", redirect: "manual", headers: { "content-type": "application/x-www-form-urlencoded", ...SAME, ...(cookie && { cookie }) }, body: new URLSearchParams(fields).toString(),
});

/** A stand-in in front of Robin's OS: `hook` decides, per request path, to pass it on, strip the pings from /project
 *  (an older OS), answer it itself, or drop the connection (an OS that can't be reached). */
type Act = "pass" | "strip" | "drop" | { status: number; body: string };
async function proxy(hook: (path: string) => Act | Promise<Act>) {
  const server = createServer(async (req: IncomingMessage, res) => {
    const path = req.url ?? "", act = await hook(path);
    if (act === "drop") { req.socket.destroy(); return; }
    if (typeof act === "object") { res.writeHead(act.status, { "content-type": "application/json" }); res.end(act.body); return; }
    const target = new URL(robinBox.base), { "accept-encoding": _plain, ...headers } = req.headers;
    const out = request({ host: target.hostname, port: target.port, path, method: req.method, headers: { ...headers, host: target.host } }, (up) => {
      if (act !== "strip" || !path.endsWith("/project")) { res.writeHead(up.statusCode ?? 502, up.headers); up.pipe(res); return; }
      let text = "";
      up.setEncoding("utf8");
      up.on("data", (chunk) => { text += chunk; });
      up.on("end", () => {
        const data = JSON.parse(text);
        delete data.pings;
        delete data.recipients;
        const body = JSON.stringify(data);
        res.writeHead(up.statusCode ?? 502, { "content-type": "application/json", "content-length": Buffer.byteLength(body) });
        res.end(body);
      });
    });
    req.pipe(out);
  });
  fakes.push(server);
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  return `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
}

before(async () => {
  robinBox = await sandbox();
  const projects = join(robinBox.dir, "Projects"), ship = join(projects, "Blue Anchor");
  clientsA = join(robinBox.dir, "Clients A");
  const clientsB = join(robinBox.dir, "Clients B");
  mkdirSync(join(ship, "Shared", "Inbox"), { recursive: true });
  writeFileSync(join(ship, "project.json"), JSON.stringify({ name: "Blue Anchor" }));
  for (const root of [clientsA, clientsB]) mkdirSync(join(root, "Beta"), { recursive: true });
  configure(robinBox, (c) => {
    c.instance = { product: "Blue Anchor OS", owner: "Robin", brand: "Blue Anchor", short: "OS", pronoun: "he" };
    c.projects = { roots: [{ path: projects, kind: "mine" }, { path: clientsA, kind: "client" }, { path: clientsB, kind: "client" }] };
  });
  bruceBox = await sandbox();
  [robinSrv, bruceSrv] = await Promise.all([start(robinBox, { BWOS_USERS: `reader:viewer:${VIEWER}` }), start(bruceBox, { BWOS_CONNECTED_TIMEOUT_MS: "1500" })]);
  robin = client(robinBox);
  ({ id: project, ref } = ok(await robin.get("/os/api/projects")).projects.find((p: any) => p.name === "Blue Anchor"));
  base = `/os/api/projects/${project}`;
  const key = async (label: string, role: string) => ok(await robin.post(base + "/bridge-keys", { label, role }));
  ({ key: bruceKey, record: { id: bruceKeyId } } = await key("Bruce", "collaborator"));
  ({ key: kiraKey, record: { id: kiraKeyId } } = await key("Kira", "collaborator"));
  ({ key: viewerKey } = await key("Watcher", "viewer"));
  ({ key: spareKey, record: { id: spareKeyId } } = await key("Spare", "collaborator"));
});

after(async () => {
  for (const server of fakes) { server.closeAllConnections?.(); server.close(); }
  await Promise.all([robinSrv && stop(robinSrv), bruceSrv && stop(bruceSrv)]);
  for (const box of [robinBox, bruceBox, local]) if (box) rmSync(box.dir, { recursive: true, force: true });
});

test("the owner's own changes never notify; a collaborator's routine edits stay quiet under Pings & major", async () => {
  await clearAll(robinBox);
  ok(await owner("POST", base + "/links", { title: "Owner link", url: "https://example.test/o" }));
  ok(await owner("POST", base + "/tasks", { title: "Owner task" }));
  ok(await bridge(bruceKey, "POST", "/links", { title: "Bruce link", url: "https://example.test/b" }));
  ok(await bridge(bruceKey, "POST", "/tasks", { title: "Bruce task" }));
  ok(await bridge(bruceKey, "POST", "/comments", { body: "Looks good" }));
  assert.deepEqual(await notices(robinBox), []);
  assert.equal(ok(await owner("GET", base + "/collab")).notifyMode, "default");
});

test("All updates: a collaborator's burst is one low notice; Off: nothing, not even a major drop", async () => {
  assert.deepEqual(await setMode("all"), { notifyMode: "all" });
  ok(await bridge(kiraKey, "POST", "/tasks", { title: "Kira task one" }));
  ok(await bridge(kiraKey, "POST", "/tasks", { title: "Kira task two" }));
  ok(await bridge(kiraKey, "POST", "/decisions", { title: "Use blue" }));
  const got = await notices(robinBox);
  assert.equal(got.length, 1, JSON.stringify(got));
  assert.deepEqual([got[0].urgency, got[0].title, got[0].url], ["low", "Kira is working on Blue Anchor", pageUrl()]);
  ok(await owner("POST", base + "/tasks", { title: "Owner again" }));
  assert.equal((await notices(robinBox)).length, 1, "still nothing for the owner's own");

  await clearAll(robinBox);
  await setMode("off");
  ok(await bridge(kiraKey, "POST", "/tasks", { title: "Kira task three" }));
  ok(await bridge(kiraKey, "POST", "/checks", { title: "Off checks", items: [{ id: "a", title: "A" }] }));
  ok(await bridge(kiraKey, "POST", "/pings", { message: "Can you look?" }));
  assert.deepEqual(await notices(robinBox), []);
  await setMode("default");
});

test("major drops notify under the default: build checks pushed, a file on the share link", async () => {
  await clearAll(robinBox);
  ok(await bridge(kiraKey, "POST", "/checks", { title: "Phone pass", items: [{ id: "a", title: "Loads" }] }));
  let got = await notices(robinBox);
  assert.deepEqual(got.map((n) => [n.title, n.urgency]), [["New build checks on Blue Anchor", "normal"]]);
  assert.match(got[0].body, /Kira sent the build checks/);

  // the share link: a collaborator signs in and drops a file in Shared/Inbox
  const share = ok(await owner("PUT", base + "/share", { enabled: true, pin: PIN, collaboratorEnabled: true }));
  shareToken = share.token;
  const cookie = await shareSignIn("Dana");
  const form = new FormData();
  form.append("file", new Blob(["hello"]), "site photo.png");
  const up = await fetch(robinBox.base + `/share/p/${shareToken}/upload`, { method: "POST", redirect: "manual", headers: { cookie, ...SAME }, body: form });
  assert.equal(up.status, 303);
  got = await notices(robinBox);
  assert.equal(got[0].title, "New file on Blue Anchor");
  // the upload's line says it was a major drop, so a connected OS raises it too
  assert.equal(ok(await bridge(kiraKey, "GET", "/activity")).activity.find((a: any) => a.text.includes("site photo.png"))?.kind, "major");

  // and a ping from the share link: to the owner only, the typed name marked as typed
  const pinged = await sharePing(cookie, { message: "Photos are up", url: "https://example.test/photos" });
  assert.equal(pinged.status, 303);
  assert.match(pinged.headers.get("location") ?? "", /done=pinged/);
  got = await notices(robinBox);
  assert.match(got[0].title, /^Dana.* pinged Blue Anchor$/);
  assert.equal(got[0].body, "Photos are up");
  assert.equal((await sharePing("", { message: "Hi" })).status, 401);
  // the page offers it, with the owner's name
  const page = await (await fetch(robinBox.base + `/share/p/${shareToken}`, { headers: { cookie } })).text();
  assert.match(page, /Share an Update with Robin/);
  assert.match(page, /Also tell Robin/);
});

test("pings: who they reach, who sees them, and what a key may do", async () => {
  await clearAll(robinBox);
  // the owner pings Kira alone: no notice for the owner's own ping; Kira sees it, the owner doesn't
  const toKira = ok(await owner("POST", base + "/pings", { message: "Kira, check the header", to: ["Kira"] }));
  assert.deepEqual([toKira.to, toKira.targets, toKira.toLabel], ["selected", [kiraKeyId], "Kira"]);
  assert.equal(toKira.senderKeyId, undefined);
  const everyone = ok(await owner("POST", base + "/pings", { message: "Shipping Friday" }));
  assert.equal(everyone.to, "all", "the owner's default is everyone");
  assert.deepEqual(await notices(robinBox), []);
  const kiraSees = ok(await bridge(kiraKey, "GET", "/pings"));
  // Kira sees pings to everyone, to her, and her own (her "Can you look?" from earlier, marked as hers)
  assert.deepEqual(kiraSees.pings.map((p: any) => p.message), ["Shipping Friday", "Kira, check the header", "Can you look?"]);
  assert.deepEqual(kiraSees.pings.map((p: any) => !!p.self), [false, false, true]);
  assert.deepEqual(kiraSees.pings[1].toLabel, "Kira", "a ping to her alone says so");
  assert.deepEqual(kiraSees.self, { id: kiraKeyId, label: "Kira" });
  assert.ok(kiraSees.recipients.some((r: any) => r.id === kiraKeyId && r.self));
  const bruceSees = ok(await bridge(bruceKey, "GET", "/pings"));
  assert.deepEqual(bruceSees.pings.map((p: any) => p.message), ["Shipping Friday"]);
  assert.ok(!JSON.stringify(bruceSees).includes("senderKeyId") && !JSON.stringify(bruceSees).includes(kiraKey));
  // the project overview carries the same, for that key
  assert.deepEqual(ok(await bridge(bruceKey, "GET", "/project")).pings.map((p: any) => p.message), ["Shipping Friday"]);
  // the activity: a ping to some people is the owner's line only
  const shared = ok(await bridge(bruceKey, "GET", "/activity")).activity.map((a: any) => a.text).join("\n");
  assert.ok(!shared.includes("check the header") && shared.includes("Shipping Friday"));

  // a collaborator pings: the owner by default (a notice), or names; unknown names and themselves are refused
  const toRobin = ok(await bridge(bruceKey, "POST", "/pings", { message: "Finished the reminder email, take a look", url: "https://example.test/email" }));
  assert.deepEqual([toRobin.to, toRobin.toLabel, toRobin.self], ["owner", "Robin", true]);
  let got = await notices(robinBox);
  assert.deepEqual(got.map((n) => [n.title, n.body, n.url]), [["Bruce pinged Blue Anchor", "Finished the reminder email, take a look", pageUrl()]]);
  ok(await bridge(bruceKey, "POST", "/pings", { message: "Kira only", to: ["Kira"] }));
  assert.equal((await notices(robinBox)).length, 1, "a ping that doesn't reach the owner raises nothing here");
  assert.equal((await bridge(bruceKey, "POST", "/pings", { message: "x", to: ["Nobody Here"] })).status, 400);
  assert.equal((await bridge(bruceKey, "POST", "/pings", { message: "x", to: ["Bruce"] })).status, 400);
  assert.equal((await bridge(bruceKey, "POST", "/pings", { message: "" })).status, 400);
  assert.equal((await bridge(bruceKey, "POST", "/pings", { message: "x".repeat(301) })).status, 400);
  assert.equal((await bridge(bruceKey, "POST", "/pings", { message: "x", url: "javascript:alert(1)" })).status, 400);
  // a viewer reads pings to everyone, can't send, and gets no list of people
  const viewer = ok(await bridge(viewerKey, "GET", "/pings"));
  assert.deepEqual(viewer.recipients, []);
  assert.ok(viewer.pings.every((p: any) => p.to === "all"));
  assert.equal((await bridge(viewerKey, "POST", "/pings", { message: "Hi" })).status, 403);

  // "Also notify" on a change makes it a ping; "quiet" keeps it quiet
  await clearAll(robinBox);
  ok(await bridge(kiraKey, "POST", "/links", { title: "Staging", url: "https://example.test/staging", notify: "owner" }));
  got = await notices(robinBox);
  assert.equal(got.length, 1);
  assert.equal(got[0].title, "Kira pinged Blue Anchor");
  assert.match(got[0].body, /Staging/);
  ok(await bridge(kiraKey, "POST", "/checks", { title: "Quiet checks", items: [{ id: "a", title: "A" }], notify: "quiet" }));
  assert.equal((await notices(robinBox)).length, 1, "quiet: not even the major notice");
  assert.equal((await bridge(kiraKey, "POST", "/tasks", { title: "Bad notify", notify: ["Nobody Here"] })).status, 400);
  assert.ok(!ok(await owner("GET", base + "/collab")).tasks.some((t: any) => t.title === "Bad notify"), "a bad notify changes nothing");

  // agents: projects.ping (Robin by default) and projects.pings
  const agent = await call(robinBox, "POST", `/os/api/agent/projects/${project}/pings`, { key: AGENT_KEY, body: { message: "Build 4 is up" } });
  assert.equal(ok(agent).to, "owner");
  assert.equal((await notices(robinBox))[0].title, "Mira pinged Blue Anchor");
  const listed = ok(await call(robinBox, "GET", `/os/api/agent/projects/${project}/pings`, { key: AGENT_KEY }));
  assert.ok(listed.recipients.some((r: any) => r.label === "Kira") && listed.pings[0].message === "Build 4 is up");
});

test("a ping to some people shows each of them only themselves among the rest", async () => {
  const both = ok(await owner("POST", base + "/pings", { message: "Both of you, review the deck", to: ["Kira", "Bruce"] }));
  assert.deepEqual([...both.targets].sort(), [bruceKeyId, kiraKeyId].sort(), "the owner sees everyone it went to");
  const seen = async (key: string) => ok(await bridge(key, "GET", "/pings")).pings.find((p: any) => p.id === both.id);
  const kira = await seen(kiraKey), bruceView = await seen(bruceKey);
  assert.deepEqual([kira.targets, kira.toLabel], [[kiraKeyId], "Kira and others"]);
  assert.deepEqual([bruceView.targets, bruceView.toLabel], [[bruceKeyId], "Bruce and others"]);
  assert.ok(!JSON.stringify(kira).includes(bruceKeyId) && !JSON.stringify(kira).includes("Bruce"), "Kira never learns who else");
  assert.deepEqual(ok(await bridge(kiraKey, "GET", "/project")).pings.find((p: any) => p.id === both.id).toLabel, "Kira and others");
  // the sender's own ping stays whole for them
  const fromKira = ok(await bridge(kiraKey, "POST", "/pings", { message: "Robin and Bruce: done", to: ["Bruce", "Robin"] }));
  assert.equal(fromKira.toLabel, "Bruce, Robin");
  const mine = ok(await bridge(kiraKey, "GET", "/pings")).pings.find((p: any) => p.id === fromKira.id);
  assert.deepEqual([mine.self, mine.toLabel, mine.targets.length], [true, "Bruce, Robin", 2]);
  const forBruce = ok(await bridge(bruceKey, "GET", "/pings")).pings.find((p: any) => p.id === fromKira.id);
  assert.deepEqual([forBruce.targets, forBruce.toLabel], [[bruceKeyId], "Bruce and others"]);
});

test("a ping never carries a secret: its words are cleaned, a link with one is refused, and old ones are cleaned on the way out", async () => {
  await clearAll(robinBox);
  const leaked = ok(await bridge(kiraKey, "POST", "/pings", { message: `Use ${spareKey} and password=hunter2 to get in` }));
  assert.ok(!leaked.message.includes(spareKey) && !leaked.message.includes("hunter2"), leaked.message);
  assert.match(leaked.message, /\[redacted\]/);
  const got = await notices(robinBox);
  assert.ok(!got[0].body.includes("hunter2") && !got[0].body.includes("bwp_"), got[0].body);
  const lines = JSON.stringify(ok(await owner("GET", base + "/collab")).activity);
  assert.ok(!lines.includes("hunter2") && !lines.includes(spareKey));
  for (const url of ["https://kira:secret@example.test/x", `https://example.test/?k=${spareKey}`, "https://example.test/?api_key=abcdef123456"]) {
    const r = await bridge(kiraKey, "POST", "/pings", { message: "Look", url });
    assert.equal(r.status, 400, url);
    assert.equal(r.data.error, "Remove any password or key from that link before sharing it.");
  }
  assert.equal((await owner("POST", base + "/pings", { message: "Look", url: "https://robin:pw@example.test/" })).status, 400);
  // a ping an earlier OS kept with a secret in it is cleaned when it's read
  const file = join(robinBox.dir, "data", "project-collab.json"), store = JSON.parse(readFileSync(file, "utf8"));
  const scope = store.scopes.find((s: any) => s.pings?.length);
  scope.pings.unshift({
    id: randomUUID(), project, message: `Old one: password=hunter3 ${spareKey}`, url: "https://kira:pw@example.test/old", targetType: null, targetId: null,
    by: "Robin", via: "owner", to: "all", targets: [], toLabel: "Everyone", createdAt: new Date().toISOString(),
  });
  writeFileSync(file, JSON.stringify(store));
  const old = ok(await bridge(bruceKey, "GET", "/pings")).pings[0];
  assert.ok(old.message.startsWith("Old one") && !old.message.includes("hunter3") && !old.message.includes("bwp_"), old.message);
  assert.equal(old.url, null);
});

test("a change that asks to ping is checked first, and is saved with its ping", async () => {
  const { key: burstKey, record: { id: burstId } } = ok(await robin.post(base + "/bridge-keys", { label: "Burst", role: "collaborator" }));
  for (let i = 0; i < 20; i++) ok(await bridge(burstKey, "POST", "/pings", { message: `Burst ${i}`, to: ["Kira"] }));
  const held = await bridge(burstKey, "POST", "/tasks", { title: "Held task", notify: "owner" });
  assert.equal(held.status, 429);
  assert.ok(!ok(await owner("GET", base + "/collab")).tasks.some((t: any) => t.title === "Held task"), "over the hour's pings: nothing saved");
  ok(await bridge(burstKey, "POST", "/tasks", { title: "Quiet task", notify: "quiet" }));
  ok(await bridge(kiraKey, "POST", "/decisions", { title: "Ship Friday", notify: "owner" }));
  const c = ok(await owner("GET", base + "/collab"));
  assert.ok(c.decisions.some((d: any) => d.title === "Ship Friday") && c.pings.some((p: any) => p.message.includes("Ship Friday")));
  ok(await robin.del(`${base}/bridge-keys/${burstId}`));
});

test("activity lines say what a change asked for, never which key made it", async () => {
  ok(await bridge(kiraKey, "POST", "/checks", { title: "Marked checks", items: [{ id: "a", title: "A" }] }));
  ok(await bridge(kiraKey, "POST", "/tasks", { title: "Hushed task", notify: "quiet" }));
  ok(await bridge(kiraKey, "POST", "/tasks", { title: "Told task", notify: "all" }));
  const kiraLines = ok(await bridge(kiraKey, "GET", "/activity")).activity;
  const line = (words: string) => kiraLines.find((a: any) => a.text.includes(words));
  assert.deepEqual([line("Marked checks").kind, line("Marked checks").self], ["major", true]);
  assert.deepEqual([line("Hushed task").quiet, line("Hushed task").self], [true, true]);
  assert.equal(line("Told task").kind, "ping");
  const bruceLines = ok(await bridge(bruceKey, "GET", "/activity")).activity;
  assert.ok(!bruceLines.find((a: any) => a.text.includes("Marked checks")).self, "another key's line isn't Bruce's own");
  const all = JSON.stringify([kiraLines, bruceLines, ok(await owner("GET", base + "/collab")).activity,
    ok(await call(robinBox, "GET", `/os/api/agent/projects/${project}/activity`, { key: AGENT_KEY })).activity]);
  assert.ok(!all.includes("actorKeyId") && !all.includes(kiraKeyId));
});

test("a project goes by its lasting name: alerts, links and the page's sends follow the folder, never the id", async () => {
  const list = ok(await robin.get("/os/api/projects")).projects;
  const ships = list.find((p: any) => p.id === project);
  assert.equal(ships.ref, "p_" + createHash("sha256").update(ships.path).digest("hex").slice(0, 16));
  assert.equal(ok(await owner("GET", base + "/collab")).ref, ref);
  // the alerts choice is kept under the lasting name
  ok(await owner("PUT", base + "/notify", { mode: "all", projectRef: ref }));
  assert.deepEqual(ok(await owner("GET", "/os/api/notify/settings")).projects.projects, { [ref]: "all" });
  // the page sends what it showed; another folder's name is refused and nothing is saved or sent
  const wrong = "p_" + "0".repeat(16);
  for (const [method, path, body] of [["PUT", "/notify", { mode: "off" }], ["POST", "/pings", { message: "Moved ping" }], ["POST", "/tasks", { title: "Moved task", notify: "all" }],
    ["POST", "/decisions", { title: "Moved decision" }], ["POST", "/tasks", { title: "Bad ref", projectRef: "nope" }]] as const) {
    const r = await owner(method, base + path, { projectRef: wrong, ...body });
    assert.equal(r.status, 409, `${method} ${path}`);
    assert.equal(r.data.error, "This project moved or went offline. Reload before sending.");
  }
  const after = ok(await owner("GET", base + "/collab"));
  assert.equal(after.notifyMode, "all");
  assert.ok(!after.tasks.some((t: any) => /Moved|Bad ref/.test(t.title)) && !after.pings.some((p: any) => p.message === "Moved ping"));
  ok(await owner("PUT", base + "/notify", { mode: "default", projectRef: ref }));

  // two folders named Beta: with the first one's root offline its id is out of reach, never the second's; and neither the
  // first's alerts choice nor its page's sends go to the second
  const betas = list.filter((p: any) => p.name === "Beta");
  const first = betas.find((p: any) => p.path.startsWith(clientsA))!;
  ok(await owner("PUT", `/os/api/projects/${first.id}/notify`, { mode: "off", projectRef: first.ref }));
  renameSync(clientsA, clientsA + " away");
  try {
    const left = ok(await robin.get("/os/api/projects")).projects.filter((p: any) => p.name === "Beta"), [other] = left;
    assert.ok(left.length === 1 && other.id !== first.id && other.ref !== first.ref, "the other Beta keeps its own id");
    assert.equal((await owner("POST", `/os/api/projects/${first.id}/pings`, { message: "For the first Beta", projectRef: first.ref })).status, 503);
    assert.equal(ok(await owner("GET", `/os/api/projects/${other.id}/collab`)).notifyMode, "default", "the Off stayed with the first folder");
    assert.equal((await owner("POST", `/os/api/projects/${other.id}/pings`, { message: "For the first Beta", projectRef: first.ref })).status, 409);
    assert.ok(!ok(await owner("GET", `/os/api/projects/${other.id}/collab`)).pings.length, "nothing reached the other Beta");
  } finally { renameSync(clientsA + " away", clientsA); }
  assert.equal(ok(await owner("GET", `/os/api/projects/${first.id}/collab`)).notifyMode, "off", "back online, its choice is back");
  ok(await owner("PUT", `/os/api/projects/${first.id}/notify`, { mode: "default", projectRef: first.ref }));
});

test("the share link: only this page's forms count, one pool of pings for every name, and a stale sign-in shows signed out", async () => {
  const host = new URL(robinBox.base).host;
  const out = (headers: Record<string, string>) => fetch(robinBox.base + `/share/p/${shareToken}/sign-out`, { method: "POST", redirect: "manual", headers });
  for (const headers of [SAME, { referer: `${robinBox.base}/share/p/${shareToken}` }, { origin: robinBox.base }, { origin: `https://${host}` },
    { origin: `https://${host}`, "x-forwarded-proto": "http" }, { origin: `https://${host}`, "x-forwarded-proto": "https" }])
    assert.equal((await out(headers)).status, 303, JSON.stringify(headers));
  for (const headers of [{}, { "sec-fetch-site": "cross-site" }, { "sec-fetch-site": "same-site" }, { "sec-fetch-site": "none" }, { origin: "null" },
    { origin: "http://evil.test" }, { origin: `http://${host}`, "x-forwarded-proto": "https" }, { referer: "http://evil.test/x" },
    { referer: `http://${host}/x`, "x-forwarded-proto": "https" }, { origin: "http://evil.test", "sec-fetch-site": "same-origin" }])
    assert.equal((await out(headers)).status, 403, JSON.stringify(headers));

  // 20 pings an hour from the link in all: Dana's one so far, then whoever signs in under whatever name
  await clearAll(robinBox);
  const dana = await shareSignIn("Dana"), eve = await shareSignIn("Eve"), fay = await shareSignIn("Fay");
  for (let i = 0; i < 10; i++) assert.equal((await sharePing(dana, { message: `Dana ${i}` })).status, 303);
  for (let i = 0; i < 9; i++) assert.equal((await sharePing(eve, { message: `Eve ${i}` })).status, 303);
  assert.equal((await sharePing(fay, { message: "Fay's first" })).status, 429, "a new name doesn't start the count over");

  // an error page is drawn for who's signed in when it's shown: the PIN changed while a file was on its way
  const answer = await new Promise<{ status: number; body: string }>((resolve, reject) => {
    const req = request(robinBox.base + `/share/p/${shareToken}/upload`, {
      method: "POST", headers: { cookie: dana, ...SAME, "content-type": "multipart/form-data; boundary=XX" },
    }, (res) => {
      let body = "";
      res.setEncoding("utf8");
      res.on("data", (chunk) => { body += chunk; });
      res.on("end", () => resolve({ status: res.statusCode ?? 0, body }));
    });
    req.on("error", reject);
    req.write("--XX\r\n");
    // the server has the sign-in from the request's start before the PIN changes
    wait(150).then(() => owner("PUT", base + "/share", { enabled: true, pin: "ships-9999", collaboratorEnabled: true }))
      .then((r) => { ok(r); req.end('Content-Disposition: form-data; name="other"\r\n\r\nx\r\n--XX--\r\n'); }, reject);
  });
  assert.equal(answer.status, 400);
  assert.ok(!answer.body.includes("Signed in as"), "not drawn for the sign-in from before the PIN changed");
  assert.match(answer.body, /name="pin"/);
});

test("Settings: a view-only sign-in sees the project alerts' default, never the owner's per-project choices", async () => {
  ok(await owner("PUT", base + "/notify", { mode: "off" }));
  const asViewer = ok(await call(robinBox, "GET", "/os/api/notify/settings", { cookie: VIEWER }));
  assert.deepEqual(asViewer.projects, { mode: "pings", projects: {} });
  assert.deepEqual(ok(await owner("GET", "/os/api/notify/settings")).projects.projects, { [ref]: "off" });
  ok(await owner("PUT", base + "/notify", { mode: "default" }));
});

test("a runaway sender is held at 20 pings an hour; a revoked key gets nothing", async () => {
  for (let i = 0; i < 20; i++) ok(await bridge(spareKey, "POST", "/pings", { message: `Ping ${i}`, to: ["Kira"] }));
  const held = await bridge(spareKey, "POST", "/pings", { message: "One too many", to: ["Kira"] });
  assert.equal(held.status, 429);
  ok(await robin.del(`${base}/bridge-keys/${spareKeyId}`));
  assert.equal((await bridge(spareKey, "GET", "/pings")).status, 401);
  assert.ok(!ok(await bridge(kiraKey, "GET", "/pings")).recipients.some((r: any) => r.id === spareKeyId), "a revoked key isn't someone to ping");
});

test("the watcher: a first look learns quietly, then new pings for this OS raise a notice; its own and others' don't", async () => {
  connId = ok(await bruce("POST", "/os/api/connected-projects", { url: robinBox.base, key: bruceKey, label: "Robin — Blue Anchor" })).connection.id;
  await clearAll(bruceBox);
  const first = await watch();
  assert.equal(first.raised, 0);
  assert.ok(first.checked >= 1);
  assert.deepEqual(await notices(bruceBox), []);

  ok(await owner("POST", base + "/pings", { message: "Bruce, the proof is ready", to: ["Bruce"] }));
  ok(await owner("POST", base + "/pings", { message: "For Kira only", to: ["Kira"] }));
  // The owner's own ping, sent from his OS through the connection, comes back as his own: no notice
  const mine = ok(await bruce("POST", `/os/api/connected-projects/${connId}/pings`, { message: "On it" }));
  assert.equal(mine.toLabel, "Robin");
  assert.equal((await watch()).raised, 1);
  const got = await notices(bruceBox);
  const robinHost = new URL(robinBox.base).host;
  assert.deepEqual(got.map((n) => [n.title, n.body, n.url]), [[`Robin — Blue Anchor · ping from Robin (${robinHost})`, "Bruce, the proof is ready", `/?connected=${connId}`]]);
  assert.equal((await watch()).raised, 0, "the same ping isn't raised twice");

  // the connection's own Alerts: Off asks nothing; back on, it learns again quietly
  assert.deepEqual(ok(await bruce("PUT", `/os/api/connected-projects/${connId}/notify`, { mode: "off" })), { notifyMode: "off" });
  assert.equal(ok(await bruce("GET", `/os/api/connected-projects/${connId}/overview`)).notifyMode, "off");
  ok(await owner("POST", base + "/pings", { message: "While you were off", to: "all" }));
  assert.equal((await watch()).raised, 0);
  ok(await bruce("PUT", `/os/api/connected-projects/${connId}/notify`, { mode: "default" }));
  assert.equal((await watch()).raised, 0, "back on: learns where things stand");

  // major drops there raise here under Pings & major: not a quiet one
  await clearAll(bruceBox);
  ok(await bridge(kiraKey, "POST", "/checks", { title: "Their checks", items: [{ id: "a", title: "A" }] }));
  ok(await bridge(kiraKey, "POST", "/checks", { title: "Hush checks", items: [{ id: "a", title: "A" }], notify: "quiet" }));
  assert.equal((await watch()).raised, 1);
  const major = await notices(bruceBox);
  assert.deepEqual(major.map((n) => n.title), [`Robin — Blue Anchor · update from Kira (${robinHost})`]);
  assert.match(major[0].body, /Their checks/);

  // All updates: routine activity there (not his own, not a quiet one, not a ping's line) is one low notice
  ok(await bruce("PUT", `/os/api/connected-projects/${connId}/notify`, { mode: "all" }));
  await watch(); // learns where things stand again
  ok(await bridge(kiraKey, "POST", "/tasks", { title: "Kira's new task" }));
  ok(await bridge(kiraKey, "POST", "/tasks", { title: "Kira's quiet task", notify: "quiet" }));
  ok(await bruce("POST", `/os/api/connected-projects/${connId}/tasks`, { title: "Bruce's own task" }));
  await clearAll(bruceBox);
  assert.equal((await watch()).raised, 1);
  const routine = await notices(bruceBox);
  assert.deepEqual([routine.length, routine[0].urgency, routine[0].title], [1, "low", "Robin — Blue Anchor · new activity"]);
  assert.match(routine[0].body, /Kira's new task/);
  assert.ok(!routine[0].body.includes("Bruce's own task") && !routine[0].body.includes("quiet task") && !routine[0].body.includes("more"));
  ok(await bruce("PUT", `/os/api/connected-projects/${connId}/notify`, { mode: "default" }));
});

test("the watcher: a flood is three notices a look and twelve an hour, oldest first, the rest folded into one", async () => {
  // only this connection is watched while the flood comes in
  ok(await bruce("PUT", `/os/api/connected-projects/${connId}/notify`, { mode: "off" }));
  const flood = ok(await bruce("POST", "/os/api/connected-projects", { url: robinBox.base, key: kiraKey, label: "Flood" })).connection.id;
  await watch();
  await clearAll(bruceBox);
  const pings = async (n: number, from: number) => { for (let i = 0; i < n; i++) ok(await owner("POST", base + "/pings", { message: `Flood ${from + i}`, to: "all" })); };
  await pings(5, 1);
  await watch();
  let got = await notices(bruceBox);
  const robinHost = new URL(robinBox.base).host;
  const pingTitle = `Flood · ping from Robin (${robinHost})`;
  assert.deepEqual(got.map((n) => [n.title, n.body]), [
    ["Flood · +2 more updates", "Flood 5"], [pingTitle, "Flood 3"], [pingTitle, "Flood 2"], [pingTitle, "Flood 1"],
  ]);
  // a second overflow batch inside 10 min still surfaces its own "+2 more updates" summary
  await pings(5, 6);
  await watch();
  got = await notices(bruceBox);
  assert.equal(got.filter((n) => n.title === "Flood · +2 more updates").length, 2, "second overflow batch gets its own summary");
  // two more looks of three: 12 on their own this hour; then nothing on its own, however many come
  for (let look = 0; look < 2; look++) { await pings(3, 15 + look * 3); await watch(); }
  await pings(2, 30);
  await watch();
  got = await notices(bruceBox);
  assert.equal(got.filter((n) => n.title === pingTitle).length, 12, JSON.stringify(got.map((n) => n.body)));
  assert.ok(!got.some((n) => n.title === pingTitle && (n.body === "Flood 30" || n.body === "Flood 31")), "past the hour's twelve: folded");
  assert.ok(got.some((n) => n.title === "Flood · +2 more updates" && n.body === "Flood 31"), "hourly-cap overflow gets a summary");
  assert.equal((await watch()).raised, 0, "and seen: nothing comes back on the next look");
  ok(await bruce("DELETE", `/os/api/connected-projects/${flood}`));
  ok(await bruce("PUT", `/os/api/connected-projects/${connId}/notify`, { mode: "default" }));
  await watch();
});

test("the watcher: one look at a time, a connection that's gone or ended mid-look raises nothing, and one that can't be reached waits", async () => {
  ok(await bruce("PUT", `/os/api/connected-projects/${connId}/notify`, { mode: "off" }));
  let holdPings: Promise<void> | null = null, holdActivity: Promise<void> | null = null, pingsAsked = 0, activityAsked = 0;
  let mode: "pass" | "drop" | "ended" = "pass";
  const at = await proxy(async (path) => {
    if (path.endsWith("/pings")) {
      pingsAsked++;
      if (mode === "drop") return "drop";
      if (mode === "ended") return { status: 401, body: '{"error":"no"}' };
      if (holdPings) await holdPings;
    }
    if (path.endsWith("/activity")) { activityAsked++; if (holdActivity) await holdActivity; }
    return "pass";
  });
  const until = async (check: () => boolean) => { for (let i = 0; i < 100 && !check(); i++) await wait(10); assert.ok(check()); };
  const slow = ok(await bruce("POST", "/os/api/connected-projects", { url: at, key: kiraKey, label: "Slow" })).connection.id;
  await watch();
  await clearAll(bruceBox);

  // the timer and Look now share one look
  let release!: () => void;
  holdPings = new Promise<void>((resolve) => { release = resolve; });
  const asked = pingsAsked, one = watch();
  await until(() => pingsAsked > asked);
  const two = watch();
  await wait(100);
  holdPings = null;
  release();
  assert.deepEqual(await one, await two);
  assert.equal(pingsAsked, asked + 1, "one look, not two");

  // disconnected while it was being asked: nothing is raised
  ok(await owner("POST", base + "/pings", { message: "Too late for Slow", to: "all" }));
  holdActivity = new Promise<void>((resolve) => { release = resolve; });
  const seenActivity = activityAsked, pending = watch();
  await until(() => activityAsked > seenActivity);
  ok(await bruce("DELETE", `/os/api/connected-projects/${slow}`));
  holdActivity = null;
  release();
  await pending;
  assert.ok(!(await notices(bruceBox)).some((n) => n.title.startsWith("Slow")), "a connection that's gone raises nothing");

  // can't be reached: asked again only after a wait
  const down = ok(await bruce("POST", "/os/api/connected-projects", { url: at, key: kiraKey, label: "Down" })).connection.id;
  mode = "drop";
  const before = pingsAsked;
  await watch();
  await watch();
  assert.equal(pingsAsked, before + 1, "the second look waits it out");
  ok(await bruce("DELETE", `/os/api/connected-projects/${down}`));

  // access ended: the connection says so, and isn't asked again
  mode = "ended";
  const ended = ok(await bruce("POST", "/os/api/connected-projects", { url: at, key: kiraKey, label: "Ended" })).connection.id;
  await watch();
  const listed = ok(await bruce("GET", "/os/api/connected-projects")).connections.find((c: any) => c.id === ended);
  assert.equal(listed.state, "revoked");
  const afterEnd = pingsAsked;
  await watch();
  assert.equal(pingsAsked, afterEnd, "an ended connection isn't asked again");
  ok(await bruce("DELETE", `/os/api/connected-projects/${ended}`));
  ok(await bruce("PUT", `/os/api/connected-projects/${connId}/notify`, { mode: "default" }));
  await watch();
});

test("an older OS without pings is skipped quietly and said so; a bad notify never leaves this OS", async () => {
  const oldBase = await proxy((path) => (path.endsWith("/pings") ? { status: 404, body: '{"error":"not found"}' } : "strip"));
  oldConnId = ok(await bruce("POST", "/os/api/connected-projects", { url: oldBase, key: kiraKey, label: "Old OS" })).connection.id;
  await clearAll(bruceBox);
  const r = await watch();
  assert.equal(r.raised, 0);
  assert.deepEqual(await notices(bruceBox), []);
  assert.equal(ok(await bruce("GET", "/os/api/connected-projects")).connections.find((c: any) => c.id === oldConnId).pingsSupported, false);
  assert.equal(ok(await bruce("GET", `/os/api/connected-projects/${oldConnId}/overview`)).remote.pingsSupported, false);
  assert.equal(ok(await bruce("GET", `/os/api/connected-projects/${connId}/overview`)).remote.pingsSupported, true);
  assert.equal((await bruce("POST", `/os/api/connected-projects/${oldConnId}/tasks`, { title: "x", notify: { evil: true } })).status, 400);
  ok(await bruce("DELETE", `/os/api/connected-projects/${oldConnId}`));
});

test("Settings: the projects category and the default mode come back in the overview; owner routes refuse a key", async () => {
  const settings = ok(await owner("GET", "/os/api/notify/settings"));
  assert.deepEqual(settings.projects.mode, "pings");
  assert.ok(settings.categories.some((c: any) => c.id === "projects"));
  ok(await owner("PUT", "/os/api/notify/settings", { projects: { mode: "all", projects: { [ref]: "off" } } }));
  assert.equal(ok(await owner("GET", base + "/collab")).notifyMode, "off");
  assert.equal((await owner("PUT", "/os/api/notify/settings", { projects: { mode: "loud" } })).status, 400);
  assert.equal((await owner("PUT", "/os/api/notify/settings", { projects: { projects: { [project]: "off" } } })).status, 400, "a slug id isn't a project key");
  ok(await owner("PUT", "/os/api/notify/settings", { projects: { mode: "pings", projects: { [ref]: null } } }));
  assert.ok([401, 403].includes((await call(robinBox, "POST", base + "/pings", { key: AGENT_KEY, body: { message: "x" } })).status));
  assert.ok([401, 403].includes((await call(robinBox, "PUT", base + "/notify", { key: AGENT_KEY, body: { mode: "off" } })).status));
});

test("connect codes are scrubbed in pings and activity; outbound connected pings block credential URLs", async () => {
  const code = "bwos-project:v1:eyJ1cmwiOiJodHRwOi8vMTI3LjAuMC4xIiwia2V5IjoiYndwXzAxMjM0NTY3ODlhYmNkZWYwMTIzNDU2Nzg5YWJjZGVmIn0";
  const sent = ok(await owner("POST", base + "/pings", { message: `Paste ${code} carefully`, to: "all" }));
  assert.ok(!sent.message.includes("bwos-project:v1:"), sent.message);
  assert.match(sent.message, /\[redacted\]/);
  const act = ok(await bridge(bruceKey, "GET", "/activity")).activity;
  assert.ok(!act.some((e: any) => String(e.text).includes("bwos-project:v1:")), "activity never leaks a connect code");
  // outbound connected ping rejects credential-bearing URLs before forwarding
  const badUrl = await bruce("POST", `/os/api/connected-projects/${connId}/pings`, { message: "Look", url: "https://user:pass@example.test/secret" });
  assert.equal(badUrl.status, 400);
});

// Run in-process tests after end-to-end: the 1,020-write bell-cap test blocks the event loop >5s on slower disks,
// which lets the throwaway servers' default 5s HTTP keep-alive timeout close pooled sockets before the first fetch.
test("a device's Projects choice: pings and major drops by default, routine edits only with All updates", () => {
  const prefs = (projects?: string) => ({ cats: projects ? { projects } : {}, quiet: { on: false, from: "22:00", to: "07:00" } }) as any;
  const routine = { category: "projects" as const, urgency: "low" as const }, ping = { category: "projects" as const, urgency: "normal" as const };
  assert.deepEqual([N.wants(prefs(), ping), N.wants(prefs(), routine)], [true, false], "default: pings and major only");
  assert.deepEqual([N.wants(prefs("all"), ping), N.wants(prefs("all"), routine)], [true, true]);
  assert.deepEqual([N.wants(prefs("off"), ping), N.wants(prefs("off"), routine)], [false, false]);
  assert.ok(N.overview().categories.some((c: any) => c.id === "projects" && c.options.join() === "off,pings,all"));
});

test("project alert prefs: keyed by a project's lasting name or a connection, own keys only, checked before anything is kept", () => {
  const A = "p_" + "a".repeat(16), B = "p_" + "b".repeat(16), C = "connected:" + "c".repeat(24);
  const plain = () => { const p = N.projectPrefs(); return { mode: p.mode, projects: { ...p.projects } }; };
  assert.deepEqual(plain(), { mode: "pings", projects: {} });
  assert.equal(N.projectMode(A), "pings");
  assert.equal(N.setProjectMode(A, "all"), "all");
  assert.equal(N.setProjectMode(C, "off"), "off");
  assert.deepEqual([N.projectMode(A), N.projectMode(C), N.projectChoice(B)], ["all", "off", "default"]);
  N.saveSettings({ projects: { mode: "off" } });
  assert.deepEqual([N.projectMode(B), N.projectMode(A)], ["off", "all"], "an override outlives a new default");
  assert.equal(N.setProjectMode(A, "default"), "default");
  assert.equal(N.projectMode(A), "off");
  // a slug id, a name from the prototype, a path or a connection id of another shape is never a project key
  const bad = [{ mode: "loud" }, { projects: { [A]: "sometimes" } }, { projects: { "../x": "all" } }, { projects: { alpha: "all" } },
    { projects: JSON.parse('{"__proto__":"all"}') }, { projects: { constructor: "off" } }, { projects: { prototype: "off" } }, { projects: { "connected:abc123": "off" } }];
  for (const input of bad) assert.throws(() => N.saveSettings({ projects: input }), (e: any) => e.code === 400, JSON.stringify(input));
  // stored prefs from anywhere: only own keys of the right shape count, and a prototype name never answers for a project
  N.setSetting("projects", JSON.parse(`{"mode":"pings","projects":{"__proto__":"off","constructor":"off","toString":"all","${B}":"all"}}`));
  const prefs = N.projectPrefs();
  assert.deepEqual(Object.keys(prefs.projects), [B]);
  assert.equal(Object.getPrototypeOf(prefs.projects), null);
  for (const name of ["constructor", "__proto__", "toString", "hasOwnProperty"]) {
    assert.equal(N.projectMode(name), "pings", name);
    assert.equal(N.projectChoice(name), "default", name);
  }
  N.saveSettings({ projects: { mode: "pings", projects: { [B]: null, [C]: null } } });
  assert.deepEqual(plain(), { mode: "pings", projects: {} });
});

test("the bell's cap keeps an unread high notice while it lets routine ones go", () => {
  N.clear({ all: true });
  const t0 = Date.now() - 60_000;
  const kept = N.notify({ category: "approvals", urgency: "high", title: "Approve the deploy" }, t0)!;
  const read = N.notify({ category: "approvals", urgency: "high", title: "Already seen" }, t0 + 1)!;
  N.markRead({ ids: [read.id] });
  for (let i = 0; i < 520; i++) N.notify({ category: "crew", urgency: "normal", title: `Routine ${i}` }, t0 + 10 + i);
  const all: any[] = [];
  for (let before: string | undefined; ;) {
    const page = N.list({ limit: 200, before }).items;
    all.push(...page);
    if (page.length < 200) break;
    before = page.at(-1)!.createdAt;
  }
  assert.equal(all.length, 500);
  assert.ok(all.some((n) => n.id === kept.id), "the unread high one stays");
  assert.ok(!all.some((n) => n.id === read.id), "a read one goes with the oldest");
  // even when 500 unread high notices fill the bell, a new normal notice still returns and triggers live listeners
  N.clear({ all: true });
  for (let i = 0; i < 500; i++) N.notify({ category: "approvals", urgency: "high", title: `High ${i}`, push: false }, t0 + i);
  const heard: string[] = [];
  const off = N.onNotify((n) => heard.push(n.title));
  try {
    const live = N.notify({ category: "projects", urgency: "normal", title: "Still delivered" }, t0 + 600);
    assert.ok(live && live.title === "Still delivered" && !live.deduped);
    assert.deepEqual(heard, ["Still delivered"]);
  } finally { off(); }
  N.clear({ all: true });
});

test("the phone line: Projects rides as replies, a routine update folds per project, a ping never does", () => {
  const P = "p_" + "1".repeat(16);
  const note = (title: string, body = "") => ({ id: "n1", category: "projects", urgency: "normal", title, body, url: `/?project=alpha&ref=${P}`, createdAt: "", readAt: null }) as any;
  const pinged = pushForNotification(note("Kira pinged Blue Anchor", "Take a look"), `project:ping:${P}:p1`)!;
  assert.deepEqual([pinged.category, pinged.priority, pinged.body, pinged.open, pinged.collapseId], ["replies", "normal", "Take a look", { kind: "area", id: "projects" }, undefined]);
  assert.equal(pushForNotification(note("New build checks on Blue Anchor"), `project:major:${P}:checks:x`)!.collapseId, undefined);
  const routine = pushForNotification(note("Kira is working on Blue Anchor"), `project:routine:${P}:key1`)!;
  assert.deepEqual([routine.collapseId, routine.body], [`project:${P}:updates`, "Kira is working on Blue Anchor"], "never an empty body");
  assert.equal(pushForNotification(note("Robin — Blue Anchor · new activity", "x"), "connected:routine:c1")!.collapseId, "connected:c1:updates");
});

test("a project link is followed only in its exact shape", () => {
  const link = (q: string) => projectLinkOf(new URLSearchParams(q));
  const R = "p_0123456789abcdef", C = "a1".repeat(12);
  assert.deepEqual(link(`project=blue-anchor&ref=${R}`), { id: "blue-anchor", ref: R });
  assert.deepEqual(link("project=blue-anchor"), { id: "blue-anchor" });
  assert.equal(link("project=blue-anchor&ref=p_short"), null, "a present ref of another shape is refused");
  assert.deepEqual(link(`connected=${C}`), { connected: C });
  for (const bad of ["project=..", "project=../x", "project=.", "project=Two%20Ships", "project=-x", "project=" + "a".repeat(65),
    "connected=..", "connected=abc123", "connected=" + "A1".repeat(12), "connected=" + C + "/x", "jot=all"])
    assert.equal(link(bad), null, bad);
});
