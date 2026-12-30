import assert from "node:assert/strict";
import { existsSync, mkdirSync, readFileSync, readdirSync, renameSync, statSync, symlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { after, before, test } from "node:test";
import { setTimeout } from "node:timers/promises";
import { blocksOf, phone, type Phone } from "./phone-pages/demo.ts";
import { demo } from "./phone-pages/projects.ts";
import { fileIdentity } from "../server/blocked.ts";

let os: Phone, folder: string;
let root: string;
const view = (suffix = "", act?: NonNullable<Parameters<Phone["page"]>[1]>["act"]) =>
  os.page("projects", { path: root + suffix, can: ["upload"], act });
before(async () => {
  os = await phone(demo);
  folder = (await os.owner.get("/os/api/projects/harbor-street-bakery")).data.project.path;
  const list = await os.page("projects", { can: ["upload"] });
  const project = blocksOf(list, "row").find((r) => r.title === "Harbor Street Bakery")!;
  root = (project.open as { path: string }).path;
  assert.ok(/^p\/p_[0-9a-f]{16}$/.test(root));
  assert.equal(root, "p/" + project.id);
  mkdirSync(join(folder, "Assets", "Images"), { recursive: true });
});
after(async () => { await os?.stop(); });

async function upload(name: string, value: string, use = "project") {
  const data = Buffer.from(value), start = await os.call("upload.begin", { name, mime: "text/plain", size: data.length, for: use });
  if (!start.ok) assert.fail(start.error.say);
  const { transfer } = start.r;
  if (data.length) assert.equal((await os.frame({ chunk: { transfer, seq: 0, data: data.toString("base64") } })).next, 1);
  assert.equal((await os.frame({ finish: transfer })).done, true);
  return transfer;
}

test("each phone upload is staged, fenced, count and size capped, and used only by the phone that sent it", async () => {
  for (const name of ["../escape.txt", "/root/file", "a\\b.txt", ".env", "access.key", "te\u202Est.txt"]) {
    assert.equal((await os.call("upload.begin", { name, size: 3, for: "project" })).ok, false, name);
  }
  const large = await os.call("upload.begin", { name: "large.txt", size: 2 * 1024 ** 3 + 1, for: "project" });
  assert.ok(!large.ok && large.error.kind === "too-big");
  const withoutPage = await os.call("upload.begin", { name: "Unplaced.txt", size: 3, for: "project" });
  // Neither a project page nor a clip to film is open on this phone, so the words fit both.
  assert.ok(!withoutPage.ok && withoutPage.error.say === "Pull down to refresh this page, then send the file again.");
  const docs = "/files/docs";
  assert.equal((await view(docs)).actions?.find((a) => a.id === "add_files")?.owner, true);
  const ready = await upload("Menu proof.txt", "from the phone");
  assert.equal((await view()).actions?.find((a) => a.id === "add_files")?.upload?.choose?.length, 2);
  await assert.rejects(os.page("projects", { path: root + docs, act: { id: "add_files", files: [ready] } }));
  await assert.rejects(view(docs, { id: "add_files", files: Array.from({ length: 21 }, (_, i) => i.toString(16).padStart(32, "0")) }));
  await assert.rejects(view(docs, { id: "add_files", files: [ready, ready] }));
  await assert.rejects(view("", { id: "add_files", files: [ready], text: "photos" }));
  await assert.rejects(view("", { id: "add_files", files: [ready], text: "bad-option" }));
  await assert.rejects(view(docs, { id: "add_files", files: [await upload("wrong-purpose.txt", "text", "talk")] }));
  const another = await os.another();
  await assert.rejects(another.page("projects", { path: root + docs, can: ["upload"], act: { id: "add_files", files: [ready] } }));
  assert.equal(existsSync(join(folder, "Docs", "Menu proof.txt")), false, "staging alone makes no project entry");
  writeFileSync(join(folder, "Docs", "Menu proof.txt"), "original");
  const otherWriter = join(folder, "Docs", `.phone-upload-${ready}.part`);
  writeFileSync(otherWriter, "another writer's file");
  const saved = await view(docs, { id: "add_files", files: [ready] });
  assert.equal(saved.say, "Added 1 file.");
  await view(docs, { id: "add_files", files: [ready] });
  await assert.rejects(view("/files/web", { id: "add_files", files: [ready] }));
  assert.equal(readFileSync(join(folder, "Docs", "Menu proof.txt"), "utf8"), "original");
  assert.equal(readFileSync(join(folder, "Docs", "Menu proof 2.txt"), "utf8"), "from the phone");
  assert.equal(existsSync(join(folder, "Docs", "Menu proof 3.txt")), false);
  assert.equal(readFileSync(otherWriter, "utf8"), "another writer's file");
  assert.ok(!readdirSync(join(folder, "Docs")).some((name) => name.startsWith(".bwos-phone-")));
  const activity = (await os.owner.get("/os/api/projects/harbor-street-bakery/collab")).data.activity;
  const uploadEvents = activity.filter((a: any) => /Menu proof 2/.test(a.text));
  assert.equal(uploadEvents.length, 1);
  assert.equal(uploadEvents[0].owner, true);

  await view();
  const picture = await upload("Jobsite.png", "picture bytes");
  assert.equal((await view("", { id: "add_files", files: [picture], text: "photos" })).say, "Added 1 file.");
  assert.equal(readFileSync(join(folder, "Assets", "Images", "Jobsite.png"), "utf8"), "picture bytes");
  await view("/files/web");
  const escaped = await upload("Can't escape.txt", "private");
  const web = join(folder, "Web"), outside = join(os.box.dir, "other-project");
  mkdirSync(outside);
  renameSync(web, web + "-saved");
  symlinkSync(outside, web);
  await assert.rejects(view("/files/web", { id: "add_files", files: [escaped] }));
  assert.deepEqual(readdirSync(outside), []);
});

test("read into notes writes a new dated note and requires a separate tap to add a fact", async () => {
  const docs = join(folder, "Docs"), facts = join(folder, "Facts.md");
  writeFileSync(facts, "# Facts\n\n- Already known\n");
  await view();
  const add = { id: "add_files", text: "notes", files: [await upload("Client call.txt", "The counter sign is ready.\nFact: Counter closes at six.\nFact: Patio stays closed on Monday.")] };
  assert.equal((await view("", add)).say, "Reading it now.");
  const select = (title: string, page: Awaited<ReturnType<typeof view>>) => blocksOf(page, "row").find((r) => r.title === title);
  let got: Awaited<ReturnType<typeof view>> | undefined;
  for (let i = 0; i < 40; i++) {
    got = await view();
    if (select("Counter closes at six.", got)) break;
    await setTimeout(50);
  }
  assert.equal(readFileSync(facts, "utf8"), "# Facts\n\n- Already known\n");
  const notes = readdirSync(docs).filter((name) => /^\d{4}-\d\d-\d\d_client-call-notes__os\.md$/.test(name));
  assert.equal(notes.length, 1);
  assert.match(readFileSync(join(docs, notes[0]), "utf8"), /counter sign is ready/i);
  const proposed = select("Counter closes at six.", got!);
  assert.ok(proposed?.id);
  await assert.rejects(view("", { id: "fact_add", row: proposed.id }));
  const detail = await view("/fact/" + encodeURIComponent(proposed.id));
  assert.deepEqual(blocksOf(detail, "text").map((item) => item.text), ["Counter closes at six.", "Source · Client call.txt"]);
  const approve = detail.actions?.find((a) => a.label === "Add to Facts");
  assert.ok(approve?.owner && approve.confirm);
  await view("/fact/" + encodeURIComponent(proposed.id), { id: approve.id });
  const after = readFileSync(facts, "utf8");
  assert.match(after, /Counter closes at six.*Client call\.txt/);
  const other = select("Patio stays closed on Monday.", (await view()))!;
  assert.equal(other.actions?.find((a) => a.id === "fact_skip")?.owner, true);
  await view("", { id: "fact_skip", row: other.id });
  assert.equal(readFileSync(facts, "utf8"), after);
  await view("", add);
  assert.equal(readdirSync(docs).filter((name) => name.includes("client-call-notes")).length, 1);
});


test("a pending file note refuses a replacement upload at the same path", async () => {
  const docs = join(folder, "Docs"), source = join(docs, "Read later.txt");
  writeFileSync(source, "Original source");
  const st = statSync(source, { bigint: true });
  const version = `${fileIdentity(st)}:${st.size}:${st.mtimeNs}`;
  const ref = (await os.owner.get("/os/api/projects/harbor-street-bakery/collab")).data.ref;
  const store = join(os.box.dir, "data", "phone-project-reads", ref + ".json");
  const previous = JSON.parse(readFileSync(store, "utf8"));
  const id = "119d2dbd09c2ff6aaa46165a03f13157";
  writeFileSync(store, JSON.stringify([{ id, rel: "Docs/Read later.txt", at: new Date().toISOString(), state: "failed", version }, ...previous]));
  renameSync(source, join(docs, "Earlier upload.txt"));
  writeFileSync(source, "Fact: this came from a replacement file");
  const retry = blocksOf(await view(), "row").find((r) => r.id === id);
  assert.ok(retry?.actions?.some((a) => a.id === "reading_retry"));
  await view("", { id: "reading_retry", row: id });
  for (let i = 0; i < 40 && JSON.parse(readFileSync(store, "utf8"))[0].state === "reading"; i++) await setTimeout(25);
  assert.equal(JSON.parse(readFileSync(store, "utf8"))[0].state, "failed");
  assert.ok(!readdirSync(docs).some((name) => name.includes("read-later-notes")));
  assert.doesNotMatch(JSON.stringify(await view()), /this came from a replacement file/);
});

test("an upload begun on one project cannot follow a reused slug to another", async () => {
  const before = await view();
  assert.equal(before.actions?.find((a) => a.id === "add_files")?.owner, true);
  const id = await upload("Old destination.png", "staged for the first project");
  const original = root;
  const elsewhere = join(os.box.dir, "work", "Ventures", "Harbor Street Bakery");
  mkdirSync(join(elsewhere, "Assets", "Images"), { recursive: true });
  renameSync(folder, join(os.box.dir, "original-project"));
  await os.restart();
  const now = await os.page("projects", { can: ["upload"], q: "Harbor Street Bakery" });
  root = (blocksOf(now, "row")[0].open as { path: string }).path;
  assert.notEqual(root, original);
  assert.equal((await view()).sub, "Active · Yours");
  await assert.rejects(view("", { id: "add_files", files: [id], text: "photos" }), /send the file again/);
  const after = await upload("Stale screen.png", "a transfer begun after another view opened");
  await assert.rejects(os.page("projects", { path: original, can: ["upload"], act: { id: "add_files", files: [after], text: "photos" } }));
  await assert.rejects(os.page("projects", { path: "p/harbor-street-bakery", can: ["upload"], act: { id: "add_files", files: [after], text: "photos" } }));
  assert.deepEqual(readdirSync(join(elsewhere, "Assets", "Images")), []);
});
