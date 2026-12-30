// Spaces (src/lib/spaces.ts, server/projects.ts, the store): which views a space shows and where a view lives; a
// project's space from its root, overridden by project.json; changing it is a label (nothing moves on the NAS); a new
// project is made in the open space's root; agents see each project's space.
import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import { existsSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { ChildProcess } from "node:child_process";
import { sandbox, start, stop, client, configure, AGENT_KEY, TOKEN, type Box } from "./helpers.ts";
import { homeOf, SPACES, spaceForView, tabForSpace, viewInSpace } from "../src/lib/spaces.ts";

let box: Box, srv: ChildProcess, api: ReturnType<typeof client>;
let biz: string, clients: string, school: string;

before(async () => {
  box = await sandbox();
  const nas = join(box.dir, "nas", "Bruce");
  biz = join(nas, "20 - Business"); clients = join(nas, "25 - Clients"); school = join(nas, "40 - School");
  for (const d of [join(biz, "Bruce Works"), join(biz, "Garden Plans"), join(clients, "Harbor Bakery"), join(school, "[4] CYSA"), join(school, "[3] Security +"), join(school, "[2] HighSchool")]) mkdirSync(d, { recursive: true });
  writeFileSync(join(biz, "Garden Plans", "project.json"), JSON.stringify({ name: "Garden Plans", kind: "mine", color: "#3fa37a", status: "active", space: "family" }));
  configure(box, (c) => {
    c.projects = { roots: [{ path: biz, kind: "mine" }, { path: clients, kind: "client" }, { path: school, kind: "mine", space: "school", exclude: ["[2] HighSchool"] }] };
  });
  srv = await start(box);
  api = client(box);
});
after(async () => { if (srv) await stop(srv); });

test("the spaces themselves: what each shows, where a view lives, where a switch lands", () => {
  assert.deepEqual(SPACES.map((s) => s.id), ["work", "family", "school"]);
  for (const s of SPACES) assert.ok(s.views.includes("settings"), `${s.id} keeps Settings (it's how the sidebar changes)`);
  assert.ok(viewInSpace("content", "work") && !viewInSpace("content", "family"), "Content is Work"); // (Government and Leads: addons/business/test/help-business.test.ts)
  assert.ok(viewInSpace("family", "family") && !viewInSpace("family", "work"), "Family is Family");
  assert.ok(viewInSpace("agents", "work") && viewInSpace("agents", "family") && viewInSpace("agents", "school"), "Crew is everywhere");
  assert.ok(viewInSpace("some-view-added-later", "school"), "a view no space names shows in all of them");
  assert.equal(spaceForView("family", "work"), "family", "opening Family from Work moves to Family");
  assert.equal(spaceForView("jot", "family"), "family", "a view the open space has keeps you there");
  assert.equal(spaceForView("content", "school"), "work");
  const tabs = [{ id: "view:command", view: "command" }, { id: "view:family", view: "family" }, { id: "file:x", view: "files" }, { id: "view:content", view: "content" }];
  assert.equal(tabForSpace(tabs, "family", "view:family")?.id, "view:family", "back on the tab it was on");
  assert.equal(tabForSpace(tabs, "family", "view:content")?.id, "file:x", "a remembered tab that isn't there any more: the newest that is");
  assert.equal(tabForSpace(tabs, "school", null)?.id, "file:x");
  assert.equal(tabForSpace([{ id: "view:content", view: "content" }], "family", null), null, "nothing there: the caller opens the home view");
  assert.equal(homeOf("school", (v) => v !== "school"), "projects", "School's home is the School view, else Projects (School off)");
  assert.equal(homeOf("family", () => true), "family");
});

test("a project's space: its root's, unless project.json says; old folders a root excludes aren't projects", async () => {
  const r = await api.get("/os/api/projects");
  assert.equal(r.status, 200, JSON.stringify(r.data));
  const by = Object.fromEntries(r.data.projects.map((p: any) => [p.folder, p.space]));
  assert.deepEqual(by, { "Bruce Works": "work", "Garden Plans": "family", "Harbor Bakery": "work", "[3] Security +": "school", "[4] CYSA": "school" });
  assert.deepEqual(r.data.roots.map((x: any) => [x.name, x.space]), [["20 - Business", "work"], ["25 - Clients", "work"], ["40 - School", "school"]]);
  const ag = await api.raw("GET", "/os/api/agent/projects", undefined, { authorization: `Bearer ${AGENT_KEY}`, cookie: "" });
  assert.equal(ag.status, 200);
  assert.equal(ag.data.projects.find((p: any) => p.name === "[4] CYSA").space, "school", "agents see each project's space");
});

test("moving a project to another space is a label: project.json changes, the folder stays where it is", async () => {
  const before = readdirSync(biz).sort();
  const id = (await api.get("/os/api/projects")).data.projects.find((p: any) => p.folder === "Bruce Works").id;
  let r = await api.patch(`/os/api/projects/${id}`, { space: "school" });
  assert.equal(r.status, 200, JSON.stringify(r.data));
  assert.equal(r.data.space, "school");
  assert.equal(JSON.parse(readFileSync(join(biz, "Bruce Works", "project.json"), "utf8")).space, "school");
  assert.deepEqual(readdirSync(biz).sort(), before, "nothing moved on the NAS");
  r = await api.patch(`/os/api/projects/${id}`, { space: "work" });
  assert.equal(r.data.space, "work");
  assert.ok(!("space" in JSON.parse(readFileSync(join(biz, "Bruce Works", "project.json"), "utf8"))), "back to its root's own space: the label comes off, so it follows the root");
  r = await api.patch(`/os/api/projects/${id}`, { space: "military" });
  assert.equal(r.status, 400); assert.match(r.data.error, /space must be work, family or school/);
  r = await api.patch(`/os/api/projects/${id}`, { name: "Bruce Works" });
  assert.equal(r.data.space, "work", "an edit that doesn't name a space keeps it");
});

test("a new project is made in the open space: School's in the School root, Family's labeled Family", async () => {
  let r = await api.post("/os/api/projects", { name: "Network+", kind: "mine", space: "school" });
  assert.equal(r.status, 200, JSON.stringify(r.data));
  assert.equal(r.data.space, "school");
  assert.ok(existsSync(join(school, "Network+", "Assets")), "made in 40 - School");
  assert.ok(!("space" in JSON.parse(readFileSync(join(school, "Network+", "project.json"), "utf8"))), "the root's own space isn't written");
  r = await api.post("/os/api/projects", { name: "Nursery", kind: "mine", space: "family" });
  assert.equal(r.status, 200, JSON.stringify(r.data));
  assert.equal(r.data.space, "family");
  assert.ok(existsSync(join(biz, "Nursery")), "no Family root: the first of its kind, labeled");
  assert.equal(JSON.parse(readFileSync(join(biz, "Nursery", "project.json"), "utf8")).space, "family");
});

test("Bruce's own OS has Spaces on", async () => {
  const st = (await api.get("/os/api/features")).data;
  assert.equal(st.features.spaces, true);
  assert.ok(!st.absent.includes("spaces"));
});

// ── Settings → Spaces, standard names, automatic tags ──
import { fileDay, fileSlug, isStandardName, standardName } from "../src/lib/names.ts";
import { setSpaceViews, viewsOf } from "../src/lib/spaces.ts";

test("the standard name: date, what, who; already-standard names are recognised", () => {
  assert.equal(standardName("Pumpkin Patch Flyer!", "studio", ".PNG", "2026-10-17"), "2026-10-17_pumpkin-patch-flyer__studio.png");
  assert.equal(standardName("Café menu (final)", "Bruce", "pdf", "2026-10-17"), "2026-10-17_cafe-menu-final__bruce.pdf");
  assert.equal(standardName("", "voice", "mp3", "2026-10-17"), "2026-10-17_file__voice.mp3");
  assert.ok(isStandardName("2026-10-17_cafe-menu-final__bruce.pdf"));
  assert.ok(!isStandardName("Cafe menu.pdf"));
  assert.equal(fileSlug("  A--B  c "), "a-b-c");
  assert.match(fileDay(Date.UTC(2026, 9, 18, 3, 0), "America/Los_Angeles"), /^2026-10-17$/, "the owner's day, not UTC's");
});

test("the owner's own tabs per space: what he ticked, Settings always, a view newer than his choice where the defaults put it", () => {
  try {
    setSpaceViews({ views: { work: ["command", "gov"], family: ["family", "music"], school: ["projects"] }, known: ["command", "gov", "family", "music", "projects", "jot"] });
    assert.deepEqual(viewsOf("family"), ["family", "music", "help", "settings", "agents", "messages", "library", "finance", "files"].filter((v) => ["family", "music", "help", "settings"].includes(v) || !["command", "gov", "family", "music", "projects", "jot"].includes(v)));
    assert.ok(viewInSpace("music", "family") && !viewInSpace("music", "work"), "Music moved into Family");
    assert.ok(!viewInSpace("jot", "work") && !viewInSpace("jot", "family"), "a view he knew about and ticked nowhere shows nowhere");
    assert.ok(viewInSpace("settings", "school") && viewInSpace("help", "school"), "Settings and Help in every space");
    assert.ok(viewInSpace("agents", "family"), "Crew wasn't in his list of known views (newer): it goes where the defaults put it");
    assert.equal(spaceForView("gov", "family"), "work");
  } finally { setSpaceViews(null); }
  assert.ok(viewInSpace("jot", "work"), "back to the defaults");
});

test("Settings → Spaces is the owner's, kept on the server, and reaches the page with everything else", async () => {
  let r = await api.put("/os/api/spaces", { views: { work: ["command", "gov"], family: ["family", "music"], school: ["projects"] }, known: ["command", "gov", "family", "music", "projects"] });
  assert.equal(r.status, 200, JSON.stringify(r.data));
  assert.deepEqual(r.data.views.family, ["family", "music", "help", "settings"], "Help and Settings are added to every space");
  assert.equal((await api.get("/os/api/spaces")).data.views.work.join(","), "command,gov,help,settings");
  const html = await (await fetch(box.base + "/", { headers: { cookie: `bwos=${TOKEN}` } })).text().catch(() => "");
  if (html.includes("__BWOS_INSTANCE__")) assert.match(html, /"spaces":\{"views":\{"work":\["command","gov","help","settings"\]/, "the page starts with it");
  assert.equal((await api.raw("PUT", "/os/api/spaces", { reset: true }, { authorization: `Bearer ${AGENT_KEY}`, cookie: "" })).status, 403, "agents can't change it");
  assert.equal((await api.put("/os/api/spaces", { views: { work: ["command"] } })).status, 400, "known is required with views");
  assert.equal((await api.put("/os/api/spaces", { uploadNames: "maybe" })).status, 400);
  r = await api.put("/os/api/spaces", { reset: true });
  assert.equal(r.data.views, null);
});

test("uploads: kept as named, or renamed to the standard when the owner chose it; a Studio tool's result never is", async () => {
  const up = async (name: string, extra = "") => (await fetch(`${box.base}/os/api/library/upload?folder=Inbox%2FBruce&name=${encodeURIComponent(name)}${extra}`, { method: "POST", headers: { cookie: `bwos=${TOKEN}` }, body: "hello" })).json() as Promise<any>;
  assert.equal((await up("Lease agreement.pdf")).path, "Inbox/Bruce/Lease agreement.pdf", "kept by default");
  await api.put("/os/api/spaces", { uploadNames: "standard" });
  try {
    assert.match((await up("Lease agreement.pdf")).path, /^Inbox\/Bruce\/\d{4}-\d{2}-\d{2}_lease-agreement__bruce\.pdf$/);
    assert.equal((await up("2026-10-01_already-done__bruce.pdf")).path, "Inbox/Bruce/2026-10-01_already-done__bruce.pdf", "an already-standard name stays");
    assert.equal((await up("photo-resized.png", "&studio=resize")).path, "Inbox/Bruce/photo-resized.png", "a Studio tool's result keeps its name");
    const id = (await api.get("/os/api/projects")).data.projects.find((p: any) => p.folder === "[4] CYSA").id;
    mkdirSync(join(school, "[4] CYSA", "Docs"), { recursive: true });
    const f = await (await fetch(`${box.base}/os/api/files/upload?ws=${encodeURIComponent(`p:${id}`)}&folder=Docs&name=${encodeURIComponent("Week 3 notes.docx")}`, { method: "POST", headers: { cookie: `bwos=${TOKEN}` }, body: "x" })).json() as any;
    assert.match(f.path, /Docs\/\d{4}-\d{2}-\d{2}_week-3-notes__bruce\.docx$/, "into a project's folder too");
  } finally { await api.put("/os/api/spaces", { uploadNames: "keep" }); }
});

test("automatic tags: a project's files carry its name and its space, and the tag filter finds them by either", async () => {
  const id = (await api.get("/os/api/projects")).data.projects.find((p: any) => p.folder === "[4] CYSA").id;
  mkdirSync(join(school, "[4] CYSA", "Assets", "Images"), { recursive: true });
  writeFileSync(join(school, "[4] CYSA", "Assets", "Images", "diagram.png"), "png");
  const all = (await api.get(`/os/api/library/list?folder=${encodeURIComponent(`~${id}`)}&recursive=1&type=all`)).data;
  const a = all.find((x: any) => x.name === "diagram.png");
  assert.deepEqual(a.auto, ["[4] CYSA", "School"]);
  assert.equal(a.meta?.tags, undefined, "nothing was written: the tags come from where it lives");
  const bySpace = (await api.get(`/os/api/library/list?folder=${encodeURIComponent(`~${id}`)}&recursive=1&type=all&tag=School`)).data;
  assert.ok(bySpace.some((x: any) => x.name === "diagram.png"), "found by its space's tag");
});
