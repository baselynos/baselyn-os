#!/usr/bin/env node
// The AF oracle (Mac only, for building Office): what Adobe Acrobat's own form helpers answer, recorded so the OS's
// formcalc.ts can be held to them (test/office-pdf-af-oracle.test.ts). Acrobat is only watched from outside, the way a
// person filling a form sees it: nothing of Acrobat is read, copied or taken apart, never a helper's source, only what
// its own fields do.
//
//   cd ~/Projects/bwos-office-pdf && node scripts/pdf-af-oracle.mjs
//
// One command, run by the owner from his terminal (an agent's launch of Acrobat is refused by Claude Code's safety check).
// It writes test/fixtures/office/pdf/af-oracle.json.gz and says how many answers it read. Other options:
//   --dry         write nothing and open nothing: print how many cases there are and check the scripts parse
//   --selftest    run the form's own scripts in Node against stand-ins (no Acrobat): checks the plumbing only
//   --out <file>  write the answers somewhere else
//   --list <file> write the table of cases (no answers) as JSON, and open nothing
//
// How (the second design: Acrobat makes its own event objects, nothing of Acrobat's is swapped). A generated form has
// one field per case, carrying the real field actions a form made with Acrobat's settings carries: Format
// AFNumber_Format(…), AFDate_FormatEx(…), AFSpecial_Format(…)…, Keystroke AFNumber_Keystroke(…)…, Validate
// AFRange_Validate(…), and the totals' Calculate AFSimple_Calculate(…) or simplified field notation, over inputs a, b,
// c, a check box whose on-state is /10, one whose on-state is /Yes and a radio pair whose export values are 5 and 25.
// Each action calls the helper exactly as such a form does, then, in the same script and so with Acrobat's own event
// object, appends [case id, event name, event.value, event.rc, event.willCommit, the colour it left] to the document's
// this.oracleOut. The driver (`do script`) sets each case's field.value, which runs the field's own events the way a
// committed value does (for a total: its inputs set, with the form's calculations on, then calculateNow; for any other
// case the calculations are off meanwhile, and only the field asked about records), and reads this.oracleOut back as
// JSON a batch at a time. Which events a value set by a script runs is asked first, on a probe field: a class of cases whose event
// doesn't run that way (a keystroke that only a real key press runs) is recorded as not askable, never faked.
// Alerts a helper raises when it refuses (a commit or a range check) are quietened by pointing app.alert at a function
// that does nothing for the length of a batch, and put back after; if Acrobat won't allow that, the cases that could
// raise one aren't run, so no alert is ever left on screen by this run. The form is opened by the safe driver
// (scripts/acrobat-driver.mjs): only when Acrobat has no documents open, its own staged copy, only that copy closed
// and without saving, no screenshots, a prompt answered only when it names the copy.

import { gzipSync } from "node:zlib";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync, realpathSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
// a command, never a module: importing it must not open Acrobat (it acts at load)
if (!process.argv[1] || ((p) => { try { return realpathSync(p); } catch { return resolve(p); } })(process.argv[1]) !== fileURLToPath(import.meta.url)) throw new Error("pdf-af-oracle.mjs is a command: run it with node, don't import it.");
import { createContext, runInContext } from "node:vm";
import { PDFArray, PDFDict, PDFDocument, PDFHexString, PDFName, PDFString } from "@cantoo/pdf-lib";

const REPO = resolve(import.meta.dirname, "..");
const args = process.argv.slice(2), dry = args.includes("--dry"), selftest = args.includes("--selftest");
const outAt = args.indexOf("--out"), OUT = outAt >= 0 ? resolve(args[outAt + 1]) : join(REPO, "test/fixtures/office/pdf/af-oracle.json.gz");

// ── The cases ─────────────────────────────────────────────
// { id, kind: format | keystroke | validate | calculate, fn, args, input, set? } — the id is what the test and its known
// list name a case by.
const cases = [];
const add = (kind, fn, a, input, set) => cases.push({ id: `${kind}|${fn}(${a.map((x) => JSON.stringify(x)).join(",")})|${set ? JSON.stringify(set) : JSON.stringify(input)}`, kind, fn, args: a, input, ...(set ? { set } : {}) });

const NUMS = ["1234.5", "-1234.5", "0", "-0.004", "1234", "1,234.5", "1.234,5", "1234,5", "1'234.5", "1 234,5", "abc", "", "++12", "+12", "-12", "(12)", "(-12)", "+-12", "12-", ".5", "5.", "1.2.3", " 12 ", "$12", "-$12", "$-12", "12$", "1e3", "0.125", "-0.125", "999999.995", "12,34", "1,2345.6"];
const NEGS = ["-1234.5", "-0.004", "-12", "(12)", "-$12", "$-12", "-0.125", "-0.005"];
const CURR = [["", true], ["$", true], ["€", false]];
for (const dec of [0, 2]) for (const sep of [0, 1, 2, 3, 4]) for (const [cur, pre] of CURR) {
  for (const neg of [0, 1, 2, 3]) for (const v of neg ? NEGS : NUMS) add("format", "AFNumber_Format", [dec, sep, neg, 0, cur, pre], v);
  for (const neg of [0, 2]) for (const v of NUMS) add("keystroke", "AFNumber_Keystroke", [dec, sep, neg, 0, cur, pre], v);
}
const PCTS = ["0.25", "-0.25", "1", "0", "25%", "abc", "", "0.125", "1,234.5", "1.234,5", "++1", "(0.5)", ".5"];
for (const dec of [0, 2]) for (const sep of [0, 1, 2, 3, 4]) {
  for (const pre of [false, true]) for (const v of PCTS) add("format", "AFPercent_Format", [dec, sep, pre], v);
  for (const v of PCTS) add("keystroke", "AFPercent_Keystroke", [dec, sep], v);
}
const DATE_PATTERNS = ["mm/dd/yyyy", "m/d/yy", "m/d/yyyy", "dd.mm.yyyy", "dd/mm/yyyy", "yyyy-mm-dd", "yyyymmdd", "yyyy-mm-ddTHH:MM", "yyyy-mm-dd HH:MM", "m/d", "d-mmm", "mmm d, yyyy", "mmmm yyyy", "mm/yy", "dddd, mmmm d, yyyy", "d mmm yyyy h:MM tt", "m/d/yy h:MM tt", "dd-mmm-yy"];
const DATES = ["02/29/2024", "2/29/2026", "02/29/2026", "2/30", "2/29", "3/1", "20261012", "2026101", "202610121", "2026-10-12", "2026-10-12T14:30", "2026-10-12 14:30", "2026-03-08 02:30", "2026-03-08T02:30", "2026-11-01 01:30", "13/01/2026", "01/13/2026", "1/2/26", "Jan 5, 2026", "5-Jan", "29-Feb", "October 2026", "Friday, December 30, 2011", "Monday, December 30, 2011", "30.12.2011", "12/2026", "4 Oct 2026 2:15 am", "3/14/26 1:30 pm", "3/14/26 13:30", "", "abc", "1/1/1900", "12/31/9999", "2026", "5-Jan-26", "1/2/3/4"];
for (const p of DATE_PATTERNS) for (const v of DATES) { add("format", "AFDate_FormatEx", [p], v); add("keystroke", "AFDate_KeystrokeEx", [p], v); }
const DATES_SHORT = ["1/2/26", "01/02/2026", "Jan 5, 2026", "5-Jan", "5-Jan-26", "26-01-05", "2/29", "3/14/26 1:30 pm", "abc", ""];
for (let n = 0; n <= 14; n++) for (const v of DATES_SHORT) { add("format", "AFDate_Format", [n], v); add("keystroke", "AFDate_Keystroke", [n], v); }
const TIMES = ["14:30", "2:30 pm", "2:30 PM", "2:30pm", "2:30 p.m.", "25:00", "14:61", "14:30:15", "2:30", "12:00 am", "12:00 pm", "0:00", "", "abc", "1430", "14.30", "13:00 pm"];
for (const p of ["HH:MM", "h:MM tt", "HH:MM:ss", "h:MM:ss tt"]) for (const v of TIMES) { add("format", "AFTime_FormatEx", [p], v); add("keystroke", "AFTime_KeystrokeEx", [p], v); }
for (let n = 0; n <= 3; n++) for (const v of TIMES) { add("format", "AFTime_Format", [n], v); add("keystroke", "AFTime_Keystroke", [n], v); }
const SPECIALS = ["92101", "92101-1234", "921011234", "92101 1234", "(619) 555-1234", "(619)555-1234", "619-555-1234", "619.555.1234", "6195551234", "555-1234", "5551234", "123-45-6789", "123456789", "123 45 6789", "1234", "abc", ""];
for (let n = 0; n <= 3; n++) for (const v of SPECIALS) { add("format", "AFSpecial_Format", [n], v); add("keystroke", "AFSpecial_Keystroke", [n], v); }
const MASKED = ["123-45-6789", "123456789", "ABC-123", "abc123", "A1b2", "(619) 555-1234", "6195551234", "12/34", "1234", ""];
for (const m of ["999-99-9999", "AAA-999", "OOOO", "(999) 999-9999", "99/99", "XX-99"]) for (const v of MASKED) { add("format", "AFSpecial_KeystrokeEx", [m], v); add("keystroke", "AFSpecial_KeystrokeEx", [m], v); }
const RANGED = ["0", "100", "101", "-1", "50.5", "10", "9.99", "5", "5.5", "-5.5", "-5.51", "abc", "", "1,000", "1e2", "0100"];
for (const r of [[true, 0, true, 100], [true, 10, false, 0], [false, 0, true, 5], [true, -5.5, true, 5.5], [false, 0, false, 0]]) for (const v of RANGED) add("validate", "AFRange_Validate", r, v);
// totals: the fields hold `set` (a text value, a check box on or off, a radio button by its place or off)
const SETS = [{ a: "2", b: "3" }, { a: "2", b: "" }, { a: "", b: "" }, { a: "1,234.5", b: "1" }, { a: "abc", b: "2" }, { a: "0.1", b: "0.2" }, { a: "-2", b: "3" }, { a: "$5", b: "1" }, { a: "1.5e2", b: "1" }, { a: "1.234,5", b: "1" }, { a: " 4 ", b: "1" }];
for (const op of ["SUM", "AVG", "PRD", "MIN", "MAX"]) {
  for (const s of SETS) add("calculate", "AFSimple_Calculate", [op, ["a", "b"]], "", s);
  for (const s of [{ a: "2", cb: true }, { a: "2", cb: false }, { a: "2", cy: true }, { a: "2", cy: false }, { a: "2", rb: 0 }, { a: "2", rb: 1 }, { a: "2", rb: null }]) add("calculate", "AFSimple_Calculate", [op, ["a", Object.keys(s)[1]]], "", s);
  add("calculate", "AFSimple_Calculate", [op, "a, b"], "", { a: "2", b: "3" });
  add("calculate", "AFSimple_Calculate", [op, ["a", "b", "c"]], "", { a: "2", b: "3", c: "" });
}
// simplified field notation, as Acrobat writes it (its expression in a comment, then the same with AFMakeNumber)
const SFN = (expr, js) => ({ expr, js: `/** BVCALC ${expr} EVCALC **/ event.value = ${js};` });
for (const { expr, js } of [SFN("a + b", 'AFMakeNumber(getField("a").value) + AFMakeNumber(getField("b").value)'), SFN("a * b / 2", 'AFMakeNumber(getField("a").value) * AFMakeNumber(getField("b").value) / 2'), SFN("(a - b) * 3", '(AFMakeNumber(getField("a").value) - AFMakeNumber(getField("b").value)) * 3'), SFN("a / b", 'AFMakeNumber(getField("a").value) / AFMakeNumber(getField("b").value)')])
  for (const s of [{ a: "6", b: "3" }, { a: "", b: "3" }, { a: "1,5", b: "2" }, { a: "0.1", b: "0.2" }, { a: "7", b: "0" }]) cases.push({ id: `calculate|SFN(${JSON.stringify(expr)})|${JSON.stringify(s)}`, kind: "calculate", fn: "SFN", args: [expr], js, input: "", set: s });

// ── The form: a field per case, carrying its helper as its own action ──
const lit = (v) => JSON.stringify(v).replace(/[\u007f-￿]/g, (c) => `\\u${c.charCodeAt(0).toString(16).padStart(4, "0")}`); // (plain ASCII through AppleScript and in the PDF)
const FORM = { cb: { export: "10" }, cy: { export: "Yes" }, rb: { exports: ["5", "25"] } };
/** What every action appends, after its helper: the case the driver is on, and Acrobat's own event as it left it. */
// (the case and the field asked about are set by the driver on the document, this.oracleCase / this.oracleField, and
// the record goes to this.oracleOut; Acrobat's \`global\` object carries the same, in case a document property set by
// a script isn't seen by the field's own scripts; the driver clears both)
const REC = `\ntry { var bwosG = typeof global != "undefined" ? global : {}, bwosId = this.oracleCase || bwosG.bwosOracleCase, bwosOnly = this.oracleField || bwosG.bwosOracleField;
if (bwosId && (!bwosOnly || !event.target || String(event.target.name) == bwosOnly)) { var bwosRec = [bwosId, String(event.name), event.value === undefined || event.value === null ? null : String(event.value), event.rc, event.willCommit === undefined ? null : !!event.willCommit, event.target && event.target.textColor ? String(event.target.textColor) : null, event.target ? String(event.target.name) : null];
try { if (!this.oracleOut) this.oracleOut = []; this.oracleOut.push(bwosRec); } catch (bwosE1) {} if (!bwosG.bwosOracleOut) bwosG.bwosOracleOut = []; bwosG.bwosOracleOut.push(bwosRec); } } catch (bwosErr) {}`;
const call = (c) => `${c.fn}(${c.args.map(lit).join(", ")});`;
/** A total's script as a form made with Acrobat's settings writes it. */
const calcJs = (c) => (c.fn === "SFN" ? c.js : `AFSimple_Calculate(${lit(c.args[0])}, ${Array.isArray(c.args[1]) ? `new Array(${c.args[1].map(lit).join(", ")})` : lit(c.args[1])});`);
const calcKey = (c) => `${c.fn}|${lit(c.args)}|${c.js ?? ""}`;
const TOTALS = [...new Set(cases.filter((c) => c.kind === "calculate").map(calcKey))];
const fieldOf = (c, i) => (c.kind === "calculate" ? `t${TOTALS.indexOf(calcKey(c))}` : `q${i}`);
const ACTION = { format: "F", keystroke: "K", validate: "V" };
/** The fields and their actions (name → { F?, K?, V?, C? }), for the PDF and for the self-test. */
function actions() {
  const out = new Map();
  cases.forEach((c, i) => { if (c.kind !== "calculate") out.set(fieldOf(c, i), { [ACTION[c.kind]]: call(c) + REC }); });
  TOTALS.forEach((k, i) => { const c = cases.find((x) => x.kind === "calculate" && calcKey(x) === k); out.set(`t${i}`, { C: calcJs(c) + REC }); });
  // the probe: which of a field's own events a value set by a script runs
  out.set("probe", { K: REC.trim(), V: REC.trim(), F: REC.trim() });
  return out;
}
async function form() {
  const doc = await PDFDocument.create(), f = doc.getForm(), N = (s) => PDFName.of(s), acts = actions(), co = [];
  // (round 20) each script as a hex string: in a literal one a backslash before a letter is dropped (ISO 32000
  // §7.3.4.2), so the first run's \u20ac reached Acrobat as u20ac
  const js = (code) => doc.context.obj({ S: "JavaScript", JS: PDFHexString.fromText(code) });
  let page = null, n = 0;
  const place = () => { if (n % 1200 === 0) page = doc.addPage([612, 792]); const k = n++ % 1200, col = k % 20, row = Math.floor(k / 20); return { x: 6 + col * 30, y: 780 - (row + 1) * 12.5, width: 28, height: 11 }; };
  for (const nme of ["a", "b", "c"]) f.createTextField(nme).addToPage(page ?? (page = doc.addPage([612, 792])), place());
  const cb = f.createCheckBox("cb"); cb.addToPage(page, place());
  for (const w of cb.acroField.getWidgets()) { const ap = w.dict.lookup(N("AP"), PDFDict); for (const k of ["N", "D"]) { const d = ap.lookupMaybe(N(k), PDFDict); if (!d) continue; for (const key of d.keys()) if (key.decodeText() !== "Off") { const v = d.get(key); d.delete(key); d.set(N("10"), v); } } w.dict.set(N("AS"), N("Off")); }
  f.createCheckBox("cy").addToPage(page, place());
  const rb = f.createRadioGroup("rb"); rb.addOptionToPage("lo", page, place()); rb.addOptionToPage("hi", page, place());
  rb.acroField.dict.set(N("Opt"), doc.context.obj([PDFString.of("5"), PDFString.of("25")]));
  for (const [name, a] of acts) {
    const t = f.createTextField(name); t.setText("init"); t.addToPage(page, place());
    t.acroField.dict.set(N("AA"), doc.context.obj(Object.fromEntries(Object.entries(a).map(([k, code]) => [k, js(code)]))));
    if (a.C) co.push(t.acroField.ref);
  }
  doc.getForm().acroForm.dict.set(N("CO"), doc.context.obj(co)); // (Acrobat works totals out in this order, and only these)
  return doc.save();
}

// ── The driver's scripts ──────────────────────────────────
/** The case (and the field asked about) set on the document and on \`global\`; what was recorded, from the document's
 *  this.oracleOut, else from \`global\`; both cleared after. */
const STORE = `var G = typeof global != "undefined" ? global : {};
  function ask(id, only) { d.oracleCase = id; d.oracleField = only; G.bwosOracleCase = id; G.bwosOracleField = only; }
  function takeOut() { var a = d.oracleOut && d.oracleOut.length ? d.oracleOut : G.bwosOracleOut || []; d.oracleOut = []; G.bwosOracleOut = []; return a; }
  function done() { ask(null, null); try { delete G.bwosOracleCase; delete G.bwosOracleField; delete G.bwosOracleOut; } catch (e) {} }`;
const NAME_FIND = (name) => `var d = null, all = app.activeDocs; for (var i = 0; i < all.length; i++) if (all[i].documentFileName == ${lit(name)}) d = all[i]; try { if (!d && this && this.documentFileName == ${lit(name)}) d = this; } catch (e) {} if (!d) return JSON.stringify({ error: "not among the open documents" });`;
/** What Acrobat is, whether app.alert can be quietened (no alert is raised to find out), and which of a field's own
 *  events a value set by a script runs (the probe field records each). */
const PROBE = (name) => `(function () {
  ${NAME_FIND(name)}
  var r = { viewer: String(app.viewerVersion), variation: String(app.viewerVariation), platform: String(app.platform), language: String(app.language), tz: new Date().getTimezoneOffset(), now: new Date().getTime(), date: String(new Date()) };
  var hush = function () { return 1; }, real = app.alert;
  try { app.alert = hush; } catch (e) { r.alertError = String(e); }
  r.alertQuiet = app.alert === hush;
  try { app.alert = real; } catch (e) {}
  r.alertBack = app.alert === real;
  ${STORE}
  takeOut();
  try { var p = d.getField("probe"); ask("probe", null); p.value = "1"; p.value = "2"; ask("calc", null); d.calculate = true; d.getField("a").value = "4"; d.calculateNow(); } catch (e) { r.probeError = String(e); }
  ask(null, null);
  r.store = d.oracleOut && d.oracleOut.length ? "this.oracleOut" : G.bwosOracleOut && G.bwosOracleOut.length ? "global" : "none";
  r.seen = takeOut(); done();
  return JSON.stringify(r);
})()`;
/** One batch of cases: each case's value set (a total's inputs set and the form worked out), the records read back. */
function batchJs(name, steps, quiet) {
  return `(function () {
  ${NAME_FIND(name)}
  var hush = function () { return 1; }, realAlert = app.alert, realBeep = app.beep;
  if (${quiet ? "true" : "false"}) { try { app.alert = hush; } catch (e) {} if (app.alert !== hush) { try { app.alert = realAlert; } catch (e) {} return JSON.stringify({ error: "app.alert can't be quietened" }); } }
  try { app.beep = function () {}; } catch (e) {}
  var steps = ${lit(steps)}, problems = [], calcWas = d.calculate;
  ${STORE}
  takeOut();
  for (var k = 0; k < steps.length; k++) {
    var s = steps[k];
    try {
      if (s[1] == "calc") {
        d.calculate = true; ask(s[0], s[3]); // (the totals are worked out; only the case's own total records)
        var v = s[2];
        d.getField("a").value = v.a === undefined ? "" : v.a; d.getField("b").value = v.b === undefined ? "" : v.b; d.getField("c").value = v.c === undefined ? "" : v.c;
        d.getField("cb").checkThisBox(0, v.cb === true); d.getField("cy").checkThisBox(0, v.cy === true);
        if (v.rb === 0 || v.rb === 1) d.getField("rb").checkThisBox(v.rb, true); else d.getField("rb").value = "Off";
        d.calculateNow();
      } else { d.calculate = false; var f = d.getField(s[1]); if (s[3]) f.textColor = color.black; ask(s[0], s[1]); f.value = s[2]; } // (no totals worked out for a field that isn't one)
    } catch (e) { problems.push([s[0], String(e)]); }
    ask(null, null);
  }
  d.calculate = calcWas;
  var out = takeOut(); done();
  try { app.alert = realAlert; } catch (e) {}
  try { app.beep = realBeep; } catch (e) {}
  return JSON.stringify({ records: out, problems: problems });
})()`;
}
/** The steps for a list of cases: [case id, field, value, reset the colour first] or [case id, "calc", the inputs, the total]. */
const stepsOf = (list) => list.map((c) => (c.kind === "calculate" ? [c.id, "calc", c.set, fieldOf(c, cases.indexOf(c))] : [c.id, fieldOf(c, cases.indexOf(c)), c.input, c.fn === "AFNumber_Format" ? 1 : 0]));
/** What a case's records say: the last record of its own event (Format, Keystroke with willCommit, Validate) on its
 *  own field, or of the total's Calculate. */
function answerOf(c, recs) {
  const field = fieldOf(c, cases.indexOf(c)), want = { format: "Format", keystroke: "Keystroke", validate: "Validate", calculate: "Calculate" }[c.kind];
  const mine = recs.filter((r) => r[0] === c.id && r[1] === want && r[6] === field && (c.kind !== "keystroke" || r[4] === true));
  const r = mine[mine.length - 1];
  return r ? { value: r[2], rc: r[3], color: r[5] } : null;
}
const needsQuiet = (c) => c.kind === "keystroke" || c.kind === "validate";
const BATCH = 300;
const batches = (list) => { const out = []; for (let i = 0; i < list.length; i += BATCH) out.push(list.slice(i, i + BATCH)); return out; };

// ── --list, --dry and --selftest: no Acrobat ─────────────
const listAt = args.indexOf("--list");
if (listAt >= 0) { writeFileSync(resolve(args[listAt + 1]), JSON.stringify({ form: FORM, cases }, null, 1)); console.log(`${cases.length} cases written to ${resolve(args[listAt + 1])}`); process.exit(0); }
if (dry || selftest) {
  const groups = [cases.filter((c) => !needsQuiet(c)), cases.filter(needsQuiet)];
  for (const [g, list] of groups.entries()) for (const b of batches(list)) new Function(`return ${batchJs("oracle.pdf", stepsOf(b), g === 1)}`);
  new Function(`return ${PROBE("oracle.pdf")}`);
  for (const [, a] of actions()) for (const code of Object.values(a)) new Function(code); // (every action parses)
  const by = {}; for (const c of cases) by[`${c.kind} ${c.fn}`] = (by[`${c.kind} ${c.fn}`] ?? 0) + 1;
  console.log(`${cases.length} cases, ${actions().size} fields with their own actions; every script parses.`);
  for (const [k, n] of Object.entries(by)) console.log(`  ${k}: ${n}`);
  if (selftest) await selfTest();
  process.exit(0);
}

/** The plumbing run against stand-ins, with no Acrobat: the generated PDF read back, a stand-in document whose fields
 *  run their own actions (read from that PDF) when a value is set (Keystroke with willCommit, Validate, the totals'
 *  Calculate in the calculation order, Format), with stand-in helpers that only write "<helper>:<value>" and refuse
 *  "abc" (so the plumbing, not any answer, is what's checked); app.alert counts the calls that get through. */
async function selfTest() {
  const pdf = await PDFDocument.load(await form()), N = (s) => PDFName.of(s), acts = new Map(), co = [];
  for (const fld of pdf.getForm().getFields()) {
    const aa = fld.acroField.dict.lookupMaybe(N("AA"), PDFDict);
    if (aa) acts.set(fld.getName(), Object.fromEntries(["F", "K", "V", "C"].filter((k) => aa.has(N(k))).map((k) => [k, aa.lookup(N(k), PDFDict).lookup(N("JS")).decodeText()])));
  }
  for (const r of pdf.getForm().acroForm.dict.lookup(N("CO"), PDFArray).asArray()) co.push(pdf.getForm().getFields().find((x) => x.acroField.ref === r).getName());
  let alerts = 0;
  const ctx = createContext({ JSON, String, Date, color: { black: ["G", 0], red: ["RGB", 1, 0, 0] }, event: null, global: {} });
  const doc = { documentFileName: "oracle.pdf", calculate: true, fields: new Map(), getField(n) { return this.fields.get(n); }, calculateNow() { for (const n of co) run(n, "C", { name: "Calculate", value: "", rc: true }, (v) => { doc.fields.get(n).raw = v; }); }, recalc() { if (this.calculate) this.calculateNow(); } };
  const run = (name, k, ev, done) => {
    const code = acts.get(name)?.[k]; if (!code) return true;
    const e = { ...ev, target: doc.fields.get(name) }; ctx.event = e; ctx.bwosThis = doc;
    runInContext(`(function () { ${code}\n}).call(bwosThis)`, ctx);
    if (done) done(e.value);
    return e.rc !== false;
  };
  const field = (name) => ({ name, raw: "init", textColor: ["G", 0], checkThisBox() { this.raw = "x"; doc.recalc(); },
    get value() { return this.raw; },
    set value(v) { if (!run(name, "K", { name: "Keystroke", value: String(v), willCommit: true, change: "", rc: true })) return; if (!run(name, "V", { name: "Validate", value: String(v), rc: true })) return; this.raw = String(v); doc.recalc(); run(name, "F", { name: "Format", value: String(v), rc: true }); } });
  for (const n of [...acts.keys(), "a", "b", "c", "cb", "cy", "rb"]) doc.fields.set(n, field(n));
  Object.assign(ctx, { app: { activeDocs: [doc], alert: () => { alerts++; return 1; }, beep() {}, viewerVersion: 0, viewerVariation: "stand-in", platform: "node", language: "en" } });
  for (const fn of new Set(cases.map((c) => c.fn).concat("AFSimple_Calculate"))) ctx[fn] = function () { ctx.event.value = `${fn}:${ctx.event.value}`; if (/abc/.test(ctx.event.value) && ctx.event.name !== "Format") { ctx.app.alert("no"); ctx.event.rc = false; } };
  ctx.AFMakeNumber = (v) => Number(v) || 0; ctx.getField = (n) => doc.getField(n);
  const probe = JSON.parse(runInContext(PROBE("oracle.pdf"), ctx));
  if (!probe.alertQuiet || probe.probeError) throw new Error(`probe: ${JSON.stringify(probe)}`);
  const seen = new Set(probe.seen.filter((r) => r[0] === "probe").map((r) => `${r[1]}${r[4] ? " (commit)" : ""}`));
  if (!seen.has("Keystroke (commit)") || !seen.has("Validate") || !seen.has("Format")) throw new Error(`probe saw ${[...seen]}`);
  let answered = 0, n = 0;
  for (const [g, list] of [cases.filter((c) => !needsQuiet(c)), cases.filter(needsQuiet)].entries()) for (const b of batches(list)) {
    const r = JSON.parse(runInContext(batchJs("oracle.pdf", stepsOf(b), g === 1), ctx));
    if (r.error || r.problems.length) throw new Error(`batch: ${r.error ?? JSON.stringify(r.problems.slice(0, 3))}`);
    for (const c of b) { n++; if (answerOf(c, r.records)) answered++; else throw new Error(`no answer for ${c.id}`); }
  }
  if (alerts) throw new Error(`${alerts} alert(s) reached the stand-in's real app.alert`);
  console.log(`selftest: ${answered} of ${n} cases answered through the form's own actions (read back from the PDF); app.alert quiet throughout and put back.`);
}

// ── The run ───────────────────────────────────────────────
const { begin, closeCopy, doScript, finish, openCopy, answer } = await import("./acrobat-driver.mjs");
const tmp = mkdtempSync(join(tmpdir(), "bwos-af-oracle-")), file = join(tmp, "af-oracle.pdf");
writeFileSync(file, await form());
const say = (s) => console.log(s);
let code = 0, startedHere = false, began = false, opened = null, acrobat = null;
const answers = new Map(), notAskable = [];
try {
  const b = await begin();
  if (b.busy) { say(`Acrobat is busy, so nothing was touched: ${b.busy.note}${b.busy.stopped ? `\n  ${JSON.stringify(b.busy.stopped)}` : ""}`); process.exit(3); }
  began = true; startedHere = b.startedHere;
  say("Opening a generated form in Acrobat (a staged copy; nothing of yours is opened)…");
  opened = await openCopy(file);
  if (opened.stop || !opened.result.opened) { say(`Acrobat didn't open the form: ${JSON.stringify(opened.result)}`); code = 3; }
  else {
    const name = opened.name, prompts = [];
    const p = await doScript(PROBE(name), 60);
    if (!p.ok) { say(`Acrobat's JavaScript didn't answer (is JavaScript turned on in Acrobat's settings?): ${p.err}`); const h = await answer(name, prompts); if (h) say(`  stopped: ${JSON.stringify(h)}`); code = 3; }
    else {
      acrobat = JSON.parse(p.out);
      say(`Acrobat ${acrobat.viewer} (${acrobat.variation}, ${acrobat.platform}), ${acrobat.date}`);
      if (acrobat.error || acrobat.probeError) { say(`The probe failed: ${acrobat.error ?? acrobat.probeError}`); code = 1; }
      const seen = new Set((acrobat.seen ?? []).filter((r) => r[0] === "probe").map((r) => (r[1] === "Keystroke" && r[4] ? "Keystroke (commit)" : r[1])));
      const calcRuns = (acrobat.seen ?? []).some((r) => r[0] === "calc" && r[1] === "Calculate");
      acrobat.events = { [`a value set by a script runs`]: [...seen], calculate: calcRuns };
      say(`A value set by a script runs: ${[...seen].join(", ") || "none of the field's own events"}${calcRuns ? "; totals are worked out" : ""} (records kept in ${acrobat.store}).`);
      const askable = { format: seen.has("Format"), keystroke: seen.has("Keystroke (commit)"), validate: seen.has("Validate"), calculate: calcRuns };
      const quietOk = acrobat.alertQuiet && acrobat.alertBack;
      if (!quietOk) say("Acrobat won't let app.alert be quietened, so the commit and range checks (which raise an alert when they refuse) are left out.");
      for (const [k, on] of Object.entries(askable)) if (!on) { notAskable.push(k); say(`${k === "keystroke" ? "Keystroke (on commit)" : k[0].toUpperCase() + k.slice(1)} cases aren't askable: Acrobat doesn't run that event when a script sets a value (only a person typing does), so they're recorded as not askable.`); }
      if (!quietOk) for (const k of ["keystroke", "validate"]) if (!notAskable.includes(k)) notAskable.push(k);
      const run = cases.filter((c) => !notAskable.includes(c.kind));
      const groups = [[run.filter((c) => !needsQuiet(c)), false], [run.filter(needsQuiet), true]];
      let done = 0;
      const total = run.length;
      outer: for (const [list, quiet] of groups) for (const bt of batches(list)) {
        const r = await doScript(batchJs(name, stepsOf(bt), quiet), 300);
        if (!r.ok) { say(`\nA batch didn't come back: ${r.err}`); const h = await answer(name, prompts); if (h) say(`  stopped, and left on screen: ${JSON.stringify(h)}`); code = 3; break outer; }
        const got = JSON.parse(r.out);
        if (got.error) { say(`\nA batch was refused: ${got.error}`); code = 1; break outer; }
        const why = new Map(got.problems);
        for (const c of bt) { const a = answerOf(c, got.records); answers.set(c.id, a ?? (why.has(c.id) ? { error: why.get(c.id) } : { missing: true })); }
        done += bt.length;
        process.stdout.write(`\r  ${done} of ${total} cases asked`);
      }
      process.stdout.write("\n");
    }
  }
} catch (e) { say(`The run stopped: ${e?.message ?? e}`); code = 1; }
finally {
  if (opened?.result?.opened) { const c = await closeCopy(opened.name); if (!c.ok) { say(`Acrobat didn't close the form's copy (${c.err}); it's left open, unsaved.`); code = 3; } else rmSync(opened.staged, { force: true }); }
  if (began) await finish(startedHere, code !== 3);
  rmSync(tmp, { recursive: true, force: true });
}
const got = [...answers.values()].filter((a) => !a.missing && !a.error).length;
if (got) {
  const record = { made: new Date().toISOString(), design: "the form's own actions, scripts as hex strings", acrobat, form: FORM, notAskable, cases: cases.filter((c) => answers.has(c.id)).map((c) => ({ ...c, out: answers.get(c.id) })) };
  mkdirSync(dirname(OUT), { recursive: true });
  writeFileSync(OUT, gzipSync(JSON.stringify(record)));
  const missing = record.cases.filter((c) => c.out.missing).length, errors = record.cases.filter((c) => c.out.error).length;
  say(`Recorded ${got} answers from Acrobat${missing ? `; ${missing} cases ran no event of theirs` : ""}${errors ? `; ${errors} gave an error` : ""}${notAskable.length ? `; not askable: ${notAskable.join(", ")}` : ""}.`);
  say(`Written to ${OUT}`);
  say("Next: node --test test/office-pdf-af-oracle.test.ts (it holds formcalc.ts to these answers).");
} else if (code === 0) { say("No answers came back, so nothing was written."); code = 1; }
process.exit(code);
