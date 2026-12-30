import assert from "node:assert/strict";
import { mkdirSync, readdirSync, readFileSync, renameSync, symlinkSync, truncateSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { drawObject, PDFDocument, popGraphicsState, pushGraphicsState, rgb, scale, StandardFonts } from "@cantoo/pdf-lib";
import sharp from "sharp";
import type { PageCan } from "../server/app-line/protocol/messages.ts";
import { blocksOf, phone } from "./phone-pages/demo.ts";

const project = "p/harbor";
const docs = project + "/files/docs";
const choices: PageCan[] = ["choose", "icons"];
const capabilities: PageCan[] = [...choices, "docpics"];
const contents = "Title & rubric\n<image href='https://example.invalid/image.png'/>\n";

test("project icons and pictures are owner actions and pieces each app opts in to", async () => {
  const os = await phone({
    config(cfg, box) { cfg.projects = { roots: [{ path: join(box.dir, "work"), kind: "mine" }] }; },
    seed(box) {
      const dir = join(box.dir, "work", "Harbor");
      mkdirSync(join(dir, "Docs", "Paperwork"), { recursive: true });
      mkdirSync(join(dir, "Web"));
      mkdirSync(join(dir, "Files"));
      writeFileSync(join(dir, "Docs", "Title.md"), contents);
      writeFileSync(join(dir, "Docs", "Agenda <draft> & notes.txt"), "Agenda for the meeting\n");
      writeFileSync(join(dir, "Docs", "Report.pdf"), "%PDF-1.4 example\n");
      writeFileSync(join(dir, "Docs", "Installer.dmg"), "Example bytes");
      writeFileSync(join(dir, "Docs", "Paperwork", "Prices.csv"), "Item,Price\nBread,4\n");
      writeFileSync(join(dir, "Web", "draft.htm"), "<head><script>hidden</script></head><p>Harbor & Coast</p>");
      writeFileSync(join(dir, "Docs", "Web copy.txt"), "Harbor & Coast");
      writeFileSync(join(dir, "Docs", "Broken.txt"), Buffer.from([0xff, 0x01]));
      const huge = join(dir, "Docs", "Huge.txt");
      writeFileSync(huge, "Nothing fits on one line");
      truncateSync(huge, 50 * 1024 * 1024);
      writeFileSync(join(box.dir, "outside.txt"), "Outside the project\n");
      symlinkSync(join(box.dir, "outside.txt"), join(dir, "Docs", "Escaped.txt"));
      for (let i = 0; i <= 800; i++) {
        const folder = join(dir, "Files", `Box ${i}`);
        mkdirSync(folder);
        writeFileSync(join(folder, "List.txt"), "Stock\n");
      }
    },
  });
  try {
    const on = (path = docs, can = capabilities) => os.page("projects", { path, can });
    const named = (page: Awaited<ReturnType<typeof on>>, title: string) => {
      const got = blocksOf(page, "row").find((row) => row.title === title);
      assert.ok(got, title);
      return got;
    };
    const baseline = await os.page("projects", { path: docs });
    const page = await on(), file = named(page, "Title"), folder = named(page, "Paperwork");
    assert.deepEqual(named(baseline, "Title").lead, { tag: "Note" });
    assert.equal(named(baseline, "Title").id, undefined);
    assert.ok(file.lead && "picture" in file.lead && file.open && "file" in file.open);
    assert.deepEqual([file.lead.picture.kind, file.lead.picture.fileName], ["note", "Title.md"]);
    assert.notEqual(file.lead.picture.ref, file.open.file);
    assert.deepEqual(named(page, "Installer").lead, { tag: "dmg" });
    assert.deepEqual(named(baseline, "Installer").lead, { tag: "File" });
    assert.deepEqual(named(baseline, "Report").lead, { tag: "PDF" });
    assert.deepEqual(folder.lead, { tag: "Folder" });
    assert.equal(blocksOf(page, "row").some((row) => row.title === "Escaped"), false);
    assert.ok(named(page, "Agenda <draft> & notes"));

    const picker = file.actions?.[0];
    assert.equal(picker?.id, "icon");
    assert.equal(picker?.choose?.value, "");
    assert.equal(picker?.choose?.options.length, 19);
    assert.deepEqual(picker?.choose?.options[0], { value: "", label: "Preview" });
    assert.deepEqual(picker?.choose?.options.find(({ value }) => value === "star"), { value: "star", label: "Star", icon: "star" });
    assert.deepEqual(folder.actions, file.actions);

    const press = (id: string, row: string, text: string, can = capabilities, path = docs) =>
      os.page("projects", { path, can, act: { id, row, text } });
    const denied = { kind: "failed", message: /button is out of date|changed since you opened/ };
    await assert.rejects(press("icon", file.id!, "star", ["icons"]), denied);
    await assert.rejects(press("icon", "/outside.txt", "star"), denied);
    await assert.rejects(press("icon", file.id!, "toString"), { kind: "failed", message: "Pick one of the icons or choose Preview." });
    await assert.rejects(press("rename", file.id!, "New title"), denied);
    await assert.rejects(press("icon", file.id!, "star", capabilities, project + "/share"), denied);
    await assert.rejects(press("icon", file.id!, "star", capabilities, "c/harbor/files"), { kind: "not-found" });

    const [setFile, setFolder] = await Promise.all([press("icon", file.id!, "star"), press("icon", folder.id!, "folder")]);
    assert.equal(setFile.say, "Icon saved.");
    assert.equal(setFolder.say, "Icon saved.");
    const withPicks = await on();
    assert.equal(named(withPicks, "Title").icon, "star");
    assert.equal(named(withPicks, "Paperwork").icon, "folder");
    assert.equal(named(withPicks, "Title").actions![0].choose?.value, "star");
    assert.equal(named(await on(docs, ["choose"]), "Title").icon, undefined);
    const iconOnly = named(await on(docs, ["icons"]), "Title");
    assert.equal(iconOnly.icon, "star");
    assert.equal(iconOnly.actions, undefined);
    assert.equal(iconOnly.id, undefined);
    assert.deepEqual(await os.page("projects", { path: docs }), baseline);
    const otherFiles = project + "/files/files";
    const laterPage = await os.page("projects", { path: otherFiles, can: choices, cursor: "800" });
    const lastFolder = named(laterPage, "Box 800");
    assert.equal((await press("icon", lastFolder.id!, "flag", choices, otherFiles)).say, "Icon saved.");

    async function preview(page: Awaited<ReturnType<typeof on>>, title: string) {
      const lead = named(page, title).lead;
      assert.ok(lead && "picture" in lead);
      const opened = await os.open(lead.picture);
      assert.ok(opened.ok && opened.r.view.as === "media" && opened.r.view.mime === "image/webp");
      const bytes = await os.pull(opened.r.view.transfer);
      const output = await sharp(bytes).metadata();
      assert.equal(output.format, "webp");
      assert.equal(output.width, 480);
      assert.ok(output.height > output.width!);
      return bytes;
    }
    const note = await preview(page, "Title");
    assert.deepEqual(await preview(page, "Title"), note);
    const web = await on(project + "/files/web", ["docpics"]);
    assert.deepEqual(await preview(web, "draft"), await preview(page, "Web copy"));
    const folderLink = folder.open;
    assert.ok(folderLink && "path" in folderLink);
    await preview(await on(folderLink.path), "Prices");
    for (const title of ["Broken", "Huge", ...(process.platform === "linux" ? ["Report"] : [])]) {
      const lead = named(page, title).lead;
      assert.ok(lead && "picture" in lead);
      const bad = await os.open(lead.picture);
      assert.equal(bad.ok, false);
      assert.deepEqual(bad.error, { kind: "not-found", say: "That document has no picture to show." });
    }

    await os.restart();
    const restarted = await on();
    assert.equal(named(restarted, "Title").icon, "star");
    assert.equal(named(restarted, "Paperwork").icon, "folder");
    const cleared = await press("icon", file.id!, "");
    assert.equal(cleared.say, "Preview restored.");
    const current = named(cleared, "Title");
    assert.equal(current.icon, undefined);
    assert.equal(current.actions![0].choose?.value, "");
    assert.ok(current.lead && "picture" in current.lead);

    const abs = join(os.box.dir, "work", "Harbor", "Docs", "Title.md");
    assert.equal(readFileSync(abs, "utf8"), contents);
    renameSync(abs, abs + ".original");
    symlinkSync(join(os.box.dir, "outside.txt"), abs);
    const escaped = await os.open(current.lead.picture);
    assert.ok(!escaped.ok && escaped.error.kind === "not-found");
    await assert.rejects(press("icon", file.id!, "heart"), denied);

    const iconDir = join(os.box.dir, "data", "app-line", "project-icons");
    const iconStore = join(iconDir, readdirSync(iconDir)[0]);
    const full = Object.fromEntries(Array.from({ length: 19_999 }, (_, i) => ["icon-" + i.toString(16).padStart(64, "0"), "star"]));
    full[folder.id!] = "folder";
    writeFileSync(iconStore, JSON.stringify(full));
    const webCopy = named(await on(), "Web copy");
    await assert.rejects(press("icon", webCopy.id!, "heart"), { kind: "failed", message: /too many saved icons/ });
    assert.equal(named(await press("icon", folder.id!, "flag"), "Paperwork").icon, "flag");
    await press("icon", folder.id!, "");
    assert.equal(named(await press("icon", webCopy.id!, "heart"), "Web copy").icon, "heart");

    truncateSync(iconStore, 3 * 1024 * 1024);
    const oversized = named(await on(), "Web copy");
    assert.equal(oversized.actions, undefined);
    assert.ok(oversized.lead && "picture" in oversized.lead);
  } finally { await os.stop(); }
});

async function examplePdf(color: ReturnType<typeof rgb>, size: [number, number] = [600, 800], pages = 1, password?: string) {
  const pdf = await PDFDocument.create();
  const font = await pdf.embedFont(StandardFonts.Helvetica);
  for (let n = 0; n < pages; n++) {
    const page = pdf.addPage(n === 0 ? size : [800, 600]);
    page.drawRectangle({ width: page.getWidth(), height: page.getHeight(), color: n === 0 ? color : rgb(0, 0, 1) });
    page.drawText(`Sheet ${n + 1}`, { x: 40, y: page.getHeight() - 40, size: 20, font });
  }
  if (password !== undefined) pdf.encrypt({ userPassword: password, ownerPassword: "sample owner" });
  return pdf.save();
}

async function scannedPdf() {
  const pdf = await PDFDocument.create(), page = pdf.addPage([320, 320]);
  // Group 4 fax data for a 32×32 white bitmap with a 16×16 black square in the middle.
  const data = Buffer.from("JqDV//yLV//////////j//wAQAQ=", "base64");
  const image = pdf.context.register(pdf.context.stream(data, {
    Type: "XObject", Subtype: "Image", Width: 32, Height: 32, ColorSpace: "DeviceGray", BitsPerComponent: 1,
    Filter: "CCITTFaxDecode", DecodeParms: { K: -1, Columns: 32, Rows: 32, BlackIs1: true },
  }));
  page.pushOperators(pushGraphicsState(), scale(320, 320), drawObject(page.node.newXObject("Scan", image)), popGraphicsState());
  return pdf.save();
}

test("project PDFs give docpics phones a small picture of page one, or fall back to the file badge", {
  skip: process.platform !== "linux" && "PDF preview uses the Linux memory limiter",
}, async (t) => {
  const red = rgb(1, 0, 0), green = rgb(0, 1, 0);
  const [before, after] = await Promise.all([examplePdf(red), examplePdf(green)]);
  // Edit the very same file to the same length, so its inode and size are no help with spotting the change.
  const sameLength = (data: Uint8Array) => {
    const bytes = Buffer.alloc(Math.max(before.length, after.length) + 1, 10);
    bytes.set(data);
    return bytes;
  };
  const folder = (dir: string) => join(dir, "work", "Harbor", "Docs");
  const os = await phone({
    config(cfg, box) { cfg.projects = { roots: [{ path: join(box.dir, "work"), kind: "mine" }] }; },
    async seed(box) {
      const dir = folder(box.dir);
      mkdirSync(dir, { recursive: true });
      writeFileSync(join(dir, "One.pdf"), sameLength(before));
      writeFileSync(join(dir, "Many.pdf"), await examplePdf(red, [600, 800], 30));
      writeFileSync(join(dir, "Tall.pdf"), await examplePdf(red, [10_000, 100_000]));
      writeFileSync(join(dir, "Scan.pdf"), await scannedPdf());
      writeFileSync(join(dir, "Encrypted.pdf"), await examplePdf(red, [600, 800], 1, "example password"));
      writeFileSync(join(dir, "Empty Password.pdf"), await examplePdf(red, [600, 800], 1, ""));
      writeFileSync(join(dir, "Oversized.pdf"), Buffer.alloc(0));
      truncateSync(join(dir, "Oversized.pdf"), 50 * 1024 * 1024 + 1); // A sparse file. The preview must skip it by size.
      writeFileSync(join(dir, "Modern Word.docx"), "A Word file badge");
      writeFileSync(join(dir, "Old Word.doc"), "An older Word file badge");
    },
  });
  t.after(os.stop);
  const page = async (can: PageCan[] = capabilities) => blocksOf(await os.page("projects", { path: docs, can }), "row");
  const rows = await page();
  function row(title: string, from = rows) {
    const found = from.find((entry) => entry.title === title);
    assert.ok(found, title);
    return found;
  }
  function picture(title: string, from = rows) {
    const { lead, open } = row(title, from);
    assert.ok(lead && "picture" in lead && open && "file" in open, title);
    assert.equal(lead.picture.kind, "pdf");
    assert.notEqual(lead.picture.ref, open.file);
    return lead.picture;
  }
  async function draw(title: string, from = rows) {
    const opened = await os.open(picture(title, from));
    assert.ok(opened.ok && opened.r.view.as === "media" && opened.r.view.mime === "image/webp");
    return os.pull(opened.r.view.transfer);
  }
  async function shape(bytes: Buffer) {
    const image = await sharp(bytes).metadata();
    assert.equal(image.format, "webp");
    assert.ok(image.width <= 2400 && Math.max(image.width, image.height) <= 4096 && image.width * image.height <= 12_000_000);
    return [image.width, image.height];
  }
  let one: Buffer;
  await t.test("two cold previews can draw at once and only docpics phones get preview refs", async () => {
    assert.deepEqual(row("One", await page([])).lead, { tag: "PDF" });
    const [first, many] = await Promise.all([draw("One"), draw("Many")]);
    one = first;
    assert.deepEqual(await shape(one), [480, 640]);
    assert.deepEqual(many, one, "a 30-page file draws the same picture as its first page alone");
  });
  await t.test("a huge page box still yields a bounded preview", async () => {
    assert.deepEqual(await shape(await draw("Tall")), [409, 4096]);
  });
  await t.test("a scanned page's fax-compressed image actually appears", async () => {
    const { data, info } = await sharp(await draw("Scan")).raw().toBuffer({ resolveWithObject: true });
    const center = (160 * info.width + 160) * info.channels;
    assert.ok(data[center] < 40 && data[0] > 215, `black center and white corner, got ${data[center]} and ${data[0]}`);
  });
  await t.test("encrypted files, including one with an empty user password, give no preview", async () => {
    for (const title of ["Encrypted", "Empty Password"]) {
      const opened = await os.open(picture(title));
      assert.ok(!opened.ok);
      assert.deepEqual(opened.error, { kind: "not-found", say: "That document has no picture to show." });
    }
  });
  await t.test("oversized PDFs and both Word formats keep their file badges", () => {
    for (const [title, tag] of [["Oversized", "pdf"], ["Modern Word", "docx"], ["Old Word", "doc"]]) {
      assert.deepEqual(row(title).lead, { tag });
    }
  });
  await t.test("an in-place change gives the file a fresh picture", async () => {
    assert.deepEqual(await draw("One"), one);
    const prior = picture("One");
    writeFileSync(join(folder(os.box.dir), "One.pdf"), sameLength(after));
    const fresh = await page();
    assert.notEqual(picture("One", fresh).ref, prior.ref);
    assert.equal((await os.open(prior)).ok, false);
    const updated = await draw("One", fresh);
    assert.deepEqual(await shape(updated), [480, 640]);
    assert.notDeepEqual(updated, one);
  });
});
