// Approvals (Command → Needs you, Crew → Approvals) against the real server, a fake Hermes home and a stand-in for the
// owner-action-center plugin (fixtures/oac-routing.py: the real Store.__init__/alive/decide). The store is seeded the way
// the plugin writes it; "the agent is still waiting" is a python process holding the request's lock, as the gateway does.
import { after, before, test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync, spawn, type ChildProcess } from "node:child_process";
import { copyFileSync, existsSync, mkdirSync, symlinkSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { AGENT_KEY, client, sandbox, start, stop, TOKEN, type Box } from "./helpers.ts";

const REPO = resolve(import.meta.dirname, "..");
const PY = execFileSync("python3", ["-c", "import sys; print(sys.executable)"], { encoding: "utf8" }).trim();
const GH = "ghp_" + "Z9y8X7w6V5".repeat(4);
const NOW = Date.now() / 1000;
const hex = (n: number) => Array.from({ length: n }, () => "0123456789ABCDEF"[Math.floor(Math.random() * 16)]).join("");

let box: Box, srv: ChildProcess, api: ReturnType<typeof client>, home: string, store: string, holder: ChildProcess | null = null;
const R: Record<string, Row> = {};
type Row = { id: string; request_id: string; digest: string; created: number; expires: number; status: string; primary_text: string; details: string;
  discord: string | null; imessage: string | null; resolver: string | null; consumed: number | null; presented: number | null; imessage_mode: string | null };

// the plugin's own layout (summary.py 0.3.0), and the older one Otto's copy (0.2.0) writes
const primary = (id: string, cmd: string) => `Approval requested\nAction: Restart hermes-gateway.\nImpact: service availability\nWhy this paused: Mira wants the new skill loaded\nExact command (secrets redacted):\n    ${cmd}\nApprove once: use Mira's /approve with scope ${id}\nDeny: use Mira's /deny with scope ${id}\niMessage: approve ${id} / deny ${id} / status ${id}\nExpires 21:29:03 UTC`;
const details = (cmd: string) => `Approval details\nRequested operations: Restart hermes-gateway.\nImpact: service availability\nWhy this paused: Mira wants the new skill loaded\nExact command (secrets redacted):\n    ${cmd.split("\n").join("\n    ")}\nRecovery/backup: unknown unless the command itself shows one.\n`;
function row(o: Partial<Row> = {}): Row {
  const id = o.id ?? "OA-" + hex(24), cmd = "systemctl --user restart hermes-gateway";
  return { id, request_id: hex(32).toLowerCase(), digest: hex(64).toLowerCase(), created: NOW - 60, expires: NOW + 540, status: "pending",
    primary_text: primary(id, cmd), details: details(cmd), discord: "sent:1100000000000000398", imessage: null, resolver: null, consumed: null, presented: NOW - 59, imessage_mode: null, ...o };
}
const db = () => new DatabaseSync(join(store, "routing.sqlite3"));
function insert(r: Row) {
  const d = db();
  d.prepare("insert into routing_requests (id, request_id, digest, created, expires, status, primary_text, details, discord, imessage, resolver, consumed, presented, imessage_mode) values (?,?,?,?,?,?,?,?,?,?,?,?,?,?)")
    .run(r.id, r.request_id, r.digest, r.created, r.expires, r.status, r.primary_text, r.details, r.discord, r.imessage, r.resolver, r.consumed, r.presented, r.imessage_mode);
  d.close();
  return r;
}
const event = (surface: string, eventId: string, id: string, choice: string, at: number) => { const d = db(); d.prepare("insert into routing_events values (?,?,?,?,?)").run(surface, eventId, id, choice, at); d.close(); };
const get = (id: string) => { const d = db(); const r = d.prepare("select * from routing_requests where id = ?").get(id) as any; d.close(); return r; };
const events = (id: string) => { const d = db(); const r = d.prepare("select * from routing_events where approval_id = ? order by at").all(id) as any[]; d.close(); return r; };

// the waiting agent: holds each request's lock (the plugin opens OA-….lock and flocks it for as long as it waits)
async function hold(ids: string[]) {
  const code = "import fcntl,sys,time\nfs=[open(p,'wb') for p in sys.argv[1:]]\nfor f in fs: fcntl.flock(f,fcntl.LOCK_EX|fcntl.LOCK_NB)\nprint('ready',flush=True)\ntime.sleep(3600)";
  const child = spawn(PY, ["-c", code, ...ids.map((id) => join(store, `${id}.lock`))], { stdio: ["ignore", "pipe", "inherit"] });
  await new Promise<void>((res, rej) => { child.stdout!.once("data", () => res()); child.once("exit", (c) => rej(new Error(`lock holder exited ${c}`))); });
  return child;
}
function helper(req: Record<string, unknown>) {
  const out = execFileSync(join(home, "hermes-agent", "venv", "bin", "python"), ["-I", "-B", join(REPO, "server", "approvals-decide.py")],
    { input: JSON.stringify({ plugin: join(home, "plugins", "owner-action-center"), store, ...req }), encoding: "utf8" });
  return JSON.parse(out);
}

const CONFIG_ON = (s: string) => `model:\n  default: gpt-6\napprovals:\n  mode: smart\n  timeout: 600\n  cron_mode: deny\n  deny: []\nsecurity:\n  approval:\n    transport: owner-action-center\n    transport_fallback: deny\nplugins:\n  enabled:\n  - hermes-lab\n  - owner-action-center\nowner_action_center:\n  store: ${s}\n  discord_channel: '1100000000000000003'\n`;

function fakeHermes(dir: string, yaml: string) {
  mkdirSync(join(dir, "plugins", "owner-action-center"), { recursive: true });
  copyFileSync(join(REPO, "test", "fixtures", "oac-routing.py"), join(dir, "plugins", "owner-action-center", "routing.py"));
  mkdirSync(join(dir, "hermes-agent", "venv", "bin"), { recursive: true });
  symlinkSync(PY, join(dir, "hermes-agent", "venv", "bin", "python")); // the default path: <hermes>/hermes-agent/venv/bin/python
  writeFileSync(join(dir, "config.yaml"), yaml);
}

before(async () => {
  box = await sandbox();
  home = join(box.dir, "hermes");
  store = join(home, "owner_action_center_v2");
  fakeHermes(home, CONFIG_ON(store));
  // the store as the plugin creates it (its Store() does mkdir 700, schema, migration, chmod 600), plus the column Otto's copy adds
  assert.deepEqual(helper({ op: "alive", ids: [] }), { ok: false, reason: "no_store" }, "no store yet, and the helper never makes one");
  assert.equal(existsSync(store), false);
  execFileSync(PY, ["-I", "-B", "-c", `import importlib.util as u; s=u.spec_from_file_location("r", ${JSON.stringify(join(home, "plugins", "owner-action-center", "routing.py"))}); m=u.module_from_spec(s); s.loader.exec_module(m); m.Store(${JSON.stringify(store)})`]);
  const d = db(); d.exec("alter table routing_requests add column imessage_mode text"); d.close();

  const secret = `systemctl --user restart hermes-gateway && curl -H 'Authorization: token ${GH}' https://api.github.com/user`;
  R.a = insert(row({ primary_text: primary("OA-AAAA", secret), details: details(secret) }));
  R.b = insert(row({ created: NOW - 400, expires: NOW + 200, imessage: "sent" }));
  R.stale = insert(row({ created: NOW - 700, expires: NOW - 100 }));
  R.orphan = insert(row({ created: NOW - 30, expires: NOW + 570 }));
  writeFileSync(join(store, `${R.orphan.id}.lock`), ""); // its lock is still there, but nobody holds it
  R.discord = insert(row({ created: NOW - 3600, expires: NOW - 3000, status: "consumed_approved", resolver: "discord", consumed: NOW - 3555 }));
  event("discord", "1100000000000000399", R.discord.id, "once", NOW - 3560);
  R.closed = insert(row({ created: NOW - 7200, expires: NOW - 6600, status: "cancelled" }));
  R.text = insert(row({ created: NOW - 9000, expires: NOW - 8400, status: "approved", resolver: "imessage:ab12cd34ef56", imessage: "sent" }));
  event("imessage:ab12cd34ef56", "7C1D1C3B-0000-4000-8000-000000000001", R.text.id, "once", NOW - 9000 + 310);
  R.otto = insert(row({ created: NOW - 12000, expires: NOW - 11400, status: "consumed_denied", resolver: "discord", imessage_mode: "central",
    primary_text: "Delete /tmp/scratch in root path.\nImpact: data deletion\nChoose Mira's /approve or /deny in #agent-commands.\nID: OA-X · Expires 21:29:03 UTC\nSpecific request: scope:ID · iMessage: approve/deny/status ID",
    details: "Requested operations: Delete /tmp/scratch.\nTechnical command: rm -rf /tmp/scratch\nRationale: clean up after the build\nRecovery/backup: none\n" }));
  R.race = insert(row({ created: NOW - 20 }));
  R.j = insert(row({ created: NOW - 10 }));
  R.k = insert(row({ created: NOW - 5 }));
  holder = await hold([R.a.id, R.b.id, R.race.id, R.j.id, R.k.id]);

  srv = await start(box, { BWOS_HERMES_HOME: home });
  api = client(box);
});
after(async () => { holder?.kill(); if (srv) await stop(srv); });

test("each waiting request raises one high-urgency notification: agent + short title, never the command or a token", async () => {
  const live = [R.a, R.b, R.race, R.j, R.k].map((r) => r.id);
  let got: any[] = [];
  for (let i = 0; i < 80 && got.length < live.length; i++) {
    got = (await api.get("/os/api/notify?limit=200")).data.items.filter((n: any) => n.category === "approvals");
    if (got.length < live.length) await new Promise((res) => setTimeout(res, 150));
  }
  assert.equal(got.length, live.length, "one per live request; the orphaned one (lock not held) raises nothing");
  for (const n of got) {
    assert.equal(n.title, "Mira wants your OK");
    assert.equal(n.urgency, "high");
    assert.equal(n.url, "/?crew=approvals");
    assert.doesNotMatch(`${n.title} ${n.body}`, /ghp_|systemctl|curl/);
  }
});

test("agents can't see or answer approvals: no agent route, and an agent key is refused even next to the cookie", async () => {
  const B = box.base, K = { authorization: `Bearer ${AGENT_KEY}` };
  assert.equal((await fetch(`${B}/os/api/approvals`)).status, 403, "no cookie");
  assert.equal((await fetch(`${B}/os/api/approvals`, { headers: K })).status, 403, "agent key alone");
  assert.equal((await fetch(`${B}/os/api/approvals`, { headers: { ...K, cookie: `bwos=${TOKEN}` } })).status, 403, "agent key + cookie");
  const post = (h: Record<string, string>) => fetch(`${B}/os/api/approvals/${R.a.id}/decide`, { method: "POST", headers: { "content-type": "application/json", ...h }, body: JSON.stringify({ choice: "once" }) });
  assert.equal((await post(K)).status, 403);
  const both = await post({ ...K, cookie: `bwos=${TOKEN}` });
  assert.equal(both.status, 403);
  assert.match((await both.json()).error, /Agents can't/);
  for (const p of ["/os/api/agent/approvals", `/os/api/agent/approvals/${R.a.id}/decide`]) {
    const r = await fetch(B + p, { method: p.endsWith("decide") ? "POST" : "GET", headers: K });
    assert.equal(r.status, 404, `${p} doesn't exist for agents`);
  }
  assert.equal(get(R.a.id).status, "pending", "nothing an agent sent changed the request");
  assert.equal(events(R.a.id).length, 0);
});

test("the list: waiting requests with their countdown, answered ones as history, everything redacted", async () => {
  const r = await api.get("/os/api/approvals");
  assert.equal(r.status, 200, JSON.stringify(r.data));
  const { status, pending, history } = r.data;
  assert.equal(status.state, "on");
  assert.equal(status.agent, "Mira");
  assert.match(status.message, /Discord first, texts you at 5 min, and anything unanswered is denied at 10 min/);
  assert.equal(status.store.exists, true);
  const raw = JSON.stringify(r.data);
  assert.ok(!raw.includes(GH), "a token in the command never reaches the browser");
  assert.ok(!raw.includes(R.a.request_id) && !raw.includes(R.a.digest), "the host binding stays on the server");
  assert.ok(!raw.includes("ab12cd34ef56"), "the iMessage sender fingerprint stays on the server");

  const ids = pending.map((i: any) => i.id);
  for (const k of ["a", "b", "race", "j", "k"]) assert.ok(ids.includes(R[k].id), `${k} is waiting`);
  assert.ok(!ids.includes(R.stale.id), "past its deadline is not waiting, whatever the row says");
  assert.equal(pending[0].id, R.b.id, "the one closest to its deadline comes first");

  const a = pending.find((i: any) => i.id === R.a.id);
  assert.equal(a.agent, "Mira");
  assert.equal(a.title, "Restart hermes-gateway");
  assert.equal(a.impact, "service availability");
  assert.equal(a.why, "Mira wants the new skill loaded");
  assert.match(a.command, /^systemctl --user restart hermes-gateway && curl -H 'Authorization: token \[redacted\]'/);
  assert.ok(!/Approve once:|iMessage: approve|Expires 21:/.test(a.preview), "Discord/iMessage how-to lines are dropped from the preview");
  assert.match(a.details, /Recovery\/backup/);
  assert.equal(a.created, Math.round(R.a.created * 1000));
  assert.equal(a.expires, Math.round(R.a.expires * 1000));
  assert.equal(a.imessageAt, a.created + 300_000, "the text goes out 5 min after the ask");
  assert.equal(a.discord, "sent");
  assert.equal(a.imessage, null);
  assert.ok(Math.abs(r.data.now - Date.now()) < 5000);
  const b = pending.find((i: any) => i.id === R.b.id);
  assert.equal(b.imessage, "sent", "already texted");

  const h = (row: Row) => history.find((i: any) => i.id === row.id);
  assert.equal(h(R.stale).outcome, "expired");
  assert.deepEqual([h(R.discord).outcome, h(R.discord).where, h(R.discord).answeredAt - h(R.discord).created], ["approved", "discord", 40_000]);
  assert.ok(h(R.discord).pickedUp, "the agent picked the answer up");
  assert.deepEqual([h(R.closed).outcome, h(R.closed).where], ["closed", null]);
  assert.deepEqual([h(R.text).outcome, h(R.text).where], ["approved", "imessage"]);
  assert.deepEqual([h(R.otto).agent, h(R.otto).outcome, h(R.otto).title, h(R.otto).command, h(R.otto).why], ["Otto", "denied", "Delete /tmp/scratch in root path", "rm -rf /tmp/scratch", "clean up after the build"]);
  assert.ok(history[0].created >= history.at(-1).created, "history is newest first");
});

test("a request whose agent stopped waiting (lock not held) drops out of the waiting list", async () => {
  let gone = null;
  for (let i = 0; i < 60 && !gone; i++) {
    const r = await api.get("/os/api/approvals");
    gone = r.data.history.find((x: any) => x.id === R.orphan.id);
    if (!gone) await new Promise((res) => setTimeout(res, 150));
  }
  assert.ok(gone, "the lock probe marked it");
  assert.equal(gone.outcome, "gone");
  assert.equal(get(R.orphan.id).status, "pending", "looking never writes the store");
});

test("Approve once from the OS goes through the plugin's decide as surface \"os\"", async () => {
  const r = await api.post(`/os/api/approvals/${R.a.id}/decide`, { choice: "once" });
  assert.equal(r.status, 200, JSON.stringify(r.data));
  assert.equal(r.data.message, "Approved in the OS");
  assert.deepEqual([r.data.item.outcome, r.data.item.where], ["approved", "os"]);
  const row = get(R.a.id);
  assert.deepEqual([row.status, row.resolver], ["approved", "os"]);
  const ev = events(R.a.id);
  assert.equal(ev.length, 1);
  assert.equal(ev[0].surface, "os");
  assert.equal(ev[0].choice, "once");
  assert.match(ev[0].event_id, /^[0-9a-f-]{36}$/, "a fresh uuid per answer");
  const again = await api.post(`/os/api/approvals/${R.a.id}/decide`, { choice: "deny" });
  assert.equal(again.status, 409);
  assert.equal(again.data.error, "Already approved in the OS.");
  assert.equal(get(R.a.id).status, "approved", "a second answer changes nothing");
  const list = await api.get("/os/api/approvals");
  assert.ok(!list.data.pending.some((i: any) => i.id === R.a.id));
  assert.equal(list.data.history.find((i: any) => i.id === R.a.id).where, "os");
});

test("Deny from the OS", async () => {
  const r = await api.post(`/os/api/approvals/${R.b.id}/decide`, { choice: "deny" });
  assert.equal(r.status, 200, JSON.stringify(r.data));
  assert.equal(r.data.message, "Denied in the OS");
  assert.deepEqual([get(R.b.id).status, get(R.b.id).resolver], ["denied", "os"]);
});

test("Discord answered first: the OS says so and changes nothing", async () => {
  const d = db();
  d.prepare("update routing_requests set status = 'approved', resolver = 'discord' where id = ?").run(R.race.id);
  d.close();
  event("discord", "1100000000000000400", R.race.id, "once", NOW);
  const r = await api.post(`/os/api/approvals/${R.race.id}/decide`, { choice: "deny" });
  assert.equal(r.status, 409);
  assert.equal(r.data.error, "Already approved on Discord.");
  assert.equal(r.data.item.where, "discord");
  assert.deepEqual([get(R.race.id).status, get(R.race.id).resolver, events(R.race.id).length], ["approved", "discord", 1]);
});

test("too late: an expired request is refused without touching the store", async () => {
  const r = await api.post(`/os/api/approvals/${R.stale.id}/decide`, { choice: "once" });
  assert.equal(r.status, 409);
  assert.match(r.data.error, /expired before your answer landed, so Mira was told no/);
  assert.equal(get(R.stale.id).status, "pending");
  assert.equal(events(R.stale.id).length, 0);
});

test("the agent stopped waiting: the plugin marks it orphaned and the OS says so", async () => {
  const r = await api.post(`/os/api/approvals/${R.orphan.id}/decide`, { choice: "once" });
  assert.equal(r.status, 409);
  assert.equal(r.data.error, "Mira stopped waiting for this one, so there's nothing to answer.");
  assert.equal(get(R.orphan.id).status, "orphaned", "marked by the plugin's own decide");
  assert.equal(events(R.orphan.id).length, 0);
});

test("bad ids and answers are refused before anything runs", async () => {
  for (const [id, code] of [["OA-123", 400], [R.j.id.toLowerCase(), 400], ["..%2Fx", 400], ["OA-" + "0".repeat(24), 404]] as const) {
    const r = await api.post(`/os/api/approvals/${id}/decide`, { choice: "once" });
    assert.equal(r.status, code, `${id} → ${r.status} ${JSON.stringify(r.data)}`);
  }
  for (const choice of ["always", "session", "", undefined, 1]) {
    const r = await api.post(`/os/api/approvals/${R.j.id}/decide`, { choice });
    assert.equal(r.status, 400, String(choice));
  }
  assert.equal(get(R.j.id).status, "pending");
});

test("replay and host binding are the plugin's checks, reached through the helper", () => {
  const j = get(R.j.id), k = get(R.k.id);
  const one = helper({ op: "decide", id: j.id, request_id: j.request_id, digest: j.digest, choice: "once", event: "same-event" });
  assert.deepEqual(one, { ok: true, reason: "resolved", choice: "once" });
  assert.deepEqual(helper({ op: "decide", id: k.id, request_id: k.request_id, digest: k.digest, choice: "once", event: "same-event" }), { ok: false, reason: "replay" });
  assert.deepEqual(helper({ op: "decide", id: k.id, request_id: k.request_id, digest: "0".repeat(64), choice: "once", event: "e2" }), { ok: false, reason: "unknown_or_binding_mismatch" });
  assert.deepEqual(helper({ op: "alive", ids: [k.id, R.orphan.id, "OA-nope"] }), { ok: true, alive: { [k.id]: true, [R.orphan.id]: false, "OA-nope": false } });
  assert.equal(get(R.k.id).status, "pending");
  assert.equal(events(R.j.id)[0].surface, "os", "the helper only ever speaks as the OS");
});

test("in process: the words for each refusal, the new-request hook, and the config reader", async () => {
  Object.assign(process.env, { BWOS_CONFIG: join(box.dir, "config.json"), BWOS_DATA: join(box.dir, "data-inproc"), BWOS_HERMES_HOME: home });
  const ap = await import("../server/approvals.ts");
  const base = ap.list().history.find((i) => i.id === R.discord.id)!;
  assert.equal(ap.explain("replay", base), "That answer was already counted. Reload and look again.");
  assert.equal(ap.explain("unknown_or_binding_mismatch", base), "This request changed while you were looking. Reload and look again.");
  assert.equal(ap.explain("already_resolved", { ...base, outcome: "denied", where: "imessage" }), "Already denied by iMessage.");

  const seen: string[] = [];
  const off = ap.onNewPending((i) => seen.push(i.id));
  await ap.watch();
  assert.deepEqual(seen.sort(), [R.k.id].sort(), "every request already waiting at startup, once");
  const fresh = insert(row({ created: Date.now() / 1000 }));
  const dead = insert(row({ created: Date.now() / 1000 }));
  writeFileSync(join(store, `${dead.id}.lock`), ""); // its agent is already gone: the probe runs before the hook does
  const h2 = await hold([fresh.id]);
  await ap.watch();
  await ap.watch();
  assert.deepEqual(seen.filter((x) => x === fresh.id), [fresh.id], "a new request fires once");
  assert.ok(!seen.includes(dead.id), "a request nobody is waiting on never fires");
  off();
  h2.kill();

  const y = ap.yamlLite("approvals:\n  mode: 'off'\n  timeout: 300 # five minutes\nsecurity:\n  approval:\n    transport: builtin\nplugins:\n  enabled:\n  - hermes-lab\n  - web/firecrawl\n  disabled: [owner-action-center]\n");
  assert.equal(y.vals.get("approvals.mode"), "off");
  assert.equal(y.vals.get("approvals.timeout"), "300");
  assert.equal(y.vals.get("security.approval.transport"), "builtin");
  assert.deepEqual(y.lists.get("plugins.enabled"), ["hermes-lab", "web/firecrawl"]);
  assert.deepEqual(y.lists.get("plugins.disabled"), ["owner-action-center"]);
});

test("approvals off and no store yet: the status says so plainly instead of looking broken", async () => {
  const b2 = await sandbox();
  const h2 = join(b2.dir, "hermes");
  fakeHermes(h2, "approvals:\n  mode: 'off'\n  timeout: 300\nsecurity:\n  approval:\n    transport: builtin\n    transport_fallback: deny\nplugins:\n  enabled:\n  - hermes-lab\n");
  const s2 = await start(b2, { BWOS_HERMES_HOME: h2 });
  try {
    const c = client(b2);
    const r = await c.get("/os/api/approvals");
    assert.equal(r.status, 200, JSON.stringify(r.data));
    assert.equal(r.data.status.state, "off");
    assert.equal(r.data.status.on, false);
    assert.equal(r.data.status.message.split(" — ")[0], "Approvals are off for Mira");
    assert.match(r.data.status.message, /TASK-20260928-19 turns them on/);
    assert.equal(r.data.status.store.exists, false);
    assert.deepEqual([r.data.pending, r.data.history, r.data.error], [[], [], null]);
    const d = await c.post(`/os/api/approvals/OA-${"A".repeat(24)}/decide`, { choice: "once" });
    assert.equal(d.status, 404);
    assert.equal(d.data.error, "There's no approval store on this host.");
  } finally { await stop(s2); }
});
