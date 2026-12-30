// A project's files on the phone the way a shop's marketing folder really looks: a zip and its unzipped folder of
// shorts and flyers, provenance sidecars beside them, and the litter Macs and Windows leave. Folders first, a tab
// per sort of file, a search, pictures and videos with small versions, and a video played by random-access reads.
// Everything here is made up; the clips are made by ffmpeg (without it, the video posters are not checked).
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdirSync, readFileSync, utimesSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { after, before, test } from "node:test";
import type { FileRef, PageBlock } from "../server/app-line/protocol/messages.ts";
import { blocksOf, phone, wordsOf, type Phone } from "./phone-pages/demo.ts";
import { square } from "./phone-pages/library.ts";

let ffmpeg = true;
try { execFileSync("ffmpeg", ["-version"], { stdio: "ignore" }); } catch { ffmpeg = false; }
const H = 3_600_000, NOW = Date.now();
let shop = "";
function put(path: string, body: string | Buffer, hoursAgo: number) {
  mkdirSync(join(path, ".."), { recursive: true });
  writeFileSync(path, body);
  utimesSync(path, new Date(NOW - hoursAgo * H), new Date(NOW - hoursAgo * H));
}
function clip(path: string, hoursAgo: number) {
  mkdirSync(join(path, ".."), { recursive: true });
  if (ffmpeg) execFileSync("ffmpeg", ["-y", "-loglevel", "error", "-f", "lavfi", "-i", "testsrc=size=640x360:rate=10", "-t", "2", "-pix_fmt", "yuv420p", path]);
  else writeFileSync(path, Buffer.alloc(9000, 5));
  utimesSync(path, new Date(NOW - hoursAgo * H), new Date(NOW - hoursAgo * H));
}

const DEEP = ["2026 Spring Campaign Raw Footage and Every Take From The Shoot", "Second Location Downtown Storefront Exterior Shots",
  "Camera B Wide Angle Lens Backup Copies From The Field Drive", "Interviews With The Owner And Two Longtime Regular Customers",
  "Selected Takes Approved By The Client On The Review Call", "Final Color Graded Exports Ready For Delivery To Social"];
let os: Phone;
before(async () => {
  os = await phone({
    config(cfg, box) { cfg.projects = { roots: [{ path: join(box.dir, "work", "Clients"), kind: "client" }] }; },
    async seed(box) {
      shop = join(box.dir, "work", "Clients", "Corner Print Shop");
      mkdirSync(shop, { recursive: true });
      writeFileSync(join(shop, "project.json"), JSON.stringify({ name: "Corner Print Shop", kind: "client", contact: "Dana", color: "#feb019", status: "active" }));
      const flyers = join(shop, "Files", "Shorts and Flyers");
      put(join(shop, "Docs", "2026-12-08 email to the shop.md"), "# Email\n\nThe flyers are ready.\n", 1);
      put(join(shop, "Docs", "2026-12-08 email to the shop.md.prov"), "source: mira\n", 0.5);
      for (const junk of [".DS_Store", "._2026-12-08 email to the shop.md", "Thumbs.db", "desktop.ini"]) put(join(shop, "Docs", junk), "junk", 0.2);
      put(join(shop, "Files", "Shorts and Flyers.zip"), Buffer.alloc(4000, 9), 2);
      put(join(shop, "Files", "Shorts and Flyers.zip.prov"), "source: mira\n", 0.5);
      clip(join(flyers, "Shorts", "short-01.mp4"), 3);
      clip(join(flyers, "Shorts", "short-02.mp4"), 4);
      put(join(flyers, "Flyers", "flyer-01.png"), await square("#f5b301", 200), 5);
      put(join(flyers, "Flyers", "flyer-01.png.prov.yml"), "source: studio\n", 0.5);
      put(join(flyers, "Flyers", "flyer-02.png"), await square("#c0392b", 200), 6);
      put(join(flyers, "Flyers", "outline.svg"), '<svg xmlns="http://www.w3.org/2000/svg" width="8" height="8"/>', 7);
      put(join(flyers, "brief.pdf"), "%PDF-1.4 made-up\n", 8);
      put(join(flyers, "jingle.mp3"), Buffer.alloc(3000, 4), 9);
      put(join(flyers, "Thumbs.db"), "junk", 0.2);
      put(join(shop, "Assets", "Images", "logo.png"), await square("#000000", 64), 10);
      // a project whose files sit six folders deep, every folder with a long name
      const deep = join(box.dir, "work", "Clients", "Deep Archive");
      mkdirSync(deep, { recursive: true });
      writeFileSync(join(deep, "project.json"), JSON.stringify({ name: "Deep Archive", kind: "client", contact: "Sam", color: "#feb019", status: "active" }));
      put(join(deep, "Files", ...DEEP, "final cut notes.md"), "# Final cut\n", 12);
      put(join(deep, "Files", ...DEEP.slice(0, 3), "halfway.md"), "# Halfway\n", 13);
    },
    env: () => ({ TZ: "UTC" }),
  });
});
after(async () => { await os?.stop(); });

const SHOP = "p/corner-print-shop", FILES = `${SHOP}/files/files`;
const refused = (run: Promise<unknown>, kind: string) => assert.rejects(run, (error: any) => error.kind === kind);
const rows = (page: Awaited<ReturnType<Phone["page"]>>) => blocksOf(page, "row");
const titles = (page: Awaited<ReturnType<Phone["page"]>>) => rows(page).map((row) => row.title);
const pathOf = (block: { open?: unknown }) => (block.open as { path: string }).path;
// a folder's short name in a link: the first 16 hex of the sha256 of its path inside the shelf
const f = (...dir: string[]) => `f/${createHash("sha256").update(dir.join("/")).digest("hex").slice(0, 16)}`;
const pictureOf = (block: { lead?: unknown }) => (block.lead as { picture?: FileRef } | undefined)?.picture;

test("the sidecars and the litter never show, on any shelf, in any count", async () => {
  const words = [...wordsOf(await os.page("projects", { path: SHOP })), ...wordsOf(await os.page("projects", { path: `${SHOP}/files/docs` })),
    ...wordsOf(await os.page("projects", { path: FILES })), ...wordsOf(await os.page("projects", { path: FILES, q: "o" })),
    ...wordsOf(await os.page("projects", { path: `${FILES}/kind/doc` }))];
  assert.ok(words.length > 20);
  for (const word of words) assert.doesNotMatch(word, /\.prov|prov\.yml|DS_Store|Thumbs|desktop\.ini|^\._/i, word);
  const docs = await os.page("projects", { path: `${SHOP}/files/docs` });
  assert.deepEqual([docs.sub, rows(docs).length], ["Corner Print Shop · 1 file", 1]);
});

test("the project's page counts every file it shows, and its newest files come from every shelf, with small versions", async () => {
  const page = await os.page("projects", { path: SHOP });
  const files = (blocksOf(page, "stats")[0]?.items ?? []).find((item) => item.label === "Files");
  assert.equal(files?.value, "10", "1 doc, 8 other files, 1 picture; no sidecar, no litter");
  const recent = rows(page).filter((row) => row.open && "file" in row.open);
  assert.deepEqual(recent.map((row) => row.title).length, 6);
  assert.equal(recent[0].sub, "31 bytes");
  assert.deepEqual(recent.map((row) => row.lead && ("tag" in row.lead ? row.lead.tag : "picture")),
    ["Note", "File", ffmpeg ? "picture" : "Video", ffmpeg ? "picture" : "Video", "picture", "picture"]);
  assert.match(recent[2].sub!, /^Shorts and Flyers \/ Shorts · /);
  assert.deepEqual(rows(page).filter((row) => row.open && "path" in row.open && pathOf(row).includes("/files/")).map((row) => [row.title, row.value]),
    [["Docs", "1"], ["Pictures and media", "1"], ["Other files", "8"]]);
});

test("a shelf shows its folders first, each with what it holds, then the files right in it; a folder opens to the same", async () => {
  const top = await os.page("projects", { path: FILES });
  assert.deepEqual([top.title, top.sub, top.search], ["Other files", "Corner Print Shop · 8 files", { hint: "Find a file" }]);
  assert.deepEqual(blocksOf(top, "section").map((block) => [block.label, block.count]), [["Folders", "1"], ["Files", "1"]]);
  const [folder, zip] = rows(top);
  assert.deepEqual([folder.title, folder.value, folder.lead, pathOf(folder)], ["Shorts and Flyers", "7 files", undefined, `${FILES}/${f("Shorts and Flyers")}`]);
  assert.deepEqual([zip.lead, zip.sub], [{ tag: "File" }, "3.9 KB"]);
  assert.deepEqual(top.tabs, [
    { label: "All", path: FILES, on: true, count: 8 }, { label: "Videos", path: `${FILES}/kind/video`, on: false, count: 2 },
    { label: "Pictures", path: `${FILES}/kind/picture`, on: false, count: 3 }, { label: "Audio", path: `${FILES}/kind/audio`, on: false, count: 1 },
    { label: "Docs", path: `${FILES}/kind/doc`, on: false, count: 1 }]);

  const inside = await os.page("projects", { path: pathOf(folder) });
  assert.deepEqual([inside.title, inside.sub, inside.search], ["Shorts and Flyers", "Corner Print Shop · Shorts and Flyers · 7 files", { hint: "Find a file in this folder" }]);
  assert.deepEqual(titles(inside).slice(0, 2), ["Flyers", "Shorts"]);
  assert.deepEqual(rows(inside).slice(0, 2).map((row) => row.value), ["3 files", "2 files"]);
  assert.deepEqual(rows(inside).slice(2).map((row) => row.sub), ["17 bytes", "2.9 KB"], "the brief and the jingle, right in it");
  assert.equal(inside.tabs![1].path, `${FILES}/kind/video/${f("Shorts and Flyers")}`, "a tab keeps the folder");

  const shorts = await os.page("projects", { path: pathOf(rows(inside)[1]) });
  assert.deepEqual([shorts.title, shorts.sub], ["Shorts", "Corner Print Shop · Shorts and Flyers / Shorts · 2 files"]);
  assert.deepEqual(rows(shorts).map((row) => row.sub!.replace(/ · .*/, "")).length, 2);
  for (const row of rows(shorts)) assert.ok(ffmpeg ? pictureOf(row) : (row.lead as { tag: string }).tag === "Video");
});

test("a tab finds one sort of file however deep, and Pictures is a grid of small versions", async () => {
  const videos = await os.page("projects", { path: `${FILES}/kind/video` });
  assert.deepEqual([videos.title, blocksOf(videos, "section")], ["Other files", [{ kind: "section", label: "Videos", count: "2" }]]);
  assert.deepEqual(rows(videos).map((row) => row.sub!.replace(/ · .*/, "")), ["Shorts and Flyers / Shorts", "Shorts and Flyers / Shorts"]);
  assert.equal(videos.tabs!.find((tab) => tab.on)!.label, "Videos");

  const pictures = await os.page("projects", { path: `${FILES}/kind/picture` });
  const [grid] = blocksOf(pictures, "pictures") as Extract<PageBlock, { kind: "pictures" }>[];
  assert.equal(grid.items.length, 2, "the two flyers; the drawing is a row");
  for (const item of grid.items) assert.deepEqual([item.file.kind, item.thumb?.mime], ["picture", "image/webp"]);
  assert.deepEqual(rows(pictures).map((row) => row.lead), [{ tag: "Pic" }]);
  const thumb = await os.call("files.open", { ref: grid.items[0].thumb!.ref });
  assert.ok(thumb.ok && thumb.r.view.as === "media");
  assert.equal((await os.pull((thumb.r.view as { transfer: string }).transfer)).subarray(8, 12).toString(), "WEBP");

  const audio = await os.page("projects", { path: `${FILES}/kind/audio/${f("Shorts and Flyers", "Flyers")}` });
  assert.deepEqual([rows(audio).length, audio.empty], [0, "No audio here."]);
});

test("the search looks through the shelf or folder it is in, by file name and folder", async () => {
  const found = await os.page("projects", { path: FILES, q: "FLYER" });
  assert.deepEqual(blocksOf(found, "section").map((block) => [block.label, block.count]), [["Found", "8"]], "every file under Shorts and Flyers, and the zip");
  const only = await os.page("projects", { path: FILES, q: "flyer-0" });
  assert.deepEqual(rows(only).map((row) => row.sub!.replace(/ · .*/, "")), ["Shorts and Flyers / Flyers", "Shorts and Flyers / Flyers"]);
  const inShorts = await os.page("projects", { path: `${FILES}/${f("Shorts and Flyers", "Shorts")}`, q: "flyer-0" });
  assert.deepEqual([rows(inShorts).length, inShorts.empty], [0, "No file matches that."]);
  const both = await os.page("projects", { path: `${FILES}/kind/video`, q: "02" });
  assert.equal(rows(both).length, 1);
});

test("a shelf or folder that isn't one is refused, and a path is never read from the disk", async () => {
  const known = f("Shorts and Flyers");
  for (const path of [`${FILES}/f/..`, `${FILES}/f/%2E%2E`, `${FILES}/f/..%2F..%2FDocs`, `${FILES}/f/Shorts%20and%20Flyers`, `${FILES}/f/%00`,
    `${FILES}/${known}/..`, `${FILES}/${known}/Shorts`, `${FILES}/${known}%00`, `${FILES}/${known.toUpperCase()}`, `${FILES}/${known.slice(0, -1)}`,
    `${FILES}/f/${"0".repeat(16)}`, `${FILES}/f/${"0".repeat(64)}`, `${FILES}/${f("No such folder")}`, `${FILES}/${f("Shorts and Flyers", "..")}`,
    `${FILES}/${f("..", "Docs")}`, `${FILES}/${f("Shorts and Flyers", "Shorts", "short-01.mp4")}`, `${FILES}/f`, `${FILES}/f/`,
    // (the old way of naming a folder, by its names, is no longer a link at all)
    `${FILES}/dir/Shorts%20and%20Flyers`, `${FILES}/dir/Shorts%20and%20Flyers/Shorts`, `${FILES}/dir/..`,
    `${FILES}/kind/bogus`, `${FILES}/kind/all`, `${FILES}/kind`, `${FILES}/extra`, `${FILES}/${known}/kind/video`,
    `${SHOP}/files/nope`, `${SHOP}/files/..`, `${SHOP}/files/%2E%2E/dir/Docs`, `${SHOP}/jot/x/y`, `${SHOP}/notes/x`]) {
    await refused(os.page("projects", { path }), "not-found");
  }
  // a folder of another shelf is not a folder of this one
  await refused(os.page("projects", { path: `${SHOP}/files/docs/${known}` }), "not-found");
});

test("a video plays by random-access reads of the same checked transfer, and nothing else may read it", async () => {
  const videos = await os.page("projects", { path: `${FILES}/kind/video` });
  const ref = (rows(videos)[0].open as { file: string }).file;
  const opened = await os.call("files.open", { ref });
  assert.ok(opened.ok && opened.r.view.as === "media");
  const view = opened.r.view as { mime: string; transfer: string }, bytes = readFileSync(join(shop, "Files", "Shorts and Flyers", "Shorts", "short-01.mp4"));
  assert.deepEqual([view.mime, opened.r.file.size, opened.r.stream], ["video/mp4", bytes.length, undefined]);

  const read = async (offset: number, length: number) => {
    const frame = await os.rangeFrame(view.transfer, offset, length);
    assert.equal(frame.error, undefined, JSON.stringify(frame.error));
    return { data: Buffer.from(frame.data, "base64"), total: frame.total, last: frame.last };
  };
  assert.deepEqual(await read(0, 100), { data: bytes.subarray(0, 100), total: bytes.length, last: false });
  assert.deepEqual(await read(1000, 500), { data: bytes.subarray(1000, 1500), total: bytes.length, last: false });
  assert.deepEqual(await read(bytes.length - 20, 4096), { data: bytes.subarray(-20), total: bytes.length, last: true });
  assert.deepEqual(await read(bytes.length + 1, 10), { data: Buffer.alloc(0), total: bytes.length, last: true });

  for (const [offset, length] of [[0, 0], [-1, 10], [0, 1024 * 1024 + 1], [0.5, 10]])
    assert.equal((await os.rangeFrame(view.transfer, offset, length)).error.kind, "failed");
  const other = await os.another("Second phone");
  assert.equal((await other.rangeFrame(view.transfer, 0, 10)).error.kind, "not-found");
  assert.ok(["removed", "not-paired"].includes((await os.rangeFrame(view.transfer, 0, 10, "not-a-paired-phone")).error.kind));
  await os.feature("files", false);
  try { assert.equal((await os.rangeFrame(view.transfer, 0, 10)).error.kind, "off"); }
  finally { await os.feature("files", true); }

  // the video is replaced: the transfer ends, for good
  const path = join(shop, "Files", "Shorts and Flyers", "Shorts", "short-01.mp4");
  writeFileSync(path, Buffer.concat([bytes, Buffer.from("more")]));
  assert.match((await os.rangeFrame(view.transfer, 0, 10)).error.say, /changed while it was being sent/);
  assert.equal((await os.rangeFrame(view.transfer, 0, 10)).error.kind, "not-found");
});

test("a folder six deep with long names is a short link, opens to the same folder, and a forged one is refused", async () => {
  const top = "p/deep-archive/files/files";
  // (named the old way, by every folder's name, the link would be too long for the app, which drops it)
  assert.ok(`${top}/dir/${DEEP.map(encodeURIComponent).join("/")}`.length > 300);
  let page = await os.page("projects", { path: top });
  for (const [depth, name] of DEEP.entries()) {
    const folder = rows(page).find((row) => !row.open || !("path" in row.open) ? false : name.startsWith(row.title.replace(/…$/, "")))!;
    assert.ok(folder, `folder ${depth + 1} is offered`);
    const path = pathOf(folder);
    assert.ok(path.length < 80, `${path} (${path.length})`);
    assert.equal(path, `${top}/${f(...DEEP.slice(0, depth + 1))}`);
    page = await os.page("projects", { path });
    assert.ok(page.tabs!.every((tab) => tab.path.length < 120), "its tabs keep it short too");
  }
  assert.ok(DEEP[5].startsWith(page.title.replace(/…$/, "")), page.title);
  assert.deepEqual(titles(page), ["final cut notes"]);
  assert.match(page.sub!, /^Deep Archive · 2026 Spring Campaign/);
  const halfway = await os.page("projects", { path: `${top}/${f(...DEEP.slice(0, 3))}` });
  assert.deepEqual([titles(halfway).length, titles(halfway)[1]], [2, "halfway"]);
  for (const path of [`${top}/${f(...DEEP.slice(0, 5), "Not a folder here")}`, `${top}/${f(...DEEP, "final cut notes.md")}`, `${top}/${f(...DEEP.slice(1))}`,
    `${top}/${f(...DEEP.slice(0, 2), "..", DEEP[1])}`, `${top}/f/${"f".repeat(16)}`, `${top}/f/${"a".repeat(17)}`, `${SHOP}/files/files/${f(...DEEP.slice(0, 2))}`])
    await refused(os.page("projects", { path }), "not-found");
});

test("file names on a project's page and a shelf are never sent once Files is switched off before the page is pulled", async () => {
  // (both pages read once, so the walk is done and the pages show files)
  assert.ok(wordsOf(await os.page("projects", { path: SHOP })).includes("Other files"));
  assert.ok(rows(await os.page("projects", { path: FILES })).length > 0);
  const transfers = [];
  for (const path of [SHOP, FILES, `${FILES}/kind/video`, `${FILES}/${f("Shorts and Flyers")}`]) {
    const res = await os.call("os.page", { area: "projects", path });
    assert.ok(res.ok, path);
    transfers.push((res.r as { transfer: string }).transfer);
  }
  await os.feature("files", false);
  try { for (const transfer of transfers) await refused(os.pull(transfer), "off"); }
  finally { await os.feature("files", true); }
});
