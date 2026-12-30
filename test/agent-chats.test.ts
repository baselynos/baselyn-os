// Agents file conversations into a project's Chats tab (server/index.ts, /os/api/agent/projects/chats): their own by
// default, any agent's by profile, moving between projects is logged, and taking one out of a project stays the owner's.
import { after, before, test } from "node:test";
import assert from "node:assert/strict";
import type { ChildProcess } from "node:child_process";
import { mkdirSync } from "node:fs";
import { join } from "node:path";
import { AGENT_KEY, client, configure, sandbox, start, stop, type Box } from "./helpers.ts";

let box: Box, srv: ChildProcess, api: ReturnType<typeof client>;
before(async () => {
  box = await sandbox();
  const clients = join(box.dir, "Clients");
  for (const n of ["Harbor Bakery", "Acme Plumbing"]) mkdirSync(join(clients, n), { recursive: true });
  configure(box, (c) => {
    c.projects = { roots: [{ path: clients, kind: "client" }] };
    c.hermes = { api: "", profiles: [{ id: "default", name: "Mira" }, { id: "apollo", name: "Apollo" }] };
  });
  srv = await start(box); api = client(box);
});
after(async () => { await stop(srv); });

const agent = async (method: string, path: string, body?: unknown) => {
  const r = await fetch(box.base + path, { method, headers: { authorization: `Bearer ${AGENT_KEY}`, ...(body !== undefined ? { "content-type": "application/json" } : {}) }, body: body === undefined ? undefined : JSON.stringify(body) });
  const text = await r.text(); let data: any = text; try { data = JSON.parse(text); } catch {}
  return { status: r.status, data };
};

test("an agent files its own conversation in a project, moves it, files another agent's, and can't take one out", async () => {
  const names = (await agent("GET", "/os/api/agent/actions")).data.actions.map((a: any) => a.name);
  for (const n of ["projects.chat", "projects.chats", "crew.sessions"]) assert.ok(names.includes(n), n);
  const projs = (await agent("GET", "/os/api/agent/projects")).data;
  const ids = JSON.stringify(projs);
  assert.ok(ids.includes("harbor-bakery"), ids.slice(0, 200));

  const a = await agent("PUT", "/os/api/agent/projects/chats", { session: "20261003_090000_abc123", project: "Harbor Bakery" });
  assert.equal(a.status, 200, JSON.stringify(a.data));
  assert.equal(a.data.profile, "default", "mira's own conversations are the default profile's");
  assert.equal(a.data.project, "harbor-bakery");
  const shown = (await api.get("/os/api/projects/harbor-bakery/chats")).data;
  assert.ok(shown.some((c: any) => c.session === "20261003_090000_abc123" && c.profile === "default"), "it's in the project's Chats tab");

  const m = await agent("PUT", "/os/api/agent/projects/chats", { session: "20261003_090000_abc123", project: "acme-plumbing" });
  assert.equal(m.data.was, "harbor-bakery");
  const act = await api.get("/os/api/content/activity?limit=20");
  assert.ok(act.data.some((x: any) => x.action === "projects.chat" && /it was in harbor-bakery/.test(x.detail)), "the move is logged");

  const ap = await agent("PUT", "/os/api/agent/projects/chats", { session: "apollo-sess-1", project: "Harbor Bakery", profile: "apollo" });
  assert.equal(ap.status, 200);
  const listed = (await agent("GET", "/os/api/agent/projects/chats?project=Harbor%20Bakery")).data.chats;
  assert.deepEqual(listed.map((c: any) => c.session), ["apollo-sess-1"]);

  assert.equal((await agent("PUT", "/os/api/agent/projects/chats", { session: "apollo-sess-1", project: "none", profile: "apollo" })).status, 403, "taking it out is the owner's");
  assert.equal((await agent("PUT", "/os/api/agent/projects/chats", { session: "x1", project: "Nowhere Inc" })).status, 400);
  assert.equal((await agent("PUT", "/os/api/agent/projects/chats", { session: "x1", project: "acme-plumbing", profile: "zed" })).status, 400);
  assert.equal((await agent("PUT", "/os/api/agent/projects/chats", { project: "acme-plumbing" })).status, 400, "which conversation");
});
