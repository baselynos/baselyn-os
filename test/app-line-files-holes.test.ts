// The ways a phone could be shown or handed a file it should never get, each through a paired test phone against a
// throwaway OS: what the Files page lists, what a tap opens, what a download sends after the file was swapped, and a
// file an area offered after that area was switched off. (The fence's own rules, one by one: app-line-fence.test.ts.)
import assert from "node:assert/strict";
import { PDFDocument } from "@cantoo/pdf-lib";
import { linkSync, mkdirSync, renameSync, symlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { after, before, test } from "node:test";
import { blocksOf, phone, type Phone } from "./phone-pages/demo.ts";
import { demo as office } from "./phone-pages/office.ts";

const BIG = 200_000; // more than one part of a download
let os: Phone, shop: string, outside: string, plan: Buffer;
before(async () => {
  const made = await PDFDocument.create(); made.addPage([300, 200]); made.addPage([300, 200]); plan = Buffer.from(await made.save());
  os = await phone({
    config(cfg, box) {
      office.config!(cfg, box);
      cfg.workspaces.push({ name: "Inside a vault", path: join(box.dir, "notes", "inside") });
      cfg.finance = { ...cfg.finance, invoiceDir: join(box.dir, "shop", "Money", "Invoices") };
    },
    seed(box) {
      office.seed!(box);
      shop = join(box.dir, "shop"); outside = join(box.dir, "outside");
      const put = (path: string, words: string | Buffer = "sample\n") => { mkdirSync(join(path, ".."), { recursive: true }); writeFileSync(path, words); };
      put(join(shop, "Big export.bin"), Buffer.alloc(BIG, "ordinary "));
      put(join(shop, ".private-notes.md"), "a dot file\n");
      put(join(shop, "Plan.pdf"), plan);
      put(join(shop, "Money", "Invoices", "INV-2026-001.pdf"), "%PDF-1.4 made-up\n");
      put(join(outside, "Outside.bin"), Buffer.alloc(BIG, "PRIVATE! "));
      put(join(outside, "Folder", "Also outside.md"));
      symlinkSync(join(shop, ".private-notes.md"), join(shop, "Visible alias.md"));
      symlinkSync(join(shop, "Order sheet.csv"), join(shop, "Alias of the sheet.csv"));
      linkSync(join(outside, "Outside.bin"), join(shop, "Second name.bin"));
      put(join(box.dir, "notes", ".obsidian", "app.json"), "{}\n");
      put(join(box.dir, "notes", "inside", "Journal.md"), "inside a notes vault\n");
    },
    env: office.env,
  });
});
after(async () => { await os?.stop(); });
const titles = (page: Awaited<ReturnType<Phone["page"]>>) => blocksOf(page, "row").map((row) => row.title);
const refOf = (page: Awaited<ReturnType<Phone["page"]>>, title: string) => (blocksOf(page, "row").find((row) => row.title === title)!.open as { file: string }).file;

test("Files lists no link, no second name of another file, no Finance document and nothing of a workspace that sits in a vault", async () => {
  assert.deepEqual(titles(await os.page("files", { path: "in/0" })), ["Money", "Big export", "Order sheet", "Plan"]);
  assert.deepEqual(titles(await os.page("files", { path: "in/0/Money" })), [], "the folder Finance keeps its invoices in");
  await assert.rejects(os.page("files", { path: "in/0/Money/Invoices" }), (error: any) => error.kind === "not-found");
  for (const q of ["alias", "second", "INV-2026", "private", "journal"]) assert.deepEqual(titles(await os.page("files", { q })), [], q);
  assert.deepEqual((await os.page("files", { path: "in/1" })).blocks, [], "a workspace under a folder that marks itself a vault");
  const found = await os.call("search", { q: "alias second INV journal", in: ["file"] });
  for (const q of ["alias", "second", "INV-2026", "journal"]) {
    const hits = await os.call("search", { q, in: ["file"] });
    assert.deepEqual(hits.ok && [hits.r.hits.length, hits.r.counts.file], [0, 0], `the phone's search: ${q}`);
  }
  assert.ok(found.ok);
});

test("a PDF is handed over as any other file is, so the line can send it down its direct road", async () => {
  const opened = await os.call("files.open", { ref: refOf(await os.page("files", { path: "in/0" }), "Plan") });
  assert.ok(opened.ok && opened.r.view.as === "download", JSON.stringify(opened));
  assert.equal(opened.r.file.size, plan.length);
  assert.equal(opened.r.file.kind, "pdf");
});

test("a download never sends another file's bytes: replaced between two parts, the transfer ends", async () => {
  const ref = refOf(await os.page("files", { path: "in/0" }), "Big export");
  const opened = await os.call("files.open", { ref });
  assert.ok(opened.ok && opened.r.view.as === "download", JSON.stringify(opened));
  const transfer = (opened.r.view as { transfer: string }).transfer;
  const first = await os.part(transfer, 0);
  assert.ok(first.bytes.length > 0 && !first.last && first.bytes.toString().startsWith("ordinary "));
  // the file is swapped for a second name of one outside the workspace, of the very same size
  renameSync(join(shop, "Big export.bin"), join(shop, "Big export.kept"));
  linkSync(join(outside, "Outside.bin"), join(shop, "Big export.bin"));
  await assert.rejects(os.part(transfer, 1), (error: any) => error.kind === "not-found");
  // ... and a tap on the same row's reference no longer opens anything
  assert.equal((await os.call("files.open", { ref })).ok, false);
});

test("a file Office offered from a workspace stops opening when Office is switched off, though Files is still on", async () => {
  const page = await os.page("office", { path: "sheets" }), ref = refOf(page, "Order sheet");
  const opened = await os.call("files.open", { ref });
  assert.ok(opened.ok && opened.r.view.as === "download", JSON.stringify(opened));
  const transfer = (opened.r.view as { transfer: string }).transfer;
  await os.feature("office", false);
  try {
    const shut = await os.call("files.open", { ref });
    assert.deepEqual(shut.ok ? null : shut.error.kind, "off");
    await assert.rejects(os.part(transfer, 0), (error: any) => error.kind === "off");
    assert.equal((await os.page("files", { path: "in/0" })).title, "Shop files", "Files itself is still there");
  } finally { await os.feature("office", true); }
  assert.ok((await os.part(transfer, 0)).bytes.length > 0);
});
