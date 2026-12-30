// PDF forms in a real browser: the built UI, served by a real OS server on a throwaway config and data folder, signed
// in as the owner, a synthetic 1040-style form (test/office-pdf-govforms.ts) open in the editor. Headless Chrome is
// driven over the DevTools protocol (test/cdp.ts). What it guards (the go-live fix after review round 17): a total
// worked out from other fields is read-only on screen and says so; a field worked out by a script the OS doesn't run
// stays a field you type in; what a field won't take (not a number, too long, not a date) is shown at the field as it's
// typed, and a save of it is refused naming the field, then goes through once it's put right; the saved totals are
// what their inputs give. And every government-style form filled from the keyboard alone, the way a person tabs
// through one: Tab from field to field in the form's order, typing, Space for a check box, the arrow keys in a radio
// group, the first letters of a choice, the digits of a date; saved, every value is where it should be in pdf.js
// (and PDFKit with BWOS_PDFKIT=1), comb boxes one character each. `npm test` runs it when Chrome is found and skips it
// when not.
import { after, before, test } from "node:test";
import assert from "node:assert/strict";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { ChildProcess } from "node:child_process";
import { PDFDict, PDFDocument, PDFHexString, PDFName, PDFString } from "@cantoo/pdf-lib";
import { sandbox, start, stop, TOKEN, type Box } from "./helpers.ts";
import { findChrome, launch, type Browser, type Page } from "./cdp.ts";
import { GOV_FORMS, type GovForm } from "./office-pdf-govforms.ts";
import { holds } from "./office-pdf-govforms-check.ts";
import { FLAT_FORMS } from "./office-pdf-flatforms.ts";
import { inspect } from "../src/office/pdf/ops.ts";
import { parseDate } from "../src/office/pdf/model.ts";
import { appearanceLook } from "../src/office/pdf/form.ts";
import { formatValue, readActions } from "../src/office/pdf/formcalc.ts";

const REPO = join(import.meta.dirname, "..");
const SHARED = "shared-state.pdf", FLAT = "order form.pdf", SHOWN = "shown as saved.pdf", GUARDED = "to protect.pdf";
const RED = 'AFNumber_Format(2, 0, 1, 0, "", true);';
/** Round 22: inputs A, B and one called constructor; a read-only Total = SUM of them in a red-negative style; a
 *  multi-line Notes in the same style; a date. */
async function shownForm(): Promise<Uint8Array> {
  const doc = await PDFDocument.create(), p = doc.addPage([400, 400]), form = doc.getForm(), N = (x: string) => PDFName.of(x);
  const js = (code: string) => doc.context.obj({ S: "JavaScript", JS: PDFString.of(code) });
  for (const [i, n] of ["A", "B", "constructor"].entries()) form.createTextField(n).addToPage(p, { x: 30, y: 340 - i * 30, width: 120, height: 20 });
  const t = form.createTextField("Total"); t.addToPage(p, { x: 200, y: 340, width: 150, height: 20 }); t.enableReadOnly();
  t.acroField.dict.set(N("AA"), doc.context.obj({ C: js('AFSimple_Calculate("SUM", new Array ("A", "B", "constructor"));'), F: js(RED) }));
  const notes = form.createTextField("Notes"); notes.enableMultiline(); notes.addToPage(p, { x: 30, y: 180, width: 200, height: 60 });
  notes.acroField.dict.set(N("AA"), doc.context.obj({ F: js(RED), K: js(RED.replace("Format", "Keystroke")) }));
  const d = form.createTextField("D"); d.addToPage(p, { x: 30, y: 120, width: 120, height: 20 }); d.setText("01/02/2026");
  d.acroField.dict.set(N("AA"), doc.context.obj({ F: js('AFDate_FormatEx("mmm d, yyyy");'), K: js('AFDate_KeystrokeEx("mmm d, yyyy");') }));
  // (round 25) a multi-line address whose format is the form's own script, its kept appearance two lines
  const a = form.createTextField("Addr"); a.enableMultiline(); a.addToPage(p, { x: 30, y: 30, width: 200, height: 50 }); a.setText("123 MAIN ST BOSTON");
  form.updateFieldAppearances(); // (every field's as pdf-lib draws it, as before; then the address's own)
  a.acroField.dict.set(N("AA"), doc.context.obj({ F: js("event.value = event.value.toUpperCase();") }));
  a.acroField.dict.set(N("DA"), PDFString.of("/Helv 12 Tf 0 g"));
  a.acroField.getWidgets()[0].dict.set(N("AP"), doc.context.obj({ N: doc.context.register(doc.context.flateStream("/Tx BMC q BT /Helv 12 Tf 0 g 2 34 Td (123 MAIN ST) Tj 0 -14 Td (BOSTON) Tj ET Q EMC", { Type: "XObject", Subtype: "Form", BBox: [0, 0, 200, 50], Resources: { Font: { Helv: doc.context.obj({ Type: "Font", Subtype: "Type1", BaseFont: "Helvetica", Encoding: "WinAnsiEncoding" }) } } } as never)) }));
  return doc.save({ updateFieldAppearances: false });
}
/** Round 19: radio buttons Yes and No (by /Opt) that both turn on as /Shared, and a four-box comb with
 *  AFNumber_Format(2, 0, 0, 0, "", true) (1234 shows as 1,234.00: eight characters for four boxes). */
async function shared(): Promise<Uint8Array> {
  const doc = await PDFDocument.create(), p = doc.addPage([300, 200]), form = doc.getForm(), r = form.createRadioGroup("ok"), N = (x: string) => PDFName.of(x);
  r.addOptionToPage("A", p, { x: 30, y: 140, width: 14, height: 14 }); r.addOptionToPage("B", p, { x: 90, y: 140, width: 14, height: 14 });
  for (const w of r.acroField.getWidgets()) {
    const ap = w.dict.lookup(N("AP"), PDFDict);
    for (const k of ["N", "D"]) { const d = ap.lookupMaybe(N(k), PDFDict); if (!d) continue; for (const key of d.keys()) if (key.decodeText() !== "Off") { const v = d.get(key)!; d.delete(key); d.set(N("Shared"), v); } }
    w.dict.set(N("AS"), N("Off"));
  }
  r.acroField.dict.set(N("Opt"), doc.context.obj([PDFString.of("Yes"), PDFString.of("No")])); r.acroField.dict.set(N("V"), N("Off"));
  const amt = form.createTextField("amt"); amt.setMaxLength(4); amt.enableCombing(); amt.addToPage(p, { x: 30, y: 80, width: 80, height: 20 });
  amt.acroField.dict.set(N("V"), PDFHexString.fromText(""));
  const js = (code: string) => doc.context.obj({ S: "JavaScript", JS: PDFString.of(code) });
  amt.acroField.dict.set(N("AA"), doc.context.obj({ F: js('AFNumber_Format(2, 0, 0, 0, "", true);'), K: js('AFNumber_Keystroke(2, 0, 0, 0, "", true);') }));
  return doc.save({ updateFieldAppearances: false });
}
const found = findChrome();
const SKIP = "bin" in found ? undefined : `browser tests skipped: ${found.why}`;
const FILE = "gov-1040.pdf";
let box: Box, srv: ChildProcess, dist = "", chrome: Browser | null = null, page: Page | null = null;

before(async () => {
  if (SKIP) return;
  dist = mkdtempSync(join(tmpdir(), "bwos-dist-"));
  const { build } = await import("vite");
  await build({ root: REPO, configFile: join(REPO, "vite.config.ts"), logLevel: "error", build: { outDir: dist, emptyOutDir: true, copyPublicDir: false } });
  box = await sandbox();
  mkdirSync(join(box.library, "Documents"), { recursive: true });
  writeFileSync(join(box.library, "Documents", FILE), await GOV_FORMS.find((g) => g.name === "gov-1040")!.build());
  for (const g of GOV_FORMS) writeFileSync(join(box.library, "Documents", `${g.name} (keyboard).pdf`), await g.build());
  writeFileSync(join(box.library, "Documents", SHARED), await shared());
  writeFileSync(join(box.library, "Documents", SHOWN), await shownForm());
  writeFileSync(join(box.library, "Documents", FLAT), await FLAT_FORMS.find((f) => f.name === "table")!.build());
  { const d = await PDFDocument.create(); d.addPage([400, 400]).drawText("Quarterly report", { x: 40, y: 340, size: 18 }); writeFileSync(join(box.library, "Documents", GUARDED), await d.save()); }
  srv = await start(box, { BWOS_DIST: dist });
  chrome = await launch((found as { bin: string }).bin, ["--lang=en-US"]);
});
after(async () => {
  const failed: unknown[] = [];
  const step = async (f: () => unknown) => { try { await f(); } catch (e) { failed.push(e); } };
  await step(() => page?.close());
  await step(() => chrome?.close());
  await step(async () => { if (srv && srv.exitCode === null && srv.signalCode === null) await stop(srv); });
  const rm = (dir: string) => rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
  await step(() => dist && rm(dist));
  await step(() => box && rm(box.dir));
  if (failed.length) throw new AggregateError(failed, `Cleanup ran every step, and these failed: ${failed.map((e) => (e as Error)?.message ?? String(e)).join("; ")}`);
});

const on = () => page!;
const q = JSON.stringify;
const field = (name: string) => `document.querySelector('[data-field=${q(name)}]')`;
const msg = (name: string) => `(${field(name)}?.nextElementSibling?.classList.contains("pdf-field-msg") ? ${field(name)}.nextElementSibling.textContent : null)`;
const state = `(document.querySelector(".of-state")?.textContent?.trim() ?? "")`;
const alert = `(document.querySelector(".banner.alert")?.textContent ?? "")`;
const save = () => on().click(`[...document.querySelectorAll(".of-bar button")].find((b) => b.textContent.includes("Save"))`, "Save");
const BUSY = 30_000;

test("a total is read-only and says it's worked out; a scripted one stays typeable; what a field won't take shows at the field as it's typed and stops the save, naming it", { skip: SKIP, timeout: 180_000 }, async () => {
  page = await chrome!.newPage({ width: 1400, height: 1000 });
  await page.cookie({ name: "bwos", value: TOKEN, url: box.base });
  await page.goto(`${box.base}/?view=office`);
  await on().eval(`fetch("/os/api/office/open?loc=" + encodeURIComponent(${q(`l/Documents/${FILE}`)})).then((r) => r.status)`);
  await page.goto(`${box.base}/?view=office`);
  const item = `[...document.querySelectorAll("button")].find((b) => b.textContent.includes(${q(FILE)}))`;
  await on().waitFor(item, "the form in Recent", BUSY);
  await on().click(item, "the form");
  await on().waitFor(field("f1_30"), "the form's fields", 60_000);
  // the totals: f1_33 is read-only in the file (round 22: shown, not typed in, with what the save draws in it), f1_43 is
  // worked out (greyed, read-only, says so)
  assert.deepEqual(await on().eval(`(() => { const el = ${field("f1_33")}; return [el.disabled, el.readOnly]; })()`), [true, true], "a read-only total is shown, and can't be typed in");
  const total = await on().eval<[boolean, boolean, boolean, string]>(`(() => { const el = ${field("f1_43")}; return [el.disabled, el.readOnly, el.classList.contains("calc"), el.title]; })()`);
  assert.deepEqual(total.slice(0, 3), [true, true, true], "a total anyone could have typed in is read-only and greyed");
  assert.match(total[3], /: worked out from other fields$/, "and its tooltip says why");
  assert.equal(await on().eval(`${field("f1_44")}.disabled`), false, "a field the form's own script works out stays typeable");
  // not a number: shown at the field as it's typed, and gone when it's put right
  await on().fill(field("f1_30"), "lots", "1a wages");
  await on().waitValue(msg("f1_30"), `"lots" isn't a number`, "the problem shown under the field", BUSY);
  assert.equal(await on().eval(`${field("f1_30")}.getAttribute("aria-invalid")`), "true");
  // a save now is refused, naming the field, and nothing is written
  const before = readFileSync(join(box.library, "Documents", FILE));
  await save();
  await on().waitFor(`${alert}.includes("f1_30") && ${alert}.includes("isn't a number")`, "the save refused, naming the field", BUSY);
  assert.deepEqual(readFileSync(join(box.library, "Documents", FILE)), before, "nothing was written");
  await on().fill(field("f1_30"), "52000", "1a wages");
  await on().waitValue(msg("f1_30"), null, "the problem gone once it's put right", BUSY);
  await on().fill(field("f1_31"), "125.50", "2b interest");
  await on().waitFor(`${field("f1_33")}.value.replace(/,/g, "") === "52125.50"`, "the read-only total shows what the save works out", BUSY);
  // too long for its boxes can't be typed (the box stops at 9); a scripted field keeps what's typed
  await on().fill(field("f1_04"), "1234567890", "the SSN");
  assert.equal(await on().eval(`${field("f1_04")}.value`), "123456789");
  await on().fill(field("f1_44"), "4333.33", "13 monthly wages"); // (round 20: no thousands separator: Acrobat reads 4,333.33 as no number)
  await save();
  await on().waitFor(`${state} === "Saved"`, "saved", 60_000);
  assert.equal(await on().eval(alert), "", "no notice left");
  const form = (await PDFDocument.load(readFileSync(join(box.library, "Documents", FILE)))).getForm();
  assert.equal(form.getTextField("f1_30").getText(), "52000");
  assert.equal(form.getTextField("f1_43").getText(), "52125.5", "the total worked out from what was typed");
  assert.equal(form.getTextField("f1_33").getText(), "52125.5");
  assert.equal(form.getTextField("f1_44").getText(), "4333.33", "the scripted one as typed");
  assert.equal(form.getTextField("f1_04").getText(), "123456789");
  assert.deepEqual(page!.errors.splice(0), [], "no errors in the page");
});

/** Open a file of the Library's Documents in the editor, in a fresh tab, and wait for its fields. */
async function openForm(file: string, first: string) {
  await page?.close();
  page = await chrome!.newPage({ width: 1400, height: 1000 });
  await page.cookie({ name: "bwos", value: TOKEN, url: box.base });
  await page.goto(`${box.base}/?view=office`);
  await on().eval(`fetch("/os/api/office/open?loc=" + encodeURIComponent(${q(`l/Documents/${file}`)})).then((r) => r.status)`);
  await page.goto(`${box.base}/?view=office`);
  const item = `[...document.querySelectorAll("button")].find((b) => b.textContent.includes(${q(file)}))`;
  await on().waitFor(item, `${file} in Recent`, BUSY);
  await on().click(item, file);
  await on().waitFor(field(first), `${file}'s fields`, 60_000);
}
type Focused = { name: string; tag: string; type: string; value: string; checked: boolean; group: string[] } | null;
const focused = `(() => { const el = document.activeElement; if (!el || !el.classList.contains("pdf-field") || el.disabled) return null; return { name: el.dataset.field ?? "", tag: el.tagName, type: el.type ?? "", value: el.value ?? "", checked: !!el.checked, group: el.type === "radio" ? [...document.querySelectorAll('input[type=radio]')].filter((r) => r.name === el.name).map((r) => r.value) : [] }; })()`;

/** Fill a form from the keyboard only: the mouse puts the cursor in its first field, then Tab, typing, Space, the
 *  arrows and letters do the rest, field by field in the editor's order (the form's own). Returns the fields it went
 *  through, in order. */
async function byKeyboard(g: GovForm, src: Uint8Array): Promise<string[]> {
  const info = await inspect(src), seen: string[] = [];
  const first = info.fields.find((f) => !f.readOnly && !f.calc && f.type !== "signature" && f.widgets.length)!;
  await on().mouse(field(first.name), first.name);
  for (let step = 0; step < 120; step++) {
    const cur = await on().eval<Focused>(focused);
    if (!cur) break;
    if (!cur.name) { await on().press("Tab"); continue; } // ("Sign here": signing is separate)
    seen.push(cur.name);
    const f = info.fields.find((x) => x.name === cur.name)!, want = g.fill[cur.name];
    if (want !== undefined) {
      if (cur.type === "checkbox") { if (!!want !== cur.checked) await on().press("Space"); }
      else if (cur.type === "radio") { // (the buttons on this page: arrows move among them, as in any radio group)
        if (cur.group.includes(String(want))) {
          for (let k = 0; k < 12 && (await on().eval<Focused>(focused))?.value !== want; k++) await on().press("ArrowDown");
          if (!(await on().eval<Focused>(focused))?.checked) await on().press("Space");
        }
      } else if (cur.tag === "SELECT") {
        const label = (f.labels ?? f.options ?? [])[(f.options ?? []).indexOf(String(want))] ?? String(want);
        for (const ch of label.slice(0, 3)) await on().press(ch);
      } else if (cur.type === "date") {
        const d = parseDate(String(want), f.dateFormat!)!, two = (n: number) => String(n).padStart(2, "0");
        for (const ch of `${two(d.mo)}${two(d.d)}${d.y}`) await on().press(ch); // (Chrome's date box in English: month, day, year)
      } else if (cur.value !== String(want)) {
        await on().eval(`document.activeElement.select()`);
        await on().type(String(want));
      }
      await on().settle();
    }
    await on().press("Tab");
    await on().settle();
  }
  return seen;
}

for (const g of GOV_FORMS) {
  test(`${g.name} filled from the keyboard alone (Tab, typing, Space, arrows, letters, digits): saved, every reader shows it right`, { skip: SKIP, timeout: 240_000 }, async () => {
    const file = `${g.name} (keyboard).pdf`, src = new Uint8Array(readFileSync(join(box.library, "Documents", file))), info = await inspect(src);
    const first = info.fields.find((f) => !f.readOnly && !f.calc && f.type !== "signature")!;
    await openForm(file, first.name);
    const seen = await byKeyboard(g, src);
    // every field it fills was reached by Tab, in the form's order (each once, but a field with a widget on several pages)
    for (const name of Object.keys(g.fill)) assert.ok(seen.includes(name), `${g.name}: Tab reaches ${name} (went through ${seen.join(", ")})`);
    const order = [...new Set(seen)], tabOrder = info.fields.filter((f) => order.includes(f.name)).map((f) => f.name);
    assert.deepEqual(order, tabOrder, `${g.name}: Tab goes through the fields in the form's order`);
    await on().mouse(`[...document.querySelectorAll(".of-bar button")].find((b) => b.textContent.includes("Save"))`, "Save");
    await on().waitFor(`${state} === "Saved"`, "saved", 60_000);
    assert.equal(await on().eval(alert), "", "no notice");
    await holds(g, src, new Uint8Array(readFileSync(join(box.library, "Documents", file))), "editor, by keyboard");
    assert.deepEqual(page!.errors.splice(0), [], "no errors in the page");
  });
}

test("round 19: Yes and No sharing a state, clicking No turns on No (a button is its widget); a four-box comb shows 1,234.00 won't fit as it's typed", { skip: SKIP, timeout: 180_000 }, async () => {
  await openForm(SHARED, "amt");
  const radios = `[...document.querySelectorAll('input[type=radio]')].filter((r) => r.dataset.field === "ok")`;
  assert.equal(await on().eval(`${radios}.length`), 2);
  await on().mouse(`${radios}[1]`, "No");
  await on().settle();
  assert.deepEqual(await on().eval(`${radios}.map((r) => r.checked)`), [false, true], "No is on, Yes isn't");
  await on().fill(field("amt"), "1234", "the comb");
  await on().waitFor(`(${msg("amt")} ?? "").includes("1,234.00")`, "the problem shown under the comb", BUSY);
  await on().fill(field("amt"), "1", "the comb");
  await on().waitValue(msg("amt"), null, "1 shows as 1.00, four boxes", BUSY);
  await on().mouse(`[...document.querySelectorAll(".of-bar button")].find((b) => b.textContent.includes("Save"))`, "Save");
  await on().waitFor(`${state} === "Saved"`, "saved", 60_000);
  const saved = (await PDFDocument.load(readFileSync(join(box.library, "Documents", SHARED)))).getForm();
  assert.deepEqual(saved.getRadioGroup("ok").acroField.getWidgets().map((w) => w.dict.lookup(PDFName.of("AS"))?.toString()), ["/Off", "/Shared"], "saved: the second button on");
  assert.equal(saved.getTextField("amt").getText(), "1");
  assert.deepEqual(page!.errors.splice(0), [], "no errors in the page");
});

test("round 22: what's on screen is what the save draws: a read-only total, a multi-line field and a date show the text and colour their saved appearances have (a field called constructor counted in); round 25: a script's two-line address shows as its two lines", { skip: SKIP, timeout: 180_000 }, async () => {
  await openForm(SHOWN, "A");
  const look = (name: string) => `(() => { const el = ${field(name)}; return [el.value, getComputedStyle(el).color, el.type ?? el.tagName]; })()`;
  // (round 25) a script's multi-line appearance shows as the lines it draws
  await on().waitFor(`${field("Addr")}.value === ${q("123 MAIN ST\nBOSTON")}`, "the address as its two drawn lines", BUSY);
  assert.deepEqual((await on().eval<string[]>(look("Addr"))).filter((_, i) => i !== 1), ["123 MAIN ST\nBOSTON", "textarea"]);
  await on().fill(field("A"), "-30", "A");
  await on().fill(field("constructor"), "2", "constructor");
  await on().fill(field("B"), "3", "B");
  await on().press("Tab");
  const total = formatValue("-25", readActions({ F: RED }).format!);
  await on().waitFor(`${field("Total")}.value === ${q(total.text)}`, "the read-only total, worked out over A, B and constructor", BUSY);
  assert.deepEqual(await on().eval(look("Total")), [total.text, "rgb(255, 0, 0)", "text"], "in red, as its style draws a negative");
  await on().fill(field("Notes"), "-12", "Notes");
  await on().press("Tab");
  const notes = formatValue("-12", readActions({ F: RED }).format!);
  await on().waitFor(`${field("Notes")}.value === ${q(notes.text)}`, "the multi-line field shows its value formatted once it's left", BUSY);
  assert.deepEqual(await on().eval(look("Notes")), [notes.text, "rgb(255, 0, 0)", "textarea"]);
  const date = formatValue("01/02/2026", readActions({ F: 'AFDate_FormatEx("mmm d, yyyy");' }).format!);
  await on().eval(`document.activeElement?.blur()`); await on().settle(); // (Tab went on into the date)
  assert.deepEqual((await on().eval<string[]>(look("D"))).slice(0, 1), [date.text], "the date as the save writes it (Jan 2, 2026)");
  await on().eval(`${field("D")}.focus()`); await on().settle();
  assert.equal(await on().eval(`document.activeElement?.type`), "date", "clicked into, the browser's date box");
  await on().eval(`document.activeElement?.blur()`); await on().settle();
  assert.equal(await on().eval(`${field("D")}.type`), "text", "and left, the date as it's written again");
  await save();
  await on().waitFor(`${state} === "Saved"`, "saved", 60_000);
  // the saved appearances draw exactly what was on screen
  const out = await PDFDocument.load(readFileSync(join(box.library, "Documents", SHOWN))), dr = out.getForm().acroForm.dict.lookupMaybe(PDFName.of("DR"), PDFDict);
  for (const [name, want] of [["Total", total], ["Notes", notes], ["D", date]] as const) {
    const ap = out.getForm().getTextField(name).acroField.getWidgets()[0].dict.lookup(PDFName.of("AP"), PDFDict).lookup(PDFName.of("N")) as never, got = appearanceLook(out, ap, dr)!;
    assert.equal(got.text.replace(/\s+/g, ""), want.text.replace(/\s+/g, ""), `${name}: the saved appearance draws what was on screen`);
    assert.equal(got.fills.every((c) => c === "#ff0000"), want.red, `${name}: and in the colour it was on screen`);
  }
  const addr = out.getForm().getTextField("Addr").acroField.getWidgets()[0].dict.lookup(PDFName.of("AP"), PDFDict).lookup(PDFName.of("N")) as never;
  assert.equal(appearanceLook(out, addr, dr)!.text, "123 MAIN ST\nBOSTON", "the address's kept appearance, kept by the save");
  assert.deepEqual(page!.errors.splice(0), [], "no errors in the page");
});

test("Find fields: a flat order form shows its places; one typed into and a square ticked; one dismissed; Make fillable writes a copy with real fields holding them", { skip: SKIP, timeout: 240_000 }, async () => {
  await page?.close();
  page = await chrome!.newPage({ width: 1400, height: 1000 });
  await page.cookie({ name: "bwos", value: TOKEN, url: box.base });
  await page.goto(`${box.base}/?view=office`);
  await on().eval(`fetch("/os/api/office/open?loc=" + encodeURIComponent(${q(`l/Documents/${FLAT}`)})).then((r) => r.status)`);
  await page.goto(`${box.base}/?view=office`);
  const item = `[...document.querySelectorAll("button")].find((b) => b.textContent.includes(${q(FLAT)}))`;
  await on().waitFor(item, "the form in Recent", BUSY);
  await on().click(item, "the form");
  const typeTool = `document.querySelector('button[aria-label="Type"]')`;
  await on().waitFor(`${typeTool} && !${typeTool}.disabled`, "the editor ready", 60_000);
  await on().click(typeTool, "the Type tool");
  const findBtn = `[...document.querySelectorAll(".pdf-opts button")].find((b) => b.textContent.includes("Find fields"))`;
  await on().waitFor(findBtn, "Find fields on the Type tool's bar", BUSY);
  await on().click(findBtn, "Find fields");
  await on().waitFor(`document.querySelectorAll(".pdf-sugg").length === 24`, "24 places shown", 60_000);
  assert.match(await on().eval<string>(`document.querySelector(".pdf-foundbar").textContent`), /24 places to fill in/);
  // type into the first Item cell: the Type tool's own text, on the page
  const hit = (label: string) => `[...document.querySelectorAll(".pdf-sugg-hit")].find((b) => b.getAttribute("aria-label") === ${q(label)})`;
  await on().mouse(hit("Fill in Item (a place to write)"), "the first Item cell");
  await on().waitFor(`document.activeElement?.classList.contains("pdf-typing")`, "typing in it", BUSY);
  await on().type("A-1");
  await on().press("Escape");
  await on().settle();
  assert.equal(await on().eval(`document.querySelectorAll(".pdf-sugg").length`), 23, "the place typed into shows its words instead");
  // tick the square, dismiss a place
  await on().mouse(hit("Tick Approved (a check box)"), "Approved");
  await on().waitFor(`${hit("Untick Approved (a check box)")}?.getAttribute("aria-pressed") === "true"`, "Approved ticked", BUSY);
  await on().eval(`document.querySelector('button[aria-label="Dismiss Prepared by (a place to write)"]').click()`);
  await on().waitFor(`document.querySelectorAll(".pdf-sugg").length === 22`, "one dismissed", BUSY);
  const make = `[...document.querySelectorAll(".pdf-foundbar button")].find((b) => b.textContent.includes("Make fillable"))`;
  await on().click(make, "Make fillable");
  const out = join(box.library, "Documents", "order form (fillable).pdf");
  for (let k = 0; k < 120 && !existsSync(out); k++) await new Promise((r) => setTimeout(r, 250));
  assert.ok(existsSync(out), "the fillable copy is next to the original");
  const form = (await PDFDocument.load(readFileSync(out))).getForm();
  assert.equal(form.getFields().length, 23, "a field at every place but the one dismissed");
  assert.equal(form.getTextField("Item").getText(), "A-1", "what was typed is the field's value");
  assert.equal(form.getCheckBox("Approved").isChecked(), true);
  assert.ok(!form.getFields().some((f) => f.getName().startsWith("Prepared")), "nothing where a place was dismissed");
  assert.deepEqual(page!.errors.splice(0), [], "no errors in the page");
});

// gap list #6: Save a copy with a password, through the editor's own dialog
test("#6: Save a copy with a password: an accented password is refused until 'use it anyway' is ticked; with an open password, a permissions password and copying off, the copy opens with each password in our reader and pdf.js, says copying isn't allowed, and the original is unchanged", { skip: SKIP, timeout: 240_000 }, async () => {
  const before = readFileSync(join(box.library, "Documents", GUARDED));
  await page?.close();
  page = await chrome!.newPage({ width: 1400, height: 1000 });
  await page.cookie({ name: "bwos", value: TOKEN, url: box.base });
  await page.goto(`${box.base}/?view=office`);
  await on().eval(`fetch("/os/api/office/open?loc=" + encodeURIComponent(${q(`l/Documents/${GUARDED}`)})).then((r) => r.status)`);
  await page.goto(`${box.base}/?view=office`);
  const item = `[...document.querySelectorAll("button")].find((b) => b.textContent.includes(${q(GUARDED)}))`;
  await on().waitFor(item, "the file in Recent", BUSY);
  await on().click(item, "the file");
  const typeTool = `document.querySelector('.pdf-root button[aria-label="Type"]')`, more = `document.querySelector('.pdf-root button[aria-label="More"]')`;
  await on().waitFor(`${typeTool} && !${typeTool}.disabled && ${more}`, "the editor ready", 60_000);
  const entry = `[...document.querySelectorAll('[role=menuitem]')].find((b) => b.textContent.includes("Save a copy with a password"))`;
  for (let k = 0; k < 40 && !(await on().eval(`!!(${entry}) && !${entry}.disabled`)); k++) { // (the file read first: the entry waits for it)
    if (await on().eval(`!!(${entry})`)) await on().press("Escape");
    await on().click(more, "More"); await on().settle();
  }
  await on().click(entry, "Save a copy with a password");
  const dlg = `document.querySelector('dialog[open][aria-label="Save a copy with a password"]')`;
  await on().waitFor(dlg, "the dialog", BUSY);
  const box_ = (label: string) => `[...${dlg}.querySelectorAll("label")].find((l) => l.firstElementChild?.textContent === ${q(label)})?.querySelector("input")`;
  const tick = (words: string) => `[...${dlg}.querySelectorAll("label")].find((l) => l.textContent.trim().startsWith(${q(words)}))?.querySelector("input[type=checkbox]")`;
  const save = `[...${dlg}.querySelectorAll("button")].find((b) => b.textContent.includes("Save the protected copy"))`;
  // an accented letter: warned, and Save held back until it's asked for anyway
  await on().fill(box_("Open password"), "päss", "Open password");
  await on().fill(box_("Open password again"), "päss", "again");
  await on().waitFor(`${dlg}.textContent.includes("Apple's Preview")`, "the warning", BUSY);
  assert.equal(await on().eval(`${save}.disabled`), true, "refused by default");
  await on().click(tick("Use it anyway"), "Use it anyway");
  await on().waitValue(`${save}.disabled`, false, "Save offered once it's asked for anyway", BUSY);
  // (Codex's review of #6) wide letters the standard's preparation narrows: refused the same way unless asked
  await on().fill(box_("Open password"), "\uff30\uff41\uff53\uff53123", "Open password");
  await on().fill(box_("Open password again"), "\uff30\uff41\uff53\uff53123", "again");
  await on().waitFor(`${dlg}.textContent.includes("wide letters")`, "the warning about wide letters", BUSY);
  assert.equal(await on().eval(`${save}.disabled`), false, "the box ticked earlier still goes for it");
  await on().click(tick("Use it anyway"), "Use it anyway (off)");
  await on().waitValue(`${save}.disabled`, true, "refused again once it's unticked", BUSY);
  // plain letters instead; copying off, with a permissions password
  await on().fill(box_("Open password"), "open-sesame", "Open password");
  await on().fill(box_("Open password again"), "open-sesame", "again");
  await on().waitValue(`${dlg}.textContent.includes("Apple's Preview")`, false, "the warning gone", BUSY);
  await on().click(tick("Copying"), "Copying");
  await on().waitFor(box_("Permissions password"), "the permissions password", BUSY);
  await on().fill(box_("Permissions password"), "the-boss", "Permissions password");
  await on().fill(box_("Permissions password again"), "the-boss", "again");
  await on().waitValue(`${save}.disabled`, false, "Save offered", BUSY);
  await on().click(save, "Save the protected copy");
  const out = join(box.library, "Documents", "to protect (protected).pdf");
  for (let k = 0; k < 120 && !existsSync(out); k++) await new Promise((r) => setTimeout(r, 250));
  assert.ok(existsSync(out), "the protected copy is next to the original");
  await on().waitFor(`${dlg}.textContent.includes("Saved as")`, "it says where it went", BUSY);
  assert.equal(await on().eval(`[...${dlg}.querySelectorAll("input[type=password]")].every((i) => !i.value)`), true, "nothing typed stays on screen");
  const bytes = readFileSync(out);
  await assert.rejects(inspect(bytes), { message: "This PDF needs a password." });
  for (const pw of ["open-sesame", "the-boss"]) assert.equal((await inspect(bytes, pw)).pages.length, 1, `opens with ${pw}`);
  const { getDocument } = await import("pdfjs-dist/legacy/build/pdf.mjs");
  const task = getDocument({ data: new Uint8Array(bytes), password: "open-sesame", verbosity: 0 });
  try { const perms = [...((await (await task.promise).getPermissions()) ?? [])]; assert.ok(!perms.includes(16) && perms.includes(4), `pdf.js: printing allowed, copying not (${perms})`); } finally { await task.destroy(); }
  assert.deepEqual(readFileSync(join(box.library, "Documents", GUARDED)), before, "the original is unchanged");
  assert.deepEqual(page!.errors.splice(0), [], "no errors in the page");
});

test("gate review: on a page that isn't a secure context (the OS's plain http address), Save a copy with a password says it needs the secure address, in the menu and the dialog, and offers nothing to type", { skip: SKIP, timeout: 240_000 }, async () => {
  await page?.close();
  page = await chrome!.newPage({ width: 1400, height: 1000 });
  await page.cookie({ name: "bwos", value: TOKEN, url: box.base });
  await page.goto(`${box.base}/?view=office`);
  await on().eval(`fetch("/os/api/office/open?loc=" + encodeURIComponent(${q(`l/Documents/${GUARDED}`)})).then((r) => r.status)`);
  await page.goto(`${box.base}/?view=office`);
  const item = `[...document.querySelectorAll("button")].find((b) => b.textContent.includes(${q(GUARDED)}))`;
  await on().waitFor(item, "the file in Recent", BUSY);
  await on().click(item, "the file");
  const typeTool = `document.querySelector('.pdf-root button[aria-label="Type"]')`, more = `document.querySelector('.pdf-root button[aria-label="More"]')`;
  await on().waitFor(`${typeTool} && !${typeTool}.disabled && ${more}`, "the editor ready", 60_000);
  await on().eval(`Object.defineProperty(window, "isSecureContext", { value: false, configurable: true }) && true`); // (127.0.0.1 is a secure context; the plain http address on the LAN isn't)
  const entry = `[...document.querySelectorAll('[role=menuitem]')].find((b) => b.textContent.includes("Save a copy with a password"))`;
  for (let k = 0; k < 40 && !(await on().eval(`!!(${entry}) && !${entry}.disabled`)); k++) { if (await on().eval(`!!(${entry})`)) await on().press("Escape"); await on().click(more, "More"); await on().settle(); }
  assert.match(await on().eval<string>(`${entry}.textContent`), /needs the secure address/);
  await on().click(entry, "Save a copy with a password");
  const dlg = `document.querySelector('dialog[open][aria-label="Save a copy with a password"]')`;
  await on().waitFor(`${dlg}?.textContent.includes("Password protection needs the secure address")`, "it says where to go", BUSY);
  assert.equal(await on().eval(`${dlg}.querySelectorAll("input").length`), 0, "nothing to type");
  assert.deepEqual(page!.errors.splice(0), [], "no errors in the page");
});
