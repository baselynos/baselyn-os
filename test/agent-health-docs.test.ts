// Agent health (GET /os/api/agent/health, server/agent-health.ts) and agent docs (GET /os/api/agent/docs[/:slug],
// server/agent-docs.ts), with the capabilities map, the catalog and whoami pointing agents at both. Two throwaway OSes:
// one in good order (its share address in allowedHosts, a project with a bridge key), one degraded (its share address
// left out of allowedHosts, a failing Hermes job whose error carries a token, connected projects offline and revoked).
// Neither ever hands back a key, a token or a secret.
import { after, before, test } from "node:test";
import assert from "node:assert/strict";
import type { ChildProcess } from "node:child_process";
import { request } from "node:http";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { readRepoFile } from "../server/agent-docs.ts";
import { classifyError } from "../server/agent-health.ts";
import { AGENT_KEY, TOKEN, client, configure, homes, sandbox, start, stop, type Box } from "./helpers.ts";

const REPO = resolve(import.meta.dirname, "..");
const SHARE = "https://share.example.test";
const GH = "ghp_" + "Q1w2E3r4T5".repeat(4);
const LEAK_EMAIL = "alice@example.com";
const LEAK_PATH = "/home/owner/.config/secret.env";
const CONN_KEYS = ["bwp_" + "a1".repeat(16), "bwp_" + "b2".repeat(16), "bwp_" + "c3".repeat(16)];

let good: Box, bad: Box;
let goodSrv: ChildProcess | null = null, badSrv: ChildProcess | null = null;
let projectKey = "";

const agent = async (box: Box, path: string) => {
  const r = await fetch(box.base + path, { headers: { authorization: `Bearer ${AGENT_KEY}` } });
  const text = await r.text();
  let data: any = text;
  try { data = JSON.parse(text); } catch { /* text */ }
  return { status: r.status, data, text };
};
/** A GET sent exactly as written (fetch would clean up "..", "%2e%2e" and the like before it left). */
const raw = (box: Box, path: string) => new Promise<{ status: number; text: string }>((done, fail) => {
  const req = request({ host: "127.0.0.1", port: box.port, path, method: "GET", headers: { host: `127.0.0.1:${box.port}`, authorization: `Bearer ${AGENT_KEY}` } }, (res) => {
    let text = "";
    res.on("data", (c) => (text += c));
    res.on("end", () => done({ status: res.statusCode ?? 0, text }));
  });
  req.on("error", fail);
  req.end();
});
const noSecrets = (text: string, ...extra: string[]) => {
  for (const s of [TOKEN, AGENT_KEY, GH, LEAK_EMAIL, LEAK_PATH, ...CONN_KEYS, ...extra]) if (s) assert.ok(!text.includes(s), `a secret/PII came back: ${s.slice(0, 12)}…`);
  assert.doesNotMatch(text, /Bearer\s+\S{12,}/);
};

before(async () => {
  [good, bad] = await Promise.all([sandbox(), sandbox()]);

  // the good OS: a project with sharing on, and its public share address let in by allowedHosts
  // (schedules switched off here so host systemd timers on any test machine can't flake the healthy baseline)
  const projects = join(good.dir, "Projects");
  mkdirSync(join(projects, "Harbor", "Shared"), { recursive: true });
  writeFileSync(join(projects, "Harbor", "project.json"), JSON.stringify({ name: "Harbor" }));
  configure(good, (c) => {
    c.projects = { roots: [{ path: projects, kind: "mine" }], shareBaseUrl: SHARE };
    c.allowedHosts = ["share.example.test"];
    c.features = { ...(c.features ?? {}), schedules: false };
    // updates as a deployed (managed) install: in pull mode health would read this test run's own checkout, and a
    // branch whose changes really collide with origin/main would degrade it (test/update-conflict.test.ts has the radar)
    c.updates = { managed: true };
  });

  // the bad OS: the share address isn't in allowedHosts, a Hermes job is failing, connected projects are down
  configure(bad, (c) => {
    c.projects = { roots: [], shareBaseUrl: SHARE };
    c.allowedHosts = ["os.example.test"];
    c.hermes = { api: "", profiles: [{ id: "default", name: "Mira" }] };
    c.updates = { managed: true };
  });
  const hermes = homes(bad).BWOS_HERMES_HOME;
  mkdirSync(join(hermes, "cron"), { recursive: true, mode: 0o700 });
  const at = (ms: number) => new Date(ms).toISOString().replace("Z", "+00:00");
  const now = Date.now();
  const job = (id: string, name: string, extra: Record<string, unknown>) => ({
    id, name, prompt: "", skills: [], skill: null, model: null, provider: null, base_url: null, script: null, no_agent: false, context_from: null,
    repeat: { times: null, completed: 4 }, enabled: true, state: "scheduled", paused_at: null, paused_reason: null, created_at: at(now - 86_400_000),
    last_status: "ok", last_error: null, last_delivery_error: null, deliver: "local", origin: null, enabled_toolsets: null, workdir: null, failure_streak: 0,
    schedule: { kind: "interval", minutes: 60, display: "every 60m" }, schedule_display: "every 60m", next_run_at: at(now + 20 * 60_000), last_run_at: at(now - 40 * 60_000),
    ...extra,
  });
  writeFileSync(join(hermes, "cron", "jobs.json"), JSON.stringify({ jobs: [
    job("aaaaaaaaaaa1", "Morning digest", {}),
    job(`leak_${CONN_KEYS[2]}`, `Sweep ${LEAK_EMAIL} ${CONN_KEYS[0]}`, {
      last_status: "error", failure_streak: 3,
      last_error: `401 Unauthorized reading ${LEAK_PATH} with key=${CONN_KEYS[1]} token=${GH} for ${LEAK_EMAIL} ${"x".repeat(400)}`,
    }),
  ], updated_at: at(now) }));
  writeFileSync(join(hermes, "config.yaml"), "timezone: ''\n");
  mkdirSync(join(bad.dir, "data"), { recursive: true, mode: 0o700 });
  const conn = (id: string, state: string, key: string) => ({
    id, label: `OS ${id}`, url: "http://127.0.0.1:9", host: "127.0.0.1:9", ownerLabel: "Robin", projectName: `Project ${id}`, role: "viewer",
    keyPrefix: key.slice(0, 8), connectedAt: new Date(now - 3_600_000).toISOString(), checkedAt: new Date(now).toISOString(), state, key,
  });
  writeFileSync(join(bad.dir, "data", "connected-projects.json"), JSON.stringify({ connections: [
    conn("c1", "ok", CONN_KEYS[0]), conn("c2", "offline", CONN_KEYS[1]), conn("c3", "revoked", CONN_KEYS[2]),
  ] }), { mode: 0o600 });

  const started = await Promise.allSettled([start(good), start(bad)]);
  if (started[0].status === "fulfilled") goodSrv = started[0].value;
  if (started[1].status === "fulfilled") badSrv = started[1].value;
  if (started[0].status === "rejected") throw started[0].reason;
  if (started[1].status === "rejected") throw started[1].reason;

  // a real project key on the good OS (the Share panel's), which health must never show
  const owner = client(good);
  const listed = await owner.get("/os/api/projects");
  assert.equal(listed.status, 200, JSON.stringify(listed.data));
  const id = listed.data.projects.find((p: any) => p.name === "Harbor").id;
  assert.equal((await owner.put(`/os/api/projects/${id}/share`, { enabled: true, folders: [] })).status, 200);
  const made = await owner.post(`/os/api/projects/${id}/bridge-keys`, { label: "Robin", role: "viewer" });
  assert.equal(made.status, 200, JSON.stringify(made.data));
  projectKey = made.data.key;
  assert.match(projectKey, /^bwp_[a-f0-9]{32}$/);
});

after(async () => {
  await Promise.all([goodSrv && stop(goodSrv), badSrv && stop(badSrv)]);
});

// ── health ────────────────────────────────────────────────
test("health on an OS in good order: ok, every part reported, nothing secret", async () => {
  const r = await agent(good, "/os/api/agent/health");
  assert.equal(r.status, 200, r.text);
  const h = r.data;
  assert.equal(h.ok, true, JSON.stringify(h.issues));
  assert.equal(h.status, "ok");
  assert.deepEqual(h.issues, []);
  assert.equal(typeof h.product, "string");
  assert.equal(typeof h.owner, "string");
  assert.ok(!Number.isNaN(Date.parse(h.checkedAt)));
  assert.equal(h.runtime.node, process.version);
  assert.ok(h.runtime.uptimeSec >= 0);
  assert.ok(h.runtime.commit === null || /^[0-9a-f]{40}$/.test(h.runtime.commit));
  assert.ok(h.features.on > 5 && h.features.off >= 0 && h.features.absent >= 0);
  assert.deepEqual(h.sharing, { enabled: true, shareBaseUrl: SHARE, shareBaseAllowed: true, connected: { total: 0, ok: 0, offline: 0, revoked: 0 },
    addresses: [{ url: SHARE, label: "share.example.test", default: true, answers: "everything", check: "unchecked", checkedAt: null }] });
  assert.deepEqual(h.phones, { enabled: false, connected: null, pairedCount: null }, "Phones is off by default, and nothing of the line is loaded for it");
  assert.deepEqual(h.schedules, { enabled: false, checked: false, total: 0, failingCount: 0, failing: [] });
  assert.equal(typeof h.timers.total, "number");
  assert.equal(h.timers.failingCount, 0);
  assert.ok(h.updates === null || typeof h.updates.channel === "string");
  noSecrets(r.text, projectKey);
});

test("health on a degraded OS: a share address answered for sharing only, a failing job (redacted, cut short), projects offline and revoked", async () => {
  const r = await agent(bad, "/os/api/agent/health");
  assert.equal(r.status, 200, r.text);
  const h = r.data;
  assert.equal(h.ok, false);
  assert.equal(h.status, "degraded");
  assert.equal(h.sharing.enabled, true);
  assert.equal(h.sharing.shareBaseUrl, SHARE);
  // outside allowedHosts it isn't broken any more: the OS answers share links and the bridge on it, and nothing else
  assert.equal(h.sharing.shareBaseAllowed, true);
  assert.deepEqual(h.sharing.addresses.map((a: any) => [a.url, a.answers]), [[SHARE, "sharing-only"]]);
  assert.deepEqual(h.sharing.connected, { total: 3, ok: 1, offline: 1, revoked: 1 });
  assert.equal(h.schedules.checked, true);
  assert.ok(h.schedules.total >= 2);
  assert.ok(h.schedules.failingCount >= 1);
  const f = h.schedules.failing.find((x: any) => x.source === "hermes");
  assert.ok(f, `expected seeded failing job in ${JSON.stringify(h.schedules.failing)}`);
  assert.match(f.id, /^hermes\/[0-9a-f]{12}$/, "external job IDs must be hashed into opaque refs");
  assert.equal(f.source, "hermes");
  assert.equal(f.category, "auth");
  assert.equal("lastError" in f, false, "free-form error text never leaves the owner view");
  assert.equal("name" in f, false, "arbitrary schedule names never leave the owner view");
  assert.ok(!Number.isNaN(Date.parse(f.lastRunAt)));
  const issues = h.issues.join("\n");
  assert.doesNotMatch(issues, /allowedHosts/);
  assert.match(issues, /scheduled job.*failing \(open Crew → Schedules for details\)/);
  assert.match(issues, /1 connected project can't be reached/);
  assert.match(issues, /1 connected project has had access ended/);
  noSecrets(r.text);
  assert.ok(!r.text.includes("bwp_"), "no project key, not even a prefix");
  assert.equal(classifyError("request timed out"), "timeout");
  assert.equal(classifyError("ECONNREFUSED 127.0.0.1"), "network");
  assert.equal(classifyError("missing env var"), "config");
  assert.equal(classifyError("something broke"), "failed");
});

test("health keeps answering with optional areas switched off (no state leaked for disabled Projects), and needs an agent key", async () => {
  const owner = client(bad);
  assert.equal((await owner.put("/os/api/features", { schedules: false, projects: false })).status, 200);
  try {
    const r = await agent(bad, "/os/api/agent/health");
    assert.equal(r.status, 200, r.text);
    assert.deepEqual(r.data.schedules, { enabled: false, checked: false, total: 0, failingCount: 0, failing: [] });
    assert.deepEqual(r.data.sharing, { enabled: false, shareBaseUrl: null, shareBaseAllowed: null, addresses: [], connected: { total: 0, ok: 0, offline: 0, revoked: 0 } });
    assert.equal(r.data.phones.enabled, false);
    assert.equal(r.data.ok, true, "disabled features never falsely degrade health");
    assert.equal(r.data.status, "ok");
    assert.deepEqual(r.data.issues, []);
    const capOff = (await agent(bad, "/os/api/agent/capabilities")).data;
    const projOff = capOff.areas.find((a: any) => a.id === "projects");
    assert.ok(!projOff.connect.includes(SHARE), "disabled Projects never advertises shareBaseUrl");
    noSecrets(r.text);
  } finally {
    assert.equal((await owner.put("/os/api/features", { schedules: true, projects: true })).status, 200);
  }
  const anon = await fetch(bad.base + "/os/api/agent/health");
  assert.equal(anon.status, 403);
});

// ── docs ──────────────────────────────────────────────────
test("docs.list: the live overview and the allowlisted repo docs that are in this checkout, never the giant specs", async () => {
  const r = await agent(good, "/os/api/agent/docs");
  assert.equal(r.status, 200, r.text);
  const slugs = r.data.docs.map((d: any) => d.slug);
  assert.equal(slugs[0], "overview");
  for (const s of ["addons", "skins", "bridge-only-caddy", "updates", "install", "new-os", "desktop-agent-line", "phone-model-chip", "artifacts"]) assert.ok(slugs.includes(s), s);
  if (existsSync(join(REPO, "docs", "CORE-AGENTS.md"))) assert.ok(slugs.includes("core-agents"));
  if (/^## 10\. /m.test(readFileSync(join(REPO, "AGENTS.md"), "utf8"))) assert.ok(slugs.includes("agent-api"));
  assert.ok(!slugs.includes("office-clean-room"));
  for (const d of r.data.docs) {
    assert.match(d.slug, /^[a-z0-9-]+$/);
    assert.ok(d.title && d.summary && d.source, d.slug);
    assert.ok(d.sizeBytes > 0, d.slug);
    assert.ok(!/^\/|\.\./.test(d.source), `${d.slug}: a repo-relative source only`);
  }
  assert.equal(r.data.docs.find((d: any) => d.slug === "overview").source, "live");
  assert.equal(r.data.docs.find((d: any) => d.slug === "addons").sizeBytes, readFileSync(join(REPO, "addons", "README.md")).length);
  if (slugs.includes("agent-api")) assert.equal(r.data.docs.find((d: any) => d.slug === "agent-api").source, "AGENTS.md §10");
});

test("docs.get overview is written live; repo docs come straight from the checkout; AGENTS.md gives only §10 when present", async () => {
  const o = await agent(good, "/os/api/agent/docs/overview");
  assert.equal(o.status, 200, o.text);
  assert.equal(o.data.slug, "overview");
  assert.equal(o.data.truncated, false);
  for (const words of ["capabilities", "`health`", "docs.get", "Projects", "project bridge", "Add-ons", "Skins", "Build, never destroy"]) assert.ok(o.data.content.includes(words), words);
  assert.match(o.data.content, /\d+ areas are on, \d+ are built but switched off/);

  const a = await agent(good, "/os/api/agent/docs/addons");
  assert.equal(a.status, 200);
  assert.equal(a.data.source, "addons/README.md");
  assert.equal(a.data.content, readFileSync(join(REPO, "addons", "README.md"), "utf8"));
  assert.equal(a.data.truncated, false);

  if (/^## 10\. /m.test(readFileSync(join(REPO, "AGENTS.md"), "utf8"))) {
    const s = await agent(good, "/os/api/agent/docs/agent-api");
    assert.equal(s.status, 200);
    assert.match(s.data.content, /^## 10\. The agent API/);
    assert.ok(!/^## 9\./m.test(s.data.content));
    assert.ok(s.data.content.length <= 48_000);
    assert.equal(s.data.truncated, s.data.content.length === 48_000);
  }
});

test("docs.get refuses anything off the allowlist: traversal, encoded dots, other files, odd case", async () => {
  // plain paths reach the handler, which answers 404 for anything it doesn't list
  for (const slug of ["office-clean-room", "package.json", "Overview", "OVERVIEW", "agent_api", "..%2Fpackage.json", "%2e%2e%2Fpackage.json", "nope", "a".repeat(80)]) {
    const r = await raw(good, `/os/api/agent/docs/${slug}`);
    assert.ok([403, 404].includes(r.status), `${slug}: ${r.status}`);
    if (!slug.startsWith("%2e")) assert.equal(r.status, 404, slug);
    assert.ok(!r.text.includes("devDependencies"), slug);
  }
  // dot segments never reach a route: the front door refuses a path that isn't plain (400 from the parser, 403 from
  // index.ts plainPath), and if one ever did, the slug check would answer 404
  for (const path of ["/os/api/agent/docs/../../package.json", "/os/api/agent/docs/%2e%2e", "/os/api/agent/docs/%2e%2e/%2e%2e/package.json", "/os/api/agent/docs/..\\package.json"]) {
    const r = await raw(good, path);
    assert.ok([400, 403, 404].includes(r.status), `${path}: ${r.status}`);
    assert.ok(!r.text.includes("devDependencies"), path);
  }
  assert.equal((await fetch(good.base + "/os/api/agent/docs/overview")).status, 403, "an agent key is needed");

  // Symlink check: even an in-tree symlink is rejected by readRepoFile (O_NOFOLLOW + segment lstat).
  const dir = mkdtempSync(join(tmpdir(), "bwos-doc-link-"));
  try {
    writeFileSync(join(dir, "real.md"), "secret");
    symlinkSync(join(dir, "real.md"), join(dir, "link.md"));
    assert.equal(readRepoFile("real.md", dir), "secret");
    assert.equal(readRepoFile("link.md", dir), null, "in-tree symlink must be refused");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

// ── the catalog points agents at both ─────────────────────
test("capabilities, actions and whoami list health, docs.list and docs.get, and say how Projects share", async () => {
  const acts = await agent(good, "/os/api/agent/actions");
  assert.equal(acts.status, 200);
  const byName = new Map(acts.data.actions.map((a: any) => [a.name, a]));
  assert.equal((byName.get("health") as any)?.path, "/os/api/agent/health");
  assert.equal((byName.get("docs.list") as any)?.path, "/os/api/agent/docs");
  assert.equal((byName.get("docs.get") as any)?.path, "/os/api/agent/docs/:slug");
  assert.equal((byName.get("docs.get") as any)?.params.slug.in, "path");
  for (const words of ["bwos_capabilities", "bwos_health", "bwos_docs_list", "bwos_docs_get"]) assert.ok(acts.data.brief.includes(words), words);

  const cap = (await agent(good, "/os/api/agent/capabilities")).data;
  assert.match(cap.extend.checkHealth, /health/);
  assert.match(cap.extend.readDocs, /docs\.list/);
  assert.match(cap.extend.readDocs, /docs\.get/);
  const projects = cap.areas.find((a: any) => a.id === "projects");
  for (const words of ["Connected", "bridge", "three modes", "shareBaseUrl", `share links and OS connect codes start with ${SHARE}`]) assert.ok(projects.connect.includes(words), words);
  assert.ok(projects.connect.includes("Settings → Web addresses for sharing"), "agents are told where the owner adds one, and that they can't");

  const badProjects = (await agent(bad, "/os/api/agent/capabilities")).data.areas.find((a: any) => a.id === "projects");
  assert.ok(badProjects.connect.includes(`start with ${SHARE}`), badProjects.connect);

  const who = (await agent(good, "/os/api/agent/whoami")).data;
  assert.match(who.docs, /docs\.list/);
  assert.match(who.docs, /docs\.get/);
  assert.match(who.docs, /overview/);
});
