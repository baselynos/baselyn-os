// Tagging across the OS: Library tags (server/library.ts; the owner sets them, agents add) and a page's project
// (server/pages.ts; the owner or the agent that wrote it), against the real server.
import { after, before, test } from "node:test";
import assert from "node:assert/strict";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { ChildProcess } from "node:child_process";
import { AGENT_KEY, client, configure, sandbox, start, stop, type Box } from "./helpers.ts";

let box: Box, srv: ChildProcess, api: ReturnType<typeof client>;
before(async () => {
  box = await sandbox();
  const clients = join(box.dir, "Clients");
  mkdirSync(join(clients, "Harbor Bakery"), { recursive: true });
  configure(box, (c) => { c.projects = { roots: [{ path: clients, kind: "client" }] }; c.features = { pages: true }; });
  mkdirSync(join(box.library, "Inbox", "Mira"), { recursive: true });
  writeFileSync(join(box.library, "Inbox", "Mira", "menu.png"), "png");
  writeFileSync(join(box.library, "Inbox", "Mira", "logo.svg"), "<svg/>");
  srv = await start(box); api = client(box);
});
after(async () => { await stop(srv); });

const agent = async (method: string, path: string, body?: unknown) => {
  const r = await fetch(box.base + path, { method, headers: { authorization: `Bearer ${AGENT_KEY}`, ...(body !== undefined ? { "content-type": "application/json" } : {}) }, body: body === undefined ? undefined : JSON.stringify(body) });
  const text = await r.text(); let data: any = text; try { data = JSON.parse(text); } catch {}
  return { status: r.status, data };
};
const ok = (r: { status: number; data: any }) => { assert.equal(r.status, 200, JSON.stringify(r.data).slice(0, 300)); return r.data; };

test("Library tags: the owner sets them (cleaned, no doubles), agents add and never remove, lists filter by tag", async () => {
  const set = ok(await api.post("/os/api/library/tags", { path: "Inbox/Mira/menu.png", tags: ["Menu", " menu ", "#Harbor Bakery", "", "x".repeat(60)] }));
  assert.deepEqual(set.tags, ["Menu", "Harbor Bakery", "x".repeat(40)]);
  ok(await api.post("/os/api/library/tags", { path: "Inbox/Mira/menu.png", tags: ["Menu", "Harbor Bakery"] }));
  // an agent adds; it can't take one off
  const add = ok(await agent("POST", "/os/api/agent/library/tags", { path: "Inbox/Mira/logo.svg", tags: ["logo", "Harbor Bakery"] }));
  assert.deepEqual(add.tags, ["logo", "Harbor Bakery"]);
  const again = ok(await agent("POST", "/os/api/agent/library/tags", { path: "Inbox/Mira/logo.svg", tags: ["brand"] }));
  assert.deepEqual(again.tags, ["logo", "Harbor Bakery", "brand"], "adding keeps what's there");
  assert.notEqual((await agent("POST", "/os/api/library/tags", { path: "Inbox/Mira/logo.svg", tags: [] })).status, 200, "the owner's route isn't the agent's");
  assert.equal((await agent("POST", "/os/api/agent/library/tags", { path: "Inbox/Mira/nope.png", tags: ["x"] })).status, 404);
  // filters and counts
  const both = ok(await api.get("/os/api/library/list?folder=&recursive=1&tag=harbor%20bakery"));
  assert.deepEqual(both.map((a: any) => a.name).sort(), ["logo.svg", "menu.png"]);
  assert.deepEqual(both.find((a: any) => a.name === "menu.png").meta.tags, ["Menu", "Harbor Bakery"]);
  const tags = ok(await api.get("/os/api/library/tags")).tags;
  assert.deepEqual(tags[0], { tag: "Harbor Bakery", count: 2 });
  const byAgent = ok(await agent("GET", "/os/api/agent/library?tag=logo"));
  assert.deepEqual(byAgent.files.map((f: any) => [f.name, f.tags]), [["logo.svg", ["logo", "Harbor Bakery", "brand"]]]);
  // the owner clears a tag, and the file keeps the rest
  ok(await api.post("/os/api/library/tags", { path: "Inbox/Mira/logo.svg", tags: ["logo"] }));
  assert.deepEqual(ok(await api.get("/os/api/library/list?folder=Inbox/Mira")).find((a: any) => a.name === "logo.svg").meta.tags, ["logo"]);
});

test("a page's project: the owner sets and clears it; an agent files its page under one by name; rows don't take one", async () => {
  const pg = ok(await api.post("/os/api/pages", { title: "Menu launch plan", project: "harbor-bakery" }));
  assert.equal(ok(await api.get("/os/api/pages")).pages.find((p: any) => p.id === pg.id).project, "harbor-bakery");
  ok(await api.patch(`/os/api/pages/${pg.id}`, { project: null }));
  assert.equal(ok(await api.get("/os/api/pages")).pages.find((p: any) => p.id === pg.id).project, undefined);
  assert.equal((await api.patch(`/os/api/pages/${pg.id}`, { project: "Not An Id!" })).status, 400);
  const db = ok(await api.post("/os/api/pages", { kind: "db", title: "Tasks" }));
  const row = ok(await api.post(`/os/api/pages/${db.id}/rows`, { title: "One" }));
  assert.equal((await api.patch(`/os/api/pages/${row.id}`, { project: "harbor-bakery" })).status, 400);
  // an agent: by name, on its own page; the owner's stays the owner's
  const mine = ok(await agent("POST", "/os/api/agent/pages", { title: "Photo day shot list", project: "Harbor Bakery", markdown: "- [ ] Storefront" }));
  assert.equal(mine.project, "harbor-bakery");
  ok(await agent("PATCH", `/os/api/agent/pages/${mine.id}`, { project: "none" }));
  assert.equal(ok(await agent("GET", `/os/api/agent/pages/${mine.id}`)).project, null);
  assert.equal((await agent("POST", "/os/api/agent/pages", { title: "x", project: "Nowhere" })).status, 400);
  // and the catalog says so
  const names = ok(await agent("GET", "/os/api/agent/actions")).actions.map((x: any) => x.name);
  for (const n of ["library.tag", "library.tags", "pages.create", "pages.update"]) assert.ok(names.includes(n), n);
});
