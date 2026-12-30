// The review's sixteenth round (Codex on office-parity 8013698): one test per finding, each failing before its fix, and
// the class behind two of them: where typed words get their look is one rule (text.ts lookAt), the same for typing on
// a slide (read-editor.ts) and for the notes' and comments' diff (parasFromEdit); a new paragraph's end takes that look
// too. The diff reads a field as one token, and what a placeholder inherits keeps each attribute in its own namespace.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { strToU8 } from "fflate";
import { openPkg, savePkg, withParts, xmlOf, type Pkg } from "../src/office/deck/pptx/pkg.ts";
import { deckInfo } from "../src/office/deck/pptx/model.ts";
import * as E from "../src/office/deck/pptx/edit.ts";
import { saveProblem } from "../src/office/deck/pptx/check.ts";
import { lookAt, parasFromEdit, readParas, writeParas, type EPara } from "../src/office/deck/pptx/text.ts";
import { deep, el, elsOf, first, isX, parse, parseAsWritten, put, write, writeEl, type X } from "../src/office/deck/pptx/xml.ts";
/** A part as its text reads, declarations and all (what the writer wrote for it): for building a file another program
 *  might write, and for reading what a part's names mean from the text itself. */
const raw = (x: X) => parseAsWritten(write(x));

const FIX = new URL("./fixtures/office/deck/", import.meta.url);
const basic = () => openPkg(readFileSync(new URL("ppt-basic.pptx", FIX)));
const P = "http://schemas.openxmlformats.org/presentationml/2006/main", A = "http://schemas.openxmlformats.org/drawingml/2006/main";
const ok = (p: Pkg) => assert.equal(saveProblem(p), null, "the save check lets it through");
const body = (...ps: string[]) => readParas(parse(`<p:txBody xmlns:p="${P}" xmlns:a="${A}"><a:bodyPr/>${ps.map((x) => `<a:p>${x}</a:p>`).join("")}</p:txBody>`));
const written = (ps: EPara[]) => { const t = parse(`<p:txBody xmlns:p="${P}" xmlns:a="${A}"><a:bodyPr/></p:txBody>`); writeParas(t, ps); return elsOf(t).filter((k) => k.tag === "a:p").map((k) => writeEl(k)); };
const r_ = (t: string, attrs = "") => `<a:r><a:rPr lang="en-US"${attrs}/><a:t>${t}</a:t></a:r>`;
const MONDAY = `<a:fld id="{5C3E8D2A-1111-4222-8333-944455556667}" type="datetime13"><a:rPr lang="en-US" b="1"/><a:t>Monday</a:t></a:fld>`;

test("R16-1. \"Meeting: Monday\" (Monday a field): \"\\nMorning: \" pasted just before the field, or just after it, leaves Monday a field", () => {
  const old = body(r_("Meeting: ") + MONDAY);
  for (const [text, shape] of [
    ["Meeting: \nMorning: Monday", [["Meeting: "], ["Morning: ", "[Monday]"]]],
    ["Meeting: Monday\nMorning: ", [["Meeting: ", "[Monday]"], ["Morning: "]]],
    ["Meeting: Mon\nMorning: Monday", [["Meeting: ", "Mon"], ["Morning: ", "[Monday]"]]],
  ] as [string, string[][]][]) {
    const out = parasFromEdit(old, text);
    assert.deepEqual(out.map((q) => q.runs.map((r) => (r.fld ? `[${r.text}]` : r.text))), shape, text);
    assert.ok(written(out).join("").includes(MONDAY), `${JSON.stringify(text)}: the field written as it was`);
  }
});

test("R16-2. a new paragraph takes the look where it's started: Enter in an empty 32 pt bold paragraph and X typed is 32 pt bold, its end too", () => {
  const old = body(`<a:endParaRPr lang="en-US" sz="3200" b="1"/>`);
  for (const text of ["\nX", "X\n", "X"]) {
    const out = parasFromEdit(old, text), x = out.flatMap((q) => q.runs).find((r) => r.text === "X")!;
    assert.deepEqual([x.rPr?.attrs.sz, x.rPr?.attrs.b], ["3200", "1"], `${JSON.stringify(text)}: X in the empty paragraph's look`);
    for (const q of out) assert.deepEqual([q.end?.attrs.sz, q.end?.attrs.b], ["3200", "1"], `${JSON.stringify(text)}: every paragraph's end in that look`);
  }
  // split at the end of words that have no end of their own: the new paragraph's end in their look
  const o2 = body(r_("Big", ` sz="2800"`)), split = parasFromEdit(o2, "Big\nmore");
  // (the line end typed is the new paragraph's: "more", in Big's look, with an end in that look; Big keeps its own)
  assert.deepEqual(split.map((q) => [q.runs.map((r) => [r.text, r.rPr?.attrs.sz]), q.end?.attrs.sz ?? null]), [[[["Big", "2800"]], null], [[["more", "2800"]], "2800"]]);
});

test("R16-3. a placeholder pasted where it can't be one: the slide's q:own (q = urn:slide) and the layout's q:inherited (q = urn:layout) each keep their own namespace", () => {
  let p = basic();
  const s = deckInfo(p).slides[1], layout = s.layout!;
  const isTitle = (sp: X) => ["title", "ctrTitle"].includes(deep(sp, "p:ph")[0]?.attrs.type ?? "");
  const lx = raw(xmlOf(p, layout)!), sx = raw(xmlOf(p, s.part)!);
  lx.attrs["xmlns:q"] = "urn:layout"; sx.attrs["xmlns:q"] = "urn:slide";
  const lt = deep(lx, "p:sp").find(isTitle)!, st = deep(sx, "p:sp").find(isTitle)!;
  const bp = (sp: X) => { const tb = first(sp, "p:txBody") ?? put(sp, el("p:txBody", {}, [el("a:bodyPr"), el("a:lstStyle"), el("a:p")]), ["p:nvSpPr", "p:spPr", "p:style", "p:txBody", "p:extLst"]); return first(tb, "a:bodyPr") ?? put(tb, el("a:bodyPr"), ["a:bodyPr", "a:lstStyle", "a:p"]); };
  bp(lt).attrs["q:inherited"] = "add";
  bp(st).attrs["q:own"] = "keep";
  p = openPkg(savePkg(withParts(p, { [layout]: strToU8(writeEl(lx)), [s.part]: strToU8(writeEl(sx)) })));
  const x = xmlOf(p, s.part)!, key = E.keyOfId(x, E.shapeId(deep(x, "p:sp").find(isTitle)!)!)!;
  const dest = deckInfo(p).slides.find((d) => /slideLayout7/.test(d.layout ?? ""))!.part;
  const [r, [k]] = E.pasteShapes(p, dest, E.copyShapes(p, s.part, [key])!);
  ok(r);
  // every attribute of the pasted shape's bodyPr by its namespace, as written and read again (from the text)
  const back = openPkg(savePkg(r)), rx = raw(xmlOf(back, dest)!), sh = E.find(rx, k)!.el, b = deep(sh, "a:bodyPr")[0];
  assert.equal(deep(sh, "p:ph").length, 0, "no longer a placeholder");
  const scope = new Map<string, string>();
  const path = (e: X, target: X): X[] | null => { if (e === target) return [e]; for (const c of elsOf(e)) { const r2 = path(c, target); if (r2) return [e, ...r2]; } return null; };
  for (const e of path(rx, b)!) for (const [a, v] of Object.entries(e.attrs)) if (a.startsWith("xmlns:")) scope.set(a.slice(6), v);
  const named = Object.entries(b.attrs).filter(([a]) => a.includes(":") && !a.startsWith("xmlns")).map(([a, v]) => `{${scope.get(a.slice(0, a.indexOf(":")))}}${a.slice(a.indexOf(":") + 1)}=${v}`).sort();
  assert.deepEqual(named, ["{urn:layout}inherited=add", "{urn:slide}own=keep"]);
});

// ── typing on a slide: the editor read back (read-editor.ts) with a stand-in DOM ──
class FText { nodeType = 3; nodeName = "#text"; parentElement: FEl | null = null; childNodes: any[] = []; data: string; constructor(data: string) { this.data = data; } get textContent() { return this.data; } get parentNode() { return this.parentElement; } deleteData(at: number, n: number) { this.data = this.data.slice(0, at) + this.data.slice(at + n); } }
class FEl {
  nodeType = 1; parentElement: FEl | null = null; childNodes: any[] = []; dataset: Record<string, string> = {}; tagName: string;
  constructor(tagName: string, kids: (FEl | FText)[] = [], data: Record<string, string> = {}) { this.tagName = tagName; this.dataset = data; for (const k of kids) { k.parentElement = this; this.childNodes.push(k); } }
  get nodeName() { return this.tagName; }
  get textContent(): string { return this.childNodes.map((c: any) => c.textContent).join(""); }
  closest(sel: string) { const a = /^\[data-(\w+)\]$/.exec(sel)?.[1]; let e: FEl | null = this; while (e && !(a && e.dataset[a] !== undefined)) e = e.parentElement; return e; }
}
const readEd = async (root: FEl, orig: EPara[]) => (await import("../src/office/deck/pptx/read-editor.ts")).readEditor(root as any, orig);

test("R16-4. on a slide, B typed after a 36 pt bold line break (after an 18 pt A) is 36 pt bold: in the editor's filler after the break, or in a node of its own", async () => {
  const orig = body(r_("A", ` sz="1800"`) + `<a:br><a:rPr lang="en-US" sz="3600" b="1"/></a:br>`);
  // as Stage builds it now: the filler after a trailing break carries the break's key
  const inFiller = new FEl("DIV", [new FEl("DIV", [new FEl("SPAN", [new FText("A")], { k: "0:0" }), new FEl("BR", [], { k: "0:1", br: "1" }), new FEl("SPAN", [new FText("B")], { k: "0:1" })], { p: "0" })]);
  const loose = new FEl("DIV", [new FEl("DIV", [new FEl("SPAN", [new FText("A")], { k: "0:0" }), new FEl("BR", [], { k: "0:1", br: "1" }), new FText("B")], { p: "0" })]);
  for (const root of [inFiller, loose]) {
    const back = await readEd(root, orig), b = back[0].runs.find((r) => r.text === "B")!;
    assert.deepEqual([b.rPr?.attrs.sz, b.rPr?.attrs.b], ["3600", "1"]);
    assert.equal(b.rPr, lookAt(orig[0].runs, 2, orig[0].end), "lookAt's answer");
  }
});

test("R16-2/4 (class). words typed at a place take lookAt's look, the same on a slide and in the notes: after words, after a field, after a line break, at the start, in an empty paragraph", async () => {
  const runs = r_("Ab", ` sz="1800"`) + `<a:fld id="{5C3E8D2A-1111-4222-8333-944455556668}" type="slidenum"><a:rPr lang="en-US" sz="2000" i="1"/><a:t>7</a:t></a:fld>` + `<a:br><a:rPr lang="en-US" sz="3600" b="1"/></a:br>` + r_("Cd", ` sz="1200"`);
  const orig = body(runs, `<a:endParaRPr lang="en-US" sz="4400" u="sng"/>`);
  const keys = ["0:0", "0:1", "0:2", "0:3"], texts = ["Ab", "7", "", "Cd"];
  // (i: the place, between runs[i - 1] and runs[i]; the notes text of that place)
  for (const [i, notes] of [[1, "Ab Q7\nCd\n"], [2, "Ab7 Q\nCd\n"], [3, "Ab7\nQ Cd\n"], [0, "Q Ab7\nCd\n"]] as [number, string][]) {
    const want = lookAt(orig[0].runs, i, orig[0].end);
    // on a slide: Q in a node of its own at that place
    const kids: (FEl | FText)[] = [];
    keys.forEach((k, n) => { if (n === i) kids.push(new FText("Q ")); kids.push(n === 2 ? new FEl("BR", [], { k, br: "1" }) : new FEl("SPAN", [new FText(texts[n])], n === 1 ? { k, fld: "1" } : { k })); });
    const back = await readEd(new FEl("DIV", [new FEl("DIV", kids, { p: "0" }), new FEl("DIV", [new FEl("SPAN", [new FText("​")], { k: "1:e", zw: "1" })], { p: "1" })]), orig);
    assert.equal(back[0].runs.find((r) => r.text.includes("Q"))!.rPr, want, `on a slide at ${i}`);
    // in the notes
    const out = parasFromEdit(orig, notes.slice(0, -1));
    assert.equal(out.flatMap((q) => q.runs).find((r) => r.text.includes("Q"))!.rPr, want, `in the notes at ${i}`);
  }
  // an empty paragraph: its end's look, both ways
  const want = lookAt(orig[1].runs, 0, orig[1].end);
  assert.equal(want?.attrs.sz, "4400");
  const back = await readEd(new FEl("DIV", [new FEl("DIV", [new FEl("SPAN", [new FText(texts[0])], { k: "0:0" })], { p: "0" }), new FEl("DIV", [new FEl("SPAN", [new FText("Q")], { k: "1:e" })], { p: "1" })]), orig);
  assert.equal(back[1].runs[0].rPr?.attrs.sz, "4400");
  assert.deepEqual(parasFromEdit(orig, "Ab7\nCd\nQ")[1].runs[0].rPr, want);
  void isX;
});
