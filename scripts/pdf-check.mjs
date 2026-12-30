#!/usr/bin/env node
// PDF check (Mac only, for building Office): opens a copy of a PDF in Adobe Acrobat and reports what Acrobat sees in it:
// whether it opened cleanly (or repaired it, or refused it with a message), its page count, every form field's value
// and check box / radio state, and every signature field's status from signatureValidate(). The owner allowed these checks
// on 2026-10-12 ("Yes, allow Acrobat checks").
//
//   node scripts/pdf-check.mjs <file.pdf> [<file.pdf>…] [--keep-open]
//   node scripts/pdf-check.mjs --corpus <folder> [--resume]   (what scripts/pdf-corpus.ts wrote, held to its manifest;
//                                                              --resume skips files the last run already read cleanly)
//
// What Acrobat sees is read with Acrobat JavaScript through AppleScript's `do script`, never from the screen. Acrobat is
// driven by the safe driver in scripts/acrobat-driver.mjs (shared with the AF oracle), whose rules hold: only when
// Acrobat has no documents open, copies staged in ~/Projects/.office-check/Acrobat/, only its own copy closed (without
// saving), Acrobat quit only when this run started it, a prompt answered only when it names the run's own copy, no
// password ever typed, no screenshots.
// Prints a JSON array, one object per file; exit 0 = every file opened and was read, 1 = one wasn't, 3 = Acrobat is busy
// (someone's documents or a dialog), or a prompt stopped the run and was left on screen.

import { existsSync, readFileSync, rmSync, writeFileSync, realpathSync } from "node:fs";
import { basename, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
// a command, never a module: importing it must not open Acrobat (it acts at load)
if (!process.argv[1] || ((p) => { try { return realpathSync(p); } catch { return resolve(p); } })(process.argv[1]) !== fileURLToPath(import.meta.url)) throw new Error("pdf-check.mjs is a command: run it with node, don't import it.");
import { answer, begin, closeCopy, doScript, finish, modified, openCopy, stillFree } from "./acrobat-driver.mjs";

const args = process.argv.slice(2), keepOpen = args.includes("--keep-open"), corpusAt = args.indexOf("--corpus");
const corpusDir = corpusAt >= 0 ? args[corpusAt + 1] : null;
// --corpus <folder>: every file scripts/pdf-corpus.ts wrote there, held to its manifest (pages, the filled check box and
// text, whether each signature should hold); files that open only with a password are skipped, never typed in.
const manifest = corpusDir ? JSON.parse(readFileSync(join(corpusDir, "manifest.json"), "utf8")) : null;
const skipped = manifest ? manifest.filter((m) => m.password || m.refused).map((m) => ({ file: m.file, skipped: m.password ? "opens only with a password (never typed into Acrobat)" : `the save path refused it: ${m.refused}` })) : [];
// --resume (with --corpus): files the last run's acrobat.json already read with nothing to disagree on are kept as they were
const resume = args.includes("--resume") && corpusDir && existsSync(join(corpusDir, "acrobat.json"))
  ? JSON.parse(readFileSync(join(corpusDir, "acrobat.json"), "utf8")).filter((r) => r.file && ((r.ok && Array.isArray(r.disagrees) && !r.disagrees.length) || r.inputNotOpened)) : [];
const done = new Set(resume.map((r) => r.file));
const files = manifest ? manifest.filter((m) => !m.password && !m.refused).map((m) => join(corpusDir, m.file)).filter((f) => !done.has(resolve(f))) : args.filter((a) => !a.startsWith("--"));
if ((!files.length && !done.size) || files.some((f) => !existsSync(f))) { console.error("usage: node scripts/pdf-check.mjs <file.pdf> [<file.pdf>…] [--keep-open]\n       node scripts/pdf-check.mjs --corpus <folder written by scripts/pdf-corpus.ts>"); process.exit(2); }

// What Acrobat should agree with, from the manifest: [] when it does, else what it disagrees on.
// signatureValidate(): 0 blank, 1 not checked, 2 invalid, 3 valid with the signer not verified (a throwaway
// certificate), 4 valid and verified.
function disagrees(m, r) {
  const s = r.sees, out = [];
  if (!r.opened || typeof s !== "object" || s.error) return [r.error ?? s?.error ?? "didn't open"];
  if (m.pages !== undefined && s.pages !== m.pages) out.push(`pages ${s.pages}, expected ${m.pages}`);
  if (m.checked) {
    const f = s.fields.find((x) => x.name === m.checked);
    if (!f) out.push(`no field ${m.checked}`);
    else if (!f.checked?.some(Boolean) || f.value === "Off") out.push(`${m.checked} not checked (value ${f.value})`);
  }
  for (const [k, v] of Object.entries(m.text ?? {})) { const f = s.fields.find((x) => x.name === k); if (f?.value !== v) out.push(`${k} is "${f?.value}", expected "${v}"`); }
  // the government-style forms: every check box that should be on, every one that should be off, each radio group's pick
  for (const k of m.checks ?? []) { const f = s.fields.find((x) => x.name === k); if (!f) out.push(`no field ${k}`); else if (!f.checked?.some(Boolean)) out.push(`${k} not checked (value ${f.value})`); }
  for (const k of m.unchecked ?? []) { const f = s.fields.find((x) => x.name === k); if (f?.checked?.some(Boolean)) out.push(`${k} checked, expected not (value ${f.value})`); }
  for (const [k, v] of Object.entries(m.radio ?? {})) { const f = s.fields.find((x) => x.name === k); if (f?.value !== v) out.push(`${k} picks "${f?.value}", expected "${v}"`); }
  if (m.noFields && s.fields.length) out.push(`${s.fields.length} field(s) left, expected none (flattened)`);
  if (m.fieldCount !== undefined && s.fields.length !== m.fieldCount) out.push(`${s.fields.length} field(s), expected ${m.fieldCount}`);
  for (const [k, n] of Object.entries(m.combs ?? {})) { const f = s.fields.find((x) => x.name === k); if (!f) out.push(`no field ${k}`); else if (!f.comb || f.charLimit !== n) out.push(`${k}: comb ${f.comb}, ${f.charLimit} boxes, expected a comb of ${n}`); }
  if (m.signatures) {
    const sigs = s.fields.filter((x) => x.type === "signature" && x.status !== 0);
    if (sigs.length !== m.signatures.length) out.push(`${sigs.length} signature(s), expected ${m.signatures.length}`);
    sigs.forEach((x, i) => { const want = m.signatures[i]; if (want !== undefined && (want ? !(x.status >= 3) : x.status >= 3)) out.push(`signature ${x.name}: ${x.statusText} (status ${x.status}), expected ${want ? "valid" : "invalid"}`); });
  }
  return out;
}

// What Acrobat sees in the document named `name` (Acrobat JavaScript, run by `do script`)
const READ = (name) => `(function () {
  var d = null, all = app.activeDocs;
  for (var i = 0; i < all.length; i++) if (all[i].documentFileName == ${JSON.stringify(name)}) d = all[i];
  try { if (!d && this && this.documentFileName == ${JSON.stringify(name)}) d = this; } catch (e) {}
  if (!d) return JSON.stringify({ error: "not among the open documents", open: all.length });
  var out = { pages: d.numPages, fields: [], dirty: d.dirty };
  for (var k = 0; k < d.numFields; k++) {
    var n = d.getNthFieldName(k), f = d.getField(n), o = { name: n, type: f.type };
    try {
      if (f.type == "checkbox" || f.type == "radiobutton") { o.value = String(f.value); o.exports = f.exportValues ? f.exportValues.map(String) : null; o.checked = []; var w = f.exportValues ? f.exportValues.length : 1; for (var j = 0; j < w; j++) o.checked.push(f.isBoxChecked(j) ? 1 : 0); }
      else if (f.type == "signature") { o.status = f.signatureValidate(); var s = f.signatureInfo(); o.statusText = String(s.statusText); o.docValidity = s.docValidity; o.objValidity = s.objValidity; o.signer = s.name ? String(s.name) : ""; }
      else { o.value = String(f.value); if (f.type == "text") { o.comb = !!f.comb; o.charLimit = f.charLimit; } }
    } catch (e) { o.error = String(e); }
    out.fields.push(o);
  }
  return JSON.stringify(out);
})()`;

async function check(file) {
  const { result, stop, staged, name } = await openCopy(file);
  if (stop || !result.opened) return { result, stop, staged, name };
  const prompts = result.prompts ?? [];
  const r = await doScript(READ(name), 60);
  if (!r.ok) {
    result.error = `do script failed: ${r.err}`;
    const h = await answer(name, prompts);
    if (h) Object.assign(result, h);
    return { result, stop: !!h, staged, name };
  }
  try { result.sees = JSON.parse(r.out); } catch { result.sees = r.out; }
  const mod = await modified(name);
  if (mod !== null) result.modifiedOnOpen = mod; // (Acrobat marks a file it had to repair as changed the moment it opens)
  result.ok = typeof result.sees === "object" && !result.sees.error;
  return { result, stop: false, staged, name };
}

const out = [];
let code = 0, startedHere = false, began = false;
try {
  const b = await begin();
  if (b.busy) { console.log(JSON.stringify([{ busy: true, ...b.busy }], null, 2)); process.exit(3); }
  began = true; startedHere = b.startedHere;
  for (const f of files) {
    const why = await stillFree();
    if (why) { out.push({ busy: true, note: why }); code = 3; break; }
    const t0 = Date.now(), { result, stop, staged, name } = await check(f);
    if (!keepOpen && result.opened) {
      const c = await closeCopy(name);
      if (!c.ok) { result.closeError = c.err; code = 3; }
    }
    if (!keepOpen && !result.stopped && !result.closeError) rmSync(staged, { force: true });
    result.seconds = Math.round((Date.now() - t0) / 100) / 10;
    out.push(result);
    if (!result.ok) code = Math.max(code, 1);
    if (stop || result.closeError) { code = 3; break; }
  }
} catch (e) {
  out.push({ error: String(e?.message ?? e) }); code = 1;
} finally { if (began) await finish(startedHere, !keepOpen && code !== 3); }
if (manifest) {
  const byFile = new Map(manifest.map((m) => [resolve(join(corpusDir, m.file)), m]));
  for (const r of out) { const m = byFile.get(r.file); if (m) { r.disagrees = disagrees(m, r); if (r.disagrees.length) code = Math.max(code, 1); } }
  out.unshift(...resume);
  out.push(...skipped);
  writeFileSync(join(corpusDir, "acrobat.json"), JSON.stringify(out, null, 2));
  // an input file the manifest expects nothing of (one of the corpus's deliberately broken originals) that Acrobat won't
  // open either is listed apart: what matters is that the OS's saved copies of it open
  for (const r of out) { const m = byFile.get(r.file); if (m && m.pages === undefined && !r.opened && r.disagrees?.length) { r.inputNotOpened = r.disagrees; r.disagrees = []; } }
  code = out.some((r) => r.disagrees?.length) ? Math.max(code === 1 ? 0 : code, 1) : (code === 1 ? 0 : code);
  const notOpened = out.filter((r) => r.inputNotOpened);
  if (notOpened.length) console.log(`inputs Acrobat won't open (deliberately broken originals): ${notOpened.map((r) => basename(r.file)).join(", ")}`);
  const bad = out.filter((r) => r.disagrees?.length);
  console.log(`${out.length - skipped.length} checked in Acrobat, ${skipped.length} skipped, ${bad.length} disagree (all in ${join(corpusDir, "acrobat.json")})`);
  for (const r of bad) console.log(`  ${basename(r.file)}: ${r.disagrees.join("; ")}`);
} else console.log(JSON.stringify(out, null, 2));
process.exit(code);
