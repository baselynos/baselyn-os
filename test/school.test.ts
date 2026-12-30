// School through the real server, against a FAKE Canvas on loopback (test/canvas-fake.ts: the API, its file storage on
// a second port, and a third server that must never be contacted). No real Canvas is ever reached.
//   the switch: off by default → 404, no loop, no database; on → there, at once
//   the token: write-only (never in a response, a log or the database; one file, mode 600)
//   sync: every page of every list → the database → folders on disk (weeks, no due date, unique names, a moved due date)
//   downloads: what the instructions link, with a cap per file and per sync; nothing overwritten
//   the address: a redirect, a next page or a file link on another host is refused; rate limits are waited out
//   submitting: three-step upload, extension check, a confirm step that can't be skipped, never with an agent key
//   without a token: the calendar feed (due dates only), and assignments added by hand
//   notifications: once each, however often the sync runs
import { after, before, test } from "node:test";
import assert from "node:assert/strict";
import type { ChildProcess } from "node:child_process";
import { existsSync, mkdirSync, readdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { AGENT_KEY, TOKEN, client, configure, logOf, sandbox, start, stop, type Box } from "./helpers.ts";
import { FAKE_TOKEN, fakeCanvas, type FakeCanvas } from "./canvas-fake.ts";
import { FEATURE_OFF } from "../src/lib/instance-defs.ts";

const NOW = Date.parse("2026-09-30T19:00:00Z"); // Wednesday, noon in Los Angeles; the fake's term is in its fifth week
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const until = async <T,>(fn: () => Promise<T> | T, ok: (v: T) => boolean, ms = 15_000) => {
  const end = Date.now() + ms;
  for (;;) { const v = await fn(); if (ok(v)) return v; if (Date.now() > end) throw new Error(`timed out; last: ${JSON.stringify(v).slice(0, 600)}`); await sleep(80); }
};
const tree = (dir: string, pre = ""): string[] => readdirSync(dir).sort().flatMap((n) => { const p = join(dir, n); return statSync(p).isDirectory() ? [`${pre}${n}/`, ...tree(p, `${pre}${n}/`)] : [`${pre}${n}`]; });
const agent = { authorization: `Bearer ${AGENT_KEY}` };
const BIO = "Fall 2026/BIO 110 — Introduction to Biology", ENGL = "Fall 2026/ENGL 101 College Composition", MATH = "Fall 2026/MATH 221 — Calculus II";
const LAB3 = `${BIO}/Week 05 (Sep 28 – Oct 4)/Lab 3 Enzyme Activity`;

type Rig = { box: Box; srv: ChildProcess; api: ReturnType<typeof client>; root: string; clock: string; fake: FakeCanvas };
const rigs: Rig[] = [];
/** A sandboxed OS with School on, its clock stood at NOW, and a fake Canvas of its own. */
async function rig(opts: { root?: string | null; env?: Record<string, string>; config?: (c: any, r: { dir: string; fake: FakeCanvas }) => void } = {}): Promise<Rig> {
  const fake = await fakeCanvas({ now: new Date(NOW) });
  const box = await sandbox();
  const root = opts.root === undefined ? join(box.dir, "school") : opts.root ?? "";
  if (opts.root === undefined) mkdirSync(root);
  const clock = join(box.dir, "school-clock");
  writeFileSync(clock, String(NOW - Date.now()));
  configure(box, (c) => { c.features = { school: true }; c.school = { ...(root ? { root } : {}), fileHosts: [fake.fileHost] }; opts.config?.(c, { dir: box.dir, fake }); });
  const srv = await start(box, { BWOS_SCHOOL_FAKE: "1", BWOS_SCHOOL_BACKOFF_MS: "15", BWOS_SCHOOL_CLOCK: clock, ...(opts.env ?? {}) });
  const r = { box, srv, api: client(box), root, clock, fake };
  rigs.push(r);
  return r;
}
const connect = async (r: Rig) => { const c = await r.api.put("/os/api/school/canvas", { baseUrl: r.fake.base, token: FAKE_TOKEN }); assert.equal(c.status, 200, JSON.stringify(c.data)); return c.data; };
const sync = async (r: Rig) => { const s = await r.api.post("/os/api/school/sync"); assert.equal(s.status, 200, JSON.stringify(s.data)); return s.data; };
const synced = async (r: Rig) => { const s = await sync(r); assert.equal(s.ok, true, s.note); return s; };
const detail = async (r: Rig, id: string) => (await r.api.get(`/os/api/school/assignments/${id}`)).data;
const one = async (r: Rig, id: string) => ((await r.api.get("/os/api/school")).data.assignments as any[]).find((a) => a.id === id);
const upload = (r: Rig, id: string, name: string, body: string | Uint8Array) => r.api.raw("POST", `/os/api/school/assignments/${id}/work?name=${encodeURIComponent(name)}`, typeof body === "string" ? Buffer.from(body) : body);
const elsewhere = (r: Rig) => r.fake.hits.filter((h) => h.server === "elsewhere");

let m: Rig; // the main one: a token, a School folder from the config
before(async () => { m = await rig(); });
after(async () => { for (const r of rigs) { await stop(r.srv); await r.fake.close(); } });

test("off by default: every School route is 404, no loop runs, no database is opened; switching it on brings it all, at once", async () => {
  const box = await sandbox();
  const srv = await start(box, { BWOS_SCHOOL_FAKE: "1" });
  try {
    const api = client(box);
    const gone = (r: { status: number; data: any }) => r.status === 404 && r.data?.error === FEATURE_OFF;
    assert.equal((await api.get("/os/api/features")).data.features.school, false);
    for (const p of ["/os/api/school", "/os/api/school/settings", "/os/api/school/assignments/a1"]) assert.ok(gone(await api.get(p)), p);
    for (const p of ["/os/api/school/sync", "/os/api/school/assignments", "/os/api/school/assignments/a1/submit"]) assert.ok(gone(await api.post(p, {})), p);
    assert.equal((await fetch(`${box.base}/os/api/agent/school`, { headers: agent })).status, 404, "agents get nothing either");
    assert.ok(!(await api.get("/os/api/health")).data.loops.includes("school-sync"), "its loop isn't running");
    assert.ok(!existsSync(join(box.dir, "data", "school.sqlite")) && !existsSync(join(box.dir, "data", "school.json")), "nothing of School's was opened or written");
    assert.ok(!(await api.get("/os/api/notify/settings")).data.categories.some((c: any) => c.id === "school"), "no School row under Notifications");

    assert.equal((await api.put("/os/api/features", { school: true })).status, 200);
    const o = await api.get("/os/api/school");
    assert.equal(o.status, 200);
    assert.deepEqual([o.data.mode, o.data.root.set, o.data.courses.length], ["none", false, 0]);
    assert.ok((await api.get("/os/api/health")).data.loops.includes("school-sync"));
    assert.ok((await api.get("/os/api/notify/settings")).data.categories.some((c: any) => c.id === "school" && c.push === "on"));
    assert.equal((await api.get("/os/api/config")).data.features.school, true);
    assert.equal((await api.put("/os/api/features", { school: false })).status, 200);
    assert.ok(gone(await api.get("/os/api/school")), "and off again");
    assert.ok(!(await api.get("/os/api/health")).data.loops.includes("school-sync"));
  } finally { await stop(srv); }
});

test("connecting: a wrong token, a plain-http or private address is refused in plain words; Test says who it is and saves nothing", async () => {
  const bad = await m.api.put("/os/api/school/canvas", { baseUrl: m.fake.base, token: "not-the-token" });
  assert.equal(bad.status, 401);
  assert.match(bad.data.error, /didn't accept the access token/);
  for (const [baseUrl, why] of [["http://myschool.example.com", /starts with https/], ["https://192.168.50.13", /on this network/], ["https://nas.local", /on this network/], ["https://10.1.2.3:8443", /on this network/], ["", /Canvas address/]] as [string, RegExp][]) {
    const r = await m.api.put("/os/api/school/canvas", { baseUrl, token: FAKE_TOKEN });
    assert.equal(r.status, 400, baseUrl);
    assert.match(r.data.error, why);
  }
  assert.equal((await m.api.put("/os/api/school/canvas", { baseUrl: m.fake.base, token: "" })).status, 400);
  // something that answers but isn't Canvas
  const notCanvas = await m.api.put("/os/api/school/canvas", { baseUrl: m.fake.store, token: FAKE_TOKEN });
  assert.ok(notCanvas.status >= 400 && !/T{20}/.test(JSON.stringify(notCanvas.data)), JSON.stringify(notCanvas.data));

  const t = await m.api.post("/os/api/school/canvas/test", { baseUrl: m.fake.base, token: FAKE_TOKEN });
  assert.deepEqual(t.data, { ok: true, user: "Sam Student", host: new URL(m.fake.base).host });
  assert.equal((await m.api.get("/os/api/school")).data.mode, "none", "a test saves nothing");
  assert.ok(!existsSync(join(m.box.dir, "data", "school-secrets.json")));

  const s = await connect(m);
  assert.deepEqual([s.mode, s.canvas.user, s.canvas.host], ["token", "Sam Student", new URL(m.fake.base).host]);
  // (with BWOS_SCHOOL_FAKE set, as in every test here, nothing but this machine is ever contacted)
  const real = await m.api.put("/os/api/school/canvas", { baseUrl: "https://canvas.school.invalid", token: FAKE_TOKEN });
  assert.deepEqual([real.status, real.data.error], [400, "This OS is set up for a fake Canvas on this machine (BWOS_SCHOOL_FAKE), so it won't contact canvas.school.invalid."]);
  assert.equal((await m.api.post("/os/api/school/canvas/test", {})).data.user, "Sam Student", "Test with nothing typed tries the saved token");
});

test("sync: every page of every list, into the database; the token only ever goes to the Canvas address", async () => {
  m.fake.reset();
  const s = await synced(m);
  assert.deepEqual([s.detail.courses, s.detail.assignments, s.detail.added], [3, 13, 13], s.note);
  const o = (await m.api.get("/os/api/school")).data;
  assert.deepEqual(o.courses.map((c: any) => [c.code, c.name, c.term, c.color, c.grade]), [
    ["BIO 110", "Introduction to Biology", "Fall 2026", "#3fa37a", "A-"], // Canvas's own colour for the class
    ["ENGL 101", "ENGL 101: College Composition", "Fall 2026", "#c97fb0", "B+"],
    ["MATH 221", "Calculus II", "Fall 2026", o.courses[2].color, null], // "Default Term" isn't a name: the season of its start date
  ], "the class Canvas restricts by date isn't listed");
  assert.equal(o.assignments.length, 13, "an unpublished one isn't there");
  const st = Object.fromEntries(o.assignments.map((a: any) => [a.id, a.status]));
  assert.deepEqual([st.a1003, st.a3002, st.a1001], ["graded", "submitted", "not-started"]);
  const lab2 = o.assignments.find((a: any) => a.id === "a1003");
  assert.deepEqual([lab2.score, lab2.points, lab2.week], [18, 20, "Week 04 (Sep 21 – Sep 27)"]);
  assert.deepEqual(o.events.map((e: any) => [e.kind, e.title]).sort(), [["event", "Advising appointment"], ["event", "BIO 110 lab section"], ["todo", "Buy a lab notebook"], ["todo", "Practice quiz: series"]]);

  // pagination: the fake hands out two per page, so the second pages were asked for
  const canvasHits = m.fake.hits.filter((h) => h.server === "canvas");
  assert.ok(canvasHits.filter((h) => h.path === "/api/v1/courses").length >= 2, "both pages of classes");
  assert.ok(canvasHits.filter((h) => h.path === "/api/v1/courses/102/assignments").length >= 2, "both pages of a class's assignments");
  assert.ok(canvasHits.filter((h) => h.path.startsWith("/api/v1/")).every((h) => h.auth), "API calls carry the token");
  const fileHits = m.fake.hits.filter((h) => h.server === "files");
  assert.deepEqual(fileHits.map((h) => [h.method, h.path, h.auth]).sort(), [["GET", "/fs/501", false], ["GET", "/fs/502", false], ["GET", "/fs/503", false]], "file storage never sees the token");
  assert.deepEqual(elsewhere(m), [], "and nothing went anywhere else");
});

test("one Canvas at a time: another address on top of classes that are already here is refused", async () => {
  const r = await m.api.put("/os/api/school/canvas", { baseUrl: "https://canvas.school.invalid", token: FAKE_TOKEN });
  assert.equal(r.status, 409);
  assert.match(r.data.error, /School already holds classes from 127\.0\.0\.1:\d+\. It can't take another Canvas address on top of them/);
  assert.equal((await m.api.put("/os/api/school/feed", { url: "https://canvas.school.invalid/feeds/calendars/user_x.ics", baseUrl: "https://canvas.school.invalid" })).status, 409);
  assert.equal((await m.api.get("/os/api/school/settings")).data.canvas.host, new URL(m.fake.base).host, "still linked where it was");
  assert.equal((await connect(m)).canvas.user, "Sam Student", "the same address again (a new token) is fine");
});

test("the token is write-only: in one file (mode 600), never in a response, the log, the settings file or the database", async () => {
  const data = join(m.box.dir, "data");
  assert.equal(statSync(join(data, "school-secrets.json")).mode & 0o777, 0o600);
  assert.equal(statSync(join(data, "school.sqlite")).mode & 0o777, 0o600);
  assert.equal(statSync(join(data, "school.json")).mode & 0o777, 0o600);
  assert.ok(readFileSync(join(data, "school-secrets.json"), "utf8").includes(FAKE_TOKEN));
  for (const f of readdirSync(data).filter((n) => n !== "school-secrets.json" && statSync(join(data, n)).isFile())) assert.ok(!readFileSync(join(data, f)).includes(FAKE_TOKEN), `${f} has the token in it`);
  for (const p of ["/os/api/school", "/os/api/school/settings", "/os/api/school/assignments/a1001", "/os/api/config", "/os/api/features", "/os/api/notify?limit=200"]) {
    const r = await m.api.get(p);
    assert.equal(r.status, 200, p);
    assert.ok(!JSON.stringify(r.data).includes(FAKE_TOKEN) && !/T{20}/.test(JSON.stringify(r.data)), `${p} leaked the token`);
  }
  const a = await fetch(`${m.box.base}/os/api/agent/school`, { headers: agent });
  assert.ok(!(await a.text()).includes(FAKE_TOKEN));
  for (const f of tree(m.root).filter((f) => /\.(html|md)$/.test(f))) assert.ok(!readFileSync(join(m.root, f), "utf8").includes(FAKE_TOKEN), f);
  assert.ok(!logOf(m.srv).includes(FAKE_TOKEN) && !/T{20}/.test(logOf(m.srv)), "the server log has the token in it");
});

test("folders: term / class / week / assignment / From Canvas + My work; weeks from the term start, no due date, safe and unique names", async () => {
  const t = tree(m.root);
  const has = (p: string) => assert.ok(t.includes(p), `${p}\n  is missing from:\n  ${t.filter((x) => x.endsWith("/")).join("\n  ")}`);
  for (const p of [
    `${LAB3}/From Canvas/`, `${LAB3}/My work/`, `${BIO}/Week 05 (Sep 28 – Oct 4)/Chapter 4 Quiz/My work/`, `${BIO}/Week 04 (Sep 21 – Sep 27)/Lab 2 Microscopy/From Canvas/`, `${BIO}/No due date/Field Journal/My work/`,
    `${ENGL}/Week 05 (Sep 28 – Oct 4)/Essay 1 Rhetorical Analysis/From Canvas/`, // due Sunday 11:59 PM: still this week
    `${ENGL}/Week 06 (Oct 5 – Oct 11)/Annotated Bibliography/My work/`, `${MATH}/Week 06 (Oct 5 – Oct 11)/Midterm 1 Corrections/My work/`, // due Monday 8 AM: next week
    `${MATH}/Week 05 (Sep 28 – Oct 4)/Problem Set 5/My work/`, `${MATH}/Week 05 (Sep 28 – Oct 4)/Problem Set 5 (2)/My work/`, // two with one name
    `${MATH}/Week 05 (Sep 28 – Oct 4)/Quiz 1 2 Review limits draft/From Canvas/`, // no slashes, colons, quotes or brackets
  ]) has(p);
  assert.ok(!t.some((p) => p.includes("Unpublished")), "nothing for what Canvas doesn't show");
  assert.deepEqual(t.filter((p) => p.includes("/My work/") && !p.endsWith("/My work/")), [], "sync puts nothing in My work");
  assert.deepEqual(readdirSync(m.root), ["Fall 2026"]);
  // each assignment's folder is remembered
  assert.equal((await one(m, "a1001")).folder, LAB3);
  assert.equal((await one(m, "a3004")).folder, `${MATH}/Week 05 (Sep 28 – Oct 4)/Problem Set 5 (2)`);
  assert.equal((await one(m, "a1004")).week, "No due date");

  // From Canvas: the instructions as a page that can't run anything, the same as Markdown, and the rubric
  const html = readFileSync(join(m.root, LAB3, "From Canvas", "Instructions.html"), "utf8");
  assert.match(html, /<h1>Lab 3: Enzyme Activity<\/h1>/);
  assert.match(html, /Content-Security-Policy" content="default-src 'none'/);
  assert.doesNotMatch(html, /<script|onclick|onerror|javascript:|<iframe|alert\(/i);
  assert.match(html, /<dt>Due<\/dt><dd>Thu, Oct 1, 11:59 PM<\/dd>/);
  const md = readFileSync(join(m.root, LAB3, "From Canvas", "Instructions.md"), "utf8");
  assert.match(md, /^# Lab 3: Enzyme Activity\n\n- \*\*Class:\*\* BIO 110 — Introduction to Biology\n- \*\*Due:\*\* Thu, Oct 1, 11:59 PM\n- \*\*Points:\*\* 20\n- \*\*Hand in:\*\* File upload\n/);
  assert.match(md, /Write up the \*\*enzyme lab\*\* from Tuesday\./);
  assert.match(md, /- Hypothesis\n- Method & results/);
  assert.match(readFileSync(join(m.root, LAB3, "From Canvas", "Rubric.md"), "utf8"), /## Hypothesis \(5 pts\)\n\nStates a testable hypothesis\.\n\n- \*\*5\*\* — Clear and testable/);
  // what the page shows is the same cleaned HTML
  const d = await detail(m, "a1001");
  assert.doesNotMatch(d.description, /<script|onclick|onerror|javascript:|<iframe/i);
  assert.deepEqual(d.rubric.map((r: any) => [r.description, r.points]), [["Hypothesis", 5], ["Analysis", 15]]);
  assert.equal(d.folderAbs, join(m.root, LAB3));
  assert.deepEqual([d.canSubmit, d.allowedExtensions], [["online_upload"], ["pdf", "docx"]]);
});

test("attachments: what the instructions link is downloaded into From Canvas, up to a size per file; nothing is fetched twice", async () => {
  const dir = join(m.root, LAB3, "From Canvas");
  assert.equal(statSync(join(dir, "Lab 3 handout.pdf")).size, 12_345);
  assert.ok(readFileSync(join(dir, "Lab 3 handout.pdf")).equals(m.fake.state.data.files[501].body), "byte for byte");
  assert.equal(statSync(join(dir, "Data table.xlsx")).size, 3_210, "a relative link in the instructions counts too");
  const essay = await detail(m, "a2001");
  assert.deepEqual(essay.fromCanvas.map((f: any) => f.name), ["Essay 1 prompt.docx", "Instructions.html", "Instructions.md"]);
  assert.deepEqual(essay.skipped.map((f: any) => f.name), ["Lecture recording.mp4"], "80 MB is over the 50 MB limit");
  assert.match(essay.skipped[0].note, /Too big to download \(80 MB; the limit is 50 MB\)\. Open it in Canvas\./);
  assert.ok(!m.fake.hits.some((h) => h.path === "/fs/504"), "it was never even started");

  m.fake.reset();
  const again = await synced(m);
  assert.deepEqual([again.detail.downloaded, again.detail.folders, again.detail.written, again.detail.added], [0, 0, 0, 0], "a second sync changes nothing on disk");
  assert.deepEqual(m.fake.hits.filter((h) => h.server === "files"), []);
  assert.ok(!m.fake.hits.some((h) => /\/files\/\d+$/.test(h.path)), "and doesn't ask about files it looked at today");
  assert.ok(!tree(m.root).some((p) => p.endsWith(".part") || p.includes(".bwos-")), "no half-written files are left behind");
});

test("a file that turns out bigger than Canvas said is cut off at the limit, and nothing of it stays", async () => {
  const data = m.fake.state.data;
  data.files[505] = { id: 505, course_id: 103, folder_id: 0, display_name: "Worked solutions.pdf", filename: "Worked+solutions.pdf", size: 1000, "content-type": "application/pdf", updated_at: "2026-09-01T00:00:00Z", body: Buffer.alloc(0), actual: 3 * 1024 * 1024 };
  // and one Canvas won't describe (Files is closed to students in that class) though its link still opens: fetched by the link
  data.files[507] = { id: 507, course_id: 103, folder_id: 0, display_name: "Corrections template.docx", filename: "x", size: 2_000, "content-type": "application/msword", updated_at: "2026-09-01T00:00:00Z", body: Buffer.alloc(2_000, "c"), secret: true };
  data.assignments[103].find((a) => a.id === 3003)!.description = `<p>See <a href="${m.fake.base}/courses/103/files/505/download">the worked solutions</a> and use <a href="/courses/103/files/507/download?verifier=v507">this template</a>.</p>`;
  assert.equal((await m.api.put("/os/api/school/settings", { sync: { maxFileMB: 1 } })).data.sync.maxFileMB, 1);
  await synced(m);
  const d = await detail(m, "a3003");
  assert.deepEqual(d.skipped.map((f: any) => [f.name, f.note]), [["Worked solutions.pdf", "Bigger than the download limit. Open it in Canvas."]]);
  assert.deepEqual(d.fromCanvas.map((f: any) => [f.name, f.size]).filter(([n]: [string]) => !n.startsWith("Instructions")), [["Corrections template.docx", 2_000]], "named by what the download says it is");
  assert.deepEqual(d.fromCanvas.map((f: any) => f.name).filter((n: string) => n.startsWith("Instructions")), ["Instructions (updated Sep 30).html", "Instructions (updated Sep 30).md", "Instructions.html", "Instructions.md"]);
  assert.ok(!tree(m.root).some((p) => p.endsWith(".part") || p.includes("Worked solutions")), "the part that arrived was removed");
  await m.api.put("/os/api/school/settings", { sync: { maxFileMB: 50 } });
});

test("all course files (off until switched on): into Course files/, in Canvas's folders, up to a size per sync; the rest next time", async () => {
  assert.ok(!tree(m.root).some((p) => p.includes("/Course files/")), "off by default");
  const data = m.fake.state.data;
  const big = (id: number, name: string, size: number) => ({ id, course_id: 101, folder_id: 9102, display_name: name, filename: name, size, "content-type": "application/pdf", updated_at: "2026-09-01T00:00:00Z", body: Buffer.alloc(size, "b") });
  data.files[603] = big(603, "Unit 1 reader.pdf", 700_000); data.files[604] = big(604, "Unit 1 appendix.pdf", 600_000);
  const s = (await m.api.put("/os/api/school/settings", { sync: { courseFiles: true, maxSyncMB: 1 } })).data.sync;
  assert.deepEqual([s.courseFiles, s.maxSyncMB, s.attachments, s.minutes], [true, 1, true, 30]);
  const first = await synced(m);
  const cf = `${BIO}/Course files`;
  let t = tree(m.root).filter((p) => p.startsWith(cf) && !p.endsWith("/"));
  assert.deepEqual(t, [`${cf}/Labs/Data table.xlsx`, `${cf}/Labs/Lab 3 handout.pdf`, `${cf}/Slides Unit 1/Unit 1 reader.pdf`, `${cf}/Slides Unit 1/Week 1 slides.pdf`, `${cf}/Syllabus.pdf`], "Canvas's folders, with names a disk takes");
  assert.equal(first.detail.waiting, 1, first.note);
  assert.match(first.note, /1 waiting for the next sync/);
  assert.ok(first.detail.bytes <= 1024 * 1024, "never more than the limit in one sync");
  assert.deepEqual(tree(m.root).filter((p) => p.startsWith(`${ENGL}/Course files/`) && !p.endsWith("/")), [`${ENGL}/Course files/Essays/Essay 1 prompt.docx`], "each class's own files; the 80 MB one is over the limit");
  const second = await synced(m);
  assert.equal(second.detail.downloaded, 1, second.note);
  t = tree(m.root).filter((p) => p.startsWith(`${cf}/Slides Unit 1/`) && !p.endsWith("/"));
  assert.deepEqual(t, [`${cf}/Slides Unit 1/Unit 1 appendix.pdf`, `${cf}/Slides Unit 1/Unit 1 reader.pdf`, `${cf}/Slides Unit 1/Week 1 slides.pdf`]);
  // MATH has Files switched off in Canvas (403): no folder, no error
  assert.ok(!tree(m.root).some((p) => p.startsWith(`${MATH}/Course files`)));
  assert.equal(second.ok, true);
  await m.api.put("/os/api/school/settings", { sync: { courseFiles: false, maxSyncMB: 500 } });
  assert.equal((await m.api.put("/os/api/school/settings", { sync: { minutes: 1 } })).status, 400, "junk is refused");
});

test("a due date that moves leaves the folder (and her work) where it is; changed instructions get a dated copy; nothing is overwritten or deleted", async () => {
  const bib = m.fake.state.data.assignments[102].find((a) => a.id === 2004)!;
  const was = `${ENGL}/Week 06 (Oct 5 – Oct 11)/Annotated Bibliography`;
  assert.equal((await one(m, "a2004")).folder, was);
  assert.equal((await upload(m, "a2004", "sources.md", "- one\n- two\n")).status, 200);
  const before = readFileSync(join(m.root, was, "From Canvas", "Instructions.md"), "utf8");
  bib.due_at = "2026-10-03T06:59:00.000Z"; // moved up to Friday night, this week
  bib.description = "<p>Eight sources now, not six.</p>";
  await synced(m);
  const a = await one(m, "a2004");
  assert.deepEqual([a.dueAt, a.folder, a.week, a.movedFrom], ["2026-10-03T06:59:00.000Z", was, "Week 06 (Oct 5 – Oct 11)", "2026-10-08T06:59:00.000Z"], "the new date shows; the folder stays");
  assert.ok(!tree(m.root).some((p) => p.startsWith(`${ENGL}/Week 05`) && p.includes("Annotated")), "no second folder in the new week");
  assert.equal(readFileSync(join(m.root, was, "My work", "sources.md"), "utf8"), "- one\n- two\n", "her file is untouched");
  assert.equal(readFileSync(join(m.root, was, "From Canvas", "Instructions.md"), "utf8"), before, "the first instructions are as they were");
  assert.match(readFileSync(join(m.root, was, "From Canvas", "Instructions (updated Sep 30).md"), "utf8"), /Eight sources now, not six\./);
  assert.match((await detail(m, "a2004")).description, /Eight sources now/);

  // a file she put where a download would go is never replaced: the download takes another name
  const dir = join(m.root, LAB3, "From Canvas");
  writeFileSync(join(dir, "Lab 3 handout.pdf"), "my highlighted copy");
  m.fake.state.data.files[501] = { ...m.fake.state.data.files[501], size: 9_000, body: Buffer.alloc(9_000, "n"), updated_at: "2026-09-30T18:00:00Z" };
  writeFileSync(m.clock, String(NOW + 25 * 3_600_000 - Date.now())); // files are looked at again a day later
  await synced(m);
  writeFileSync(m.clock, String(NOW - Date.now()));
  assert.equal(readFileSync(join(dir, "Lab 3 handout.pdf"), "utf8"), "my highlighted copy");
  assert.equal(statSync(join(dir, "Lab 3 handout (2).pdf")).size, 9_000, "the new version sits beside it");

  // removed in Canvas: off the lists, its folder and her work stay
  const at = m.fake.state.data.assignments[102].indexOf(bib);
  m.fake.state.data.assignments[102].splice(at, 1);
  await synced(m);
  assert.equal(await one(m, "a2004"), undefined);
  assert.equal(readFileSync(join(m.root, was, "My work", "sources.md"), "utf8"), "- one\n- two\n");
  m.fake.state.data.assignments[102].splice(at, 0, bib);
  await synced(m);
  assert.equal((await one(m, "a2004")).folder, was, "back in Canvas, back in the same folder");
});

test("only the Canvas address: a next page, a redirect or a file on another host is refused, and that host is never contacted", async () => {
  const f = m.fake.state;
  m.fake.reset();
  f.nextElsewhere = true;
  let s = await sync(m);
  assert.equal(s.ok, false);
  assert.match(s.note, /Canvas pointed to another address \(127\.0\.0\.1:\d+\)\. This OS only talks to 127\.0\.0\.1:\d+, so that was refused\./);
  f.nextElsewhere = false;
  f.apiRedirectElsewhere = true;
  s = await sync(m);
  assert.equal(s.ok, false);
  assert.match(s.note, /pointed to another address/);
  assert.match((await m.api.get("/os/api/school")).data.lastError, /pointed to another address/, "the view says why the last sync failed");
  f.apiRedirectElsewhere = false;

  // a download that redirects off Canvas's own storage
  f.data.files[506] = { id: 506, course_id: 103, folder_id: 0, display_name: "Formula sheet.pdf", filename: "Formula+sheet.pdf", size: 500, "content-type": "application/pdf", updated_at: "2026-09-01T00:00:00Z", body: Buffer.alloc(500, "f") };
  f.data.assignments[103].find((a) => a.id === 3001)!.description = `<p><a href="${m.fake.base}/courses/103/files/506/download">Formula sheet</a> and <a href="${m.fake.evil}/courses/103/files/999/download">a file somewhere else</a></p>`;
  f.downloadElsewhere = true;
  s = await synced(m);
  f.downloadElsewhere = false;
  const d = await detail(m, "a3001");
  assert.deepEqual(d.skipped.map((x: any) => x.name), ["Formula sheet.pdf"], "the link to another host was never a Canvas file");
  assert.match(d.skipped[0].note, /pointed to another address/);
  assert.ok(!d.fromCanvas.some((x: any) => x.name === "Formula sheet.pdf"));
  assert.deepEqual(elsewhere(m), [], "through all of that, the other host got no request at all");
  assert.equal((await synced(m)).ok, true);
});

test("rate limits: a 403 “Rate Limit Exceeded” is waited out and tried again; one that doesn't let up fails the sync cleanly", async () => {
  m.fake.state.rateLimit = 3;
  const ok = await sync(m);
  assert.equal(ok.ok, true, ok.note);
  assert.equal(m.fake.state.rateLimit, 0, "the three refusals were used up and the calls repeated");
  m.fake.state.rateLimit = 500;
  const no = await sync(m);
  m.fake.state.rateLimit = 0;
  assert.equal(no.ok, false);
  assert.match(no.note, /Canvas is asking this OS to slow down/);
  assert.equal((await m.api.get("/os/api/school")).data.assignments.length, 13, "what was already here is still here");
  assert.equal((await synced(m)).ok, true);
});

test("My work: drop files in (never over another), and that's what “in progress” means", async () => {
  assert.equal((await one(m, "a1001")).status, "not-started");
  const up = await upload(m, "a1001", "Lab 3 report.pdf", "%PDF-1.4 my report");
  assert.equal(up.status, 200, JSON.stringify(up.data));
  assert.deepEqual(up.data.myWork.map((f: any) => [f.name, f.size]), [["Lab 3 report.pdf", 18]]);
  assert.equal((await upload(m, "a1001", "Lab 3 report.pdf", "%PDF-1.4 second draft")).status, 200);
  assert.equal((await upload(m, "a1001", "../../outside notes.txt", "notes")).status, 200);
  const d = await detail(m, "a1001");
  assert.deepEqual(d.myWork.map((f: any) => f.name), ["Lab 3 report (2).pdf", "Lab 3 report.pdf", "outside notes.txt"], "a second one takes a free name; a path in the name is only a name");
  assert.equal(readFileSync(join(m.root, LAB3, "My work", "Lab 3 report.pdf"), "utf8"), "%PDF-1.4 my report");
  assert.ok(!existsSync(join(m.root, "outside notes.txt")) && !existsSync(join(m.box.dir, "outside notes.txt")));
  assert.deepEqual([d.assignment.status, d.assignment.workFiles], ["in-progress", 3]);
  assert.equal((await upload(m, "a1001", ".hidden", "x")).status, 400);
  assert.equal((await upload(m, "nope", "a.txt", "x")).status, 404);
  // reading them back: only files in that assignment's folder
  const raw = await m.api.get(`/os/api/school/assignments/a1001/file?area=work&rel=${encodeURIComponent("Lab 3 report.pdf")}`);
  assert.deepEqual([raw.status, raw.data], [200, "%PDF-1.4 my report"]);
  const page = await m.api.get("/os/api/school/assignments/a1001/file?area=canvas&rel=Instructions.html");
  assert.match(String(page.headers.get("content-security-policy")), /^sandbox;/, "anything but a PDF is served sandboxed");
  for (const rel of ["../From Canvas/Instructions.md", "../../../../../config.json", "/etc/passwd", "missing.pdf", ""]) assert.ok((await m.api.get(`/os/api/school/assignments/a1001/file?area=work&rel=${encodeURIComponent(rel)}`)).status >= 400, rel);
  // notes and "done" are hers too
  const p = (await m.api.patch("/os/api/school/assignments/a3001", { notes: "Show all the working.", done: true })).data;
  assert.deepEqual([p.notes, p.assignment.status], ["Show all the working.", "done"]);
  assert.equal((await m.api.patch("/os/api/school/assignments/a3001", { done: false })).data.assignment.status, "not-started");
  assert.equal((await m.api.patch("/os/api/school/assignments/a3001", { name: "Renamed" })).status, 409, "what comes from Canvas is changed in Canvas");
  assert.equal((await m.api.del("/os/api/school/assignments/a3001")).status, 409);
});

test("agents: every School control refuses an agent key (with the owner's cookie too); agents read one list, and nothing else", async () => {
  const routes: [string, string][] = [
    ["GET", "/os/api/school"], ["GET", "/os/api/school/settings"], ["GET", "/os/api/school/assignments/a1001"], ["GET", "/os/api/school/assignments/a1001/file?area=work&rel=x"],
    ["PUT", "/os/api/school/settings"], ["PUT", "/os/api/school/canvas"], ["DELETE", "/os/api/school/canvas"], ["POST", "/os/api/school/canvas/test"], ["PUT", "/os/api/school/feed"], ["DELETE", "/os/api/school/feed"],
    ["POST", "/os/api/school/sync"], ["POST", "/os/api/school/courses"], ["PATCH", "/os/api/school/courses/c101"], ["DELETE", "/os/api/school/courses/c101"],
    ["POST", "/os/api/school/assignments"], ["PATCH", "/os/api/school/assignments/a1001"], ["DELETE", "/os/api/school/assignments/a1001"], ["POST", "/os/api/school/assignments/a1001/folder"],
    ["POST", "/os/api/school/assignments/a1001/work?name=x.pdf"], ["POST", "/os/api/school/assignments/a1001/submit/check"], ["POST", "/os/api/school/assignments/a1001/submit"],
  ];
  const before = JSON.stringify((await m.api.get("/os/api/school")).data.assignments);
  for (const [method, path] of routes) {
    const body = method === "GET" || method === "DELETE" ? undefined : JSON.stringify({ type: "online_upload", files: ["Lab 3 report.pdf"], confirm: true, done: true, hidden: true, name: "x", courseId: "c101" });
    const bare = await fetch(m.box.base + path, { method, headers: { ...agent, "content-type": "application/json" }, body });
    assert.equal(bare.status, 403, `${method} ${path} with an agent key`);
    const both = await fetch(m.box.base + path, { method, headers: { ...agent, cookie: `bwos=${TOKEN}`, "content-type": "application/json" }, body });
    assert.equal(both.status, 403, `${method} ${path} with an agent key and the owner's cookie`);
    assert.match((await both.json()).error, /Agents can't use School's controls/);
  }
  assert.equal(JSON.stringify((await m.api.get("/os/api/school")).data.assignments), before, "nothing changed");
  assert.deepEqual([m.fake.state.uploads.length, m.fake.state.submissions.length], [0, 0], "and nothing reached Canvas");
  const cross = await fetch(`${m.box.base}/os/api/school/assignments/a1001/submit`, { method: "POST", headers: { cookie: `bwos=${TOKEN}`, origin: "https://evil.example", "content-type": "application/json" }, body: "{}" });
  assert.equal(cross.status, 403, "another site can't submit with the owner's cookie");

  const r = await fetch(`${m.box.base}/os/api/agent/school`, { headers: agent });
  assert.equal(r.status, 200);
  const v = await r.json();
  assert.deepEqual([v.owner, v.timezone, v.mode, v.root.online], ["Bruce", "America/Los_Angeles", "token", true]);
  const lab = v.due.find((x: any) => x.id === "a1001");
  assert.deepEqual([lab.course, lab.courseCode, lab.name, lab.status, lab.folder, lab.myWork, lab.fromCanvas], ["Introduction to Biology", "BIO 110", "Lab 3: Enzyme Activity", "in-progress", join(m.root, LAB3), join(m.root, LAB3, "My work"), join(m.root, LAB3, "From Canvas")]);
  assert.ok(!v.due.some((x: any) => ["a1003", "a3002"].includes(x.id)), "only what's still to do");
  assert.match(v.rules, /Agents never submit/);
  for (const method of ["POST", "PUT", "PATCH", "DELETE"]) assert.equal((await fetch(`${m.box.base}/os/api/agent/school`, { method, headers: { ...agent, "content-type": "application/json" }, body: "{}" })).status, 404, `${method}: there's nothing for an agent to change`);
  assert.equal((await fetch(`${m.box.base}/os/api/agent/school/assignments/a1001/submit`, { method: "POST", headers: agent })).status, 404);
  assert.equal((await fetch(`${m.box.base}/os/api/agent/school`)).status, 403, "and no key, no list");
});

test("submitting a file: the confirm step says exactly what goes where, can't be skipped, and then Canvas's three-step upload runs", async () => {
  const f = m.fake.state, path = "/os/api/school/assignments/a1001/submit";
  // the wrong kind of file is caught before anything is sent
  const wrong = (await m.api.post(`${path}/check`, { type: "online_upload", files: ["outside notes.txt"] })).data;
  assert.deepEqual(wrong.files.map((x: any) => [x.name, x.ext, x.allowed]), [["outside notes.txt", "txt", false]]);
  assert.deepEqual(wrong.blocks, ["outside notes.txt is a .txt file. This assignment only takes .pdf, .docx."]);
  const refused = await m.api.post(path, { type: "online_upload", files: ["outside notes.txt"], confirm: true, check: wrong.check });
  assert.deepEqual([refused.status, refused.data.error], [409, wrong.blocks[0]]);
  assert.equal((await m.api.post(`${path}/check`, { type: "online_upload", files: [] })).data.blocks[0], "Pick at least one file from My work.");
  assert.equal((await m.api.post(`${path}/check`, { type: "online_text_entry", body: "hi" })).status, 400, "only the kinds this assignment takes");
  assert.ok((await m.api.post(`${path}/check`, { type: "online_upload", files: ["../From Canvas/Instructions.md"] })).status >= 400, "only files in My work");

  const pre = (await m.api.post(`${path}/check`, { type: "online_upload", files: ["Lab 3 report.pdf"] })).data;
  assert.deepEqual([pre.course, pre.assignment.name, pre.files, pre.attempt, pre.attemptsAllowed, pre.late, pre.allowedExtensions, pre.blocks, pre.host], [
    { name: "Introduction to Biology", code: "BIO 110" }, "Lab 3: Enzyme Activity", [{ name: "Lab 3 report.pdf", rel: "Lab 3 report.pdf", size: 18, ext: "pdf", allowed: true }], 1, null, false, ["pdf", "docx"], [], new URL(m.fake.base).host]);
  assert.match(pre.final, /final on Canvas/);

  // no confirm, or a confirm for something else: nothing leaves
  const noConfirm = await m.api.post(path, { type: "online_upload", files: ["Lab 3 report.pdf"], check: pre.check });
  assert.deepEqual([noConfirm.status, noConfirm.data.error], [400, "Review and confirm the submission first."]);
  assert.equal((await m.api.post(path, { type: "online_upload", files: ["Lab 3 report.pdf"], confirm: "yes", check: pre.check })).status, 400, "confirm is the boolean true, nothing else");
  assert.equal((await m.api.post(path, { type: "online_upload", files: ["Lab 3 report.pdf"], confirm: true })).status, 409);
  assert.equal((await m.api.post(path, { type: "online_upload", files: ["Lab 3 report (2).pdf"], confirm: true, check: pre.check })).status, 409, "a different file than the one reviewed");
  writeFileSync(join(m.root, LAB3, "My work", "Lab 3 report.pdf"), "%PDF-1.4 my report, edited after the review");
  const stale = await m.api.post(path, { type: "online_upload", files: ["Lab 3 report.pdf"], confirm: true, check: pre.check });
  assert.equal(stale.status, 409);
  assert.match(stale.data.error, /Something changed since you reviewed this/);
  assert.deepEqual([f.uploads.length, f.submissions.length], [0, 0], "through all of that, nothing reached Canvas");

  m.fake.reset();
  const again = (await m.api.post(`${path}/check`, { type: "online_upload", files: ["Lab 3 report.pdf", "Lab 3 report (2).pdf"] })).data;
  const sent = await m.api.post(path, { type: "online_upload", files: ["Lab 3 report.pdf", "Lab 3 report (2).pdf"], confirm: true, check: again.check });
  assert.equal(sent.status, 200, JSON.stringify(sent.data));
  // step 1 (Canvas, with the token) → step 2 (file storage, without) → step 3 (Canvas, with) → the submission
  assert.deepEqual(m.fake.hits.filter((h) => h.method === "POST" || h.path.includes("create_success")).map((h) => [h.server, h.method, h.path.replace(/\d{4,}/, "N"), h.auth]), [
    ["canvas", "POST", "/api/v1/courses/101/assignments/N/submissions/self/files", true], ["files", "POST", "/upload/1", false], ["canvas", "GET", "/api/v1/files/N/create_success", true],
    ["canvas", "POST", "/api/v1/courses/101/assignments/N/submissions/self/files", true], ["files", "POST", "/upload/2", false], ["canvas", "GET", "/api/v1/files/N/create_success", true],
    ["canvas", "POST", "/api/v1/courses/101/assignments/N/submissions", true],
  ]);
  assert.deepEqual(f.uploads.map((u) => [u.name, u.size, u.type, u.fields, u.fileLast]), [
    ["Lab 3 report.pdf", 43, "application/pdf", [["filename", "Lab 3 report.pdf"], ["content_type", "application/pdf"]], true],
    ["Lab 3 report (2).pdf", 21, "application/pdf", [["filename", "Lab 3 report (2).pdf"], ["content_type", "application/pdf"]], true],
  ], "Canvas's parameters first, the file last");
  assert.equal(f.uploads[0].body.toString(), "%PDF-1.4 my report, edited after the review", "the bytes that are in My work");
  assert.deepEqual([f.submissions.length, f.submissions[0].submission_type, f.submissions[0].attachments.map((x: any) => x.display_name)], [1, "online_upload", ["Lab 3 report.pdf", "Lab 3 report (2).pdf"]]);
  assert.deepEqual([sent.data.sent.ok, sent.data.sent.attempt, sent.data.sent.files.map((x: any) => x.name), sent.data.sent.confirmation.id], [true, 1, ["Lab 3 report.pdf", "Lab 3 report (2).pdf"], String(f.submissions[0].id)]);
  assert.ok(Date.parse(sent.data.sent.confirmation.submittedAt) > 0, "with the time Canvas recorded");
  const d = await detail(m, "a1001");
  assert.deepEqual([d.assignment.status, d.attempt, d.submissions.length, d.submissions[0].ok], ["submitted", 1, 1, true]);
  assert.equal((await one(m, "a1001")).status, "submitted");
  assert.deepEqual(elsewhere(m), []);
  // the next one says it's a second attempt
  const second = (await m.api.post(`${path}/check`, { type: "online_upload", files: ["Lab 3 report.pdf"] })).data;
  assert.equal(second.attempt, 2);
  assert.match(second.warnings.join(" "), /already submitted this \(attempt 1\)/);
});

test("submitting text and a link; what Canvas refuses is said in plain words and kept; attempts run out; an upload sent elsewhere is refused", async () => {
  const f = m.fake.state;
  // text entry
  let path = "/os/api/school/assignments/a1004/submit";
  const entry = "Week 5: the lichen on the north wall <grew>.\n\nMore next week.";
  let pre = (await m.api.post(`${path}/check`, { type: "online_text_entry", body: entry })).data;
  assert.deepEqual([pre.text, pre.files, pre.blocks], [{ chars: entry.length, words: 12 }, [], []]);
  let sent = await m.api.post(path, { type: "online_text_entry", body: entry, confirm: true, check: pre.check });
  assert.equal(sent.status, 200, JSON.stringify(sent.data));
  assert.equal(f.submissions.at(-1).body, "<p>Week 5: the lichen on the north wall &lt;grew&gt;.</p>\n<p>More next week.</p>", "her words, as text");
  assert.equal((await m.api.post(`${path}/check`, { type: "online_text_entry", body: "  " })).data.blocks[0], "Write something to submit.");

  // a link
  path = "/os/api/school/assignments/a2004/submit";
  assert.match((await m.api.post(`${path}/check`, { type: "online_url", url: "my doc" })).data.blocks[0], /whole web address/);
  assert.match((await m.api.post(`${path}/check`, { type: "online_url", url: "javascript:alert(1)" })).data.blocks[0], /whole web address/);
  pre = (await m.api.post(`${path}/check`, { type: "online_url", url: "https://docs.example/d/abc" })).data;
  sent = await m.api.post(path, { type: "online_url", url: "https://docs.example/d/abc", confirm: true, check: pre.check });
  assert.equal(sent.status, 200, JSON.stringify(sent.data));
  assert.equal(f.submissions.at(-1).url, "https://docs.example/d/abc");

  // Canvas says no (the assignment closed): her screen says so, and the try is on record
  path = "/os/api/school/assignments/a3003/submit";
  await upload(m, "a3003", "corrections.pdf", "%PDF corrections");
  pre = (await m.api.post(`${path}/check`, { type: "online_upload", files: ["corrections.pdf"] })).data;
  f.refuseSubmit = { status: 401, body: { status: "unauthorized", errors: [{ message: "user not authorized to perform that action" }] } };
  const no = await m.api.post(path, { type: "online_upload", files: ["corrections.pdf"], confirm: true, check: pre.check });
  f.refuseSubmit = null;
  assert.equal(no.status, 403);
  assert.equal(no.data.error, "Canvas didn't accept it: you can't submit to this assignment right now (it may be closed, locked or out of attempts). Canvas said: “user not authorized to perform that action”");
  let d = await detail(m, "a3003");
  assert.deepEqual([d.assignment.status, d.submissions.length, d.submissions[0].ok, d.submissions[0].error], ["in-progress", 1, false, no.data.error], "not marked submitted");

  // an upload address (step 2) or a confirm address (step 3) on another host: refused, nothing sent there
  m.fake.reset();
  for (const trap of ["uploadElsewhere", "confirmElsewhere"] as const) {
    f[trap] = true;
    pre = (await m.api.post(`${path}/check`, { type: "online_upload", files: ["corrections.pdf"] })).data;
    const r = await m.api.post(path, { type: "online_upload", files: ["corrections.pdf"], confirm: true, check: pre.check });
    f[trap] = false;
    assert.equal(r.status, 502, trap);
    assert.match(r.data.error, /It wasn't submitted\. Canvas pointed to another address/, trap);
  }
  assert.deepEqual(elsewhere(m), []);
  assert.equal((await detail(m, "a3003")).assignment.status, "in-progress");

  // two attempts allowed: the third is stopped here
  path = "/os/api/school/assignments/a2001/submit";
  await upload(m, "a2001", "essay.docx", "PK essay");
  for (const n of [1, 2]) {
    pre = (await m.api.post(`${path}/check`, { type: "online_upload", files: ["essay.docx"] })).data;
    assert.deepEqual([pre.attempt, pre.attemptsAllowed, pre.blocks], [n, 2, []]);
    assert.equal((await m.api.post(path, { type: "online_upload", files: ["essay.docx"], confirm: true, check: pre.check })).status, 200);
  }
  pre = (await m.api.post(`${path}/check`, { type: "online_upload", files: ["essay.docx"] })).data;
  assert.deepEqual(pre.blocks, ["Canvas allows 2 attempts for this one, and they've all been used."]);
  assert.equal((await m.api.post(path, { type: "online_upload", files: ["essay.docx"], confirm: true, check: pre.check })).status, 409);

  // what can't be handed in through the API says why, and where to go instead
  for (const [id, why] of [["a1002", /Canvas quiz/], ["a2002", /discussion/], ["a3001", /on paper/], ["a3005", /nothing to hand in online/]] as [string, RegExp][]) {
    d = await detail(m, id);
    assert.deepEqual(d.canSubmit, [], id);
    assert.match(d.submitNote, why);
    assert.match(d.assignment.url, /^http:\/\/127\.0\.0\.1:\d+\/courses\/\d+\/assignments\/\d+$/, "with its page in Canvas to open");
    assert.equal((await m.api.post(`/os/api/school/assignments/${id}/submit/check`, { type: "online_upload", files: [] })).status, 409);
  }
});

test("by hand, with no Canvas at all: a class and its assignments get the same folders; removing one leaves its folder", async () => {
  const r = await rig({ config: (c) => { c.jot = { timezone: "America/New_York" }; } });
  assert.equal((await r.api.get("/os/api/school")).data.mode, "none");
  assert.equal((await r.api.post("/os/api/school/courses", { name: "" })).status, 400);
  const c = (await r.api.post("/os/api/school/courses", { name: "Art History", code: "ARTH 200", term: "Fall 2026", termStart: "2026-08-31", color: "#8a7fd6" })).data;
  assert.deepEqual([c.source, c.name, c.code, c.term, c.color], ["manual", "Art History", "ARTH 200", "Fall 2026", "#8a7fd6"]);
  assert.equal((await r.api.post("/os/api/school/assignments", { courseId: "nope", name: "x" })).status, 400);
  assert.equal((await r.api.post("/os/api/school/assignments", { courseId: c.id, name: "x", dueAt: "soon-ish" })).status, 400);
  const a = (await r.api.post("/os/api/school/assignments", { courseId: c.id, name: "Museum visit: write-up", dueAt: "2026-10-09T21:00:00Z", points: 25, instructions: "Two pages on <one> painting.\n\nBring the ticket." })).data;
  const folder = "Fall 2026/ARTH 200 — Art History/Week 06 (Oct 5 – Oct 11)/Museum visit write-up";
  assert.deepEqual([a.assignment.folder, a.assignment.status, a.materials, a.canSubmit, a.description], [folder, "not-started", "From class", [], "<p>Two pages on &lt;one&gt; painting.</p>\n<p>Bring the ticket.</p>"]);
  assert.match(a.submitNote, /added this one by hand/);
  assert.deepEqual(tree(join(r.root, folder)), ["From class/", "From class/Instructions.html", "From class/Instructions.md", "My work/"]);
  assert.match(readFileSync(join(r.root, folder, "From class", "Instructions.md"), "utf8"), /\*\*Due:\*\* Fri, Oct 9, 5:00 PM/, "in the instance's time zone (New York here)");
  assert.equal((await r.api.get("/os/api/school")).data.mode, "manual");
  const undated = (await r.api.post("/os/api/school/assignments", { courseId: c.id, name: "Sketchbook" })).data;
  assert.equal(undated.assignment.folder, "Fall 2026/ARTH 200 — Art History/No due date/Sketchbook");
  // a class with no first day of term anywhere: its weeks have dates but no number, and its term is the season
  const c2 = (await r.api.post("/os/api/school/courses", { name: "Chorus" })).data;
  assert.equal((await r.api.post("/os/api/school/assignments", { courseId: c2.id, name: "Learn the alto line", dueAt: "2026-10-09T21:00:00Z" })).data.assignment.folder, "Fall 2026/Chorus/Week of Oct 5 – Oct 11/Learn the alto line");
  await r.api.patch(`/os/api/school/courses/${c2.id}`, { hidden: true });

  // hers to change: the name, the date (the folder stays put), done
  const p = (await r.api.patch(`/os/api/school/assignments/${a.assignment.id}`, { dueAt: "2026-10-16T21:00:00Z", name: "Museum write-up", done: true })).data;
  assert.deepEqual([p.assignment.name, p.assignment.dueAt, p.assignment.folder, p.assignment.status], ["Museum write-up", "2026-10-16T21:00:00.000Z", folder, "done"]);
  await upload(r, a.assignment.id, "notes.txt", "gallery 4");
  assert.equal((await r.api.post(`/os/api/school/assignments/${a.assignment.id}/submit/check`, { type: "online_upload", files: ["notes.txt"] })).status, 409, "nothing to submit to");
  assert.equal((await r.api.del(`/os/api/school/courses/${c.id}`)).status, 409, "a class with assignments isn't removed");
  assert.equal((await r.api.patch(`/os/api/school/courses/${c.id}`, { hidden: true })).data.hidden, true);
  assert.equal((await r.api.get("/os/api/school")).data.assignments.length, 0, "a hidden class is off the lists");
  await r.api.patch(`/os/api/school/courses/${c.id}`, { hidden: false, color: "#d9734a" });
  const gone = await r.api.del(`/os/api/school/assignments/${a.assignment.id}`);
  assert.deepEqual([gone.status, gone.data.folder], [200, folder]);
  assert.equal(readFileSync(join(r.root, folder, "My work", "notes.txt"), "utf8"), "gallery 4", "the folder and her file are still on disk");
  assert.equal((await r.api.get("/os/api/school")).data.assignments.length, 1);
  assert.deepEqual(r.fake.hits, [], "and no Canvas was ever asked anything");
});

test("no token: the calendar feed gives classes, due dates and events — no files, no submission state, no submitting", async () => {
  const r = await rig();
  // only a Canvas feed link, only https, only on the Canvas address
  for (const [url, why] of [["https://evil.example/feeds/calendars/user_x.ics", /isn't on your Canvas address|isn't a Canvas link/], [`${r.fake.evil}/feeds/calendars/user_x.ics`, /isn't on your Canvas address/], [`${r.fake.base}/feeds/calendars/nope`, /end in \.ics/], ["nonsense", /whole calendar feed link/]] as [string, RegExp][]) {
    const bad = await r.api.put("/os/api/school/feed", { url, baseUrl: r.fake.base });
    assert.equal(bad.status, 400, url);
    assert.match(bad.data.error, why);
  }
  assert.equal((await r.api.put("/os/api/school/feed", { url: `${r.fake.base}/feeds/calendars/user_wrong.ics`, baseUrl: r.fake.base })).status, 404, "a link Canvas doesn't know");
  r.fake.state.feedRedirect = true;
  const redirected = await r.api.put("/os/api/school/feed", { url: r.fake.feedUrl(), baseUrl: r.fake.base });
  r.fake.state.feedRedirect = false;
  assert.equal(redirected.status, 502);
  assert.match(redirected.data.error, /redirected somewhere else, so it was refused/);
  assert.deepEqual(elsewhere(r), []);

  // the feed doesn't say when the term starts, so the first day of term is asked for with it (week numbers need it)
  const s = (await r.api.put("/os/api/school/feed", { url: r.fake.feedUrl(), baseUrl: r.fake.base, term: { name: "Fall 2026", start: "2026-08-31" } })).data;
  assert.deepEqual([s.mode, s.feed.host, s.feed.items, s.canvas.user, s.term], ["feed", new URL(r.fake.base).host, 14, null, { name: "Fall 2026", start: "2026-08-31" }]);
  assert.ok(!JSON.stringify(s).includes(r.fake.state.feedKey), "the feed link is a credential: it isn't sent back");
  assert.ok(!readFileSync(join(r.box.dir, "data", "school.json"), "utf8").includes(r.fake.state.feedKey));
  r.fake.reset();
  const done = await synced(r);
  assert.deepEqual([done.mode, done.detail.courses, done.detail.assignments, done.detail.events], ["feed", 3, 12, 2]);
  assert.deepEqual(r.fake.hits.map((h) => [h.server, h.path.replace(/user_\w+/, "user_KEY"), h.auth]), [["canvas", "/feeds/calendars/user_KEY.ics", false]], "one request: the feed. No API, no token");
  const o = (await r.api.get("/os/api/school")).data;
  assert.deepEqual(o.courses.map((c: any) => [c.code, c.name, c.source]), [["BIO 110", "BIO 110", "feed"], ["ENGL 101", "ENGL 101", "feed"], ["MATH 221", "MATH 221", "feed"]]);
  const lab = o.assignments.find((a: any) => a.id === "a1001");
  assert.deepEqual([lab.name, lab.dueAt, lab.allDay, lab.status, lab.points, lab.submissionTypes, lab.folder], ["Lab 3: Enzyme Activity", "2026-10-02T06:59:00.000Z", true, "not-started", null, [], "Fall 2026/BIO 110/Week 05 (Sep 28 – Oct 4)/Lab 3 Enzyme Activity"]);
  assert.equal(o.assignments.find((a: any) => a.id === "a1002").dueAt, "2026-10-03T00:00:00.000Z", "a timed one keeps its time");
  assert.equal(o.assignments.find((a: any) => a.id === "a1003").status, "not-started", "the feed doesn't know what was handed in");
  assert.ok(!o.assignments.some((a: any) => a.id === "a1004"), "and doesn't carry what has no date");
  assert.deepEqual(o.events.map((e: any) => [e.title, e.location]), [["BIO 110 lab section", "Science 204"], ["Advising appointment", ""]]);
  // folders all the same (the term's start comes from Settings here), with the feed's text as the instructions; nothing downloaded
  const d = await detail(r, "a1001");
  assert.deepEqual(d.fromCanvas.map((x: any) => x.name), ["Instructions.html", "Instructions.md"]);
  assert.match(d.description, /^<p>Write up the enzyme lab from Tuesday\./);
  assert.deepEqual(d.canSubmit, []);
  assert.match(d.submitNote, /only the calendar feed linked/);
  const sub = await r.api.post("/os/api/school/assignments/a1001/submit", { type: "online_upload", files: [], confirm: true, check: "x" });
  assert.equal(sub.status, 409);
  // she can still tick things off herself
  assert.equal((await r.api.patch("/os/api/school/assignments/a1003", { done: true })).data.assignment.status, "done");
  // unlinking forgets the link and keeps everything else
  const off = (await r.api.del("/os/api/school/feed")).data;
  assert.deepEqual([off.feed, off.mode], [null, "none"]);
  assert.equal((await r.api.get("/os/api/school")).data.assignments.length, 12);
  assert.ok(existsSync(join(r.root, lab.folder, "My work")));
});

test("the School folder isn't there (NAS not mounted): the sync still learns what's due, makes nothing anywhere, and says so; back online, the folders appear", async () => {
  const r = await rig({ root: null, config: (c, x) => { c.school.root = join(x.dir, "not-mounted", "Kira", "School"); } });
  const away = join(r.box.dir, "not-mounted");
  await connect(r);
  const s = await synced(r);
  assert.deepEqual([s.detail.assignments, s.detail.folders, s.detail.downloaded], [13, 0, 0]);
  assert.match(s.detail.warnings.join(" "), /isn't reachable — the share isn't mounted, or the folder was moved\. Nothing was created/);
  assert.ok(!existsSync(away), "not the folder, not its parents");
  const o = (await r.api.get("/os/api/school")).data;
  assert.deepEqual([o.root.set, o.root.online, o.root.ws, o.assignments.length, o.assignments.every((a: any) => a.folder === null)], [true, false, null, 13, true]);
  assert.match(o.root.message, /isn't reachable/);
  const up = await upload(r, "a1001", "report.pdf", "x");
  assert.equal(up.status, 503);
  assert.match(up.data.error, /Nothing was created/);
  assert.equal((await r.api.post("/os/api/school/assignments/a1001/folder")).status, 503);
  assert.ok(!existsSync(away));
  assert.equal((await fetch(`${r.box.base}/os/api/agent/school`, { headers: agent }).then((x) => x.json())).due[0].folder, null);

  mkdirSync(join(away, "Kira", "School"), { recursive: true }); // the share is mounted
  const back = await synced(r);
  assert.ok(back.detail.folders > 40 && back.detail.downloaded === 3, back.note);
  assert.ok(existsSync(join(away, "Kira", "School", LAB3, "My work")));
  assert.equal((await upload(r, "a1001", "report.pdf", "x")).status, 200);
});

test("the School folder picked in Settings: a folder inside a workspace, one level made at most; and it becomes a workspace in Files", async () => {
  // The test server has its own home with a Hermes folder. Give the Files workspace a separate folder.
  const r = await rig({ root: null, config: (c, x) => {
    const workspace = join(x.dir, "workspace");
    mkdirSync(join(workspace, "Documents"), { recursive: true });
    c.workspaces = [{ name: "Home", path: workspace }];
  } });
  const home = join(r.box.dir, "workspace");
  let s = (await r.api.get("/os/api/school/settings")).data;
  assert.deepEqual([s.root.set, s.root.pick, s.root.bases.map((b: any) => b.id)], [false, null, ["ws:Home"]]);
  assert.match((await r.api.get("/os/api/school")).data.root.message, /Pick a School folder in Settings/);
  for (const [root, why] of [[{ base: "ws:Nope", path: "School" }, /one of the folders listed/], [{ base: "ws:Home", path: "../outside" }, /plain folder names/], [{ base: "ws:Home", path: ".hidden" }, /plain folder names/],
    [{ base: "ws:Home", path: "Nowhere/School" }, /There's no Nowhere folder in Home/]] as [any, RegExp][]) {
    const bad = await r.api.put("/os/api/school/settings", { root });
    assert.ok(bad.status >= 400, JSON.stringify(root));
    assert.match(bad.data.error, why);
  }
  assert.deepEqual(readdirSync(home), ["Documents"], "a refused pick makes nothing");
  s = (await r.api.put("/os/api/school/settings", { root: { base: "ws:Home", path: "Documents/School" } })).data;
  assert.deepEqual([s.root.set, s.root.online, s.root.label, s.root.path, s.root.from, s.root.pick], [true, true, "Home / Documents/School", join(home, "Documents", "School"), "picked", { base: "ws:Home", path: "Documents/School" }]);
  assert.ok(existsSync(join(home, "Documents", "School")));
  // Files lists it as a workspace (writable), so a file in it can be opened and edited there
  const ws = (await r.api.get("/os/api/files/workspaces")).data;
  assert.deepEqual(ws.map((w: any) => [w.name, w.writable]), [["Home", false], ["School", true]]);
  assert.equal(s.root.ws, 1);
  const c = (await r.api.post("/os/api/school/courses", { name: "Statistics", code: "STAT 50", termStart: "2026-08-31" })).data;
  const a = (await r.api.post("/os/api/school/assignments", { courseId: c.id, name: "Homework 1", dueAt: "2026-10-02T06:59:00Z" })).data;
  const up = (await upload(r, a.assignment.id, "hw1.md", "# HW 1\n")).data;
  assert.deepEqual(up.myWork[0].files, { ws: 1, path: `${a.assignment.folder}/My work/hw1.md` });
  const read = await r.api.get(`/os/api/files/read?ws=1&path=${encodeURIComponent(up.myWork[0].files.path)}`);
  assert.deepEqual([read.status, read.data.content, read.data.writable], [200, "# HW 1\n", true]);
  // School off: the workspace goes with it (the folder stays on disk)
  await r.api.put("/os/api/features", { school: false });
  assert.deepEqual((await r.api.get("/os/api/files/workspaces")).data.map((w: any) => w.name), ["Home"]);
  await r.api.put("/os/api/features", { school: true });
  assert.ok(existsSync(join(home, "Documents", "School", a.assignment.folder, "My work", "hw1.md")));
});

test("notifications: a new assignment, a grade, due tomorrow, due in two hours — once each, however often the sync and the loop run", async () => {
  const r = await rig({ env: { BWOS_SCHOOL_TICK_MS: "150" } });
  const notes = async () => ((await r.api.get("/os/api/notify?limit=200")).data.items as any[]).filter((n) => n.category === "school");
  const titles = async () => (await notes()).map((n) => n.title).sort();
  await connect(r);
  // the loop syncs by itself once connected; the first sync announces nothing (thirteen "new" assignments aren't news)
  await until(() => r.api.get("/os/api/school"), (o) => o.data.assignments.length === 13 && !o.data.syncing);
  await sleep(500);
  assert.deepEqual(await titles(), [], "nothing at noon on a Wednesday, and nothing for the first sync");

  const data = r.fake.state.data;
  data.assignments[101].push({ ...data.assignments[101][1], id: 1099, name: "Lab 4: Osmosis", due_at: "2026-10-09T06:59:00.000Z", html_url: `${r.fake.base}/courses/101/assignments/1099` });
  data.assignments[103].push({ ...data.assignments[103][0], id: 3098, name: "Problem Set 6", due_at: "2026-10-08T17:00:00.000Z" }, { ...data.assignments[103][0], id: 3099, name: "Problem Set 7", due_at: "2026-10-15T17:00:00.000Z" });
  data.assignments[103].find((a) => a.id === 3002)!.submission = { ...data.assignments[103].find((a) => a.id === 3002)!.submission, workflow_state: "graded", score: 23, grade: "23", graded_at: "2026-09-30T18:30:00Z" };
  await synced(r);
  await synced(r);
  await sleep(400);
  const got = await notes();
  assert.deepEqual(got.map((n) => n.title).sort(), ["2 new assignments in MATH 221", "Graded: Problem Set 4", "New assignment: Lab 4: Osmosis"], "once each, after two syncs and several passes of the loop");
  const lab4 = got.find((n) => n.title.startsWith("New assignment"))!;
  assert.deepEqual([lab4.body, lab4.url, lab4.urgency], ["BIO 110 · due Thu, Oct 8, 11:59 PM", "/?school=a1099", "normal"]);
  const graded = got.find((n) => n.title.startsWith("Graded"))!;
  assert.deepEqual([graded.body, graded.url], ["MATH 221 · open it to see how it went", "/?school=a3002"], "the score stays in the OS: a notification can show on a lock screen");
  assert.equal(got.find((n) => n.title.startsWith("2 new"))!.body, "Problem Set 6 · Problem Set 7");

  // 6:05 PM: what's due tomorrow and not handed in. (Lab 3 and the first Problem Set 5 are due Thursday; it's Wednesday.)
  writeFileSync(r.clock, String(Date.parse("2026-10-01T01:05:00Z") - Date.now()));
  await until(titles, (t) => t.filter((x) => x.startsWith("Due tomorrow")).length >= 2);
  await sleep(600);
  let t = await titles();
  assert.deepEqual(t.filter((x) => x.startsWith("Due")), ["Due tomorrow: Lab 3: Enzyme Activity", "Due tomorrow: Problem Set 5"], "not the discussion due tonight, not what's due Friday, and each only once");
  const tom = (await notes()).find((n) => n.title === "Due tomorrow: Lab 3: Enzyme Activity")!;
  assert.deepEqual([tom.body, tom.urgency, tom.url], ["BIO 110 · Thu, Oct 1, 11:59 PM · not submitted yet", "normal", "/?school=a1001"]);

  // 10:09 PM Thursday: Lab 3 is due in 1 h 50 min. Handing in the other one first means it gets no reminder.
  await r.api.patch("/os/api/school/assignments/a2002", { done: true });
  writeFileSync(r.clock, String(Date.parse("2026-10-02T05:09:00Z") - Date.now()));
  await until(titles, (x) => x.some((y) => y.startsWith("Due in")));
  await sleep(600);
  t = await titles();
  assert.equal(t.filter((x) => x.startsWith("Due in")).length, 1, "once, and not for what's submitted, ticked off or past");
  assert.match(t.find((x) => x.startsWith("Due in"))!, /^Due in 1h (49|50)m: Lab 3: Enzyme Activity$/);
  const soon = (await notes()).find((n) => n.title.startsWith("Due in"))!;
  assert.deepEqual([soon.urgency, soon.body], ["high", "BIO 110 · not submitted yet"], "high: it comes through a device's quiet hours");
  assert.equal(t.length, 3 + 2 + 3, `nothing else was raised: ${t.join(" | ")}`);

  // switched off in Settings → School, they stop
  await r.api.put("/os/api/school/settings", { notify: { soon: false, tomorrow: false, posted: false, graded: false } });
  writeFileSync(r.clock, String(Date.parse("2026-10-02T15:30:00Z") - Date.now())); // Friday 8:30 AM: Problem Set 5 (2) is due at 10
  data.assignments[101].push({ ...data.assignments[101][1], id: 1100, name: "Lab 5", due_at: "2026-10-16T06:59:00.000Z" });
  await synced(r);
  await sleep(600);
  assert.equal((await titles()).length, t.length);
});
