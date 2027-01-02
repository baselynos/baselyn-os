import { after, test } from "node:test";
import assert from "node:assert/strict";
import type { ChildProcess } from "node:child_process";
import { AGENT_KEY, TOKEN, client, sandbox, start, stop } from "./helpers.ts";
import { CATALOG } from "../server/agent-routes.ts";
import { scopeOfAction } from "../server/ai-access.ts";

const servers: ChildProcess[] = [];
after(async () => { for (const s of servers) await stop(s); });

test("Every CATALOG action is explicitly scoped (or explicitly env-only) so nothing fails open", () => {
  const envOnlyAllowed = new Set([
    "health", "updates.status", "docs.list", "docs.get",
    "family.note", "family.kitchen", "secrets.ask", "secrets.close", "secrets.list",
    "browser.status", "browser.open", "browser.tabs", "browser.read", "browser.screenshot", "browser.close",
    "usage.save",
    // Artifacts (server/artifacts.ts): pages that run on the owner's screens come from the owner's own crew
    "artifacts.list", "artifacts.get", "artifacts.make", "artifacts.update",
  ]);
  const unmapped = CATALOG.filter((a) => !envOnlyAllowed.has(a.name) && scopeOfAction(a) === null).map((a) => `${a.name} (${a.path})`);
  assert.deepEqual(unmapped, [], `Unmapped CATALOG actions must be mapped in server/ai-access.ts: ${unmapped.join(", ")}`);
  // Env-only actions MUST return null (denied for scoped/OAuth grants)
  for (const name of ["health", "updates.status", "docs.list", "docs.get", "family.note", "family.kitchen", "secrets.ask", "secrets.close", "secrets.list"]) {
    const act = CATALOG.find((a) => a.name === name);
    if (act) assert.equal(scopeOfAction(act), null, `${name} must stay env-only`);
  }
});

test("Scoped AI Access: Finance-only read-only, immutable identity, legacy routes closed, PIN lock guard, rotate/pause/delete", async () => {
  const box = await sandbox();
  const srv = await start(box);
  servers.push(srv);
  const api = client(box);

  // Agents cannot list or create AI Access connections
  const agentList = await fetch(`${box.base}/os/api/ai-access`, { headers: { authorization: `Bearer ${AGENT_KEY}` } });
  assert.equal(agentList.status, 403);

  // Legacy full AGENT_KEY is NOT auto-granted new PIN-protected Finance read endpoints
  const legacyFin = await fetch(`${box.base}/os/api/agent/finance/overview`, { headers: { authorization: `Bearer ${AGENT_KEY}` } });
  assert.equal(legacyFin.status, 403, "legacy env agent keys must not gain Finance balance reads automatically");

  // Seed one visible account and one hidden account with last_four + notes
  await api.post("/os/api/finance/accounts", { institution: "Summit", name: "Checking", type: "Depository", balance: 2500, last_four: "9988", notes: "private owner note" });
  await api.post("/os/api/finance/accounts", { institution: "Vault", name: "Hidden Stash", type: "Depository", balance: 9999, hidden: true, last_four: "1111" });

  // 1. Owner creates a Finance-only, read-only connection (e.g. Athena)
  const finRes = await api.post("/os/api/ai-access", { name: "Athena", scopes: ["finance"], mode: "read" });
  assert.equal(finRes.status, 200);
  const finConn = finRes.data.connection;
  const finKey: string = finRes.data.key;
  assert.match(finKey, /^bwm_[A-Za-z0-9_-]{32,}$/);
  assert.deepEqual(finConn.scopes, ["finance"]);
  assert.equal(finConn.mode, "read");
  assert.equal(finConn.agent, `ai:${finConn.id}`, "security identity is immutable namespaced ai:<id>");

  const finAuth = { authorization: `Bearer ${finKey}`, "content-type": "application/json" };

  // Allowed: whoami, capabilities (strictly scoped projection), read-only finance endpoints
  const who = await (await fetch(`${box.base}/os/api/agent/whoami`, { headers: finAuth })).json();
  assert.equal(who.agent, `ai:${finConn.id}`);
  assert.equal(who.access.label, "Athena");
  assert.deepEqual(who.access.scopes, ["finance"]);
  assert.equal(who.access.mode, "read");
  assert.equal(who.docs, undefined, "scoped whoami omits docs hint");

  const caps = await (await fetch(`${box.base}/os/api/agent/capabilities`, { headers: finAuth })).json();
  assert.deepEqual(caps.areas.map((a: any) => a.id), ["finance"], "Finance-only AI sees only Finance in capabilities");
  assert.equal(caps.ownerProfile, undefined, "scoped capabilities omits ownerProfile");
  assert.deepEqual(caps.addons, [], "scoped capabilities omits addons");

  const acts = await (await fetch(`${box.base}/os/api/agent/actions`, { headers: finAuth })).json();
  assert.ok(acts.actions.some((a: any) => a.name === "finance.overview"));
  assert.ok(acts.actions.every((a: any) => a.method === "GET"), "read-only AI sees only GET actions");
  assert.ok(!acts.actions.some((a: any) => a.name.startsWith("family.") || a.name.startsWith("projects.") || a.name.startsWith("memory.") || a.name === "health" || a.name.startsWith("docs.")));
  assert.doesNotMatch(acts.brief, /bwos_health|Family|Projects/i, "scoped brief does not leak unchecked areas");

  // Finance accounts endpoint filters out hidden accounts, last_four, and internal notes
  const acctsRes = await fetch(`${box.base}/os/api/agent/finance/accounts`, { headers: finAuth });
  assert.equal(acctsRes.status, 200);
  const accts = await acctsRes.json();
  assert.equal(accts.length, 1);
  assert.equal(accts[0].name, "Checking");
  assert.equal(accts[0].last_four, undefined, "last_four stripped from scoped Finance accounts");
  assert.equal(accts[0].notes, undefined, "internal notes stripped from scoped Finance accounts");

  for (const path of ["/os/api/agent/finance/overview", "/os/api/agent/finance/transactions?q=coffee&account=Checking&limit=5", "/os/api/agent/finance/bills", "/os/api/agent/finance/plan"]) {
    const r = await fetch(`${box.base}${path}`, { headers: finAuth });
    assert.equal(r.status, 200, `Finance-only AI can read ${path}`);
  }

  // Blocked: Finance writes (read-only), OS diagnostics (health/docs), Projects, Memory, Jot, Family, Secrets
  const invWrite = await fetch(`${box.base}/os/api/agent/invoices/make`, {
    method: "POST", headers: finAuth, body: JSON.stringify({ client: "Test", items: [{ desc: "A", qty: 1, rate: 10 }] }),
  });
  assert.equal(invWrite.status, 403, "read-only Finance AI cannot create invoice drafts");

  for (const blocked of ["/os/api/agent/health", "/os/api/agent/docs", "/os/api/agent/projects", "/os/api/agent/memory", "/os/api/agent/jot", "/os/api/agent/family", "/os/api/agent/secrets/asks"]) {
    const r = await fetch(`${box.base}${blocked}`, { headers: finAuth });
    assert.equal(r.status, 403, `Finance-only AI blocked from ${blocked}`);
  }

  // 2. Finance WRITE connection STILL cannot hit legacy non-catalog route PATCH /os/api/agent/invoices/:ref
  const finWRes = await api.post("/os/api/ai-access", { name: "Finance Writer", scopes: ["finance"], mode: "write" });
  const finWAuth = { authorization: `Bearer ${finWRes.data.key}`, "content-type": "application/json" };
  const legacyPatch = await fetch(`${box.base}/os/api/agent/invoices/inv_123`, {
    method: "PATCH", headers: finWAuth, body: JSON.stringify({ status: "paid" }),
  });
  assert.equal(legacyPatch.status, 403, "legacy invoice PATCH route is closed for scoped connections");

  // 3. Naming a connection "Bruce" NEVER inherits owner identity in Jot
  await api.post("/os/api/jot", { text: "Owner private reminder", kind: "note" });
  const bruceConn = await api.post("/os/api/ai-access", { name: "Bruce", scopes: ["jot"], mode: "read" });
  assert.equal(bruceConn.status, 200);
  assert.notEqual(bruceConn.data.connection.agent, "bruce");
  const bruceJot = await (await fetch(`${box.base}/os/api/agent/jot`, { headers: { authorization: `Bearer ${bruceConn.data.key}` } })).json();
  assert.equal(Array.isArray(bruceJot.items) ? bruceJot.items.length : 0, 0, "connection named Bruce cannot see owner's Jot notes");

  // 4. Even a Family-write connection CANNOT hit env-only /family/notes or /family/kitchen
  const famConn = await api.post("/os/api/ai-access", { name: "Family Helper", scopes: ["family"], mode: "write" });
  const famAuth = { authorization: `Bearer ${famConn.data.key}`, "content-type": "application/json" };
  assert.equal((await fetch(`${box.base}/os/api/agent/family/notes`, { method: "POST", headers: famAuth, body: JSON.stringify({ text: "hi" }) })).status, 403);
  assert.equal((await fetch(`${box.base}/os/api/agent/family/kitchen`, { headers: famAuth })).status, 403);

  // 5. Projects & Memory write connection files Memory notes under its display label
  const workRes = await api.post("/os/api/ai-access", { name: "Grok Work", scopes: ["projects", "memory"], mode: "write" });
  assert.equal(workRes.status, 200);
  const workKey: string = workRes.data.key;
  const workAuth = { authorization: `Bearer ${workKey}`, "content-type": "application/json" };

  const memSave = await fetch(`${box.base}/os/api/agent/memory`, {
    method: "POST", headers: workAuth, body: JSON.stringify({ title: "Grok note", body: "Saved via scoped key.", kind: "note" }),
  });
  assert.equal(memSave.status, 200);
  const saved = await memSave.json();
  assert.equal(saved.ai, "grok-work");
  assert.equal((await fetch(`${box.base}/os/api/agent/finance/overview`, { headers: workAuth })).status, 403);
  assert.equal((await fetch(`${box.base}/os/api/agent/family`, { headers: workAuth })).status, 403);

  // 6. Office + Library scoped connection CANNOT read project PDFs via Library's ~project alias without Projects scope
  const officeLib = await api.post("/os/api/ai-access", { name: "Office Only", scopes: ["office", "library"], mode: "read" });
  const projAliasPdf = await fetch(`${box.base}/os/api/agent/pdf/fields?path=${encodeURIComponent("~some-project/Docs/secret.pdf")}`, {
    headers: { authorization: `Bearer ${officeLib.data.key}` },
  });
  assert.equal(projAliasPdf.status, 403, "Office+Library cannot read ~project PDF alias without Projects scope");

  // 7. Finance PIN lock blocks creating, rotating, or non-boolean resuming a Finance AI connection while locked
  const setPin = await api.post("/os/api/finance/lock/set", { pin: "4242" });
  assert.equal(setPin.status, 200);
  await api.post("/os/api/finance/lock/lock", {});
  const lockedCreate = await api.post("/os/api/ai-access", { name: "Locked Fin", scopes: ["finance"], mode: "read" });
  assert.equal(lockedCreate.status, 423, "creating Finance AI connection blocked while Finance is PIN-locked");
  const lockedRotate = await api.post(`/os/api/ai-access/${finConn.id}/rotate`, {});
  assert.equal(lockedRotate.status, 423, "rotating Finance AI key blocked while Finance is PIN-locked");
  // Unlock Finance PIN and verify cookie Path=/os/api reaches Settings -> AI access in real browsers
  const unlockRes = await fetch(`${box.base}/os/api/finance/lock/unlock`, {
    method: "POST",
    headers: { cookie: `bwos=${TOKEN}`, origin: box.base, "content-type": "application/json" },
    body: JSON.stringify({ pin: "4242" }),
  });
  assert.equal(unlockRes.status, 200);
  const rawSetCookie = String(unlockRes.headers.get("set-cookie") ?? "");
  assert.match(rawSetCookie, /Path=\/os\/api(?:;|$)/, "Finance unlock cookie Path covers /os/api/ai-access");
  const unlockCookie = rawSetCookie.split(";")[0];
  const unlockedHeaders = { cookie: `bwos=${TOKEN}; ${unlockCookie}`, origin: box.base, "content-type": "application/json" };
  // Non-boolean enabled is rejected cleanly (400)
  const badEnabled = await fetch(`${box.base}/os/api/ai-access/${finConn.id}`, { method: "PATCH", headers: unlockedHeaders, body: JSON.stringify({ enabled: 1 }) });
  assert.equal(badEnabled.status, 400);

  // 7. Pause immediately blocks key; Resume restores it
  assert.equal((await fetch(`${box.base}/os/api/ai-access/${finConn.id}`, { method: "PATCH", headers: unlockedHeaders, body: JSON.stringify({ enabled: false }) })).status, 200);
  assert.equal((await fetch(`${box.base}/os/api/agent/finance/overview`, { headers: finAuth })).status, 403);
  assert.equal((await fetch(`${box.base}/os/api/ai-access/${finConn.id}`, { method: "PATCH", headers: unlockedHeaders, body: JSON.stringify({ enabled: true }) })).status, 200);
  assert.equal((await fetch(`${box.base}/os/api/agent/finance/overview`, { headers: finAuth })).status, 200);

  // 8. Rotate invalidates old key immediately; new key works
  const rotRes = await fetch(`${box.base}/os/api/ai-access/${finConn.id}/rotate`, { method: "POST", headers: unlockedHeaders, body: "{}" });
  assert.equal(rotRes.status, 200);
  const rot = await rotRes.json();
  const newKey: string = rot.key;
  assert.notEqual(newKey, finKey);
  assert.equal((await fetch(`${box.base}/os/api/agent/finance/overview`, { headers: finAuth })).status, 403);
  assert.equal((await fetch(`${box.base}/os/api/agent/finance/overview`, { headers: { authorization: `Bearer ${newKey}` } })).status, 200);

  // 9. Delete immediately invalidates key
  assert.equal((await api.del(`/os/api/ai-access/${finConn.id}`)).status, 200);
  assert.equal((await fetch(`${box.base}/os/api/agent/finance/overview`, { headers: { authorization: `Bearer ${newKey}` } })).status, 403);
});
