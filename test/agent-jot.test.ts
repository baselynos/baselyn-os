// Jot for agents (server/jot.ts agent*, the routes in server/index.ts, the catalog in server/agent-routes.ts): an agent
// files a task under a project by its name or id, finds its own by project, keeps them up (words, project, ticked off),
// tags many at once, and never touches the owner's jots.
import { after, before, test } from "node:test";
import assert from "node:assert/strict";
import { mkdirSync } from "node:fs";
import { join } from "node:path";
import type { ChildProcess } from "node:child_process";
import { AGENT_KEY, client, configure, sandbox, start, stop, type Box } from "./helpers.ts";

let box: Box, srv: ChildProcess, api: ReturnType<typeof client>;
before(async () => {
  box = await sandbox();
  const clients = join(box.dir, "Clients");
  for (const p of ["Harbor Bakery", "Blue Anchor"]) mkdirSync(join(clients, p), { recursive: true });
  configure(box, (c) => { c.projects = { roots: [{ path: clients, kind: "client" }] }; });
  srv = await start(box); api = client(box);
});
after(async () => { await stop(srv); });

const agent = async (method: string, path: string, body?: unknown) => {
  const r = await fetch(box.base + path, { method, headers: { authorization: `Bearer ${AGENT_KEY}`, ...(body !== undefined ? { "content-type": "application/json" } : {}) }, body: body === undefined ? undefined : JSON.stringify(body) });
  const text = await r.text(); let data: any = text; try { data = JSON.parse(text); } catch {}
  return { status: r.status, data };
};
const ok = (r: { status: number; data: any }) => { assert.equal(r.status, 200, JSON.stringify(r.data).slice(0, 300)); return r.data; };

test("an agent files tasks under a project by name, lists them by project, and the scoped OS shows them", async () => {
  const projects = ok(await agent("GET", "/os/api/agent/projects"));
  assert.ok(JSON.stringify(projects).includes("harbor-bakery"));
  const a = ok(await agent("POST", "/os/api/agent/jot", { text: "Harbor Bakery: order the menu boards", project: "Harbor Bakery" }));
  assert.equal(a.project, "harbor-bakery");
  ok(await agent("POST", "/os/api/agent/jot", { text: "Blue Anchor: confirm the delivery window", project: "blue-anchor" }));
  ok(await agent("POST", "/os/api/agent/jot", { text: "Harbor Bakery: photo day Saturday" }));
  const bad = await agent("POST", "/os/api/agent/jot", { text: "x", project: "Nowhere Inc" });
  assert.equal(bad.status, 400); assert.match(bad.data.error, /no project "Nowhere Inc".*harbor-bakery \(Harbor Bakery\)/);
  assert.deepEqual(ok(await agent("GET", "/os/api/agent/jot?project=Harbor%20Bakery")).map((x: any) => x.text), ["Harbor Bakery: order the menu boards"]);
  assert.equal(ok(await agent("GET", "/os/api/agent/jot?project=none")).length, 1);
  // the owner's Jot, scoped to the project, has it
  const scoped = ok(await api.get("/os/api/jot?project=harbor-bakery"));
  assert.deepEqual(scoped.items.map((x: any) => x.text), ["Harbor Bakery: order the menu boards"]);
});

test("tag many at once by words; edit and tick off your own; never the owner's", async () => {
  const t = ok(await agent("POST", "/os/api/agent/jot/tag", { project: "Harbor Bakery", contains: "harbor bakery" }));
  assert.equal(t.tagged, 2);
  assert.equal(ok(await agent("GET", "/os/api/agent/jot?project=harbor-bakery")).length, 2);
  const one = ok(await agent("GET", "/os/api/agent/jot?project=blue-anchor"))[0];
  const e = ok(await agent("PATCH", `/os/api/agent/jot/${one.id}`, { text: "Blue Anchor: delivery window is 8–10", done: true }));
  assert.deepEqual([e.text, e.done], ["Blue Anchor: delivery window is 8–10", true]);
  ok(await agent("PATCH", `/os/api/agent/jot/${one.id}`, { project: "none", done: false }));
  assert.equal(ok(await agent("GET", "/os/api/agent/jot?project=none&done=false")).length, 1);
  // the owner's own jot: invisible and untouchable
  const mine = ok(await api.post("/os/api/jot", { kind: "task", text: "Bruce's own task" }));
  assert.ok(!JSON.stringify(ok(await agent("GET", "/os/api/agent/jot"))).includes("Bruce's own task"));
  assert.equal((await agent("PATCH", `/os/api/agent/jot/${mine.id}`, { project: "harbor-bakery" })).status, 403);
  assert.equal((await agent("POST", "/os/api/agent/jot/tag", { project: "harbor-bakery", ids: [mine.id] })).status, 403, "all or nothing");
  assert.equal(ok(await api.get("/os/api/jot?project=harbor-bakery")).items.length, 2);
  // and the catalog says so
  const names = ok(await agent("GET", "/os/api/agent/actions")).actions.map((x: any) => x.name);
  for (const n of ["jot.list", "jot.add", "jot.update", "jot.tag", "content.update", "projects.list"]) assert.ok(names.includes(n), n);
});
