// School in Pages (server/pages-school.ts) against the real server: classes and assignments added in School show up as
// rows of two linked databases, School's fields stay School's (locked, refreshed on read), and her own columns, notes
// and trash are never touched by a sync.
import { after, before, test } from "node:test";
import assert from "node:assert/strict";
import { mkdirSync } from "node:fs";
import { join } from "node:path";
import type { ChildProcess } from "node:child_process";
import { client, configure, sandbox, start, stop, type Box } from "./helpers.ts";

let box: Box, srv: ChildProcess, api: ReturnType<typeof client>;
before(async () => {
  box = await sandbox();
  const root = join(box.dir, "school"); mkdirSync(root);
  configure(box, (c) => { c.features = { pages: true, school: true }; c.school = { root }; c.jot = { timezone: "America/New_York" }; });
  srv = await start(box); api = client(box);
});
after(async () => { await stop(srv); });

const ok = (r: { status: number; data: any }, what = "") => { assert.equal(r.status, 200, `${what} ${JSON.stringify(r.data).slice(0, 400)}`); return r.data; };
const prop = (db: any, name: string) => db.schema.props.find((p: any) => p.name === name);
const val = (db: any, row: any, name: string) => row.values[prop(db, name).id];

let art: any, chorus: any, essay: any, page: any, classes: any, assign: any;
test("Bring School into Pages: a School page with Classes and Assignments, linked", async () => {
  art = ok(await api.post("/os/api/school/courses", { name: "Art History", code: "ARTH 200", term: "Fall 2026" }));
  chorus = ok(await api.post("/os/api/school/courses", { name: "Chorus" }));
  ok(await api.patch(`/os/api/school/courses/${chorus.id}`, { hidden: true }));
  essay = ok(await api.post("/os/api/school/assignments", { courseId: art.id, name: "Museum visit: write-up", dueAt: "2026-10-09T21:00:00Z", points: 25 })).assignment;
  ok(await api.post("/os/api/school/assignments", { courseId: art.id, name: "Sketchbook" }));

  page = ok(await api.post("/os/api/pages/school"));
  assert.deepEqual([page.title, page.icon, page.source], ["School", "🎓", "school"]);
  const views = page.body.filter((b: any) => b.type === "dbview").map((b: any) => b.db);
  assert.equal(views.length, 2);
  const tree = ok(await api.get("/os/api/pages")).pages;
  classes = ok(await api.get(`/os/api/pages/${tree.find((p: any) => p.title === "Classes").id}`));
  assign = ok(await api.get(`/os/api/pages/${tree.find((p: any) => p.title === "Assignments").id}`));
  assert.deepEqual(views.sort(), [classes.id, assign.id].sort());
  assert.deepEqual(classes.rows.map((r: any) => r.title), ["Art History"], "a class hidden in School isn't brought in");
  const artRow = classes.rows[0];
  assert.deepEqual([val(classes, artRow, "Code"), val(classes, artRow, "Term"), artRow.synced], ["ARTH 200", "Fall 2026", true]);
  const e = assign.rows.find((r: any) => r.title === "Museum visit: write-up");
  assert.deepEqual(val(assign, e, "Class"), [artRow.id]);
  assert.equal(val(assign, e, "Due"), "2026-10-09T17:00", "in School's time zone");
  assert.equal(val(assign, e, "Points"), 25);
  assert.equal(prop(assign, "Status").options.find((o: any) => o.id === val(assign, e, "Status")).name, "Not started");
  assert.deepEqual(assign.schema.views.map((v: any) => v.type), ["table", "board", "calendar"]);
  // the class sees its assignments, and how many are still to start
  const c = ok(await api.get(`/os/api/pages/${artRow.id}`));
  assert.ok(c.backlinks.some((b: any) => b.id === e.id));
  // doing it again finds the same pages
  assert.equal(ok(await api.post("/os/api/pages/school")).id, page.id);
  assert.equal(ok(await api.get("/os/api/pages")).pages.filter((p: any) => p.title === "Classes").length, 1);
});

test("School's fields stay School's; her own columns, notes and trash are hers", async () => {
  const e = assign.rows.find((r: any) => r.title === "Museum visit: write-up");
  // locked: the values, the row's name, the properties themselves
  assert.equal((await api.patch(`/os/api/pages/${e.id}`, { values: { [prop(assign, "Points").id]: 100 } })).status, 403);
  assert.equal((await api.patch(`/os/api/pages/${e.id}`, { title: "Renamed" })).status, 403);
  const mine = { id: "myeffort0001", name: "Effort", type: "select", options: [{ id: "efhigh000001", name: "High", color: "red" }] };
  const changed = ok(await api.patch(`/os/api/pages/${assign.id}`, { schema: { props: [...assign.schema.props.filter((p: any) => p.name !== "Points"), mine], views: assign.schema.views } }));
  assert.ok(prop(changed, "Points"), "a synced property can't be removed");
  assert.ok(prop(changed, "Effort"), "her own property stays");
  // her own value and her notes in the row's page
  const row = ok(await api.get(`/os/api/pages/${e.id}`));
  ok(await api.patch(`/os/api/pages/${e.id}`, { rev: row.rev, values: { myeffort0001: "efhigh000001" }, body: [{ type: "text", text: "Gallery 4, the Turner" }] }));
  // School changes the name, the date and marks it done; the sketchbook goes in her trash
  ok(await api.patch(`/os/api/school/assignments/${essay.id}`, { name: "Museum write-up", dueAt: "2026-10-16T21:00:00Z", done: true }));
  const sketch = assign.rows.find((r: any) => r.title === "Sketchbook");
  ok(await api.del(`/os/api/pages/${sketch.id}`));
  const late = ok(await api.post("/os/api/school/assignments", { courseId: art.id, name: "Final project", dueAt: "2026-12-04T22:00:00Z" })).assignment;
  // the next read brings School's side in, and only that
  const a = ok(await api.get(`/os/api/pages/${assign.id}`));
  const r = a.rows.find((x: any) => x.id === e.id);
  assert.equal(r.title, "Museum write-up");
  assert.equal(val(a, r, "Due"), "2026-10-16T17:00");
  assert.equal(prop(a, "Status").options.find((o: any) => o.id === val(a, r, "Status")).name, "Done");
  assert.equal(r.values.myeffort0001, "efhigh000001");
  assert.equal(ok(await api.get(`/os/api/pages/${e.id}`)).body[0].text, "Gallery 4, the Turner");
  assert.ok(!a.rows.some((x: any) => x.title === "Sketchbook"), "what she trashed stays in the trash");
  assert.ok(a.rows.some((x: any) => x.title === late.name), "a new assignment arrives");
});

test("needs School on; a trashed School page comes back rather than a second one", async () => {
  ok(await api.del(`/os/api/pages/${page.id}`));
  assert.equal(ok(await api.post("/os/api/pages/school")).id, page.id, "restored from the trash");
  ok(await api.put("/os/api/features", { school: false }));
  assert.equal((await api.post("/os/api/pages/school")).status, 409);
  ok(await api.get(`/os/api/pages/${page.id}`)); // the pages are still hers with School off
});
