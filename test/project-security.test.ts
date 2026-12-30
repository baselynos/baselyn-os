// The Security Check inside a project (server/project-security.ts): only the owner runs one, only on the project's own
// website, and the people it's shared with read the newest result only while the owner shows it. A throwaway OS, made-up
// projects and a stand-in for the checker (test/security-check/stand-in.py): no site is ever asked for anything.
import assert from "node:assert/strict";
import type { ChildProcess } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from "node:fs";
import { request } from "node:http";
import { join } from "node:path";
import { after, before, test } from "node:test";
import { AGENT_KEY, TOKEN, client, configure, sandbox, start, stop, type Box } from "./helpers.ts";
import { python3 } from "../server/python3.ts";
import { siteFixture } from "./security-check/fixture.ts";

const FAMILY = "family-token-" + "f".repeat(24), PIN = "harbor-4821", SITE = "harborbakery.test";
const skip = python3() ? false : "no Python 3 here";
let box: Box, srv: ChildProcess, bakery = "", clinic = "", folder = "";
const env = { BWOS_USERS: `kira:family:${FAMILY}`, ...siteFixture };
const owner = () => client(box), at = (id = bakery) => `/os/api/projects/${id}/security`;
const ok = (r: { status: number; data: any }) => { assert.equal(r.status, 200, JSON.stringify(r.data)); return r.data; };
const done = async (id = bakery) => {
  for (let i = 0; i < 200; i++) { const now = ok(await owner().get(at(id))); if (!now.running) return now; await new Promise((r) => setTimeout(r, 50)); }
  throw new Error("the check never ended");
};
const check = async (site = SITE, id = bakery) => { ok(await owner().post(`${at(id)}/run`, { site })); return done(id); };

before(async () => {
  box = await sandbox();
  const work = join(box.dir, "work");
  for (const name of ["Harbor Street Bakery", "Cedar Clinic"]) {
    mkdirSync(join(work, name, "Shared"), { recursive: true });
    writeFileSync(join(work, name, "project.json"), JSON.stringify({ name }));
  }
  folder = join(work, "Harbor Street Bakery");
  configure(box, (c) => { c.projects = { roots: [{ path: work, kind: "client" }], shareBaseUrl: "https://share.harborlight.test" }; });
  srv = await start(box, env);
  const list = ok(await owner().get("/os/api/projects")).projects;
  bakery = list.find((p: any) => p.name === "Harbor Street Bakery").id;
  clinic = list.find((p: any) => p.name === "Cedar Clinic").id;
});
after(async () => {
  if (srv) await stop(srv);
  if (box) rmSync(box.dir, { recursive: true, force: true });
});

test("off until the owner turns it on, and then only the owner's", { skip }, async () => {
  assert.equal((await owner().get(at())).status, 404);
  ok(await owner().put("/os/api/features", { securityCheck: true }));
  const as = (headers: Record<string, string>, path: string, body?: unknown) => fetch(box.base + path, { method: body ? "POST" : "GET", headers: { "content-type": "application/json", ...headers }, body: body && JSON.stringify(body) }).then((r) => r.status);
  for (const headers of [{ authorization: `Bearer ${AGENT_KEY}` }, { cookie: `bwos=${FAMILY}` }, {}] as Record<string, string>[]) {
    for (const [path, body] of [[at()], [`${at()}/run`, { site: SITE }], [`${at()}/task`, { fix: "dmarc" }], [`${at()}/report`, {}]] as [string, unknown?][]) assert.ok([401, 403].includes(await as(headers, path, body)), `${JSON.stringify(headers)} ${path}`);
  }
  const key = ok(await owner().post(`/os/api/projects/${bakery}/bridge-keys`, { label: "Robin", role: "collaborator" }));
  assert.ok([401, 403].includes(await as({ authorization: `Bearer ${key.key ?? key.token}` }, `${at()}/run`, { site: SITE })));
  assert.deepEqual(ok(await owner().get(at())), { site: null, running: null, failed: null, latest: null, change: null, tasks: {}, report: null, docsOnLink: false, saved: false, reports: true });
});

test("a check: the result stays with the project, and only the checker's own words", { skip }, async () => {
  for (const site of ["", "192.168.50.4", "localhost", "http://pat:pw@harborbakery.test"]) assert.equal((await owner().post(`${at()}/run`, { site })).status, 400, site);
  assert.equal((await owner().post(`${at()}/run`, { site: SITE, projectRef: "another-project" })).status, 409);
  const going = ok(await owner().post(`${at()}/run`, { site: "https://WAIT.harborbakery.test/menu" }));
  assert.equal(going.running.site, "wait.harborbakery.test");
  assert.match((await owner().post(`${at()}/run`, { site: SITE })).data.error, /already running/);
  assert.match((await owner().post(`${at(clinic)}/run`, { site: SITE })).data.error, /another project/);
  assert.equal((await done()).latest.site, "wait.harborbakery.test");
  const now = await check();
  assert.deepEqual([now.site, now.latest.score, now.latest.band, now.latest.fixes.length, now.change], [SITE, 71, "Needs work", 2, null], "another site starts fresh");
  const file = join(box.dir, "data", "project-security.json");
  assert.equal(statSync(file).mode & 0o777, 0o600);
  assert.ok(!readFileSync(file, "utf8").includes("WORDS FROM THE SITE"));
  assert.ok(ok(await owner().get(`/os/api/projects/${bakery}/collab`)).activity.some((e: any) => /checked harborbakery\.test: 71 of 100, 2 to fix/.test(e.text)));
  assert.equal(ok(await owner().get(at(clinic))).latest, null, "nothing on the other project");
});

test("a fix becomes one task, and the report one page in Docs, never over a file", { skip }, async () => {
  const run = ok(await owner().get(at())).latest.id;
  assert.equal((await owner().post(`${at()}/task`, { run, fix: "nope" })).status, 404);
  assert.equal((await owner().post(`${at()}/task`, { run: "older", fix: "dmarc" })).status, 409);
  const made = ok(await owner().post(`${at()}/task`, { run, fix: "dmarc" })), id = made.tasks.dmarc.id;
  assert.equal(ok(await owner().post(`${at()}/task`, { run, fix: "dmarc" })).tasks.dmarc.id, id, "pressed twice, one task");
  const tasks = () => owner().get(`/os/api/projects/${bakery}/collab`).then((r) => ok(r).tasks.filter((t: any) => t.title === "Stop email from being faked"));
  const [task] = await tasks();
  assert.equal((await tasks()).length, 1);
  assert.match(task.note, /Turn on the setting that stops it\.\n\nFor whoever runs the site: v=DMARC1; p=quarantine\n\nFrom the Security Check of harborbakery\.test\.$/);
  ok(await owner().patch(`/os/api/projects/${bakery}/tasks/${id}`, { status: "done" }));
  assert.equal(ok(await owner().get(at())).tasks.dmarc.done, true);

  mkdirSync(join(folder, "Docs"), { recursive: true });
  const saved = ok(await owner().post(`${at()}/report`, { run })).report.path;
  assert.match(saved, /^Docs\/\d{4}-\d\d-\d\d_security-check-harborbakery-test\.html$/);
  const html = readFileSync(join(folder, saved), "utf8");
  assert.match(html, /Harbor Street Bakery/);
  assert.match(html, /71 of 100/);
  assert.match(html, /Stop email from being faked/);
  assert.ok(!/<script|src="https?:|WORDS FROM THE SITE/.test(html), "one page that needs nothing else");
  assert.equal(ok(await owner().post(`${at()}/report`, { run })).report.path, saved, "pressed twice, one file");
  await check();
  const second = ok(await owner().post(`${at()}/report`, {})).report.path;
  assert.notEqual(second, saved);
  assert.equal(readFileSync(join(folder, saved), "utf8"), html, "the first one stays as it was");
  assert.equal(readdirSync(join(folder, "Docs")).length, 2);
});

test("a project key gets none of a fix's words: not the task, its comments, its lines or its pings", { skip }, async () => {
  const api = owner(), collab = `/os/api/projects/${bakery}`, { id } = ok(await api.get(at())).tasks.dmarc;
  const said = "The login for the mail host is with Avery", note = ok(await api.post(`${collab}/comments`, { targetType: "task", targetId: id, body: said, notify: "all" })).id;
  ok(await api.patch(`${collab}/tasks/${id}`, { note: "Ask the mail host first" }));
  const door = async (key: string, path: string) => { const r = await fetch(`${box.base}/os/api/bridge/v1${path}`, { headers: { authorization: `Bearer ${key}` } }); assert.equal(r.status, 200, path); return r.text(); };
  for (const role of ["viewer", "collaborator"]) {
    const made = ok(await api.post(`${collab}/bridge-keys`, { label: `Sam ${role}`, role })), key = made.key ?? made.token;
    const all = await Promise.all(["/project", "/handoff", "/tasks", "/activity", "/comments", "/pings"].map((path) => door(key, path)));
    for (const text of all) assert.doesNotMatch(text, /faked|DMARC|mail host|login/i, role);
    assert.match(all[2], /"title":"A security fix"/);
  }
  // the owner and the crew still have all of it
  assert.match(JSON.stringify(ok(await api.get(`${collab}/collab`))), /mail host is with Avery/);
  ok(await api.del(`${collab}/comments/${note}`));
});

test("the next check says what got better", { skip }, async () => {
  const now = ok(await owner().get(at()));
  assert.deepEqual([now.latest.score, now.change.score, now.change.better, now.change.worse, now.latest.fixes.length], [88, 71, ["Email can’t be faked"], [], 0]);
  assert.equal(now.tasks.dmarc.done, true, "its task is still its task");
});

test("on the share page: only when it's ticked, and only for someone signed in", { skip }, async () => {
  const share = ok(await owner().put(`/os/api/projects/${bakery}/share`, { enabled: true, pin: PIN, collaboratorEnabled: true })), page = `/share/p/${share.token}`;
  const signed = await fetch(`${box.base}${page}/sign-in`, { method: "POST", redirect: "manual", headers: { "content-type": "application/x-www-form-urlencoded", "sec-fetch-site": "same-origin" }, body: new URLSearchParams({ name: "Robin", pin: PIN }).toString() });
  assert.equal(signed.status, 303);
  const cookie = signed.headers.get("set-cookie")!.split(";")[0], read = async (c = "") => (await fetch(box.base + page, { headers: c ? { cookie: c } : {} })).text();
  assert.ok(!(await read(cookie)).includes("88 of 100"), "off until it's ticked");
  // the task made from a fix: its words for someone signed in, only that there is one for everyone else
  assert.ok((await read(cookie)).includes("Stop email from being faked"));
  assert.ok(!/faked|v=DMARC1|harborbakery/.test(await read()) && (await read()).includes("A security fix"));
  ok(await owner().put(`/os/api/projects/${bakery}/share`, { enabled: true, showSecurity: true }));
  const inside = await read(cookie);
  for (const words of [SITE, "88 of 100", "Up 17 since last time", "Email can’t be faked", "It doesn’t log in"]) assert.ok(inside.includes(words), words);
  assert.ok(!(await read()).includes(SITE), "not before signing in");
  const exported = await owner().get(`/os/api/projects/${bakery}/share/export`);
  assert.ok(!JSON.stringify(exported.data).includes("88 of 100"));
  const now = ok(await owner().get(at()));
  assert.deepEqual([now.docsOnLink, now.saved], [false, true]);
  // what's said on a fix's task stays with the people signed in, also once the task itself is gone
  const collab = `/os/api/projects/${bakery}`, said = "The mail host has the old password";
  ok(await owner().put(`${collab}/share`, { enabled: true, showComments: true }));
  ok(await owner().post(`${collab}/comments`, { targetType: "task", targetId: now.tasks.dmarc.id, body: said }));
  assert.ok((await read(cookie)).includes(said) && !(await read()).includes(said));
  ok(await owner().del(`${collab}/tasks/${now.tasks.dmarc.id}`));
  assert.ok((await read(cookie)).includes(said) && !(await read()).includes(said), "the task is gone, its words aren't out");
  ok(await owner().put(`${collab}/share`, { enabled: true, showComments: false }));
  ok(await owner().put("/os/api/features", { securityCheck: false }));
  assert.ok(!(await read(cookie)).includes("88 of 100"), "nor while it's switched off");
  ok(await owner().put("/os/api/features", { securityCheck: true }));
});

test("a report isn't saved where anyone with the link can open it until the owner says so", { skip }, async () => {
  const docs = () => readdirSync(join(folder, "Docs")).length, had = docs(), share = `/os/api/projects/${bakery}/share`;
  ok(await owner().put(share, { enabled: true, showFiles: true, folders: ["Docs"] }));
  const before = await check();
  assert.deepEqual([before.docsOnLink, before.saved, before.report], [true, true, null], "an older report is still there to open");
  const no = await owner().post(`${at()}/report`, { run: before.latest.id });
  assert.equal(no.status, 409);
  assert.match(no.data.error, /anyone with the link could open the report/);
  assert.equal(docs(), had);
  assert.match(ok(await owner().post(`${at()}/report`, { run: before.latest.id, onLink: true })).report.path, /^Docs\//);
  assert.equal(docs(), had + 1);
  ok(await owner().put(share, { enabled: true, showFiles: true, folders: [] }));
  assert.equal(ok(await owner().get(at())).docsOnLink, false);
});

test("switched off while a run is on its way in: nothing starts", { skip }, async () => {
  const body = JSON.stringify({ site: "wait.harborbakery.test" }), was = ok(await owner().get(at()));
  const status = await new Promise<number>((resolve, reject) => {
    const req = request({ host: "127.0.0.1", port: box.port, path: `${at()}/run`, method: "POST", headers: { cookie: `bwos=${TOKEN}`, "content-type": "application/json", "content-length": Buffer.byteLength(body) } },
      (res) => { res.resume(); res.on("end", () => resolve(res.statusCode ?? 0)); });
    req.on("error", reject);
    req.write(body.slice(0, 5));
    setTimeout(async () => { await owner().put("/os/api/features", { securityCheck: false }); req.end(body.slice(5)); }, 200);
  });
  assert.equal(status, 404);
  ok(await owner().put("/os/api/features", { securityCheck: true }));
  const now = ok(await owner().get(at()));
  assert.deepEqual([now.running, now.site], [null, was.site]);
});

test("no answer keeps the last result and says why; switched off, a check that's out is dropped; a restart keeps it all", { skip }, async () => {
  assert.match((await check("refused.test", clinic)).failed.message, /isn’t on the public internet/);
  assert.equal((await check("cedarclinic.test", clinic)).failed, null);
  ok(await owner().post(`${at(clinic)}/run`, { site: "wait.cedarclinic.test" }));
  ok(await owner().put("/os/api/features", { securityCheck: false }));
  await new Promise((r) => setTimeout(r, 300));
  ok(await owner().put("/os/api/features", { securityCheck: true }));
  const after = await done(clinic);
  assert.equal(after.latest, null);
  const was = ok(await owner().get(at()));
  await stop(srv);
  srv = await start(box, env);
  assert.deepEqual(ok(await owner().get(at())), was);
  // no file route opens the store
  const kept = await owner().get(`/os/api/files/raw?ws=home&path=${encodeURIComponent(join(box.dir, "data", "project-security.json"))}`);
  assert.notEqual(kept.status, 200);
  assert.ok(existsSync(join(box.dir, "data", "project-security.json")));
});
