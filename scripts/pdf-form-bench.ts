#!/usr/bin/env -S node --experimental-strip-types
// How fast a form answers typing (round 22). Since round 21 the editor's totals and every field's look come from the
// save's own form steps run in the worker (ops.ts formResult; since round 22 its kept copy, formLive). This times them on synthetic files only (nothing of
// anyone's is read): the 1040- and W-9-style government forms (test/office-pdf-govforms.ts), the corpus form with the
// most fields (test/office-pdf-corpus.ts), a form of 1,000 fields and 50 totals on 20 pages, and the 500-page and
// pictures bench files (scripts/pdf-bench.ts) with ten amounts and a total added to their first page.
//
//   node --experimental-strip-types scripts/pdf-form-bench.ts [--browser] [--only=<name,…>] [--images-mb=<n>]
//
// In Node (the worker runs the same code): a whole run of formResult for one changed value, the first and the next ones,
// and the editor's kept copy (ops.ts formLive, round 22): made once, then each change written into it. With --browser, in the editor (the built UI on a real OS server, headless Chrome over the DevTools
// protocol): from a keystroke in an amount to the total showing its new value (or, with no total, to the result
// reaching the screen: the "bwos-pdf-form" mark), and the longest the tab was busy at a stretch meanwhile.
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { randomBytes } from "node:crypto";

const args = process.argv.slice(2), browser = args.includes("--browser"), only = args.find((a) => a.startsWith("--only="))?.slice(7).split(",");
const imagesMB = Number(args.find((a) => a.startsWith("--images-mb="))?.slice(12) ?? 44);
const { PDFDocument, PDFName, PDFString, StandardFonts, rgb } = await import("@cantoo/pdf-lib");
const { formLive, formLiveDrop, formResult, inspect } = await import("../src/office/pdf/ops.ts");
const N = (s: string) => PDFName.of(s);
type Doc = Awaited<ReturnType<typeof PDFDocument.create>>;
type Case = { name: string; bytes: Uint8Array; input: string; total: string | null; value: () => string };

/** Ten amounts and their total on a page (number formats, a SUM), as a form made with Acrobat's settings carries them. */
function amounts(doc: Doc, page: ReturnType<Doc["getPage"]>, y0 = 300) {
  const form = doc.getForm(), js = (code: string) => doc.context.obj({ S: "JavaScript", JS: PDFString.of(code) }), money = 'AFNumber_Format(2, 0, 0, 0, "", true);';
  for (let k = 0; k < 10; k++) { const t = form.createTextField(`amt${k}`); t.addToPage(page, { x: 40 + (k % 5) * 110, y: y0 - Math.floor(k / 5) * 26, width: 100, height: 18 }); t.setText(String(k + 1)); t.acroField.dict.set(N("AA"), doc.context.obj({ F: js(money), K: js(money.replace("Format", "Keystroke")) })); }
  const tot = form.createTextField("total"); tot.addToPage(page, { x: 40, y: y0 - 60, width: 160, height: 18 });
  tot.acroField.dict.set(N("AA"), doc.context.obj({ C: js(`AFSimple_Calculate("SUM", new Array (${Array.from({ length: 10 }, (_, k) => `"amt${k}"`).join(", ")}));`), F: js(money) }));
  form.acroForm.dict.set(N("CO"), doc.context.obj([tot.acroField.ref]));
}
/** 1,000 amounts and 50 totals (each the SUM of 20) on 20 pages. */
async function thousand(): Promise<Uint8Array> {
  const doc = await PDFDocument.create(), form = doc.getForm(), font = await doc.embedFont(StandardFonts.Helvetica), js = (code: string) => doc.context.obj({ S: "JavaScript", JS: PDFString.of(code) });
  const money = 'AFNumber_Format(2, 0, 0, 0, "", true);', co = [];
  for (let p = 0; p < 20; p++) {
    const page = doc.addPage([612, 792]);
    page.drawText(`Synthetic schedule, page ${p + 1} of 20`, { x: 40, y: 760, size: 12, font });
    for (let k = 0; k < 50; k++) {
      const i = p * 50 + k, t = form.createTextField(`in${i}`);
      t.addToPage(page, { x: 40 + (k % 5) * 108, y: 720 - Math.floor(k / 5) * 52, width: 96, height: 16 }); t.setText(String(i % 97));
      t.acroField.dict.set(N("AA"), doc.context.obj({ F: js(money), K: js(money.replace("Format", "Keystroke")) }));
    }
  }
  for (let j = 0; j < 50; j++) {
    const page = doc.getPage(Math.floor(j / 2.5)), t = form.createTextField(`total${j}`);
    t.addToPage(page, { x: 40 + (j % 3) * 180, y: 140 - Math.floor((j % 6) / 3) * 22 - (j % 2) * 4, width: 160, height: 16 });
    t.acroField.dict.set(N("AA"), doc.context.obj({ C: js(`AFSimple_Calculate("SUM", new Array (${Array.from({ length: 20 }, (_, k) => `"in${j * 20 + k}"`).join(", ")}));`), F: js(money) }));
    co.push(t.acroField.ref);
  }
  form.acroForm.dict.set(N("CO"), doc.context.obj(co));
  return doc.save();
}
const WORDS = "the of and to in is that for it as with was on be by at this from or have an are not but which all were when we there can more if no out so said what up its about into than them only other new some could time these two may then do first any".split(" ");
const sentence = (k: number) => Array.from({ length: 14 }, (_, i) => WORDS[(k * 31 + i * 7) % WORDS.length]).join(" ");
async function pages500(): Promise<Uint8Array> {
  const doc = await PDFDocument.create(), font = await doc.embedFont(StandardFonts.Helvetica);
  for (let p = 0; p < 500; p++) {
    const page = doc.addPage([612, 792]);
    page.drawText(`Synthetic report, page ${p + 1} of 500`, { x: 54, y: 740, size: 14, font });
    for (let l = 0; l < 44; l++) page.drawText(`${l + 1}. ${sentence(p * 44 + l)}`, { x: 54, y: 712 - l * 15, size: 9.5, font, color: rgb(0.1, 0.1, 0.1) });
  }
  amounts(doc, doc.getPage(0), 120);
  return doc.save();
}
async function images(): Promise<Uint8Array> {
  const sharp = (await import("sharp")).default, doc = await PDFDocument.create(), font = await doc.embedFont(StandardFonts.Helvetica);
  let total = 0, n = 0;
  while (total < imagesMB * 1024 * 1024) {
    const w = 3000, h = 2250, px = Buffer.alloc(w * h * 3), grain = randomBytes(w * h);
    for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) { const k = y * w + x, g = grain[k] - 128; px[k * 3] = 128 + 100 * Math.sin((x + n * 37) / 97) + g * 0.6; px[k * 3 + 1] = 128 + 100 * Math.sin((y + n * 53) / 131) + g * 0.6; px[k * 3 + 2] = 128 + 90 * Math.cos((x + y + n * 11) / 173) + g * 0.6; }
    const jpg = new Uint8Array(await sharp(px, { raw: { width: w, height: h, channels: 3 } }).jpeg({ quality: 92 }).toBuffer()), page = doc.addPage([792, 612]);
    page.drawImage(await doc.embedJpg(jpg), { x: 36, y: 60, width: 720, height: 540 });
    page.drawText(`Site photograph ${n + 1} (synthetic)`, { x: 36, y: 30, size: 11, font });
    total += jpg.length; n++;
  }
  amounts(doc, doc.getPage(0), 200);
  return doc.save();
}

// ── the cases ────────────────────────────────────────────
let tick = 0;
const cases: Case[] = [];
const want = (n: string) => !only || only.includes(n);
const { GOV_FORMS } = await import("../test/office-pdf-govforms.ts");
if (want("gov-1040")) cases.push({ name: "gov-1040", bytes: await GOV_FORMS.find((g) => g.name === "gov-1040")!.build(), input: "f1_30", total: "f1_33", value: () => String(52000 + ++tick) });
if (want("gov-w9")) cases.push({ name: "gov-w9", bytes: await GOV_FORMS.find((g) => g.name === "gov-w9")!.build(), input: "", total: null, value: () => `Pat Sample ${++tick}` });
if (want("corpus")) { // the Acrobat corpus (scripts/pdf-corpus.ts): the synthetic files, the government-style forms, the flat forms made fillable
  const { corpus } = await import("../test/office-pdf-corpus.ts"), { FLAT_FORMS } = await import("../test/office-pdf-flatforms.ts"), { findFields, makeFillable } = await import("../src/office/pdf/ops.ts");
  const all: { name: string; bytes: Uint8Array }[] = [...await corpus(), ...await Promise.all(GOV_FORMS.map(async (g) => ({ name: g.name, bytes: await g.build() })))];
  for (const ff of FLAT_FORMS) { try { const src = await ff.build(), found = await findFields(src); all.push({ name: `flat ${ff.name} -- fillable`, bytes: (await makeFillable(src, null, found.map((f) => ({ ...f, value: undefined })))).bytes }); } catch { /* one Node can't read */ } }
  let best: { name: string; bytes: Uint8Array; n: number; input: string } | null = null;
  for (const c of all) { if (cases.some((k) => k.name === c.name)) continue; /* (the 1040 is the corpus's biggest, 25 fields: measured above) */ try { const info = await inspect(c.bytes); const t = info.fields.find((f) => f.type === "text" && !f.readOnly && !f.calc); if (t && (!best || info.fields.length > best.n)) best = { name: c.name, bytes: c.bytes, n: info.fields.length, input: t.name }; } catch { /* a corpus file that doesn't open for editing */ } }
  if (best) cases.push({ name: `corpus: ${best.name} (${best.n} fields)`, bytes: best.bytes, input: best.input, total: null, value: () => `Sample ${++tick}` });
}
if (want("thousand")) cases.push({ name: "1,000 fields, 50 totals, 20 pages", bytes: await thousand(), input: "in0", total: "total0", value: () => String(100 + ++tick) });
if (want("pages")) cases.push({ name: "500 pages + amounts", bytes: await pages500(), input: "amt0", total: "total", value: () => String(100 + ++tick) });
if (want("images")) cases.push({ name: `pictures ${imagesMB} MB + amounts`, bytes: await images(), input: "amt0", total: "total", value: () => String(100 + ++tick) });
for (const c of cases) if (!c.input) c.input = (await inspect(c.bytes)).fields.find((f) => f.type === "text" && !f.readOnly && !f.calc)!.name;

// ── in Node: one form result per changed value ───────────
const rows: string[] = [];
const ms = (t: bigint) => Number(t) / 1e6;
const med = (l: number[]) => { const x = [...l].sort((a, b) => a - b); return x[Math.floor(x.length / 2)]; };
for (const c of cases) {
  const edits = (v: string) => ({ pages: null, objects: [], form: { [c.input]: v } }) as never, times: number[] = [], kept: number[] = [];
  for (let k = 0; k < 6; k++) { const t0 = process.hrtime.bigint(); const r = await formResult(c.bytes, edits(c.value())); times.push(ms(process.hrtime.bigint() - t0)); if (c.total && !Object.prototype.hasOwnProperty.call(r.fields, c.total)) throw new Error(`${c.name}: no ${c.total}`); }
  // the editor's kept copy (formLive): made once, then each change written into it
  const key = `bench-${c.name}`, first = await formLive(key, 1, edits(c.value()), { bytes: c.bytes });
  for (let k = 2; k < 12; k++) { const a = await formLive(key, k, edits(c.value())); if (a.how !== "changed") throw new Error(`${c.name}: ${a.how} ${a.why ?? ""}`); kept.push(a.ms!); }
  await formLiveDrop(key);
  rows.push(`${c.name.padEnd(40)} ${(c.bytes.length / 1048576).toFixed(1).padStart(6)} MB  whole run first ${times[0].toFixed(0).padStart(5)} ms, then ${med(times.slice(1)).toFixed(0).padStart(5)} ms; kept copy made in ${first.ms!.toFixed(0).padStart(5)} ms, then a change ${med(kept).toFixed(1).padStart(6)} ms (worst ${Math.max(...kept).toFixed(1)})`);
}
console.log("In Node (the worker's code):\n" + rows.join("\n"));

// ── in the editor ────────────────────────────────────────
if (browser) {
  const { sandbox, start, stop, TOKEN } = await import("../test/helpers.ts");
  const { findChrome, launch } = await import("../test/cdp.ts");
  const found = findChrome();
  if (!("bin" in found)) { console.log(`browser skipped: ${found.why}`); process.exit(0); }
  const REPO = join(import.meta.dirname, ".."), dist = mkdtempSync(join(tmpdir(), "bwos-formbench-dist-")), q = JSON.stringify;
  const { build } = await import("vite");
  await build({ root: REPO, configFile: join(REPO, "vite.config.ts"), logLevel: "error", build: { outDir: dist, emptyOutDir: true, copyPublicDir: false } });
  const box = await sandbox();
  mkdirSync(join(box.library, "Documents"), { recursive: true });
  const fileOf = (c: Case) => `${c.name.replace(/[^\w-]+/g, "-").replace(/-+$/, "")}.pdf`;
  for (const c of cases) writeFileSync(join(box.library, "Documents", fileOf(c)), c.bytes);
  const srv = await start(box, { BWOS_DIST: dist }), chrome = await launch(found.bin), out: string[] = [];
  try {
    for (const c of cases) {
      const page = await chrome.newPage({ width: 1400, height: 900 }), file = fileOf(c);
      try {
        await page.cookie({ name: "bwos", value: TOKEN, url: box.base });
        await page.init(`(() => { window.__long = []; try { new PerformanceObserver((l) => { for (const e of l.getEntries()) window.__long.push([e.startTime, e.duration]); }).observe({ type: "longtask", buffered: true }); } catch {} })();`);
        await page.goto(`${box.base}/?view=office`);
        await page.eval(`fetch("/os/api/office/open?loc=" + encodeURIComponent(${q(`l/Documents/${file}`)})).then((r) => r.status)`);
        await page.goto(`${box.base}/?view=office`);
        const item = `[...document.querySelectorAll("button")].find((b) => b.textContent.includes(${q(file)}))`;
        await page.waitFor(item, `${file} in Recent`, 60_000);
        await page.click(item, file);
        const input = `document.querySelector('[data-field=${q(c.input)}]')`, total = c.total ? `document.querySelector('[data-field=${q(c.total)}]')` : "null";
        await page.waitFor(input, "the form ready", 240_000);
        await page.waitFor(`performance.getEntriesByName("bwos-pdf-form").length > 0`, "the first form result", 240_000);
        await page.settle();
        const trials: number[] = [], busiest: number[] = [];
        for (let k = 0; k < 6; k++) {
          await page.eval(`(() => { const el = ${input}; el.scrollIntoView({ block: "center" }); el.focus(); el.select?.(); })()`);
          await page.settle();
          await page.eval(`(() => { const t = ${total}, before = t ? t.value : null, marks = performance.getEntriesByName("bwos-pdf-form").length, t0 = performance.now(); window.__t0 = t0;
            window.__done = new Promise((res) => { const check = () => { const ok = t ? t.value !== before : performance.getEntriesByName("bwos-pdf-form").length > marks; if (ok) res(performance.now() - t0); else requestAnimationFrame(check); }; requestAnimationFrame(check); }); return true; })()`);
          await page.type(c.value());
          const took = await page.eval<number>(`Promise.race([window.__done, new Promise((r) => setTimeout(() => r(-1), 60000))])`);
          await new Promise((r) => setTimeout(r, 300)); // (anything the change set off since)
          const long = await page.eval<number>(`Math.max(0, ...window.__long.filter(([s]) => s >= window.__t0).map(([, d]) => d))`);
          trials.push(took); busiest.push(long);
        }
        const all = await page.eval<[number, number]>(`[window.__long.length, Math.max(0, ...window.__long.map(([, d]) => d))]`);
        // (the observer itself checked: a task kept busy on purpose for 80 ms is seen)
        await page.eval(`setTimeout(() => { const t = performance.now(); while (performance.now() - t < 80) {} }, 0)`); await new Promise((r) => setTimeout(r, 300));
        const seen = await page.eval<number>(`Math.max(0, ...window.__long.map(([, d]) => d))`);
        if (seen < 80) out.push(`  (the long-task observer didn't see an 80 ms task: busy times above can't be trusted)`);
        const rest = trials.slice(1).sort((a, b) => a - b);
        out.push(`${c.name.padEnd(40)} keystroke to ${c.total ? "the total shown" : "the result shown"}: first ${trials[0].toFixed(0).padStart(5)} ms, median ${rest[Math.floor(rest.length / 2)].toFixed(0).padStart(5)} ms, worst ${Math.max(...trials).toFixed(0).padStart(5)} ms; longest busy ${Math.max(...busiest).toFixed(0)} ms (opening the file: ${all[0]} long tasks, the longest ${all[1].toFixed(0)} ms)`);
        if (page.errors.length) out.push(`  page errors: ${page.errors.slice(0, 2).join(" | ").slice(0, 200)}`);
      } catch (e: any) { out.push(`${c.name}: failed: ${String(e?.message ?? e).slice(0, 200)}`); } finally { await page.close(); }
    }
  } finally {
    await chrome.close(); await stop(srv);
    rmSync(dist, { recursive: true, force: true }); rmSync(box.dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
  }
  console.log("In the editor:\n" + out.join("\n"));
}
