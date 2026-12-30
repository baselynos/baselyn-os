// Pages end to end against the real server (server/pages.ts): the switch, pages in a tree, blocks cleaned on the way in,
// stale edits refused, databases with typed values, relations and their "Linked from" twin, backlinks, search, moving,
// the trash (restore, delete forever, relations letting go), duplicating, locked fields, and the file's mode. The pure
// half (the allowlist, schemas, view math) is pages-model.test.ts.
import { after, before, test } from "node:test";
import assert from "node:assert/strict";
import { statSync } from "node:fs";
import { join } from "node:path";
import type { ChildProcess } from "node:child_process";
import { AGENT_KEY, client, configure, sandbox, start, stop, type Box } from "./helpers.ts";

let box: Box, srv: ChildProcess, api: ReturnType<typeof client>;
before(async () => {
  box = await sandbox();
  configure(box, (c) => { c.features = { pages: true }; });
  srv = await start(box);
  api = client(box);
});
after(async () => { await stop(srv); });

const ok = (r: { status: number; data: any }, what = "") => { assert.equal(r.status, 200, `${what} ${JSON.stringify(r.data).slice(0, 400)}`); return r.data; };
const mk = async (b: any = {}) => ok(await api.post("/os/api/pages", b), "create");

test("off unless switched on; agents can't use the owner's routes", async () => {
  const b2 = await sandbox();
  const s2 = await start(b2);
  try {
    const r = await client(b2).get("/os/api/pages");
    assert.equal(r.status, 404); assert.match(r.data.error, /off/);
  } finally { await stop(s2); }
  const agent = await fetch(`${box.base}/os/api/pages`, { headers: { authorization: `Bearer ${AGENT_KEY}` } });
  assert.notEqual(agent.status, 200);
});

test("pages in a tree, with their text cleaned before it's stored", async () => {
  const home = await mk({ title: "Home", icon: "🌙" });
  const kid = await mk({ title: "Child", parent: home.id });
  const tree = ok(await api.get("/os/api/pages"));
  assert.deepEqual(tree.pages.filter((p: any) => [home.id, kid.id].includes(p.id)).map((p: any) => [p.title, p.parent]), [["Home", null], ["Child", home.id]]);
  const saved = ok(await api.patch(`/os/api/pages/${home.id}`, { rev: home.rev, body: [
    { type: "h1", text: "Hi <script>alert(1)</script>there" }, { type: "text", text: '<img src=x onerror=alert(1)><a href="javascript:x">no</a> <a href="https://ok.example">yes</a>' },
    { type: "todo", text: "milk", checked: true }, { type: "nonsense", text: "becomes text" },
  ] }));
  assert.equal(saved.rev, home.rev + 1);
  assert.deepEqual(saved.body.map((b: any) => b.type), ["h1", "text", "todo", "text"]);
  assert.equal(saved.body[0].text, "Hi there");
  assert.equal(saved.body[1].text, 'no <a href="https://ok.example" target="_blank" rel="noopener noreferrer">yes</a>');
  const back = ok(await api.get(`/os/api/pages/${home.id}`));
  assert.deepEqual(back.body, saved.body);
  assert.equal(statSync(join(box.dir, "data", "pages.sqlite")).mode & 0o777, 0o600);
});

test("a stale edit is refused with the page as it is now", async () => {
  const p = await mk({ title: "Draft" });
  ok(await api.patch(`/os/api/pages/${p.id}`, { rev: p.rev, title: "Tab one" }));
  const stale = await api.patch(`/os/api/pages/${p.id}`, { rev: p.rev, title: "Tab two" });
  assert.equal(stale.status, 409);
  assert.equal(stale.data.current.title, "Tab one");
  assert.equal(stale.data.current.rev, p.rev + 1);
  // without a rev it's a plain write (agents, imports)
  ok(await api.patch(`/os/api/pages/${p.id}`, { title: "Forced" }));
});

test("databases: typed values, relations to real rows only, and a Linked from twin", async () => {
  const classes = await mk({ kind: "db", title: "Classes", icon: "🏫" });
  assert.equal(classes.schema.props[0].type, "title");
  assert.deepEqual(classes.rows, []);
  const psych = ok(await api.post(`/os/api/pages/${classes.id}/rows`, { title: "Psychology" }));
  const bio = ok(await api.post(`/os/api/pages/${classes.id}/rows`, { title: "Biology" }));
  const assign = await mk({ kind: "db", title: "Assignments" });
  const s = assign.schema;
  const status = { id: "sstatus00001", name: "Status", type: "status" };
  const points = { id: "pts000000001", name: "Points", type: "number" };
  const due = { id: "due000000001", name: "Due", type: "date" };
  const cls = { id: "class0000001", name: "Class", type: "relation", to: classes.id, twin: true };
  const withProps = ok(await api.patch(`/os/api/pages/${assign.id}`, { schema: { props: [s.props[0], status, points, due, cls], views: [...s.views, { type: "board", name: "By status", group: status.id }] } }));
  const st = withProps.schema.props.find((p: any) => p.type === "status");
  assert.equal(st.options.length, 3);
  assert.equal(withProps.schema.views[1].group, status.id);
  // the other database got its "Linked from" column
  const classesNow = ok(await api.get(`/os/api/pages/${classes.id}`));
  const back = classesNow.schema.props.find((p: any) => p.type === "backrel");
  assert.ok(back, "a backrel was added"); assert.equal(back.from, assign.id); assert.equal(back.via, cls.id);
  assert.ok(classesNow.linked?.[assign.id], "and the classes database comes with the assignments' rows");
  // a row: good values kept, bad ones dropped, a relation only to live rows of the right database
  const done = st.options.find((o: any) => o.name === "Done").id;
  const essay = ok(await api.post(`/os/api/pages/${assign.id}/rows`, { title: "Essay", values: { [status.id]: done, [points.id]: "50", [due.id]: "Oct 4", [cls.id]: [psych.id, "nope", assign.id], bogus: 1 } }));
  assert.deepEqual(essay.values, { [status.id]: done, [points.id]: 50, [cls.id]: [psych.id] });
  const edited = ok(await api.patch(`/os/api/pages/${essay.id}`, { values: { [due.id]: "2026-10-04", [points.id]: null, [cls.id]: [psych.id, bio.id] } }));
  assert.deepEqual(edited.values, { [status.id]: done, [due.id]: "2026-10-04", [cls.id]: [psych.id, bio.id] });
  assert.equal(edited.table.id, assign.id);
  assert.ok(edited.linked[classes.id].rows.some((r: any) => r.id === psych.id), "a row comes with the rows its relations reach");
  // the relation shows up as a backlink on the class
  const psychPage = ok(await api.get(`/os/api/pages/${psych.id}`));
  assert.ok(psychPage.backlinks.some((b: any) => b.id === essay.id));
  // a relation to a database that isn't there is refused
  const bad = await api.patch(`/os/api/pages/${assign.id}`, { schema: { props: [...withProps.schema.props, { name: "Ghost", type: "relation", to: "zzzzzzzzzzzz" }], views: withProps.schema.views } });
  assert.equal(bad.status, 400);
  // values on an ordinary page, or a schema on one, are refused
  assert.equal((await api.patch(`/os/api/pages/${psych.id}`, { schema: {} })).status, 400);
});

test("mentions are backlinks; search finds titles and text", async () => {
  const target = await mk({ title: "Weekend ideas" });
  const from = await mk({ title: "Journal" });
  ok(await api.patch(`/os/api/pages/${from.id}`, { body: [{ type: "text", text: `Read <span class="mention" data-ref="${target.id}">Weekend ideas</span> about the farmers market` }] }));
  const t = ok(await api.get(`/os/api/pages/${target.id}`));
  assert.deepEqual(t.backlinks.map((b: any) => b.id), [from.id]);
  const s = ok(await api.get("/os/api/pages/search?q=farmers"));
  assert.ok(s.results.some((r: any) => r.id === from.id && /farmers/.test(r.snippet)));
  const short = ok(await api.get("/os/api/pages/search?q=We"));
  assert.ok(short.results.some((r: any) => r.id === target.id));
  assert.deepEqual(ok(await api.get("/os/api/pages/search?q=")).results, []);
});

test("moving: reorder, re-parent, and never inside itself", async () => {
  const a = await mk({ title: "A" }), b = await mk({ title: "B" }), c = await mk({ title: "C", parent: a.id });
  ok(await api.post(`/os/api/pages/${b.id}/move`, { parent: null, before: a.id }));
  const order = ok(await api.get("/os/api/pages")).pages.filter((p: any) => [a.id, b.id].includes(p.id)).sort((x: any, y: any) => x.sort - y.sort).map((p: any) => p.title);
  assert.deepEqual(order, ["B", "A"]);
  assert.equal((await api.post(`/os/api/pages/${a.id}/move`, { parent: c.id })).status, 400);
  ok(await api.post(`/os/api/pages/${c.id}/move`, { parent: b.id }));
  assert.equal(ok(await api.get(`/os/api/pages/${c.id}`)).parent, b.id);
});

test("the trash: a subtree goes and comes back together; delete forever lets relations go", async () => {
  const shelf = await mk({ kind: "db", title: "Shelf" });
  const book = ok(await api.post(`/os/api/pages/${shelf.id}/rows`, { title: "Educated" }));
  const notes = await mk({ kind: "db", title: "Notes" });
  const rel = { id: "rel000000001", name: "Book", type: "relation", to: shelf.id };
  ok(await api.patch(`/os/api/pages/${notes.id}`, { schema: { props: [notes.schema.props[0], rel], views: notes.schema.views } }));
  const note = ok(await api.post(`/os/api/pages/${notes.id}/rows`, { title: "Ch 1", values: { [rel.id]: [book.id] } }));
  const parent = await mk({ title: "Reading" });
  ok(await api.post(`/os/api/pages/${shelf.id}/move`, { parent: parent.id }));
  ok(await api.del(`/os/api/pages/${parent.id}`));
  assert.equal((await api.get(`/os/api/pages/${shelf.id}`)).status, 404);
  assert.equal((await api.get(`/os/api/pages/${book.id}`)).status, 404);
  const tr = ok(await api.get("/os/api/pages/trash"));
  assert.deepEqual(tr.trash.map((x: any) => x.id), [parent.id]); // one entry: what the owner trashed
  ok(await api.post(`/os/api/pages/${parent.id}/restore`));
  assert.equal(ok(await api.get(`/os/api/pages/${book.id}`)).title, "Educated");
  ok(await api.del(`/os/api/pages/${parent.id}`));
  ok(await api.del(`/os/api/pages/${parent.id}/forever`));
  assert.deepEqual(ok(await api.get(`/os/api/pages/${note.id}`)).values, {}, "the relation let go of the deleted row");
  assert.equal((await api.del(`/os/api/pages/${parent.id}/forever`)).status, 404);
  // a row restored while its database is in the trash is refused
  const tasks = await mk({ kind: "db", title: "Tasks" });
  const task = ok(await api.post(`/os/api/pages/${tasks.id}/rows`, { title: "One" }));
  ok(await api.del(`/os/api/pages/${task.id}`));
  ok(await api.del(`/os/api/pages/${tasks.id}`));
  assert.equal((await api.post(`/os/api/pages/${task.id}/restore`)).status, 409);
});

test("duplicating copies a page, its database and rows, with links pointing into the copy", async () => {
  const top = await mk({ title: "Semester" });
  const list = await mk({ kind: "db", title: "Courses", parent: top.id });
  const row = ok(await api.post(`/os/api/pages/${list.id}/rows`, { title: "Stats" }));
  ok(await api.patch(`/os/api/pages/${top.id}`, { body: [{ type: "dbview", db: list.id }, { type: "text", text: `<span class="mention" data-ref="${row.id}">Stats</span>` }] }));
  const copy = ok(await api.post(`/os/api/pages/${top.id}/duplicate`));
  assert.equal(copy.title, "Semester (copy)");
  assert.notEqual(copy.body[0].db, list.id);
  const copyDb = ok(await api.get(`/os/api/pages/${copy.body[0].db}`));
  assert.equal(copyDb.rows.length, 1); assert.equal(copyDb.rows[0].title, "Stats");
  assert.match(copy.body[1].text, new RegExp(copyDb.rows[0].id));
});

test("a locked field (synced from elsewhere) can't be edited here", async () => {
  const d = await mk({ kind: "db", title: "Synced" });
  const code = { id: "code00000001", name: "Code", type: "text", locked: true };
  ok(await api.patch(`/os/api/pages/${d.id}`, { schema: { props: [d.schema.props[0], code], views: d.schema.views } }));
  const r = ok(await api.post(`/os/api/pages/${d.id}/rows`, { title: "PSY 101" }));
  assert.equal((await api.patch(`/os/api/pages/${r.id}`, { values: { [code.id]: "changed" } })).status, 403);
});
