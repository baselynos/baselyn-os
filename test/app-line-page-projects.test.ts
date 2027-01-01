// The Projects phone page against a throwaway OS with made-up projects (test/phone-pages/projects.ts).
// See the same pages with: node scripts/phone-page.ts projects [p/harbor-street-bakery]
import assert from "node:assert/strict";
import { mkdirSync } from "node:fs";
import { join } from "node:path";
import { after, before, test } from "node:test";
import { blocksOf, phone, wordsOf, type Phone } from "./phone-pages/demo.ts";
import { demo, FAKE_KEY } from "./phone-pages/projects.ts";

let os: Phone;
before(async () => { os = await phone(demo); });
after(async () => { await os?.stop(); });
const refused = (run: Promise<unknown>, kind: string, say?: RegExp) => assert.rejects(run, (error: any) => error.kind === kind && (!say || say.test(error.message)));
const HARBOR = "p/harbor-street-bakery";
const jots = async (project = "harbor-street-bakery") => (await os.owner.get(`/os/api/jot?project=${project}`)).data.items as { id: string; text: string; kind: string; doneAt: string | null; project: string }[];
const jotId = async (words: string, project?: string) => (await jots(project)).find((item) => item.text.startsWith(words))!.id;
const rowOf = (page: Awaited<ReturnType<Phone["page"]>>, title: string) => blocksOf(page, "row").find((row) => row.title === title)!;

test("the list: a row in the OS tab, a tab per state, clients first, how much is open", async () => {
  // (the row waits 0.4s for the project folders and says nothing if they're slower, as on a busy machine; the read goes on, so ask again)
  const row = async () => (await os.areas()).find((area) => area.id === "projects");
  let projects = await row();
  for (const until = Date.now() + 10_000; projects && !projects.note && Date.now() < until; projects = await row()) await new Promise((done) => setTimeout(done, 200));
  assert.deepEqual(projects, { id: "projects", name: "Projects", note: "3 active projects",
    alert: false, locked: false, open: "page", screen: null, group: "Work", page: true, icon: "folder-kanban", fact: "3 active projects" });
  const page = await os.page("projects");
  assert.deepEqual([page.title, page.sub, page.search], ["Projects", "3 active", { hint: "Find a project" }]);
  assert.deepEqual(page.tabs, [{ label: "Active", path: "", on: true, count: 3 }, { label: "Paused", path: "paused", on: false, count: 1 }, { label: "Done", path: "done", on: false, count: 64 },
    { label: "Connected", path: "connected", on: false, count: 0 }]);
  assert.deepEqual(page.blocks[0], { kind: "text", look: "quiet", text: "One of your project folders can't be reached just now, so some projects are missing." });
  assert.deepEqual(blocksOf(page, "section"), [{ kind: "section", label: "Clients", count: "2" }, { kind: "section", label: "Yours", count: "1" }]);
  const [harbor, , lantern] = blocksOf(page, "row");
  assert.deepEqual({ ...harbor, sub: "" }, { kind: "row", title: "Harbor Street Bakery", id: "harbor-street-bakery", sub: "", lead: { dot: "good" }, value: "2 open", open: { path: HARBOR } });
  assert.match(harbor.sub!, /^Nadia · \(555\) 010-0142 · changed (just now|\d+ min ago)$/);
  assert.deepEqual([lantern.title, lantern.value], ["Lantern", "62 open"]);
  assert.match(lantern.sub!, /^Changed /);

  const paused = await os.page("projects", { path: "paused" });
  assert.deepEqual(blocksOf(paused, "row").map((row) => [row.title, row.tone, row.lead]), [["Care plan for Priya", "quiet", { dot: "quiet" }]]);
  assert.equal(paused.tabs![1].on, true);
});

test("Projects hides leading sort numbers in each phone title and keeps the folder order and links", async () => {
  const sample = await phone({
    config(cfg, box) { cfg.projects = { roots: [{ path: join(box.dir, "clients"), kind: "client" }] }; },
    seed(box) {
      for (const name of ["[1] Security +", "[3] College"]) mkdirSync(join(box.dir, "clients", name), { recursive: true });
    },
  });
  try {
    const list = await sample.page("projects");
    const rows = blocksOf(list, "row");
    assert.deepEqual(rows.map((row) => row.title), ["Security +", "College"]);
    const path = (rows[0].open as { path: string }).path;
    assert.equal((await sample.page("projects", { path })).title, "Security +");
    assert.deepEqual(blocksOf(await sample.page("projects", { q: "[1]" }), "row"), []);
    const jot = await sample.call("jot.add", { kind: "task", text: "Check the door", project: rows[0].id });
    assert.ok(jot.ok && jot.r.item.projectName === "Security +");
    const browser = await sample.owner.get("/os/api/projects/" + rows[0].id);
    assert.equal(browser.data.project.folder, "[1] Security +");
  } finally { await sample.stop(); }
});

test("Projects stops discovering when the root has more names than a phone can read", async () => {
  const many = await phone({
    config(cfg, box) { cfg.projects = { roots: [{ path: join(box.dir, "many"), kind: "mine" }] }; },
    seed(box) {
      for (let i = 0; i < 2100; i++) mkdirSync(join(box.dir, "many", ".discarded-" + i), { recursive: true });
    },
  });
  try {
    const page = await many.page("projects");
    assert.ok(wordsOf(page).some((line) => /only read part of your project folders/.test(line)));
  } finally { await many.stop(); }
});

test("a long list comes in parts, and typed words look in every state", async () => {
  const first = await os.page("projects", { path: "done" });
  assert.deepEqual([blocksOf(first, "row").length, first.next], [60, "60"]);
  assert.deepEqual(blocksOf(first, "section").map((block) => [block.label, block.count]), [["Clients", "40"], ["Yours", "24"]]);
  const rest = await os.page("projects", { path: "done", cursor: first.next! });
  assert.deepEqual(rest.blocks.map((block) => block.kind === "row" && block.title), ["Old job 61", "Old job 62", "Old job 63", "Old job 64"]);
  assert.equal(rest.next, null);

  const found = await os.page("projects", { q: "PRIYA" });
  assert.deepEqual(found.blocks.filter((block) => block.kind !== "text").map((block) => block.kind === "section" ? block.label : block.kind === "row" && block.title), ["Paused", "Care plan for Priya"]);
  const none = await os.page("projects", { q: "no such project" });
  assert.deepEqual([blocksOf(none, "row").length, none.empty], [0, "No project matches that."]);
  await refused(os.page("projects", { path: "nowhere" }), "not-found");
  await refused(os.page("projects", { path: "p/no-such-project" }), "not-found", /no longer on your OS/);
  await refused(os.page("projects", { path: "p/..%2F..%2Fetc" }), "not-found");
  await refused(os.page("projects", { path: `${HARBOR}/files/nope` }), "not-found");
});

test("one project: what is jotted for it, its talks, its files, its facts", async () => {
  const page = await os.page("projects", { path: HARBOR });
  assert.deepEqual([page.title, page.sub], ["Harbor Street Bakery", "Active · Client · Nadia · (555) 010-0142"]);
  assert.deepEqual(page.blocks[0], { kind: "text", text: "Stage: Not set" });
  assert.deepEqual(blocksOf(page, "section").map((block) => [block.label, block.count]),
    [["Needs You", "0"], ["Where we left off", undefined], ["Files", undefined], ["Talks", "2"], ["Sharing", undefined], ["Facts", undefined], ["Project Notes", undefined]]);
  assert.deepEqual(rowOf(page, "Share & Connect"), { kind: "row", title: "Share & Connect", sub: "Web link off", open: { path: `${HARBOR}/share` } });
  assert.deepEqual(page.actions, [{ id: "close", label: "Mark it done", confirm: "Move Harbor Street Bakery to Done? Its files stay where they are." }]);
  const jotted = await os.page("projects", { path: `${HARBOR}/jot` });
  assert.deepEqual(rowOf(page, "Jotted for this project").open, { path: `${HARBOR}/jot` });
  assert.equal(blocksOf(page, "row").some((row) => row.lead && "check" in row.lead), false);

  // an agent's long jot is its first line, who wrote it and the start of the rest; a tick box on what can be ticked
  const menu = rowOf(jotted, "Send the new menu page for a look"), id = await jotId("Send the new menu page");
  assert.deepEqual(menu, { kind: "row", title: "Send the new menu page for a look", id, lead: { check: false, act: "tick" }, open: { path: `${HARBOR}/jot/${id}` },
    sub: "from Juno · The draft is in Docs. Steps: 1. open the page on a phone 2. check the three prices against the sheet 3. reply to Nadia. The preview…" });
  assert.deepEqual(rowOf(jotted, "Call Nadia about the print run").lead, { tag: "Remind" });
  assert.equal(rowOf(jotted, "Call Nadia about the print run").sub, "Tomorrow 9:00 AM");
  assert.equal(blocksOf(page, "row").some((row) => /Millbrook|printer paper/.test(row.title)), false, "another project's jots, and the ones with no project, stay out");

  // a talk opens in the app; one this phone's talks list would not hold opens as the copy saved in the project
  const talk = rowOf(page, "Menu page copy");
  assert.deepEqual({ ...talk, sub: "" }, { kind: "row", title: "Menu page copy", sub: "", lead: { face: "default" }, open: { talk: "h:default:20261120_101500_ab12cd" } });
  assert.match(talk.sub!, /^Juno · [A-Z][a-z]{2} [A-Z][a-z]{2} \d+(?: \d{4})?$/);
  const hidden = rowOf(page, "Print run");
  assert.equal(hidden.lead, undefined);
  assert.ok(hidden.open && "file" in hidden.open);

  const files = blocksOf(page, "row").filter((row) => row.lead && "tag" in row.lead && row.open && "file" in row.open);
  assert.deepEqual(files.map((row) => [row.title, (row.lead as { tag: string }).tag, row.sub]), [["Site walk notes", "Note", "107 bytes"], ["menu", "Web", "13 bytes"], ["Menu draft v2", "PDF", "17 bytes"], ["Plate prices", "Sheet", "Paperwork · 25 bytes"]]);
  assert.deepEqual(blocksOf(page, "row").filter((row) => row.open && "path" in row.open && row.open.path.includes("/files/")).map((row) => [row.title, row.value]),
    [["Docs", "3"], ["Web pages", "1"], ["Pictures and media", "1"], ["Saved talks", "2"]]);
  const facts = Object.fromEntries(blocksOf(page, "fields")[0].items.map((item) => [item.label, item.value]));
  assert.deepEqual({ ...facts, Started: "", "Last change": "" }, { For: "A client", Contact: "Nadia · (555) 010-0142", "Right now": "Active", Started: "", "Last change": "" });
  assert.match(facts.Started, /^[A-Z][a-z]{2} [A-Z][a-z]{2} \d+(?: \d{4})?$/);
  const notes = blocksOf(page, "text").at(-1)!.text;
  assert.ok(notes.startsWith("Where it stands: the page is built and the copy is approved.\n\nPhotos") && notes.endsWith("…") && notes.length <= 601);
  const whole = await os.page("projects", { path: `${HARBOR}/notes` });
  assert.deepEqual([whole.title, whole.sub, whole.blocks.length], ["Notes", "Harbor Street Bakery", 1]);
  assert.match((whole.blocks[0] as { text: string }).text, /^Where it stands[^]{900,}the last piece\.$/);
  for (const line of wordsOf({ ...page, blocks: page.blocks.map((block) => block.kind === "row" ? { ...block, id: "", open: undefined } : block) }))
    assert.doesNotMatch(line, /\d{4}-\d\d-\d\dT|\/tmp\/|bwos-content|project\.json|\berror\b/i, line);

  // a folder nobody has saved yet is a project as it is
  const lantern = await os.page("projects", { path: "p/lantern" });
  assert.equal(lantern.sub, "Active · Yours");
  assert.equal(blocksOf(lantern, "row").filter((row) => row.lead && "check" in row.lead).length, 0);
  assert.deepEqual(rowOf(lantern, "Jotted for this project"), { kind: "row", title: "Jotted for this project", tone: "quiet", value: "62", open: { path: "p/lantern/jot" } });
});

test("Jot's own list names each jot's project, by the project's own name", async () => {
  const listed = await os.call("jot.list", {});
  assert.ok(listed.ok);
  const by = (words: string) => listed.r.items.find((item) => item.text.startsWith(words))!;
  assert.deepEqual([by("Shoot the three new plates").project, by("Shoot the three new plates").projectName], ["harbor-street-bakery", "Harbor Street Bakery"]);
  assert.deepEqual([by("Price the Millbrook sign bid").project, by("Price the Millbrook sign bid").projectName], ["millbrook-signage", "Millbrook Signage"]);
  assert.equal(by("Lantern checklist step 1").projectName, "Lantern", "a project nobody saved yet goes by its folder's name");
  assert.deepEqual([by("Buy printer paper").project, "projectName" in by("Buy printer paper")], [null, false], "a jot with no project has no name to show");
  const added = await os.call("jot.add", { kind: "task", text: "Order the window vinyl", project: "millbrook-signage" });
  assert.ok(added.ok && added.r.item.projectName === "Millbrook Signage", "a new jot comes back named too");
  assert.ok((await os.call("jot.tick", { id: added.ok && added.r.item.id, remove: true })).ok);
  await os.feature("projects", false);
  try {
    const off = await os.call("jot.list", {});
    assert.ok(off.ok && off.r.items.every((item) => item.project === null && !("projectName" in item)), "with Projects off a jot names none");
  } finally { await os.feature("projects", true); }
});

test("a jot opens whole, with no secret, and the full list comes in parts", async () => {
  const id = await jotId("Send the new menu page");
  const one = await os.page("projects", { path: `${HARBOR}/jot/${id}` });
  assert.deepEqual([one.title, one.sub], ["Task", "Harbor Street Bakery"]);
  assert.equal((one.blocks[0] as { text: string }).text, "Send the new menu page for a look\nThe draft is in Docs. Steps: 1. open the page on a phone 2. check the three prices against the sheet 3. reply to Nadia.\nThe preview password is token=[redacted]");
  assert.match(blocksOf(one, "fields")[0].items.find((item) => item.label === "Written")!.value, /^Today \d+:\d\d [AP]M from Juno$/);
  assert.deepEqual(blocksOf(one, "buttons")[0].actions, [{ id: "finish", label: "Mark it done" }]);
  assert.ok(!JSON.stringify(one).includes(FAKE_KEY));
  const note = await os.page("projects", { path: `${HARBOR}/jot/${await jotId("Nadia wants")}` });
  assert.deepEqual([note.title, blocksOf(note, "buttons").length], ["Note", 0]);
  // a jot is only shown inside its own project
  await refused(os.page("projects", { path: `${HARBOR}/jot/${await jotId("Price the Millbrook", "millbrook-signage")}` }), "not-found", /no longer in Jot/);
  await refused(os.page("projects", { path: `${HARBOR}/jot/zzzzzzzzzzzz` }), "not-found");

  const all = await os.page("projects", { path: "p/lantern/jot" });
  assert.deepEqual([all.sub, blocksOf(all, "row").length, all.next, all.tabs![0].count, all.tabs![1].count], ["Everything jotted for it", 60, "60", 62, 0]);
  assert.equal(blocksOf(await os.page("projects", { path: "p/lantern/jot", cursor: "60" }), "row").length, 2);
  assert.deepEqual(blocksOf(await os.page("projects", { path: "p/lantern/jot", q: "step 17" }), "row").map((row) => row.title), ["Lantern checklist step 17"]);
  // the search looks through the words as the phone is shown them: what is covered in a jot cannot be found, or counted
  for (const q of [FAKE_KEY, FAKE_KEY.slice(0, 20), "MADEUPmadeup"]) assert.deepEqual(blocksOf(await os.page("projects", { path: `${HARBOR}/jot`, q }), "row"), [], q);
  assert.equal(blocksOf(await os.page("projects", { path: `${HARBOR}/jot`, q: "preview password" }), "row").length, 1, "the words around it still find the jot");
  const done = await os.page("projects", { path: `${HARBOR}/done` });
  assert.deepEqual(blocksOf(done, "row").map((row) => [row.title, row.lead]), [["Check the ordering link on a phone", { check: true, act: "tick" }]]);
  assert.equal((await os.page("projects", { path: "p/lantern/done" })).empty, "No finished tasks yet.");
});

test("files open on the phone through the file store; a secret-shaped file and a link out are never offered", async () => {
  const docs = await os.page("projects", { path: `${HARBOR}/files/docs` });
  assert.deepEqual([docs.title, docs.sub], ["Docs", "Harbor Street Bakery · 3 files"]);
  // its subfolder first (with what it holds), then the files right in it
  assert.deepEqual(blocksOf(docs, "row").map((row) => row.title), ["Paperwork", "Site walk notes", "Menu draft v2"]);
  assert.equal(blocksOf(docs, "row")[0].value, "1 file");
  assert.deepEqual(blocksOf(await os.page("projects", { path: (blocksOf(docs, "row")[0].open as { path: string }).path }), "row").map((row) => row.title), ["Plate prices"]);
  const link = blocksOf(docs, "row")[1].open as { file: string };
  const opened = await os.call("files.open", { ref: link.file });
  assert.ok(opened.ok && opened.r.view.as === "markdown");
  assert.equal(opened.ok && opened.r.file.where, "Harbor Street Bakery · Docs");
  assert.match(opened.ok && opened.r.view.as === "markdown" ? opened.r.view.text : "", /The oven stays on overnight\. Door code is password: \[redacted\]/);

  const long = await os.page("projects", { path: "p/lantern/files/docs" });
  assert.deepEqual([blocksOf(long, "row").length, long.next, long.sub], [40, "40", "Lantern · 45 files"]);
  assert.deepEqual(blocksOf(await os.page("projects", { path: "p/lantern/files/docs", cursor: "40" }), "row").map((row) => row.title).at(-1), "Build note 45");
  assert.equal((await os.page("projects", { path: "p/lantern/files/web" })).empty, "Nothing in Web pages yet.");

  const talks = await os.page("projects", { path: `${HARBOR}/talks` });
  assert.deepEqual([talks.title, talks.sub, blocksOf(talks, "row").length], ["Talks", "Harbor Street Bakery · 2 talks", 2]);
  // with no shared talk history on this OS the phone could not open the talk: the saved copy opens instead
  await os.feature("crewSearch", false);
  try {
    const saved = rowOf(await os.page("projects", { path: HARBOR }), "Menu page copy").open as { file: string };
    const copy = await os.call("files.open", { ref: saved.file });
    assert.match(copy.ok && copy.r.view.as === "markdown" ? copy.r.view.text : "", /Three plates, one price each/);
  } finally { await os.feature("crewSearch", true); }
});

const STALE = /That changed since you opened it\. Pull down and try again\./;
test("buttons: tick a task, add one, move the project", async () => {
  const plates = await jotId("Shoot the three new plates");
  const ticked = await os.page("projects", { path: `${HARBOR}/jot`, act: { id: "tick", row: plates, on: true } });
  assert.equal(ticked.say, "Marked done.");
  assert.ok((await os.owner.get(`/os/api/jot/summary`)).status === 200 && !(await jots()).some((item) => item.id === plates), "the real task went to the archive");
  // the same tick again is already as asked: nothing is done twice, and it is not a refusal (a lost answer is sent again)
  const again = await os.page("projects", { path: `${HARBOR}/done`, act: { id: "tick", row: plates, on: true } });
  assert.deepEqual([again.say, rowOf(again, "Shoot the three new plates").lead], [undefined, { check: true, act: "tick" }]);
  assert.equal((await os.page("projects", { path: `${HARBOR}/jot/${plates}`, act: { id: "undo" } })).say, "Back on the list.");
  assert.ok((await jots()).some((item) => item.id === plates && !item.doneAt));
  assert.equal((await os.page("projects", { path: `${HARBOR}/jot/${plates}`, act: { id: "finish" } })).say, "Marked done.");
  await os.page("projects", { path: `${HARBOR}/done`, act: { id: "tick", row: plates, on: false } });

  const before = (await jots()).length;
  const added = await os.page("projects", { path: `${HARBOR}/jot`, act: { id: "add", text: "  Order the menu boards  " } });
  assert.equal(added.say, "Added to To do.");
  assert.deepEqual(rowOf(added, "Order the menu boards").lead, { check: false, act: "tick" });
  const made = (await jots()).find((item) => item.text === "Order the menu boards")!;
  assert.deepEqual([made.kind, made.project, (await jots()).length], ["task", "harbor-street-bakery", before + 1]);
  // the same press again (its answer was lost on the way) adds nothing more
  assert.equal((await os.page("projects", { path: `${HARBOR}/jot`, act: { id: "add", text: "Order the menu boards" } })).say, "Added to To do.");
  assert.equal((await jots()).length, before + 1, "one task, not two");
  await refused(os.page("projects", { path: `${HARBOR}/jot`, act: { id: "add", text: "   " } }), "failed", /^Say what needs doing\.$/);
  await refused(os.page("projects", { path: `${HARBOR}/jot`, act: { id: "add" } }), "failed", /^Say what needs doing\.$/);
  await refused(os.page("projects", { path: `${HARBOR}/jot`, act: { id: "add", text: "   " } }), "failed", /^Say what needs doing\.$/);
  await refused(os.page("projects", { path: `${HARBOR}/jot`, act: { id: "add", text: "x".repeat(2001) } }), "failed", /fewer words/);

  const closed = await os.page("projects", { path: HARBOR, act: { id: "close" } });
  assert.deepEqual([closed.say, closed.sub, closed.actions], ["Moved to Done.", "Done · Client · Nadia · (555) 010-0142", [{ id: "wake", label: "Make it active" }]]);
  assert.equal((await os.owner.get("/os/api/projects/harbor-street-bakery")).data.project.status, "done");
  const back = await os.page("projects", { path: HARBOR, act: { id: "wake" } });
  assert.deepEqual([back.say, back.actions!.length], ["Active again.", 1]);
  const kept = (await os.owner.get("/os/api/projects/harbor-street-bakery")).data.project;
  assert.deepEqual([kept.status, kept.contact, kept.name], ["active", "Nadia · (555) 010-0142", "Harbor Street Bakery"], "only the state changed");
});

test("a press is taken only for the page, the row and the state it was pressed on; anything else changes nothing", async () => {
  const plates = await jotId("Shoot the three new plates"), state = async () => JSON.stringify([await jots(), await jots("millbrook-signage"), (await os.owner.get("/os/api/projects/harbor-street-bakery")).data.project.status]);
  const before = await state();
  const stale = async (ask: Parameters<Phone["page"]>[1], why: string) => { await refused(os.page("projects", ask), "failed", STALE); assert.equal(await state(), before, `nothing changed: ${why}`); };
  const gone = async (ask: Parameters<Phone["page"]>[1], why: string) => { await assert.rejects(os.page("projects", ask), (error: any) => error.kind === "not-found" || error.kind === "failed", why); assert.equal(await state(), before, `nothing changed: ${why}`); };
  // a row that is not on that page: another project's jot, a note (no tick box), a row that does not exist
  const bid = await jotId("Price the Millbrook", "millbrook-signage");
  await stale({ path: HARBOR, act: { id: "tick", row: bid, on: true } }, "another project's task");
  await stale({ path: HARBOR, act: { id: "tick", row: await jotId("Nadia wants"), on: true } }, "a note has no tick box");
  await stale({ path: HARBOR, act: { id: "tick", row: "zzzzzzzzzzzz", on: true } }, "no such row");
  await stale({ path: HARBOR, act: { id: "tick", on: true } }, "no row at all");
  await stale({ path: HARBOR, act: { id: "tick", row: plates } }, "a tick that does not say what the box should become");
  // a button on a page that does not show it
  await stale({ path: `${HARBOR}/talks`, act: { id: "close" } }, "Mark it done pressed on the talks page");
  await stale({ path: `${HARBOR}/files/docs`, act: { id: "add", text: "A task from a files page" } }, "Add a task pressed on a shelf");
  await stale({ path: `${HARBOR}/jot/${plates}`, act: { id: "tick", row: bid, on: true } }, "a jot's own page with another row");
  await stale({ path: `${HARBOR}/jot/${plates}`, act: { id: "undo" } }, "Not done yet for a task that is not done");
  await stale({ path: HARBOR, act: { id: "finish" } }, "Mark it done (a jot's button) on the project's page");
  await stale({ path: "", act: { id: "close" } }, "the list of projects has no such button");
  await gone({ path: `${HARBOR}/nowhere`, act: { id: "close" } }, "a page that is not there");
  await gone({ path: "p/no-such-project", act: { id: "add", text: "x" } }, "a project that is not there");
  // a state the page is no longer in: Make it active for a project that is active, Mark it done twice
  await stale({ path: HARBOR, act: { id: "wake" } }, "it is already active");
  await refused(os.page("projects", { path: HARBOR, act: { id: "delete", row: plates } }), "failed", /out of date/);
  await os.page("projects", { path: HARBOR, act: { id: "close" } });
  try {
    await refused(os.page("projects", { path: HARBOR, act: { id: "close" } }), "failed", STALE);
    await refused(os.page("projects", { path: HARBOR, act: { id: "add", text: "A task for a finished project" } }), "failed", STALE);
    assert.equal((await jots()).some((item) => item.text === "A task for a finished project"), false);
  } finally { await os.page("projects", { path: HARBOR, act: { id: "wake" } }); }
  assert.equal(await state(), before);
});

test("a tick on a row far down a long list is found on the part it is on", async () => {
  const all = await os.owner.get("/os/api/jot?project=lantern"), last = all.data.items.filter((item: any) => item.kind === "task").at(-1);
  const first = await os.page("projects", { path: "p/lantern/jot" });
  assert.ok(first.next && !blocksOf(first, "row").some((row) => row.id === last.id), "it is not on the first part");
  assert.equal((await os.page("projects", { path: "p/lantern/jot", act: { id: "tick", row: last.id, on: true } })).say, "Marked done.");
  await os.page("projects", { path: "p/lantern/done", act: { id: "tick", row: last.id, on: false } });
});

test("with Jot, Crew or Files switched off the project still opens without them; with Projects off nothing does", async () => {
  const plates = await jotId("Shoot the three new plates");
  await os.feature("jot", false);
  try {
    const page = await os.page("projects", { path: HARBOR });
    assert.deepEqual(blocksOf(page, "section").map((block) => block.label), ["Needs You", "Where we left off", "Files", "Talks", "Sharing", "Facts", "Project Notes"]);
    assert.deepEqual(page.actions, [{ id: "close", label: "Mark it done", confirm: "Move Harbor Street Bakery to Done? Its files stay where they are." }]);
    assert.equal(blocksOf(await os.page("projects"), "row")[0].value, undefined);
    // (with Jot off the page shows no task and no Add: a press for either is for something no longer on it)
    await refused(os.page("projects", { path: HARBOR, act: { id: "tick", row: plates, on: true } }), "failed", STALE);
    await refused(os.page("projects", { path: HARBOR, act: { id: "add", text: "x" } }), "failed", STALE);
    await refused(os.page("projects", { path: `${HARBOR}/jot` }), "off");
  } finally { await os.feature("jot", true); }
  await os.feature("files", false);
  try {
    const page = await os.page("projects", { path: HARBOR });
    assert.equal(blocksOf(page, "section").some((block) => block.label === "Files"), false);
    assert.equal(rowOf(page, "Print run").open, undefined, "no saved copy to offer");
    await refused(os.page("projects", { path: `${HARBOR}/files/docs` }), "off");
  } finally { await os.feature("files", true); }
  await os.feature("crew", false);
  try {
    assert.equal(blocksOf(await os.page("projects", { path: HARBOR }), "section").some((block) => block.label === "Talks"), false);
    await refused(os.page("projects", { path: `${HARBOR}/talks` }), "off");
  } finally { await os.feature("crew", true); }

  const res = await os.call("os.page", { area: "projects", path: HARBOR });
  const transfer = res.ok ? (res.r as { transfer: string }).transfer : "";
  await os.feature("projects", false);
  try {
    await refused(os.page("projects"), "off", /Projects is turned off on your OS/);
    await refused(os.page("projects", { path: HARBOR, act: { id: "add", text: "x" } }), "off");
    await refused(os.pull(transfer), "off");
    assert.equal((await os.areas()).some((area) => area.id === "projects"), false);
  } finally { await os.feature("projects", true); }
});

test("an OS with no projects says so", async () => {
  const bare = await phone();
  try {
    const page = await bare.page("projects");
    assert.deepEqual([page.blocks, page.empty, page.sub], [[], "No active projects.", "0 active"]);
    assert.equal((await bare.areas()).find((area) => area.id === "projects")!.fact, "No active projects");
  } finally { await bare.stop(); }
});

test("project pages use the folder's defaults when its metadata is not a single-name file", async () => {
  const { linkSync, mkdirSync, writeFileSync } = await import("node:fs");
  const { join } = await import("node:path");
  const sample = await phone({
    config(cfg, box) { cfg.projects = { roots: [{ path: join(box.dir, "clients"), kind: "client" }] }; },
    seed(box) {
      const folder = join(box.dir, "clients", "Paper Shop"), source = join(box.dir, "private.json");
      mkdirSync(folder, { recursive: true });
      writeFileSync(source, JSON.stringify({ name: "Private fixture name", contact: "Private fixture contact",
        notes: "Private fixture notes", status: "done" }));
      linkSync(source, join(folder, "project.json"));
    },
  });
  try {
    const detail = await sample.page("projects", { path: "p/paper-shop" });
    const list = await sample.page("projects");
    assert.equal(detail.title, "Paper Shop");
    assert.ok(blocksOf(list, "row").some((row) => row.title === "Paper Shop"));
    assert.doesNotMatch(wordsOf([list, detail]).join("\n"), /Private fixture/);
    assert.equal(blocksOf(await sample.page("projects", { q: "private fixture" }), "row").length, 0);
    await refused(sample.page("projects", { path: "p/paper-shop/notes" }), "not-found");
  } finally { await sample.stop(); }
});

test("a sign-in address embedded in project prose is covered in the page and in search", async () => {
  const url = "https://sample-login:made-up-pass@example.test/orders";
  const changed = await os.owner.patch("/os/api/projects/harbor-street-bakery", {
    contact: "Contact Nadia at " + url, notes: "Orders are at " + url,
  });
  assert.equal(changed.status, 200);
  const detail = await os.page("projects", { path: HARBOR });
  const notes = await os.page("projects", { path: HARBOR + "/notes" });
  const found = await os.page("projects", { q: "made-up-pass" });
  assert.doesNotMatch(wordsOf([detail, notes, found]).join("\n"), /sample-login|made-up-pass|example\.test/);
  assert.equal(blocksOf(found, "row").length, 0);
});
