// Spreadsheets in a real browser: the built UI, served by a real OS server on a throwaway config and data folder,
// signed in as the owner, headless Chrome driven over the DevTools protocol (test/cdp.ts). What it guards: the
// toolbar's font and size boxes, the quick formats, and Format Painter as Excel's works (pressed once it paints the
// next cells picked and goes off; double-clicked it stays on until Esc), with a bigger font making its row taller; Excel's
// shortcuts; and Print and PDF (a page break from the rows and columns menu, the page count in Page setup, the PDF
// saved next to the workbook with its chart drawn, Print through it); and the gate review's grid findings (wrapped
// lines, the autofit in the edit's own undo step, a size fitting every row picked).
// `npm test` runs it when Chrome is found and skips it when not.
import { after, before, test } from "node:test";
import assert from "node:assert/strict";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import type { ChildProcess } from "node:child_process";
import { client, sandbox, start, stop, TOKEN, type Box } from "./helpers.ts";
import { findChrome, launch, type Browser, type Page } from "./cdp.ts";
import { fromRows, newBook } from "../src/office/sheet/model.ts";
import { addItem } from "../src/office/sheet/drawing.ts";
import { chartFrom } from "../src/office/sheet/chart.ts";
import { pdfWords } from "./office-sheet-print-oracle.ts";
import * as ops from "../src/office/sheet/ops.ts";
import { writeXlsx } from "../src/office/sheet/io.ts";

const REPO = join(import.meta.dirname, "..");
const FAKE_CLI = resolve(import.meta.dirname, "fixtures/fake-signin-cli.mjs");
const found = findChrome();
const SKIP = "bin" in found ? undefined : `browser tests skipped: ${found.why}`;
let box: Box, srv: ChildProcess, dist = "", chrome: Browser | null = null, page: Page | null = null;

before(async () => {
  if (SKIP) return;
  dist = mkdtempSync(join(tmpdir(), "bwos-dist-"));
  const { build } = await import("vite");
  await build({ root: REPO, configFile: join(REPO, "vite.config.ts"), logLevel: "error", build: { outDir: dist, emptyOutDir: true, copyPublicDir: false } });
  box = await sandbox();
  // A1 bold 14 point Georgia on a fill, the rest plain
  let b = ops.setInputs(newBook(["Sheet1"]), 0, [["Look", "x"], ["1", "2"], ["3", "4"], ["5", "6"], ["7", "8"], ["9", "10"]].flatMap((row, r) => row.map((text, c) => ({ r, c, text }))));
  b = ops.format(b, 0, [{ r1: 0, c1: 0, r2: 0, c2: 0 }], { b: 1, fill: "#FFEE99", font: "Georgia", size: 14 });
  mkdirSync(join(box.library, "Documents"), { recursive: true });
  writeFileSync(join(box.library, "Documents", "paint.xlsx"), await writeXlsx(b));
  // for the shortcuts: two sheets, numbers in A1:A5 and a formula in B1 to fill down beside them
  let k = ops.setInputs(newBook(["One", "Two"]), 0, [...[1, 2, 3, 4, 5].map((n, r) => ({ r, c: 0, text: String(n) })), { r: 0, c: 1, text: "=A1*2" }]);
  k = ops.setInputs(k, 1, [{ r: 0, c: 0, text: "on Two" }]);
  writeFileSync(join(box.library, "Documents", "keys.xlsx"), await writeXlsx(k));
  // for printing: 60 rows and a column chart of the first five
  let pr = fromRows(newBook(["Jobs"]), 0, [["Item", "Qty"], ...Array.from({ length: 59 }, (_, i) => [`Item ${i + 1}`, (i * 7) % 23 + 1])]);
  pr = addItem(pr, 0, { k: "chart", anchor: { k: "two", from: { c: 2, dx: 0, r: 1, dy: 0 }, to: { c: 5, dx: 0, r: 15, dy: 0 } }, chart: chartFrom(pr, 0, { r1: 0, c1: 0, r2: 5, c2: 1 }, "col") }).book;
  writeFileSync(join(box.library, "Documents", "print.xlsx"), await writeXlsx(pr));
  // for the gate review: A1 wrapped over two typed lines, A3 wrapped and empty, nothing below row 3
  let gate = ops.setInputs(newBook(["Sheet1"]), 0, [{ r: 0, c: 0, text: "first line\nsecond line" }, { r: 1, c: 0, text: "x" }]);
  gate = ops.format(gate, 0, [{ r1: 0, c1: 0, r2: 2, c2: 0 }], { wrap: 1 });
  writeFileSync(join(box.library, "Documents", "gate.xlsx"), await writeXlsx(gate));
  // Claude Code and Codex are the sign-in stand-in, answering "signed in" (its folder is empty), so no "… is signed out"
  // notice pops over the toolbar: one took the click meant for the $ button. (Neither the real CLIs, which read as signed
  // out under the throwaway home, nor a path that doesn't exist, which the OS runs and reads as "not logged in".)
  const fakeDir = join(box.dir, "fake-signin");
  mkdirSync(fakeDir);
  srv = await start(box, { BWOS_DIST: dist, BWOS_CLAUDE_BIN: FAKE_CLI, BWOS_CODEX_BIN: FAKE_CLI, FAKE_SIGNIN_DIR: fakeDir, CODEX_HOME: join(box.dir, "no-codex-home") });
  chrome = await launch((found as { bin: string }).bin);
});
after(async () => {
  const failed: unknown[] = [];
  const step = async (f: () => unknown) => { try { await f(); } catch (e) { failed.push(e); } };
  await step(() => page?.close());
  await step(() => chrome?.close());
  await step(async () => {
    if (!srv || srv.exitCode !== null || srv.signalCode !== null) return;
    if (!(await Promise.race([stop(srv).then(() => true), limit(10_000)]))) { srv.kill("SIGKILL"); await Promise.race([new Promise((r) => srv.once("exit", r)), limit(5000)]); }
  });
  const rm = (dir: string) => rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
  await step(() => dist && rm(dist));
  await step(() => box && rm(box.dir));
  if (failed.length) throw new AggregateError(failed, `Cleanup ran every step, and these failed: ${failed.map((e) => (e as Error)?.message ?? String(e)).join("; ")}`);
});
const limit = (ms: number) => new Promise<false>((r) => setTimeout(() => r(false), ms).unref());

const on = () => page!;
const BUSY = 20_000;
const tb = (title: string) => `[...document.querySelectorAll(".sh-toolbar button")].find((b) => b.title.startsWith(${JSON.stringify(title)}))`;
const pressed = (title: string) => on().eval<string | null>(`${tb(title)}?.getAttribute("aria-pressed") ?? null`);
const box1 = (label: string) => `document.querySelector('.sh-pick input[aria-label="${label}"]')`;
const painting = () => on().eval<boolean>(`!!document.querySelector(".sh-root.painting")`);
/** The middle of a cell on screen, from its column's and row's headers. */
async function cellAt(a: string): Promise<[number, number]> {
  const [, col, row] = /^([A-Z]+)(\d+)$/.exec(a)!;
  return on().eval(`(() => { const c = [...document.querySelectorAll(".sh-ch")].find((x) => x.firstChild?.textContent === ${JSON.stringify(col)}).getBoundingClientRect(), r = [...document.querySelectorAll(".sh-rh")].find((x) => x.firstChild?.textContent === ${JSON.stringify(row)}).getBoundingClientRect(); return [c.left + c.width / 2, r.top + r.height / 2]; })()`);
}
const clickCell = async (a: string) => { const p = await cellAt(a); await on().drag(p, p); };

test("no sign-in notice: Claude Code and Codex read as signed in, and nothing slides in over the toolbar", { skip: SKIP, timeout: 60_000 }, async () => {
  const api = client(box);
  const r = await api.get("/os/api/signins?fresh=1"); // the check the Sign-ins loop runs, now
  assert.equal(r.status, 200);
  const states = Object.fromEntries((r.data.items as { id: string; state: string }[]).map((x) => [x.id, x.state]));
  assert.deepEqual([states.claude, states.codex], ["ok", "ok"], JSON.stringify(r.data.items));
  const p = await chrome!.newPage({ width: 1500, height: 900 });
  try {
    await p.cookie({ name: "bwos", value: TOKEN, url: box.base });
    await p.goto(`${box.base}/?view=office`);
    await p.waitFor(`document.querySelector(".titlebar")`, "the OS loaded", BUSY);
    await api.get("/os/api/signins?fresh=1"); // again with the page open: a notice would slide in now
    await new Promise((res) => setTimeout(res, 1500));
    assert.deepEqual(await p.eval<string[]>(`[...document.querySelectorAll(".nb-banner")].map((b) => b.innerText).filter((t) => /signed out/i.test(t))`), []);
    assert.deepEqual(JSON.stringify((await api.get("/os/api/notify?limit=100")).data).match(/[^"]*signed out[^"]*/gi) ?? [], []);
  } finally { await p.close(); }
});

test("the font and size boxes, the quick formats, and Format Painter once and kept on, as in Excel", { skip: SKIP, timeout: 120_000 }, async () => {
  page = await chrome!.newPage({ width: 1500, height: 900 });
  await page.cookie({ name: "bwos", value: TOKEN, url: box.base });
  await page.goto(`${box.base}/?view=office`);
  await on().eval(`fetch("/os/api/office/open?loc=" + encodeURIComponent("l/Documents/paint.xlsx")).then((r) => r.status)`);
  await page.goto(`${box.base}/?view=office`);
  const entry = `[...document.querySelectorAll("button")].find((b) => b.textContent.includes("paint.xlsx"))`;
  await on().waitFor(entry, "the workbook in Recent", BUSY);
  await on().click(entry, "the workbook");
  await on().waitFor(`${box1("Font")} && document.querySelector(".sh-ch")`, "the grid and the font box", BUSY);
  // A1's font, as the boxes show it
  await clickCell("A1");
  await on().waitValue(`${box1("Font")}.value + " " + ${box1("Font size")}.value`, "Georgia 14", "A1's font and size");
  assert.equal(await pressed("Bold"), "true");
  // Format Painter pressed once: the next cell picked takes A1's look, and it goes off
  await on().mouse(tb("Format Painter"), "Format Painter");
  assert.equal(await painting(), true, "on after one click");
  await clickCell("B3");
  await on().waitValue(`${box1("Font")}.value + " " + ${box1("Font size")}.value`, "Georgia 14", "B3 painted with A1's font");
  assert.deepEqual([await pressed("Bold"), await painting()], ["true", false], "B3 is bold, and the painter went off");
  // double-clicked: it paints B5 and B6, and stays on until Esc
  await clickCell("A1");
  await on().eval(`(() => { const b = ${tb("Format Painter")}; b.dispatchEvent(new MouseEvent("click", { bubbles: true, detail: 1 })); b.dispatchEvent(new MouseEvent("click", { bubbles: true, detail: 2 })); })()`);
  await clickCell("B5");
  await clickCell("B6");
  assert.equal(await painting(), true, "still on after two paints");
  await on().press("Escape");
  await on().waitFor(`!document.querySelector(".sh-root.painting")`, "Esc to turn it off", BUSY);
  assert.equal(await pressed("Bold"), "true", "B6 painted");
  // a bigger size typed in: the row gets taller (it wasn't sized by hand)
  const tall = () => on().eval<number>(`[...document.querySelectorAll(".sh-rh")].find((x) => x.firstChild?.textContent === "6").getBoundingClientRect().height`);
  const was = await tall();
  await on().fill(box1("Font size"), "24", "the size box");
  await on().press("Enter");
  await on().waitValue(`${box1("Font size")}.value`, "24", "the size box showing 24");
  assert.ok((await tall()) > was + 10, `row 6 taller for 24 points (${was} px before)`);
  // a font picked by typing; the quick formats
  await on().fill(box1("Font"), "Courier New", "the font box");
  await on().press("Enter");
  await on().waitValue(`${box1("Font")}.value`, "Courier New", "the font box showing Courier New");
  await clickCell("A3");
  await on().mouse(tb("Accounting format"), "the $ button");
  await on().waitValue(`${tb("Accounting format")}.getAttribute("aria-pressed")`, "true", "A3 in the accounting format");
  await on().mouse(tb("Percent style"), "the % button");
  await on().waitValue(`${tb("Percent style")}.getAttribute("aria-pressed")`, "true", "A3 as a percent");
  assert.deepEqual(page!.errors.splice(0), [], "no errors in the page");
});

/** A key as the keyboard sends it to what has the focus, with Ctrl, Shift or ⌘ held (the page's own keydown handlers
 *  read it as they read a real one). */
const key = (k: string, o: { ctrl?: boolean; shift?: boolean; meta?: boolean; code?: string } = {}) => on().eval(`document.activeElement.dispatchEvent(new KeyboardEvent("keydown", { key: ${JSON.stringify(k)}, code: ${JSON.stringify(o.code ?? "")}, ctrlKey: ${!!o.ctrl}, shiftKey: ${!!o.shift}, metaKey: ${!!o.meta}, bubbles: true, cancelable: true }))`);
const bar = () => on().eval<string>(`document.querySelector(".sh-fx-input").value`);
const editor = () => on().eval<string | null>(`document.querySelector(".sh-editor")?.value ?? null`);

test("Excel's shortcuts: Ctrl+Space and Shift+Space, Ctrl+PgDn and PgUp, the fill handle double-clicked, F4, Ctrl+Enter, Ctrl+;, Ctrl+−", { skip: SKIP, timeout: 120_000 }, async () => {
  page = await chrome!.newPage({ width: 1500, height: 900 });
  await page.cookie({ name: "bwos", value: TOKEN, url: box.base });
  await page.goto(`${box.base}/?view=office`);
  await on().eval(`fetch("/os/api/office/open?loc=" + encodeURIComponent("l/Documents/keys.xlsx")).then((r) => r.status)`);
  await page.goto(`${box.base}/?view=office`);
  const entry = `[...document.querySelectorAll("button")].find((b) => b.textContent.includes("keys.xlsx"))`;
  await on().waitFor(entry, "the workbook in Recent", BUSY);
  await on().click(entry, "the workbook");
  await on().waitFor(`document.querySelector(".sh-ch")`, "the grid", BUSY);
  // whole column and whole row
  await clickCell("A2");
  await key(" ", { ctrl: true, code: "Space" });
  await on().waitValue(`document.querySelector(".sh-ch.all")?.firstChild?.textContent ?? null`, "A", "column A picked whole");
  assert.equal(await bar(), "2", "the active cell stays A2, as in Excel (review: it went to the sheet's edge)");
  await clickCell("A2");
  await key(" ", { shift: true, code: "Space" });
  await on().waitValue(`document.querySelector(".sh-rh.all")?.firstChild?.textContent ?? null`, "2", "row 2 picked whole");
  assert.equal(await bar(), "2", "the active cell stays A2");
  // the sheets
  await key("PageDown", { ctrl: true });
  await on().waitValue(`document.querySelector(".sh-tab.on")?.textContent ?? null`, "Two", "Ctrl+PgDn to Two");
  await key("PageUp", { ctrl: true });
  await on().waitValue(`document.querySelector(".sh-tab.on")?.textContent ?? null`, "One", "Ctrl+PgUp back to One");
  // the fill handle double-clicked: B1's formula down to B5, as far as A goes
  await clickCell("B1");
  await on().eval(`document.querySelector(".sh-handle").dispatchEvent(new MouseEvent("dblclick", { bubbles: true }))`);
  await clickCell("B5");
  await on().waitValue(`document.querySelector(".sh-fx-input").value`, "=A5*2", "B5 filled");
  // F4 while typing a formula
  await clickCell("C1");
  for (const ch of "=A1") await on().press(ch);
  await on().waitValue(`document.querySelector(".sh-editor")?.value ?? null`, "=A1", "typing =A1");
  await key("F4");
  await on().waitValue(`document.querySelector(".sh-editor")?.value ?? null`, "=$A$1", "F4 made it $A$1");
  await key("F4");
  await on().waitValue(`document.querySelector(".sh-editor")?.value ?? null`, "=A$1", "F4 again: A$1");
  assert.equal(await editor(), "=A$1");
  await key("Escape");
  // Ctrl+Enter over C1:C3: =A1 in each, moved for each
  const [c1, c3] = [await cellAt("C1"), await cellAt("C3")];
  await on().drag(c1, c3);
  for (const ch of "=A1*10") await on().press(ch);
  await key("Enter", { ctrl: true });
  await clickCell("C3");
  await on().waitValue(`document.querySelector(".sh-fx-input").value`, "=A3*10", "C3 has =A3*10");
  // Ctrl+; puts today's date in, as typed
  await clickCell("D1");
  await key(";", { ctrl: true, code: "Semicolon" });
  const date = await on().eval<string>("(() => { const d = new Date(); return [d.getMonth() + 1, d.getDate(), d.getFullYear()].join('/'); })()"); // today where the screen is: a test machine's Chrome can keep another time zone than Node
  await on().waitValue(`document.querySelector(".sh-editor")?.value ?? null`, date, "today's date typed in");
  await key("Escape");
  // Ctrl+− on whole rows: row 1 goes
  await clickCell("A1");
  await key(" ", { shift: true, code: "Space" });
  await key("-", { ctrl: true, code: "Minus" });
  await clickCell("A1");
  await on().waitValue(`document.querySelector(".sh-fx-input").value`, "2", "row 1 deleted: A1 is 2 now");
  assert.ok((await bar()) === "2");
  assert.deepEqual(page!.errors.splice(0), [], "no errors in the page");
});

test("print and PDF: a page break from the rows and columns menu, the PDF saved next to the workbook with its chart, Print through it", { skip: SKIP, timeout: 120_000 }, async () => {
  // (the pages before close first: each keeps its notification streams open, and Chrome gives a server only six)
  await page?.close();
  page = await chrome!.newPage({ width: 1500, height: 900 });
  await page.cookie({ name: "bwos", value: TOKEN, url: box.base });
  await page.goto(`${box.base}/?view=office`);
  await on().eval(`fetch("/os/api/office/open?loc=" + encodeURIComponent("l/Documents/print.xlsx")).then((r) => r.status)`);
  await page.goto(`${box.base}/?view=office`);
  const entry = `[...document.querySelectorAll("button")].find((b) => b.textContent.includes("print.xlsx"))`;
  await on().waitFor(entry, "the workbook in Recent", BUSY);
  await on().click(entry, "the workbook");
  await on().waitFor(`document.querySelector(".sh-ch")`, "the grid", BUSY);
  const item = (start: string) => `[...document.querySelectorAll(".ctx-item")].find((b) => b.textContent.startsWith(${JSON.stringify(start)}))`;
  // a page break above row 20, from the rows and columns menu
  await clickCell("A20");
  await on().click(tb("Insert or delete rows and columns"), "the rows and columns menu");
  await on().waitFor(item("Page break above row 20"), "the page break item", BUSY);
  await on().click(item("Page break above row 20"), "Page break above row 20");
  // Page setup says how many pages
  await on().click(tb("Page setup"), "Page setup");
  await on().waitFor(`[...document.querySelectorAll(".sh-print span")].find((x) => x.textContent.startsWith("Prints on 2 pages"))`, "the page count", BUSY);
  await key("Escape");
  // Export > PDF (this sheet): next to the workbook
  const out = join(box.library, "Documents", "print.pdf");
  await on().click(`[...document.querySelectorAll("button")].find((b) => b.textContent.trim() === "Export")`, "Export");
  await on().waitFor(item("PDF (this sheet)"), "the PDF item", BUSY);
  await on().click(item("PDF (this sheet)"), "PDF (this sheet)");
  for (let t = Date.now(); !existsSync(out) && Date.now() - t < BUSY; ) await new Promise((r) => setTimeout(r, 100));
  assert.ok(existsSync(out), "print.pdf saved next to print.xlsx");
  const pages = await pdfWords(new Uint8Array(readFileSync(out)));
  assert.equal(pages.length, 2);
  const words = (i: number) => pages[i].words.map((w) => w[0]);
  assert.ok(words(0).includes("Item 18") && !words(0).includes("Item 19"), "page 1 ends at row 19");
  assert.ok(words(1).includes("Item 19") && words(1).includes("Item 59"), "page 2 starts at row 20, the break, and runs to the end");
  // the chart is drawn into the PDF (its axis says the first items again)
  assert.ok(words(0).filter((w) => w === "Item 1").length >= 2, `the chart's axis (${words(0).slice(0, 40).join(" | ")})`);
  // Print: the same PDF, handed to the browser's print in a frame
  await on().click(`[...document.querySelectorAll("button")].find((b) => b.textContent.trim() === "Print")`, "Print");
  await on().waitFor(`document.querySelector('iframe[src^="blob:"]')`, "the PDF in a frame to print", BUSY);
  assert.deepEqual(page!.errors.splice(0), [], "no errors in the page");
});

test("gate review: wrapped lines one under another, the autofit in the edit's own undo step, a size fitting every row picked", { skip: SKIP, timeout: 120_000 }, async () => {
  await page?.close();
  page = await chrome!.newPage({ width: 1500, height: 900 });
  await page.cookie({ name: "bwos", value: TOKEN, url: box.base });
  await page.goto(`${box.base}/?view=office`);
  await on().eval(`fetch("/os/api/office/open?loc=" + encodeURIComponent("l/Documents/gate.xlsx")).then((r) => r.status)`);
  await page.goto(`${box.base}/?view=office`);
  const entry = `[...document.querySelectorAll("button")].find((b) => b.textContent.includes("gate.xlsx"))`;
  await on().waitFor(entry, "the workbook in Recent", BUSY);
  await on().click(entry, "the workbook");
  await on().waitFor(`${box1("Font size")} && document.querySelector(".sh-ch")`, "the grid", BUSY);
  // A1's two lines: each its own line, the second under the first (they were drawn over each other)
  await on().waitValue(`(() => { const ls = [...document.querySelectorAll(".sh-cell.wrap .sh-wline")].filter((l) => l.textContent.includes("line")); const t = ls.map((l) => Math.round(l.getBoundingClientRect().top)); return ls.length === 2 && t[1] > t[0] + 8; })()`, true, "the second line under the first");
  // typing a long sentence into wrapped A3: its row grows with it, and one Undo takes back the words and the height
  const tall = (n: string) => on().eval<number>(`[...document.querySelectorAll(".sh-rh")].find((x) => x.firstChild?.textContent === ${JSON.stringify(n)}).getBoundingClientRect().height`);
  const was3 = await tall("3");
  await clickCell("A3");
  await on().press("w");
  await on().type("ords that are far too long for one line of this narrow column");
  await on().press("Enter");
  await on().waitValue(`[...document.querySelectorAll(".sh-rh")].find((x) => x.firstChild?.textContent === "3").getBoundingClientRect().height > ${was3 + 10}`, true, "row 3 grew with its words");
  await clickCell("C1");
  await key("z", { ctrl: true, code: "KeyZ" });
  await clickCell("A3");
  await on().waitValue(`document.querySelector(".sh-fx-input").value`, "", "one Undo: A3 empty again");
  assert.ok(Math.abs((await tall("3")) - was3) < 1, "and its height back in the same step");
  // a bigger size on rows nothing is in yet: each picked row gets taller (only the used rows did)
  const was11 = await tall("11");
  const [a10, a12] = [await cellAt("A10"), await cellAt("A12")];
  await on().drag(a10, a12);
  await on().fill(box1("Font size"), "24", "the size box");
  await on().press("Enter");
  await on().waitValue(`${box1("Font size")}.value`, "24", "the size box showing 24");
  assert.ok((await tall("11")) > was11 + 10, `row 11 taller for 24 points (${was11} px before)`);
  assert.deepEqual(page!.errors.splice(0), [], "no errors in the page");
});
