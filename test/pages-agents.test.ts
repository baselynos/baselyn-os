// Pages for agents (server/pages.ts agent*, AGENTS.md §6o) against the real server with a real agent key: an agent sees
// only what the owner shared (and what it made), reads pages as Markdown and rows by property name, adds pages and rows
// where it can see, edits only its own, and loses sight of a page the moment it's unshared.
import { after, before, test } from "node:test";
import assert from "node:assert/strict";
import type { ChildProcess } from "node:child_process";
import { AGENT_KEY, client, configure, sandbox, start, stop, type Box } from "./helpers.ts";

let box: Box, srv: ChildProcess, api: ReturnType<typeof client>;
before(async () => { box = await sandbox(); configure(box, (c) => { c.features = { pages: true }; }); srv = await start(box); api = client(box); });
after(async () => { await stop(srv); });

const ok = (r: { status: number; data: any }, what = "") => { assert.equal(r.status, 200, `${what} ${JSON.stringify(r.data).slice(0, 400)}`); return r.data; };
const agent = async (method: string, path: string, body?: unknown) => {
  const r = await fetch(box.base + path, { method, headers: { authorization: `Bearer ${AGENT_KEY}`, ...(body !== undefined ? { "content-type": "application/json" } : {}) }, body: body === undefined ? undefined : JSON.stringify(body) });
  const text = await r.text(); let data: any = text; try { data = JSON.parse(text); } catch {}
  return { status: r.status, data };
};

let school: any, diary: any, classes: any, assign: any, psych: any, statusId = "", dueId = "", clsId = "";
test("setup: a shared School (pages and databases inside it) and a private Diary", async () => {
  school = ok(await api.post("/os/api/pages", { title: "School" }));
  diary = ok(await api.post("/os/api/pages", { title: "Diary" }));
  ok(await api.patch(`/os/api/pages/${diary.id}`, { body: [{ type: "text", text: "secret thoughts about the farmers market" }] }));
  ok(await api.post("/os/api/pages", { title: "Notes", parent: school.id }));
  classes = ok(await api.post("/os/api/pages", { kind: "db", title: "Classes", parent: school.id }));
  psych = ok(await api.post(`/os/api/pages/${classes.id}/rows`, { title: "Psychology" }));
  assign = ok(await api.post("/os/api/pages", { kind: "db", title: "Assignments", parent: school.id }));
  statusId = "status000001"; dueId = "due000000001"; clsId = "class0000001";
  ok(await api.patch(`/os/api/pages/${assign.id}`, { schema: { props: [assign.schema.props[0], { id: statusId, name: "Status", type: "status" }, { id: dueId, name: "Due", type: "date" }, { id: clsId, name: "Class", type: "relation", to: classes.id }, { id: "code00000001", name: "Canvas id", type: "text", locked: true }], views: assign.schema.views } }));
  ok(await api.patch(`/os/api/pages/${school.id}`, { agents: true, body: [{ type: "h1", text: "Fall" }, { type: "todo", text: "<b>Buy</b> the book", checked: true }, { type: "dbview", db: assign.id }] }));
});

test("an agent sees what's shared and nothing else", async () => {
  const tree = ok(await agent("GET", "/os/api/agent/pages"));
  const titles = tree.pages.map((p: any) => p.title).sort();
  assert.deepEqual(titles, ["Assignments", "Classes", "Notes", "School"]);
  assert.equal((await agent("GET", `/os/api/agent/pages/${diary.id}`)).status, 404);
  assert.deepEqual(ok(await agent("GET", "/os/api/agent/pages/search?q=farmers")).results, [], "search doesn't leak a private page");
  const s = ok(await agent("GET", `/os/api/agent/pages/${school.id}`));
  assert.equal(s.markdown, "# Fall\n- [x] **Buy** the book\n[Database: Assignments](page:" + assign.id + ")");
  // and the owner's own routes are closed to it
  assert.notEqual((await agent("GET", "/os/api/pages")).status, 200);
  // the agent catalog (bwos CLI, bwos-mcp) lists what it can do in Pages
  const names = ok(await agent("GET", "/os/api/agent/actions")).actions.map((x: any) => x.name);
  for (const n of ["pages.list", "pages.search", "pages.get", "pages.create", "pages.addrow", "pages.update"]) assert.ok(names.includes(n), n);
});

test("rows go in by property name, with clear answers for what doesn't fit", async () => {
  const row = ok(await agent("POST", `/os/api/agent/pages/${assign.id}/rows`, { title: "Memory essay", values: { status: "In progress", Due: "October 4, 2026", Class: "Psychology" }, markdown: "## Outline\n- Hook" }));
  assert.deepEqual(row.values, { Status: "In progress", Due: "2026-10-04", Class: [{ id: psych.id, title: "Psychology" }] });
  assert.equal(row.markdown, "## Outline\n- Hook");
  const db = ok(await agent("GET", `/os/api/agent/pages/${assign.id}`));
  assert.deepEqual(db.properties.find((p: any) => p.name === "Status").options, ["Not started", "In progress", "Done"]);
  assert.equal(db.rows[0].title, "Memory essay");
  const bad = async (values: any) => { const r = await agent("POST", `/os/api/agent/pages/${assign.id}/rows`, { title: "x", values }); return r; };
  let r = await bad({ Grade: "A" }); assert.equal(r.status, 400); assert.match(r.data.error, /"Grade" isn't a property here.*"Status"/);
  r = await bad({ Status: "Someday" }); assert.equal(r.status, 400); assert.match(r.data.error, /isn't an option.*Not started/);
  r = await bad({ Due: "soon" }); assert.equal(r.status, 400);
  r = await bad({ Class: "Basket weaving" }); assert.equal(r.status, 400);
  r = await bad({ "Canvas id": "123" }); assert.equal(r.status, 403);
});

test("what an agent files without saying where goes in its own page; links only to what it can see", async () => {
  const p = ok(await agent("POST", "/os/api/agent/pages", { title: "Study plan", markdown: `Start with [Psych](page:${psych.id}) and not [the diary](page:${diary.id}).\n- [ ] Read ch. 5` }));
  const inbox = ok(await api.get("/os/api/pages")).pages.find((x: any) => x.title === "From Mira");
  assert.ok(inbox, "a 'From Mira' page at the top"); assert.equal(inbox.madeBy, "mira");
  const full = ok(await api.get(`/os/api/pages/${p.id}`));
  assert.equal(full.parent, inbox.id); assert.equal(full.madeBy, "mira");
  assert.match(full.body[0].text, new RegExp(`data-ref="${psych.id}"`));
  assert.doesNotMatch(full.body[0].text, new RegExp(diary.id), "no link to a page it can't see");
  // inside a shared page, too
  const n = ok(await agent("POST", "/os/api/agent/pages", { title: "Lecture 3", parent: school.id, markdown: "Key ideas" }));
  assert.equal(ok(await api.get(`/os/api/pages/${n.id}`)).parent, school.id);
  assert.equal((await agent("POST", "/os/api/agent/pages", { title: "x", parent: diary.id })).status, 404);
  // it edits its own page, never the owner's
  ok(await agent("PATCH", `/os/api/agent/pages/${p.id}`, { append: "- [ ] Quiz Friday" }));
  assert.equal(ok(await agent("GET", `/os/api/agent/pages/${p.id}`)).markdown.split("\n").length, 3);
  assert.equal((await agent("PATCH", `/os/api/agent/pages/${school.id}`, { markdown: "gone" })).status, 403);
  assert.equal(ok(await api.get(`/os/api/pages/${school.id}`)).body[0].text, "Fall");
});

test("only the owner shares, and unsharing takes effect at once", async () => {
  ok(await api.patch(`/os/api/pages/${school.id}`, { agents: false }));
  assert.equal((await agent("GET", `/os/api/agent/pages/${school.id}`)).status, 404);
  const tree = ok(await agent("GET", "/os/api/agent/pages"));
  assert.deepEqual(tree.pages.map((p: any) => p.title).sort(), ["From Mira", "Study plan"], "only what it made itself");
  assert.equal((await api.patch(`/os/api/pages/${psych.id}`, { agents: true })).status, 400, "a row shares with its database, not alone");
});
