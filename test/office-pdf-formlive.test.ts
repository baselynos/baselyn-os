// Round 22: the editor's display kept warm (ops.ts formLive). The copy the save's steps run on is made once per opening
// and kept in the worker; a change writes only the values whose writing changed and the totals whose worked-out value
// changed. The property: random forms, random sequences of edits on screen (values good and bad, a value taken back as
// Undo does, a field set back to the file's own value, radio buttons sharing a state, pages deleted and put back,
// Flatten on and off): after every step the kept copy's answer is exactly formResult's (the save's steps run whole on
// the file), field for field, refusals and fields gone with their pages too. And the generations: every answer carries
// the one it was worked out for, and one overtaken by a newer request is never worked out.
import { test } from "node:test";
import assert from "node:assert/strict";
import { PDFDict, PDFDocument, PDFName, PDFString, type PDFPage } from "@cantoo/pdf-lib";
import { formLive, formLiveDrop, formResult, type LiveAnswer } from "../src/office/pdf/ops.ts";
import type { FieldValue, PageRef } from "../src/office/pdf/model.ts";

const N = (s: string) => PDFName.of(s);
const js = (doc: PDFDocument, code: string) => doc.context.obj({ S: "JavaScript", JS: PDFString.of(code) });
const refs = (n: number, drop: number[] = []): PageRef[] => Array.from({ length: n }, (_, i) => ({ id: `b${i}`, src: "base", index: i, rot: 0, box: [0, 0, 0, 0], rotate: 0 }) as PageRef).filter((r) => !drop.includes(r.index));
const edits = (form: Record<string, FieldValue>, pages: PageRef[] | null = null, flattenForm = false) => ({ pages, objects: [], form, flattenForm }) as never;
const rng = (seed: number) => () => { seed |= 0; seed = (seed + 0x6d2b79f5) | 0; let t = Math.imul(seed ^ (seed >>> 15), 1 | seed); t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t; return ((t ^ (t >>> 14)) >>> 0) / 4294967296; };
/** Ask the kept copy, giving the bytes when it asks for them (as the editor does). */
async function live(key: string, gen: number, bytes: Uint8Array, e: never): Promise<LiveAnswer> {
  const a = await formLive(key, gen, e);
  return a.need === "bytes" ? formLive(key, gen, e, { bytes }) : a;
}

type Kind = "plain" | "number" | "red" | "percent" | "date" | "time" | "multi" | "hidden" | "comb" | "readonly";
async function randomForm(r: () => number) {
  const pick = <T,>(l: readonly T[]) => l[Math.floor(r() * l.length)];
  const doc = await PDFDocument.create(), form = doc.getForm(), np = 1 + Math.floor(r() * 3), pages = Array.from({ length: np }, () => doc.addPage([600, 500]));
  const kinds = new Map<string, Kind>(), names: string[] = [];
  const count = 3 + Math.floor(r() * 5);
  for (let i = 0; i < count; i++) {
    const name = r() < 0.08 ? pick(["constructor", "__proto__", "toString"]) : `n${i}`;
    if (kinds.has(name)) continue;
    const k = pick(["plain", "number", "red", "percent", "date", "time", "multi", "hidden", "comb", "readonly"] as const), t = form.createTextField(name);
    t.addToPage(pick(pages), { x: 20 + (i % 2) * 280, y: 460 - Math.floor(i / 2) * 50, width: 200, height: k === "multi" ? 40 : 18 });
    if (k === "hidden") { const w = t.acroField.getWidgets()[0], rr = w.dict.lookup(N("Rect")) as any, x = rr.lookup(0).asNumber(), y = rr.lookup(1).asNumber(); w.dict.set(N("Rect"), doc.context.obj([x, y, x, y])); }
    if (k === "multi") t.enableMultiline();
    if (k === "comb") { t.setMaxLength(6); t.enableCombing(); }
    const aa: Record<string, unknown> = {};
    if (k === "number" || k === "red" || k === "multi" || k === "hidden") { const a = `2, 0, ${k === "red" || k === "multi" ? pick([1, 3]) : 0}, 0, "", true`; aa.F = js(doc, `AFNumber_Format(${a});`); aa.K = js(doc, `AFNumber_Keystroke(${a});`); }
    if (k === "percent") { aa.F = js(doc, "AFPercent_Format(2, 0);"); aa.K = js(doc, "AFPercent_Keystroke(2, 0);"); }
    if (k === "date") { aa.F = js(doc, 'AFDate_FormatEx("mm/dd/yyyy");'); aa.K = js(doc, 'AFDate_KeystrokeEx("mm/dd/yyyy");'); }
    if (k === "time") { aa.F = js(doc, 'AFTime_FormatEx("HH:MM");'); aa.K = js(doc, 'AFTime_KeystrokeEx("HH:MM");'); }
    if (r() < 0.2) aa.V = js(doc, "AFRange_Validate(true, -100, true, 100);");
    if (Object.keys(aa).length) t.acroField.dict.set(N("AA"), doc.context.obj(aa as never));
    if (r() < 0.5) t.setText(k === "date" ? "01/02/2026" : k === "time" ? "09:15" : k === "comb" ? "123" : String(Math.floor(r() * 20) - 5));
    if (k === "readonly") t.enableReadOnly();
    kinds.set(name, k); names.push(name);
  }
  const cb = form.createCheckBox("cb"); cb.addToPage(pick(pages), { x: 300, y: 60, width: 14, height: 14 }); if (r() < 0.5) cb.check();
  const states = pick([["Yes", "Yes"], ["Yes", "No", "Yes"], ["A", "B"]] as const) as readonly string[];
  const rg = form.createRadioGroup("rg");
  states.forEach((_, i) => rg.addOptionToPage(`o${i}`, pick(pages), { x: 30 + i * 40, y: 30, width: 14, height: 14 }));
  rg.acroField.dict.delete(N("Opt"));
  const on = r() < 0.6 ? Math.floor(r() * states.length) : undefined;
  rg.acroField.getWidgets().forEach((w, i) => {
    const ap = w.dict.lookup(N("AP"), PDFDict);
    for (const kk of ["N", "D"]) { const d = ap.lookupMaybe(N(kk), PDFDict); if (!d) continue; for (const key of d.keys()) if (key.decodeText() !== "Off") { const v = d.get(key)!; d.delete(key); d.set(N(states[i]), v); } }
    w.dict.set(N("AS"), N(on === i ? states[i] : "Off"));
  });
  if (r() < 0.4) rg.acroField.dict.set(N("Opt"), doc.context.obj(states.map((_, i) => PDFString.of(String((i + 1) * 10)))));
  rg.acroField.dict.set(N("V"), N(on === undefined ? "Off" : states[on]));
  const dd = form.createDropdown("dd"); dd.addOptions(["a", "b"]); dd.addToPage(pick(pages), { x: 400, y: 60, width: 100, height: 18 });
  const nums = names.filter((n) => kinds.get(n) !== "date" && kinds.get(n) !== "time");
  for (let k = 0; k < (r() < 0.7 ? 2 : 1); k++) {
    const t = form.createTextField(`total${k}`); t.addToPage(pick(pages), { x: 300, y: 120 + k * 30, width: 150, height: 18 });
    const over = k === 0 ? [...nums, "cb", "rg"] : ["total0", ...nums.slice(0, 2)];
    t.acroField.dict.set(N("AA"), doc.context.obj({ C: js(doc, `AFSimple_Calculate("${pick(["SUM", "AVG", "MAX"])}", new Array (${over.map((n) => `"${n}"`).join(", ")}));`), ...(r() < 0.5 ? { F: js(doc, `AFNumber_Format(2, 0, ${pick([0, 1])}, 0, "", true);`) } : {}) } as never));
    if (r() < 0.5) t.enableReadOnly();
  }
  // (round 23) a field whose format is the form's own script, its appearance the script's output ($123), with or without
  // resources of its own; and sometimes no default resources at all: whatever a change puts in the form for every
  // field (NeedAppearances for words no font here writes, a font in the default resources) shows in these
  if (r() < 0.5) form.updateFieldAppearances(); // (sometimes the file's own appearances, pdf-lib's)
  if (r() < 0.6) {
    const t = form.createTextField("script"); t.addToPage(pick(pages), { x: 20, y: 30, width: 150, height: 18 }); t.setText("123");
    t.acroField.dict.set(N("AA"), doc.context.obj({ F: js(doc, 'event.value = "$" + event.value;') }));
    t.acroField.dict.set(N("DA"), PDFString.of("/Helv 12 Tf 0 g"));
    const helv = doc.context.obj({ Type: "Font", Subtype: "Type1", BaseFont: "Helvetica", Encoding: "WinAnsiEncoding" });
    t.acroField.getWidgets()[0].dict.set(N("AP"), doc.context.obj({ N: doc.context.register(doc.context.flateStream(`/Tx BMC q BT /Helv 12 Tf ${r() < 0.5 ? "1 0 0 rg" : "0 g"} 2 4 Td ($123) Tj ET Q EMC`, { Type: "XObject", Subtype: "Form", BBox: [0, 0, 150, 18], ...(r() < 0.5 ? { Resources: { Font: { Helv: helv } } } : {}) } as never)) }));
    names.push("script");
  }
  const noDR = r() < 0.25;
  if (noDR) form.acroForm.dict.delete(N("DR"));
  return { bytes: await doc.save({ updateFieldAppearances: false }), kinds, names, states, np };
}
function valueFor(r: () => number, name: string, kind: Kind | undefined, states: readonly string[]): FieldValue {
  const pick = <T,>(l: readonly T[]) => l[Math.floor(r() * l.length)];
  if (name === "cb") return pick([true, false, "yes", "maybe"]);
  if (name === "rg") return pick(["#0", "#1", `#${states.length - 1}`, states[0], states[states.length - 1], "", "Nope"]);
  if (name === "dd") return pick(["a", "b", "", "zzz"]);
  if (name.startsWith("total")) return pick(["99", ""]);
  if (kind === "date") return pick(["03/04/2026", "13/45/2026", "", "1/2/2026", "01/02/2026"]);
  if (kind === "time") return pick(["1:30 pm", "14:05", "9:5", "", "09:15"]);
  if (kind === "percent") return pick(["0.25", "1", "abc", ""]);
  if (kind === "comb") return pick(["123", "1234567", "ab", ""]);
  return pick(["3", "1,234", "abc", "", "-2", "-0.004", "1234.5", "150", "hello", "漢字", "李明"]); // (round 23: letters no font here writes, and no painter in Node: NeedAppearances)
}

test("R22 property: the kept copy (formLive) answers exactly what formResult answers, after every edit of random sequences on random forms", { timeout: 600_000 }, async () => {
  const runs = Number(process.env.BWOS_LIVE_PROPERTY ?? 60);
  const how: Record<string, number> = {};
  let steps = 0;
  for (let seed = 1; seed <= runs; seed++) {
    const r = rng(31_000 + seed), pick = <T,>(l: readonly T[]) => l[Math.floor(r() * l.length)], { bytes, kinds, names, states, np } = await randomForm(r);
    const all = [...names, "cb", "rg", "dd", "total0"], key = `seed${seed}`, history: Record<string, FieldValue>[] = [{}];
    let form: Record<string, FieldValue> = {}, pages: PageRef[] | null = null, flatten = false, gen = 0;
    const len = 8 + Math.floor(r() * 20);
    for (let i = 0; i < len; i++) {
      const roll = r();
      if (roll < 0.62) { const n = pick(all); form = { ...form, [n]: valueFor(r, n, kinds.get(n), states) }; }
      else if (roll < 0.74 && history.length > 1) form = history[Math.floor(r() * history.length)]; // (Undo, as far back as it goes)
      else if (roll < 0.82) { const ks = Object.keys(form); if (ks.length) { const n = pick(ks), next = { ...form }; delete next[n]; form = next; } }
      else { /* nothing changed: asked again */ }
      // now and then a page is deleted (moved, put back) or Flatten is on: for that change only, as the editor's toggles go
      pages = np > 1 && r() < 0.12 ? (r() < 0.5 ? refs(np, [Math.floor(r() * np)]) : [...refs(np)].reverse()) : null;
      flatten = r() < 0.06;
      history.push(form);
      const e = edits(form, pages, flatten), a = await live(key, ++gen, bytes, e), b = await formResult(bytes, e);
      const why = `seed ${seed} step ${i}: pages ${pages?.map((p) => p.index).join(",") ?? "all"}, flatten ${flatten}, on screen ${JSON.stringify(form)}`;
      assert.equal(a.gen, gen, `${why}: the answer carries its generation`);
      assert.ok(a.res, `${why}: answered (${a.how})`);
      assert.deepEqual(a.res, b, `${why}: the kept copy (${a.how}) answers what a whole run does`);
      const tag = a.how === "whole" ? `whole: ${a.why}` : a.how!; how[tag] = (how[tag] ?? 0) + 1; steps++;
    }
    await formLiveDrop(key);
  }
  if (runs >= 60) assert.ok((how.changed ?? 0) > steps * 0.18 && (how["whole: shape"] ?? 0) > 50 && (how["whole: back"] ?? 0) > 5 && (how.same ?? 0) > 100, `every way through seen: changed in place, the same, made whole for pages and Flatten and for a field going back that the copy was made with (${JSON.stringify(how)} of ${steps})`);
  console.log(`# kept copy: ${runs} forms, ${steps} edits: ${JSON.stringify(how)}`);
});

test("R22 generations: requests for one opening are worked out in order, one at a time; one overtaken by a newer request is never worked out; the first asks for the bytes; a third opening sends the oldest away", async () => {
  const doc = await PDFDocument.create(), p = doc.addPage([300, 200]), f = doc.getForm();
  for (const [i, n] of ["a", "b", "t"].entries()) f.createTextField(n).addToPage(p, { x: 20, y: 150 - i * 30, width: 80, height: 18 });
  f.getTextField("t").acroField.dict.set(N("AA"), doc.context.obj({ C: js(doc, 'AFSimple_Calculate("SUM", new Array ("a", "b"));') }));
  const bytes = await doc.save();
  assert.deepEqual(await formLive("g", 1, edits({ a: "1" })), { gen: 1, res: null, need: "bytes" });
  const first = await formLive("g", 1, edits({ a: "1" }), { bytes });
  assert.equal(first.how, "whole"); assert.equal((first.res!.fields as any).t.field.value, "1");
  // three at once (typing faster than the copy keeps up): the first two are overtaken, the last is worked out
  const [x, y, z] = await Promise.all([formLive("g", 2, edits({ a: "12" })), formLive("g", 3, edits({ a: "123" })), formLive("g", 4, edits({ a: "1234" }))]);
  assert.deepEqual([x.gen, x.res, x.how], [2, null, "overtaken"]);
  assert.deepEqual([y.gen, y.res, y.how], [3, null, "overtaken"]);
  assert.deepEqual([z.gen, z.how], [4, "changed"]); assert.equal((z.res!.fields as any).t.field.value, "1234");
  // an older generation asked after a newer one was answered: overtaken
  assert.equal((await formLive("g", 3, edits({ a: "9" }))).how, "overtaken");
  // two more openings: the first is sent away, and asks for its bytes again
  await formLive("h", 1, edits({}), { bytes }); await formLive("i", 1, edits({}), { bytes });
  assert.equal((await formLive("g", 5, edits({ a: "5" }))).need, "bytes");
  for (const k of ["g", "h", "i"]) await formLiveDrop(k);
});
