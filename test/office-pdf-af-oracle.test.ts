// Office → PDF: formcalc.ts held to Adobe Acrobat's own form helpers (round 19, class H). scripts/pdf-af-oracle.mjs opens
// a form in Acrobat with a field per case, each carrying its helper as its own Format, Keystroke, Validate or Calculate
// action (AFNumber_*, AFPercent_*, AFDate_*, AFTime_*, AFSpecial_*, AFRange_Validate, AFSimple_Calculate, simplified
// field notation), sets each field's value, and records what Acrobat's own events left (the value shown, accepted or
// refused, the colour) in test/fixtures/office/pdf/af-oracle.json.gz; a class Acrobat doesn't run for a value a script
// sets is listed as not askable. Here every answer is compared with what the OS gives for the same field:
//  - a format: the text the field shows (formatValue), and red for a negative number where the style says so;
//  - a commit (keystroke with willCommit) or a range check: accepted or refused (typedProblem);
//  - a total: the value worked out (recalc), each field read as a calculation reads it (calcText: a button's export value).
// Cases the OS still answers otherwise are listed, each with why, in af-oracle-known.json: a list that may only shrink.
// Round 20: the first run (Acrobat 26.00222008, 3,152 cases asked, 3,143 answered) is the fixture; formcalc.ts and
// model.ts read every value as it showed (acrobatNumber, acrobatDate). That run wrote each helper's script into the
// form as a literal string, where a backslash before a letter is dropped (ISO 32000 §7.3.4.2): an argument's \u20ac
// reached Acrobat as u20ac, so its cases are compared with the call Acrobat really ran (the script writes hex strings
// since). Keystroke and validate weren't askable in that run (a refusal raises an alert it can't quieten).
// A case that agrees now must come off it, and a new disagreement fails. Without the fixture (the oracle hasn't been run
// on this Mac yet) the test is skipped, saying so.
import { test } from "node:test";
import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import { gunzipSync } from "node:zlib";
import { join } from "node:path";
import { calcText, formatValue, readActions, recalc, typedProblem } from "../src/office/pdf/formcalc.ts";

const DIR = join(import.meta.dirname, "fixtures/office/pdf"), FIXTURE = join(DIR, "af-oracle.json.gz"), KNOWN = join(DIR, "af-oracle-known.json");
type Out = { value?: string | null; type?: string; rc?: boolean; color?: string | null; error?: string; missing?: boolean };
type Case = { id: string; kind: "format" | "keystroke" | "validate" | "calculate"; fn: string; args: unknown[]; input: string; set?: Record<string, string | boolean | number | null>; js?: string; out: Out };
type Record_ = { made: string; design?: string; acrobat: { viewer: string; now: number; tz: number; date: string }; form: { cb: { export: string }; cy: { export: string }; rb: { exports: string[] } }; notAskable?: string[]; notRun?: number; cases: Case[] };
const SKIP = existsSync(FIXTURE) ? undefined : "the AF oracle hasn't been run on this Mac yet (cd ~/Projects/bwos-office-pdf && node scripts/pdf-af-oracle.mjs)";

/** An argument as the run's form handed it to Acrobat: a run before the scripts were written as hex strings lost the
 *  backslash of each \uXXXX escape the script wrote for a character past ASCII. */
let lostEscapes = false;
const asRan = (a: unknown) => (lostEscapes && typeof a === "string" ? a.replace(/[\u007f-\uffff]/g, (ch) => `u${ch.charCodeAt(0).toString(16).padStart(4, "0")}`) : a);
/** The call as a form would carry it, read by the OS's own reader. */
const call = (c: Case) => `${c.fn}(${c.args.map((a) => JSON.stringify(asRan(a))).join(", ")});`;
/** Acrobat's clock stood still at the moment it was asked (a date with no year takes this year), for the OS's reader,
 *  in Acrobat's own time zone: the run was on a Mac in California, and a date or "today" in another zone is another day
 *  (on Mira, in UTC, 7:29 PM on Oct 12 was already Oct 13: 33 cases "disagreed" until 2026-12-05). */
const ACROBAT_TZ = "America/Los_Angeles";
function at<T>(ms: number, tz: string, f: () => T): T {
  const Real = Date, zone = process.env.TZ;
  class Fixed extends Real { constructor(...a: unknown[]) { if (a.length) super(...(a as [number])); else super(ms); } static now() { return ms; } }
  process.env.TZ = tz;
  globalThis.Date = Fixed as DateConstructor;
  try { return f(); } finally {
    globalThis.Date = Real;
    if (zone === undefined) delete process.env.TZ; else process.env.TZ = zone;
  }
}
/** What the OS gives for a case, in the case's own terms; undefined when the OS doesn't take the helper at all. */
function ours(c: Case, r: Record_): Out | undefined {
  if (c.kind === "format") {
    const f = readActions({ F: call(c) }).format;
    if (!f) return undefined;
    const v = formatValue(c.input, f);
    return { value: v.text, ...(c.fn === "AFNumber_Format" ? { color: v.red ? "red" : "" } : {}) };
  }
  if (c.kind === "keystroke") { const f = readActions({ K: call(c) }).keystroke; return f ? { rc: typedProblem(c.input, { keystroke: f }) === null } : undefined; }
  if (c.kind === "validate") { const range = readActions({ V: call(c) }).range; return range ? { rc: typedProblem(c.input, { range }) === null } : undefined; }
  const calc = readActions({ C: c.fn === "SFN" ? c.js! : call(c) }).calc;
  if (!calc) return undefined;
  const s = c.set ?? {}, text = (n: string) => typeof s[n] === "string" ? (s[n] as string) : "";
  const fields: Record<string, string> = {
    a: text("a"), b: text("b"), c: text("c"),
    cb: calcText({ type: "checkbox", value: s.cb === true, widgets: [{ on: r.form.cb.export, export: r.form.cb.export }] }),
    cy: calcText({ type: "checkbox", value: s.cy === true, widgets: [{ on: "Yes", export: "Yes" }] }),
    rb: calcText({ type: "radio", value: s.rb === 0 || s.rb === 1 ? String(s.rb) : "", picked: typeof s.rb === "number" ? s.rb : undefined, widgets: r.form.rb.exports.map((e, i) => ({ on: String(i), index: i, export: e })) }),
  };
  const got = recalc([{ name: "total", calc }], fields, [...Object.keys(fields), "total"]);
  return { value: got.total ?? "" };
}
/** Whether the OS's answer is Acrobat's: why not, or null when it is. */
function differs(c: Case, mine: Out | undefined): string | null {
  if (!mine) return "the OS doesn't take this helper as a standard one";
  if (c.kind === "keystroke" || c.kind === "validate") return mine.rc === (c.out.rc !== false) ? null : `Acrobat ${c.out.rc !== false ? "accepts" : "refuses"} it, the OS ${mine.rc ? "accepts" : "refuses"} it`;
  const want = c.out.value ?? "";
  if (c.kind === "calculate") return mine.value === want || (want !== "" && mine.value !== "" && Number(mine.value) === Number(want)) ? null : `Acrobat works out "${want}", the OS "${mine.value}"`;
  if (mine.value !== want) return `Acrobat shows "${want}", the OS "${mine.value}"`;
  if (mine.color !== undefined) { const red = /RGB,1,0,0/.test(c.out.color ?? ""); if (red !== (mine.color === "red")) return `Acrobat shows it ${red ? "red" : "not red"}, the OS ${mine.color === "red" ? "red" : "not red"}`; }
  return null;
}

test("the AF oracle: formcalc.ts gives what Acrobat's own helpers give, but for the known list (which may only shrink)", { skip: SKIP }, () => {
  const rec = JSON.parse(gunzipSync(readFileSync(FIXTURE)).toString("utf8")) as Record_;
  lostEscapes = !/hex strings/.test(rec.design ?? "");
  const known: Record<string, string> = existsSync(KNOWN) ? JSON.parse(readFileSync(KNOWN, "utf8")) : {};
  assert.equal(new Set(rec.cases.map((c) => c.id)).size, rec.cases.length, "every case has an id of its own");
  const asked = rec.cases.filter((c) => !c.out.error && !c.out.missing), errors = rec.cases.filter((c) => c.out.error).length, silent = rec.cases.filter((c) => c.out.missing).length;
  // (the zone Acrobat said it was in, minutes behind UTC, must be ACROBAT_TZ's at that moment: a run elsewhere names its own)
  assert.equal(at(rec.acrobat.now, ACROBAT_TZ, () => new Date().getTimezoneOffset()), rec.acrobat.tz, `the oracle ran outside ${ACROBAT_TZ}: ${rec.acrobat.date}`);
  const now = at(rec.acrobat.now, ACROBAT_TZ, () => asked.map((c) => [c, differs(c, ours(c, rec))] as const));
  const wrong = now.filter(([, why]) => why), agreed = now.length - wrong.length;
  const fresh = wrong.filter(([c]) => !(c.id in known)), healed = Object.keys(known).filter((id) => now.some(([c, why]) => c.id === id && !why));
  const gone = Object.keys(known).filter((id) => !rec.cases.some((c) => c.id === id));
  const say = `Acrobat ${rec.acrobat.viewer}, ${rec.acrobat.date}: ${agreed} of ${asked.length} agree, ${wrong.length} answered otherwise (${wrong.length - fresh.length} of them on the known list)${errors ? `, ${errors} Acrobat answered with an error` : ""}${silent ? `, ${silent} ran no event of theirs` : ""}${rec.notAskable?.length ? `; not askable: ${rec.notAskable.join(", ")}` : ""}${rec.notRun ? `, ${rec.notRun} not asked` : ""}`;
  console.log(say);
  assert.deepEqual(fresh.slice(0, 30).map(([c, why]) => `${c.id}: ${why}`), [], `disagreements not on the known list (${fresh.length})`);
  assert.deepEqual(healed, [], "these agree now: take them off af-oracle-known.json (it may only shrink)");
  assert.deepEqual(gone, [], "these aren't in the fixture any more: take them off af-oracle-known.json");
});

test("the AF oracle's known list says why for each case", () => {
  const known: Record<string, string> = existsSync(KNOWN) ? JSON.parse(readFileSync(KNOWN, "utf8")) : {};
  for (const [id, why] of Object.entries(known)) { assert.match(id, /^(format|keystroke|validate|calculate)\|/); assert.ok(typeof why === "string" && why.length > 10, id); }
});
