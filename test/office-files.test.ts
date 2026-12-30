// Office's file plumbing against the real server (a temp Library, a temp project and a read-only code workspace): reading
// and saving through the Files workspaces' and the Library's own path checks, the rev (mtime + size) that refuses to
// clobber a file changed elsewhere, the original kept once on the first save, new files and exports that never overwrite,
// the per-type caps and content checks, the recent list, and the one switch that turns it all off.
import { after, before, test } from "node:test";
import assert from "node:assert/strict";
import { existsSync, mkdirSync, readFileSync, readdirSync, statSync, symlinkSync, utimesSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { ChildProcess } from "node:child_process";
import { zipSync, strToU8 } from "fflate";
import { client, sandbox, start, stop, type Box } from "./helpers.ts";
import { FEATURE_OFF } from "../src/lib/instance-defs.ts";
import { fileLoc, libLoc, locFolder, locIn, officeKind, opensInOffice, originalName, parseLoc } from "../src/lib/office.ts";

let box: Box, srv: ChildProcess, api: ReturnType<typeof client>;
let proj = "", code = "", outside = "";
// (a fixed date: a zip carries its entries' time, and the same words must be the same bytes whenever they're zipped)
const zip = (text: string) => zipSync({ "word/document.xml": strToU8(`<w:document>${text}</w:document>`) }, { mtime: new Date(2026, 0, 1) });
const q = (o: Record<string, string>) => new URLSearchParams(o).toString();
const bytes = async (loc: string) => { const r = await fetch(`${box.base}/os/api/office/file?${q({ loc })}`, { headers: { cookie: `bwos=${"test-token-" + "x".repeat(24)}` } }); return { status: r.status, rev: r.headers.get("x-office-rev"), buf: Buffer.from(await r.arrayBuffer()), csp: r.headers.get("content-security-policy") }; };
const save = (loc: string, rev: string, body: Uint8Array, original = false) => api.raw("PUT", `/os/api/office/file?${q({ loc, rev, ...(original ? { original: "1" } : {}) })}`, body);
const create = (folder: string, name: string, body: Uint8Array) => api.raw("POST", `/os/api/office/create?${q({ folder, name })}`, body);

before(async () => {
  box = await sandbox();
  const biz = join(box.dir, "nas", "20 - Business");
  proj = join(biz, "Night School");
  code = join(box.dir, "code");
  outside = join(box.dir, "outside");
  for (const d of [join(proj, "Docs"), join(proj, "Files"), code, outside, join(box.library, "Documents")]) mkdirSync(d, { recursive: true });
  writeFileSync(join(outside, "secret.docx"), zip("not yours"));
  writeFileSync(join(code, "report.docx"), zip("in a read-only workspace"));
  writeFileSync(join(code, "notes.env"), "TOKEN=1");
  symlinkSync(outside, join(proj, "Docs", "leak"));
  symlinkSync(join(outside, "secret.docx"), join(proj, "Docs", "linked.docx"));
  writeFileSync(join(proj, "Docs", "Essay.docx"), zip("the original words"));
  const cfg = JSON.parse(readFileSync(join(box.dir, "config.json"), "utf8"));
  cfg.projects = { roots: [{ path: biz, kind: "mine" }] };
  cfg.workspaces = [{ name: "code", path: code }];
  cfg.library.sources = [{ id: "watched", name: "Watched", path: outside, agent: "codex" }];
  writeFileSync(join(box.dir, "config.json"), JSON.stringify(cfg));
  srv = await start(box, { BWOS_NAS_ROOT: join(box.dir, "no-nas") });
  api = client(box);
});
after(async () => { if (srv) await stop(srv); });

test("addresses: what counts as an Office file, and how a location is written", () => {
  assert.deepEqual(["a.docx", "b.XLSX", "c.csv", "d.pptx", "e.pdf", "f.md", "g.txt", "h.bwdeck", "i.png", "j"].map(officeKind), ["doc", "sheet", "sheet", "deck", "pdf", "doc", "doc", "deck", null, null]);
  assert.deepEqual(["a.docx", "c.csv", "f.md", "g.txt", "e.pdf"].map(opensInOffice), [true, true, false, false, true], ".md and .txt stay with the notes editor unless asked");
  assert.deepEqual(parseLoc(fileLoc("p:night-school", "Docs/Essay.docx")), { src: "files", ws: "p:night-school", path: "Docs/Essay.docx" });
  assert.deepEqual(parseLoc(fileLoc(2, "a/b.xlsx")), { src: "files", ws: "2", path: "a/b.xlsx" });
  assert.deepEqual(parseLoc(libLoc("~night-school/Deck.bwdeck")), { src: "library", path: "~night-school/Deck.bwdeck" });
  for (const bad of ["", "x/1/a.docx", "f/../a.docx", "f/p:UPPER/a.docx", "/etc/passwd", "f/1"]) assert.equal(parseLoc(bad), null, bad);
  assert.equal(locFolder("f/p:x/Docs/a.docx"), "f/p:x/Docs");
  assert.equal(locIn("l/Documents", "a.docx"), "l/Documents/a.docx");
  assert.equal(originalName("Essay v2.docx"), "Essay v2 (original).docx");
});

test("open and read: the meta, the bytes, sandboxed; the file lands in the recent list", async () => {
  const loc = fileLoc("p:night-school", "Docs/Essay.docx");
  const m = await api.get(`/os/api/office/open?${q({ loc })}`);
  assert.equal(m.status, 200, JSON.stringify(m.data));
  assert.deepEqual([m.data.name, m.data.kind, m.data.ext, m.data.writable, m.data.why, m.data.hasOriginal, m.data.canCreate, m.data.folder], ["Essay.docx", "doc", "docx", true, null, false, true, "f/p:night-school/Docs"]);
  assert.match(m.data.where, /Night School → Docs/);
  const f = await bytes(loc);
  assert.equal(f.status, 200);
  assert.equal(f.rev, m.data.rev);
  assert.deepEqual(f.buf, readFileSync(join(proj, "Docs", "Essay.docx")));
  assert.match(f.csp ?? "", /sandbox/, "a document is never served as a page on this origin");
  const r = await api.get("/os/api/office/recent");
  assert.deepEqual(r.data.map((x: any) => [x.loc, x.name, x.kind]), [[loc, "Essay.docx", "doc"]]);
});

test("path containment: nothing outside a workspace or the library is read or written", async () => {
  for (const loc of [
    fileLoc("p:night-school", "../../../outside/secret.docx"), fileLoc("p:night-school", "Docs/leak/secret.docx"), fileLoc("p:night-school", "Docs/linked.docx"),
    libLoc("../outside/secret.docx"), libLoc("~night-school/../../outside/secret.docx"), fileLoc(0, "../outside/secret.docx"), fileLoc(9, "report.docx"), "f/p:..%2F../x.docx",
  ]) {
    assert.ok((await api.get(`/os/api/office/open?${q({ loc })}`)).status >= 400, `open ${loc}`);
    assert.ok((await bytes(loc)).status >= 400, `read ${loc}`);
    assert.ok((await save(loc, "0-0", zip("x"))).status >= 400, `save ${loc}`);
  }
  for (const folder of [fileLoc("p:night-school", "Docs/leak"), fileLoc("p:night-school", ".."), libLoc(".."), libLoc("@watched"), libLoc(".archive"), fileLoc(0, "")]) {
    const r = await create(folder, "Planted.docx", zip("x"));
    assert.ok(r.status >= 400, `create in ${folder}: ${JSON.stringify(r.data)}`);
  }
  assert.deepEqual(readdirSync(outside).sort(), ["secret.docx"], "nothing was written outside");
  assert.deepEqual(readFileSync(join(outside, "secret.docx")), Buffer.from(zip("not yours")));
  // only Office types, whatever the folder
  assert.equal((await api.get(`/os/api/office/open?${q({ loc: fileLoc(0, "notes.env") })}`)).status, 400);
  assert.equal((await create(fileLoc("p:night-school", "Docs"), "run.sh", new TextEncoder().encode("#!/bin/sh"))).status, 400);
  assert.equal((await create(fileLoc("p:night-school", ""), "project.json", new TextEncoder().encode("{}"))).status, 400);
});

test("a read-only workspace opens, and says why it can't be saved there", async () => {
  const loc = fileLoc(0, "report.docx");
  const m = await api.get(`/os/api/office/open?${q({ loc })}`);
  assert.equal(m.status, 200);
  assert.deepEqual([m.data.writable, m.data.canCreate], [false, false]);
  assert.match(m.data.why, /read-only/);
  const r = await save(loc, m.data.rev, zip("changed"));
  assert.equal(r.status, 403);
  assert.deepEqual(readFileSync(join(code, "report.docx")), Buffer.from(zip("in a read-only workspace")));
});

test("saving: the first save keeps the original once; a file changed elsewhere is never clobbered", async () => {
  const loc = fileLoc("p:night-school", "Docs/Essay.docx");
  const abs = join(proj, "Docs", "Essay.docx"), orig = join(proj, "Docs", "Essay (original).docx");
  const m = (await api.get(`/os/api/office/open?${q({ loc })}`)).data;

  // first save over an imported file: the untouched copy is put next to it
  const s1 = await save(loc, m.rev, zip("my first edit"), true);
  assert.equal(s1.status, 200, JSON.stringify(s1.data));
  assert.equal(s1.data.kept, "Essay (original).docx");
  assert.deepEqual(readFileSync(orig), Buffer.from(zip("the original words")));
  assert.deepEqual(readFileSync(abs), Buffer.from(zip("my first edit")));
  assert.notEqual(s1.data.rev, m.rev);

  // the rev the editor had is stale now: refused, and the file on disk is untouched
  const stale = await save(loc, m.rev, zip("from a tab that never reloaded"));
  assert.equal(stale.status, 409);
  assert.equal(stale.data.changed, true);
  assert.equal(stale.data.rev, s1.data.rev);
  assert.deepEqual(readFileSync(abs), Buffer.from(zip("my first edit")));

  // a later save asks again for the original: it's already there and is NOT replaced
  const s2 = await save(loc, s1.data.rev, zip("my second edit"), true);
  assert.equal(s2.status, 200);
  assert.equal(s2.data.kept, null);
  assert.deepEqual(readFileSync(orig), Buffer.from(zip("the original words")), "the kept original is never overwritten");

  // someone (an agent, Word on the Mac) writes the file behind the editor's back
  writeFileSync(abs, zip("edited in Word"));
  const t = new Date(Date.now() + 5000);
  utimesSync(abs, t, t);
  const clash = await save(loc, s2.data.rev, zip("my third edit"));
  assert.equal(clash.status, 409);
  assert.match(clash.data.error, /changed somewhere else/);
  assert.deepEqual(readFileSync(abs), Buffer.from(zip("edited in Word")), "not clobbered");

  // …so the editor saves a copy instead: a new name, nothing replaced
  const copy = await create(m.folder, "Essay.docx", zip("my third edit"));
  assert.equal(copy.status, 200, JSON.stringify(copy.data));
  assert.equal(copy.data.name, "Essay 2.docx");
  assert.deepEqual(readFileSync(abs), Buffer.from(zip("edited in Word")));

  // the kept original can be opened but never saved over
  const o = await api.get(`/os/api/office/open?${q({ loc: fileLoc("p:night-school", "Docs/Essay (original).docx") })}`);
  assert.equal(o.data.writable, false);
  assert.match(o.data.why, /original that was kept/);
  assert.equal((await save(o.data.loc, o.data.rev, zip("oops"))).status, 403);

  // a file deleted while open: 409, nothing recreated behind his back
  const gone = fileLoc("p:night-school", "Docs/Essay 2.docx");
  const g = (await api.get(`/os/api/office/open?${q({ loc: gone })}`)).data;
  writeFileSync(join(proj, "Docs", "moved.docx"), readFileSync(join(proj, "Docs", "Essay 2.docx")));
  const { renameSync } = await import("node:fs");
  renameSync(join(proj, "Docs", "Essay 2.docx"), join(proj, "Files", "Essay 2.docx"));
  const r = await save(gone, g.rev, zip("late"));
  assert.equal(r.status, 409);
  assert.equal(r.data.gone, true);
  assert.ok(!existsSync(join(proj, "Docs", "Essay 2.docx")));
});

test("new files and exports never overwrite, and must be what their name says", async () => {
  const folder = libLoc("Documents");
  const a = await create(folder, "Budget.xlsx", zip("one"));
  const b = await create(folder, "Budget.xlsx", zip("two"));
  const c = await create(folder, "Budget.xlsx", zip("three"));
  assert.deepEqual([a.data.name, b.data.name, c.data.name], ["Budget.xlsx", "Budget 2.xlsx", "Budget 3.xlsx"]);
  assert.deepEqual(readFileSync(join(box.library, "Documents", "Budget.xlsx")), Buffer.from(zip("one")));
  assert.equal(a.data.loc, "l/Documents/Budget.xlsx");
  // a Library folder that isn't there yet is made (inside the library only)
  const d = await create(libLoc("Documents/School/ENG 101"), 'Essay: "draft"?.docx', zip("x"));
  assert.equal(d.status, 200, JSON.stringify(d.data));
  assert.ok(existsSync(join(box.library, "Documents", "School", "ENG 101", d.data.name)));
  assert.doesNotMatch(d.data.name, /[:"?]/);
  // a project folder that isn't there is NOT made (project folders are only made by Set up folders)
  assert.equal((await create(fileLoc("p:night-school", "Nope"), "a.docx", zip("x"))).status, 404);
  // content checks
  assert.equal((await create(folder, "fake.docx", new TextEncoder().encode("<html>hi</html>"))).status, 400);
  assert.equal((await create(folder, "fake.pdf", zip("x"))).status, 400);
  assert.equal((await create(folder, "fake.bwdeck", new TextEncoder().encode("[1,2]"))).status, 400);
  assert.equal((await create(folder, "fake.csv", new Uint8Array([97, 0, 98]))).status, 400);
  assert.equal((await create(folder, "ok.pdf", new TextEncoder().encode("%PDF-1.7\n%%EOF"))).status, 200);
  assert.equal((await create(folder, "ok.bwdeck", new TextEncoder().encode('{"title":"T","slides":[]}'))).status, 200);
  assert.equal((await create(folder, "ok.csv", new TextEncoder().encode("a,b\n1,2\n"))).status, 200);
  assert.equal((await create(folder, "ok.md", new TextEncoder().encode("# Hi\n"))).status, 200);
  assert.equal((await create(folder, ".hidden.docx", zip("x"))).data.name, "hidden.docx");
  // the cap: a .csv over 5 MB is refused with the number, and nothing is left behind
  const big = await create(folder, "big.csv", new Uint8Array(5 * 1024 * 1024 + 10).fill(97));
  assert.equal(big.status, 413);
  assert.match(big.data.error, /5 MB/);
  assert.ok(!readdirSync(join(box.library, "Documents")).some((n) => n.startsWith("big") || n.startsWith(".bwos-")));
});

test("saving into the library, and a watched folder stays read-only", async () => {
  const loc = libLoc("Documents/Budget.xlsx");
  const m = (await api.get(`/os/api/office/open?${q({ loc })}`)).data;
  assert.deepEqual([m.writable, m.where], [true, "Library → Documents"]);
  const s = await save(loc, m.rev, zip("saved from the sheet"));
  assert.equal(s.status, 200);
  assert.equal(s.data.kept, null, "no original is kept unless the editor asks (a file the OS made itself)");
  assert.ok(!existsSync(join(box.library, "Documents", "Budget (original).xlsx")));
  assert.equal(statSync(join(box.library, "Documents", "Budget.xlsx")).size, s.data.size);
  const w = (await api.get(`/os/api/office/open?${q({ loc: libLoc("@watched/secret.docx") })}`)).data;
  assert.deepEqual([w.writable, w.canCreate], [false, false]);
  assert.match(w.why, /read-only/);
  assert.equal((await save(w.loc, w.rev, zip("x"))).status, 403);
});

test("where New saves, the recent list, and locating an agent's file", async () => {
  const f = (await api.get("/os/api/office/folders?project=night-school")).data;
  assert.deepEqual(f.folders.map((x: any) => x.loc), ["f/p:night-school/Docs", "f/p:night-school/Files", "l/Documents"]);
  assert.equal(f.default.label, "Night School → Docs");
  assert.deepEqual((await api.get("/os/api/office/folders")).data.default, { loc: "l/Documents", label: "Library → Documents" });
  assert.equal((await api.get("/os/api/office/folders?project=../x")).data.default.loc, "l/Documents");

  const recent = (await api.get("/os/api/office/recent")).data;
  assert.deepEqual(recent.slice(0, 2).map((r: any) => r.loc), ["l/@watched/secret.docx", "l/Documents/Budget.xlsx"], "the last thing opened or saved is on top");
  assert.ok(recent.every((r: any) => !r.loc.includes("Essay 2")), "a file that's gone drops out");
  assert.equal((await api.del(`/os/api/office/recent?${q({ loc: recent[0].loc })}`)).status, 200);
  assert.notEqual((await api.get("/os/api/office/recent")).data[0].loc, recent[0].loc);

  const at = await api.get(`/os/api/office/locate?${q({ path: join(proj, "Docs", "Essay.docx") })}`);
  assert.deepEqual(at.data, { loc: "f/p:night-school/Docs/Essay.docx", name: "Essay.docx" });
  assert.equal((await api.get(`/os/api/office/locate?${q({ path: join(box.library, "Documents", "Budget.xlsx") })}`)).data.loc, "l/Documents/Budget.xlsx");
  assert.equal((await api.get(`/os/api/office/locate?${q({ path: join(outside, "secret.docx") })}`)).status, 404);
  assert.equal((await api.get(`/os/api/office/locate?${q({ path: "/etc/passwd" })}`)).status, 400);

});

test("agents have no Office routes; the Office switch turns every route off and on again, live, and previews stay", async () => {
  const asAgent = await fetch(`${box.base}/os/api/agent/office/recent`, { headers: { authorization: `Bearer ${"mira-key-" + "k".repeat(30)}` } });
  assert.equal(asAgent.status, 404);
  assert.equal((await api.get("/os/api/config")).data.features.office, true, "Office is on unless the install or the owner says otherwise");
  const routes = ["/os/api/office/recent", "/os/api/office/folders", `/os/api/office/open?${q({ loc: "l/Documents/Budget.xlsx" })}`, `/os/api/office/file?${q({ loc: "l/Documents/Budget.xlsx" })}`,
    "/os/api/office/signatures", "/os/api/office/cert", `/os/api/office/verify?${q({ loc: "l/Documents/Budget.xlsx" })}`];
  const inLibrary = `/os/api/preview/info?${q({ library: "Documents/Budget.xlsx" })}`, inProject = `/os/api/preview/info?${q({ ws: "p:night-school", path: "Docs/Essay.docx" })}`;

  // Settings → Features: no restart
  assert.equal((await api.put("/os/api/features", { office: false })).data.features.office, false);
  assert.equal((await api.get("/os/api/config")).data.features.office, false, "the UI is told");
  for (const p of routes) {
    const r = await api.get(p);
    assert.equal(r.status, 404, p);
    assert.equal(r.data.error, FEATURE_OFF, p);
  }
  assert.equal((await create(libLoc("Documents"), "x.docx", zip("x"))).status, 404);
  // file previews aren't Office's: Files, the Library, Projects and chats still show them
  assert.equal((await api.get(inLibrary)).status, 200);
  assert.equal((await api.get(inProject)).status, 200);

  assert.equal((await api.put("/os/api/features", { office: true })).data.features.office, true);
  for (const p of routes.filter((x) => !x.includes("/verify"))) assert.equal((await api.get(p)).status, 200, `${p} is back`);

  // a workspace file's preview goes with Files (as /os/api/files does); a Library file's stays
  await api.put("/os/api/features", { files: false });
  const r = await api.get(inProject);
  assert.deepEqual([r.status, r.data.error], [404, FEATURE_OFF]);
  assert.equal((await api.get(inLibrary)).status, 200);
  assert.equal((await api.get(`/os/api/office/open?${q({ loc: "f/p:night-school/Docs/Essay.docx" })}`)).status, 200, "Office still opens what it saved in a project folder");
  await api.put("/os/api/features", { files: true });
  assert.equal((await api.get(inProject)).status, 200);
});
