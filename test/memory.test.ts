import { after, test } from "node:test";
import assert from "node:assert/strict";
import type { ChildProcess } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, symlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { AGENT_KEY, client, sandbox, start, stop } from "./helpers.ts";

const servers: ChildProcess[] = [];
after(async () => { for (const s of servers) await stop(s); });

test("Multi-AI Memory: Obsidian markdown by AI, FTS5 search, frontmatter preservation, symlink containment, secret scrubbing", async () => {
  const box = await sandbox();
  const srv = await start(box);
  servers.push(srv);
  const api = client(box);
  const agentHeaders = { authorization: `Bearer ${AGENT_KEY}`, "content-type": "application/json" };

  // 1. Agent saves a note (goes to By-AI/mira/) and a fact (goes to Facts/)
  const r1 = await fetch(`${box.base}/os/api/agent/memory`, {
    method: "POST",
    headers: agentHeaders,
    body: JSON.stringify({
      title: "Architecture review note",
      body: "Decided to keep plain Markdown files so Obsidian works out of the box. Needs follow-up check.",
      kind: "note",
      project: "Baselyn OS",
      tags: ["memory", "cart"],
      model: "Opus 5.5",
      effort: "high",
    }),
  });
  assert.equal(r1.status, 200);
  const note1 = await r1.json();
  assert.equal(note1.ai, "mira");
  assert.equal(note1.kind, "note");
  assert.match(note1.relPath, /^By-AI\/mira\/\d{4}-\d{2}-\d{2}-architecture-review-note\.md$/);

  const abs1 = join(box.dir, "data/memory", note1.relPath);
  assert.ok(existsSync(abs1), "plain .md file written on disk");
  const diskText = readFileSync(abs1, "utf8");
  assert.match(diskText, /^---\n[\s\S]*ai: mira[\s\S]*model: Opus 5\.5[\s\S]*---/);

  // Hyphenated FTS5 search works cleanly (does not treat -up as NOT up)
  const hyph = await (await fetch(`${box.base}/os/api/agent/memory?q=follow-up`, { headers: { authorization: `Bearer ${AGENT_KEY}` } })).json();
  assert.ok(hyph.notes.some((n: any) => n.id === note1.id), "hyphenated query matches note");

  // Exact tag match: tag=art must NOT match tag "cart"
  const wrongTag = await (await fetch(`${box.base}/os/api/agent/memory?tag=art`, { headers: { authorization: `Bearer ${AGENT_KEY}` } })).json();
  assert.equal(wrongTag.notes.length, 0, "substring tag must not match");
  const rightTag = await (await fetch(`${box.base}/os/api/agent/memory?tag=cart`, { headers: { authorization: `Bearer ${AGENT_KEY}` } })).json();
  assert.equal(rightTag.notes.length, 1);

  const r2 = await fetch(`${box.base}/os/api/agent/memory`, {
    method: "POST",
    headers: agentHeaders,
    body: JSON.stringify({
      title: "Hosting boundary",
      body: "Each client runs on their own hardware or VPS.",
      kind: "fact",
      tags: ["hosting"],
    }),
  });
  assert.equal(r2.status, 200);
  const fact1 = await r2.json();
  assert.equal(fact1.relPath, "Facts/hosting-boundary.md");

  // 2. Saving the same title again never overwrites
  const r2b = await fetch(`${box.base}/os/api/agent/memory`, {
    method: "POST",
    headers: agentHeaders,
    body: JSON.stringify({ title: "Hosting boundary", body: "Second independent copy.", kind: "fact" }),
  });
  assert.equal(r2b.status, 200);
  const fact2 = await r2b.json();
  assert.equal(fact2.relPath, "Facts/hosting-boundary-2.md");

  // 3. Inject custom Obsidian frontmatter & fresh disk edit, then verify append() preserves BOTH!
  const fact1Abs = join(box.dir, "data/memory", fact1.relPath);
  const origFact = readFileSync(fact1Abs, "utf8");
  const withCustomYaml = origFact.replace("\n---\n", "\ncssclasses: [wide]\ncustom_owner_key: keep-this\n---\n") + "\nDirect Obsidian edit inside sync window.\n";
  writeFileSync(fact1Abs, withCustomYaml);

  const app = await fetch(`${box.base}/os/api/agent/memory/${encodeURIComponent(fact1.id)}/append`, {
    method: "POST",
    headers: agentHeaders,
    body: JSON.stringify({ text: "Confirmed with updated pricing page.", model: "gpt-6.2-sol" }),
  });
  assert.equal(app.status, 200);
  const appended = await app.json();
  assert.match(appended.body, /Direct Obsidian edit inside sync window\./, "in-window Obsidian edit preserved");
  assert.match(appended.body, /### Update \(\d{4}-\d{2}-\d{2} · mira \(gpt-6\.2-sol\)\)/);
  assert.match(appended.body, /Confirmed with updated pricing page\./);
  const factAfterAppend = readFileSync(fact1Abs, "utf8");
  assert.match(factAfterAppend, /cssclasses: \[wide\]/, "custom YAML property preserved");
  assert.match(factAfterAppend, /custom_owner_key: keep-this/, "custom YAML key preserved");

  // 4. Secret scrubber rejects keys, tokens, and PEM blocks (in body, tags, or model)
  for (const badPayload of [
    { title: "Bad secret note", body: "Here is the key: sk-proj-abcdefghijklmnopqrstuvwxyz123456" },
    { title: "Bad secret note", body: "Bearer bwm_abcdefghijklmnopqrstuvwxyz1234567890" },
    { title: "Bad secret note", body: "-----BEGIN RSA PRIVATE KEY-----\nabc\n-----END RSA PRIVATE KEY-----" },
    { title: "Bad secret note", body: "OPENAI_API_KEY=supersecretvalue123456789" },
    { title: "Bad tag secret", body: "Normal body", tags: ["sk-proj-abcdefghijklmnopqrstuvwxyz123456"] },
  ]) {
    const rej = await fetch(`${box.base}/os/api/agent/memory`, {
      method: "POST",
      headers: agentHeaders,
      body: JSON.stringify(badPayload),
    });
    assert.equal(rej.status, 400, `secret rejected: ${JSON.stringify(badPayload).slice(0, 48)}`);
  }

  // 5. External Obsidian edit on disk is picked up automatically by FTS5 search; external file with secret is excluded
  const extObsidian = join(box.dir, "data/memory/Facts/obsidian-drop.md");
  writeFileSync(extObsidian, "---\ntitle: Obsidian external note\nai: codex\nkind: decision\ntags: [sync]\n---\n\nUniqueSearchTokenQuasar from Obsidian edit.\n");
  writeFileSync(join(box.dir, "data/memory/Facts/secret-drop.md"), "---\ntitle: Leaky note\nai: codex\n---\n\nUniqueLeakyToken999 sk-proj-abcdefghijklmnopqrstuvwxyz123456\n");
  await new Promise((r) => setTimeout(r, 1600)); // clear 1.5s sync debounce
  const searchRes = await fetch(`${box.base}/os/api/agent/memory?q=UniqueSearchTokenQuasar&ai=codex`, { headers: { authorization: `Bearer ${AGENT_KEY}` } });
  assert.equal(searchRes.status, 200);
  const searchData = await searchRes.json();
  assert.equal(searchData.notes.length, 1);
  assert.equal(searchData.notes[0].ai, "codex");
  assert.equal(searchData.notes[0].title, "Obsidian external note");

  const leakyRes = await (await fetch(`${box.base}/os/api/agent/memory?q=UniqueLeakyToken999`, { headers: { authorization: `Bearer ${AGENT_KEY}` } })).json();
  assert.equal(leakyRes.notes.length, 0, "external note containing secret is never indexed");

  // 6. Symlinked By-AI subfolder cannot escape the memory root
  const outsideDir = join(box.dir, "outside-escape");
  mkdirSync(outsideDir, { recursive: true });
  symlinkSync(outsideDir, join(box.dir, "data/memory/By-AI/evil-link"));
  const esc = await api.post("/os/api/memory", { title: "Escape attempt", body: "Should fail", kind: "note", ai: "evil-link" });
  assert.equal(esc.status, 400, "symlinked AI folder rejected");
  assert.equal(existsSync(join(outsideDir, `${new Date().toISOString().slice(0, 10)}-escape-attempt.md`)), false, "nothing written outside root");

  // 7. Agent cannot call owner edit/delete routes
  const agentDel = await fetch(`${box.base}/os/api/memory/${encodeURIComponent(fact1.id)}`, { method: "DELETE", headers: { authorization: `Bearer ${AGENT_KEY}` } });
  assert.equal(agentDel.status, 403);

  // 8. Owner UI routes can list, update (pin/archive, preserving custom YAML), and delete
  const ownerList = await api.get("/os/api/memory");
  assert.equal(ownerList.status, 200);
  assert.ok(ownerList.data.notes.length >= 4);
  const patched = await api.patch(`/os/api/memory/${encodeURIComponent(fact1.id)}`, { pinned: true, archived: true });
  assert.equal(patched.status, 200);
  assert.equal(patched.data.pinned, true);
  assert.equal(patched.data.archived, true);
  assert.match(readFileSync(fact1Abs, "utf8"), /custom_owner_key: keep-this/, "owner PATCH preserves custom YAML");
  const deleted = await api.del(`/os/api/memory/${encodeURIComponent(fact2.id)}`);
  assert.equal(deleted.status, 200);
});
