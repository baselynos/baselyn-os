// The review's seventeenth round (Codex on office-parity 6d81c10): one test per finding, each failing before its fix,
// and the classes behind them: a field is one by which it is and where it stands, never by its words (an unchanged
// text comes back byte for byte, whatever repeats beside a field); a subtree moved between parts is made to stand on
// its own in one place, every name and every QName-valued attribute with it (Markup Compatibility's lists too), and the
// XML check holds those prefixes to their declarations; and typing on a slide and the notes' diff give words typed at
// any place the one look lookAt says (after a line break, in a paragraph of breaks alone, in an empty one).
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { strToU8 } from "fflate";
import { openPkg, savePkg, withParts, xmlOf, type Pkg } from "../src/office/deck/pptx/pkg.ts";
import { deckInfo, slideModel } from "../src/office/deck/pptx/model.ts";
import * as E from "../src/office/deck/pptx/edit.ts";
import { saveProblem } from "../src/office/deck/pptx/check.ts";
import { checkXml } from "../src/office/xml-check.ts";
import { lookAt, parasFromEdit, readParas, writeParas, type EPara, type ERun } from "../src/office/deck/pptx/text.ts";
import { deep, el, elsOf, first, parse, parseAsWritten, put, write, writeEl, type X } from "../src/office/deck/pptx/xml.ts";
import { FEl, FText } from "./office-deck-dom.ts";
/** A part as its text reads, declarations and all (what the writer wrote for it): for building a file another program
 *  might write, and for reading what a part's names mean from the text itself. */
const raw = (x: X) => parseAsWritten(write(x));

const FIX = new URL("./fixtures/office/deck/", import.meta.url);
const basic = () => openPkg(readFileSync(new URL("ppt-basic.pptx", FIX)));
const P = "http://schemas.openxmlformats.org/presentationml/2006/main", A = "http://schemas.openxmlformats.org/drawingml/2006/main", MC = "http://schemas.openxmlformats.org/markup-compatibility/2006";
const ok = (p: Pkg) => assert.equal(saveProblem(p), null, "the save check lets it through");
const body = (...ps: string[]) => readParas(parse(`<p:txBody xmlns:p="${P}" xmlns:a="${A}" xmlns:mc="${MC}"><a:bodyPr/>${ps.map((x) => `<a:p>${x}</a:p>`).join("")}</p:txBody>`));
const written = (ps: EPara[]) => { const t = parse(`<p:txBody xmlns:p="${P}" xmlns:a="${A}" xmlns:mc="${MC}"><a:bodyPr/></p:txBody>`); writeParas(t, ps); return elsOf(t).filter((k) => k.tag === "a:p").map((k) => writeEl(k)); };
const shown = (ps: EPara[]) => ps.map((q) => q.runs.map((r) => (r.br ? "\n" : r.raw ? "" : r.text)).join("")).join("\n");
const r_ = (t: string, attrs = "") => `<a:r><a:rPr lang="en-US"${attrs}/><a:t>${t}</a:t></a:r>`;
const f_ = (t: string, id: string, attrs = "") => `<a:fld id="{00000000-0000-4000-8000-${id.padStart(12, "0")}}" type="datetime1"><a:rPr lang="en-US"${attrs}/><a:t>${t}</a:t></a:fld>`;

test("R17-1. plain \"May 1 \", a bold date field \"May 1\", plain \" May 1\": passed through unchanged, or with \"!\" after it, the field and its bold stay in the middle", () => {
  const old = body(r_("May 1 ") + f_("May 1", "1", ` b="1"`) + r_(" May 1"));
  const same = parasFromEdit(old, "May 1 May 1 May 1");
  assert.deepEqual(written(same), written(old), "unchanged: byte for byte");
  const out = parasFromEdit(old, "May 1 May 1 May 1!");
  assert.deepEqual(out[0].runs.map((r) => [r.text, !!r.fld, r.rPr?.attrs.b ?? ""]), [["May 1 ", false, ""], ["May 1", true, "1"], [" May 1", false, ""], ["!", false, ""]]);
  // rewritten (as the helper writes notes): a word of the field that happens to match is no field kept, so no bold
  // stretch is kept for it
  const re = parasFromEdit(old, "Talk through slide 1.");
  assert.deepEqual(re[0].runs.filter((r) => r.rPr?.attrs.b === "1" || r.fld), [], JSON.stringify(re[0].runs.map((r) => [r.text, r.rPr?.attrs.b])));
});

test("R17-1 (class). an unchanged text comes back byte for byte, for any body: repeated words beside fields, line breaks, equations, empty fields and paragraphs", () => {
  let seed = 17;
  const rnd = (n: number) => { seed = (seed + 0x6d2b79f5) >>> 0; let z = seed; z = Math.imul(z ^ (z >>> 15), z | 1); z ^= z + Math.imul(z ^ (z >>> 7), z | 61); return Math.floor((((z ^ (z >>> 14)) >>> 0) / 4294967296) * n); };
  const WORDS = ["May", "1", "May 1", " ", "Ab", "Ab ", " May 1", "7", ".", ""];
  for (let t = 0; t < 3000; t++) {
    let fld = 0;
    const paras = Array.from({ length: 1 + rnd(4) }, () => Array.from({ length: rnd(6) }, () => {
      const k = rnd(10), w = WORDS[rnd(WORDS.length)];
      return k < 4 ? r_(w, rnd(2) ? ` b="1"` : "") : k < 7 ? f_(w || "May 1", String(++fld), rnd(2) ? ` b="1"` : "") : k < 8 ? `<a:br><a:rPr lang="en-US" sz="1800"/></a:br>` : k < 9 ? `<mc:AlternateContent><mc:Choice Requires="a14"/><mc:Fallback>${r_("[1]")}</mc:Fallback></mc:AlternateContent>` : f_("", String(++fld));
    }).join("") + (rnd(2) ? `<a:endParaRPr lang="en-US" sz="1200"/>` : ""));
    const old = body(...paras), text = shown(old);
    assert.deepEqual(written(parasFromEdit(old, text)), written(old), `${JSON.stringify(text)} [${paras.join(" ¶ ")}]: the same text, the same body`);
  }
});

// ── a subtree moved between parts ──
/** Slide 2's title with this on its own a:bodyPr (and the layout's title with `layout` on its own), pasted onto the
 *  Blank slide, where it lets go of its p:ph with everything it took from its layout written in. */
function pasteTitle(own: (bp: X, slide: X) => void, layout?: (bp: X, root: X) => void): { r: Pkg; x: X; bp: X } {
  let p = basic();
  const s = deckInfo(p).slides[1], lay = s.layout!;
  const isTitle = (sp: X) => ["title", "ctrTitle"].includes(deep(sp, "p:ph")[0]?.attrs.type ?? "");
  const bpOf = (sp: X) => { const tb = first(sp, "p:txBody") ?? put(sp, el("p:txBody", {}, [el("a:bodyPr"), el("a:lstStyle"), el("a:p")]), ["p:nvSpPr", "p:spPr", "p:style", "p:txBody", "p:extLst"]); return first(tb, "a:bodyPr") ?? put(tb, el("a:bodyPr"), ["a:bodyPr", "a:lstStyle", "a:p"]); };
  const sx = raw(xmlOf(p, s.part)!), lx = raw(xmlOf(p, lay)!);
  own(bpOf(deep(sx, "p:sp").find(isTitle)!), sx);
  if (layout) layout(bpOf(deep(lx, "p:sp").find(isTitle)!), lx);
  p = openPkg(savePkg(withParts(p, { [s.part]: strToU8(writeEl(sx)), [lay]: strToU8(writeEl(lx)) })));
  const x0 = xmlOf(p, s.part)!, key = E.keyOfId(x0, E.shapeId(deep(x0, "p:sp").find(isTitle)!)!)!;
  const dest = deckInfo(p).slides.find((d) => /slideLayout7/.test(d.layout ?? ""))!.part;
  const [r, [k]] = E.pasteShapes(p, dest, E.copyShapes(p, s.part, [key])!);
  // (read from the text written: its declarations, as another program would read them)
  const back = openPkg(savePkg(r)), x = raw(xmlOf(back, dest)!), sh = E.find(x, k)!.el;
  assert.equal(deep(sh, "p:ph").length, 0, "pasted as a shape of its own");
  return { r, x, bp: deep(sh, "a:bodyPr")[0] };
}
/** Every name in a tree by its namespace (an attribute's too), and each MC list's prefixes by theirs. */
function meanings(root: X, target: X): string[] {
  const out: string[] = [];
  const go = (e: X, scope: Map<string, string>, on: boolean) => {
    const sc = new Map(scope);
    for (const [k, v] of Object.entries(e.attrs)) if (k === "xmlns" || k.startsWith("xmlns:")) sc.set(k === "xmlns" ? "" : k.slice(6), v);
    const here = on || e === target;
    if (here) {
      const ns = (q: string, attr: boolean) => { const i = q.indexOf(":"); if (i < 0) return attr ? q : `{${sc.get("") ?? ""}}${q}`; return `{${sc.get(q.slice(0, i)) ?? "UNDECLARED " + q.slice(0, i)}}${q.slice(i + 1)}`; };
      out.push(ns(e.tag, false));
      for (const [k, v] of Object.entries(e.attrs)) if (k !== "xmlns" && !k.startsWith("xmlns:")) { const n = ns(k, true); out.push(`@${n}=${n === `{${MC}}Ignorable` ? v.split(/\s+/).map((t) => sc.get(t) ?? `UNDECLARED ${t}`).join(" ") : v}`); }
    }
    for (const c of elsOf(e)) go(c, sc, here);
  };
  go(root, new Map(), false);
  return out;
}

test("R17-2. a vendor's extension under the title body's own default namespace, or under a prefix declared there, keeps its namespace when the title is pasted where it can't be a placeholder", () => {
  const a = pasteTitle((bp) => { bp.attrs.xmlns = "urn:vendor"; bp.kids.push(el("a:extLst", {}, [el("a:ext", { uri: "{V}" }, [el("settings", { level: "2" })])])); });
  ok(a.r);
  assert.ok(meanings(a.x, a.bp).includes("{urn:vendor}settings"), meanings(a.x, a.bp).join(" "));
  assert.equal(checkXml(writeEl(a.x)), null);
  const b = pasteTitle((bp) => { bp.attrs["xmlns:q"] = "urn:vendor-q"; bp.kids.push(el("a:extLst", {}, [el("a:ext", { uri: "{V}" }, [el("q:settings", { level: "2" })])])); });
  ok(b.r);
  assert.ok(meanings(b.x, b.bp).includes("{urn:vendor-q}settings"), meanings(b.x, b.bp).join(" "));
  assert.equal(checkXml(writeEl(b.x)), null);
});

test("R17-3. mc:Ignorable follows its prefix: the slide's q (ignorable) and the layout's q (another namespace) on one body, the list still names the slide's q's namespace under whatever prefix it has now", () => {
  const { r, x, bp } = pasteTitle((b, slide) => { slide.attrs["xmlns:mc"] = MC; Object.assign(b.attrs, { "xmlns:q": "urn:slide-q", "mc:Ignorable": "q", "q:flag": "1" }); },
    (b, root) => { root.attrs["xmlns:q"] = "urn:layout-q"; b.attrs["q:other"] = "2"; });
  ok(r);
  const m = meanings(x, bp);
  assert.ok(m.includes("@{urn:slide-q}flag=1") && m.includes("@{urn:layout-q}other=2"), m.join(" "));
  assert.ok(m.includes(`@{${MC}}Ignorable=urn:slide-q`), m.join(" "));
  assert.equal(checkXml(writeEl(x)), null);
});

test("R17-3 (class). the XML check holds the prefixes Markup Compatibility's attributes, Requires and xsi:type name to their declarations, and the save check refuses a part that breaks that", () => {
  assert.equal(checkXml(`<r xmlns:mc="${MC}" xmlns:q="urn:q" mc:Ignorable="q" mc:ProcessContent="q:x" mc:MustUnderstand="q"/>`), null);
  assert.match(checkXml(`<r xmlns:mc="${MC}" mc:Ignorable="q"/>`)!, /mc:Ignorable on <r> names the prefix q, never declared/);
  assert.match(checkXml(`<r xmlns:mc="${MC}" xmlns:q="urn:q" mc:PreserveElements="z:x"/>`)!, /names the prefix z/);
  assert.match(checkXml(`<r xmlns:mc="${MC}"><mc:AlternateContent><mc:Choice Requires="a14"/></mc:AlternateContent></r>`)!, /Requires on <mc:Choice> names the prefix a14/);
  assert.match(checkXml(`<r xmlns:xsi="http://www.w3.org/2001/XMLSchema-instance" xsi:type="q:T"/>`)!, /xsi:type on <r> names the prefix q/);
  // a slide written with an mc:Ignorable naming a prefix it doesn't declare: refused, nothing written
  let p = basic();
  const part = deckInfo(p).slides[1].part;
  p = E.setHidden(p, 1, false);
  const x = raw(xmlOf(p, part)!);
  x.attrs["xmlns:mc"] = MC; x.attrs["mc:Ignorable"] = "zz";
  const bad = withParts(p, { [part]: x });
  assert.match(saveProblem(bad, p) ?? "", /names the prefix zz/);
});

// ── typing on a slide (the editor built and read back with a stand-in document) and in the notes: one look ──

test("R16/17-4 (class). words typed at every place on a slide and in the notes take lookAt's look: inside and between runs, after a field, after a line break, in a paragraph of breaks alone, in an empty one", async () => {
  const { buildEditor } = await import("../src/office/deck/pptx/editor-dom.ts");
  const { readEditor, typingPlace, noteFillers, settleFillers } = await import("../src/office/deck/pptx/read-editor.ts");
  let seed = 4;
  const rnd = (n: number) => { seed = (seed + 0x6d2b79f5) >>> 0; let z = seed; z = Math.imul(z ^ (z >>> 15), z | 1); z ^= z + Math.imul(z ^ (z >>> 7), z | 61); return Math.floor((((z ^ (z >>> 14)) >>> 0) / 4294967296) * n); };
  const base = basic(), part = deckInfo(base).slides[2].part;
  let checked = 0, breakOnly = 0, empty = 0;
  for (let t = 0; t < 300; t++) {
    // a text box of paragraphs: runs (each its own size), fields, breaks with and without a look of their own
    let sz = 1000, fld = 0;
    const paras = Array.from({ length: 1 + rnd(3) }, () => {
      const kind = rnd(6);
      const runs = kind === 0 ? "" : kind === 1 ? Array.from({ length: 1 + rnd(2) }, () => `<a:br><a:rPr lang="en-US" sz="${sz++}" b="1"/></a:br>`).join("") : Array.from({ length: 1 + rnd(4) }, () => {
        const k = rnd(8);
        return k < 4 ? r_(["Ab", "Cd e", "fg", "H"][rnd(4)], ` sz="${sz++}"`) : k < 6 ? f_(["7", "May 1"][rnd(2)], String(++fld), ` sz="${sz++}" i="1"`) : k < 7 ? `<a:br><a:rPr lang="en-US" sz="${sz++}" b="1"/></a:br>` : `<a:br/>`;
      }).join("");
      return runs + `<a:endParaRPr lang="en-US" sz="${sz++}" u="sng"/>`;
    });
    let p = base, key: string;
    [p, key] = E.addShape(p, part, { kind: "text", box: { x: 10, y: 10, w: 400, h: 200 }, text: "x" });
    p = E.setParas(p, part, key, body(...paras));
    const orig = E.shapeParas(p, part, key), shape = slideModel(p, 2, true).shapes.find((s) => s.key === key)! as any;
    // every place: each boundary between runs, and inside each run of words
    const places: { q: number; i: number; inside?: [number, number] }[] = [];
    orig.forEach((para, q) => {
      for (let i = 0; i <= para.runs.length; i++) places.push({ q, i });
      para.runs.forEach((r, k) => { if (!r.br && !r.fld && r.text.length > 1) places.push({ q, i: k + 1, inside: [k, 1] }); });
    });
    for (const at of places) {
      const runs = orig[at.q].runs, want = at.inside ? runs[at.inside[0]].rPr : lookAt(runs, at.i, orig[at.q].end);
      // on the slide: the editor as Stage builds it, the caret where the browser has it, moved where typingPlace says
      const root = new FEl("div");
      buildEditor(root as any, shape.body);
      const div = root.children[at.q], node = (k: number) => div.childNodes.find((c) => (c as FEl).dataset?.k === `${at.q}:${k}`) as FEl | undefined;
      const put1 = (t: FText, o: number) => t.insertData(o, "Q");
      const bare = (before: FEl | FText | null) => div.insertBefore(new FText("Q"), before);
      const words = (n?: FEl) => !!n && n.nodeName !== "BR" && n.dataset.fld === undefined && n.dataset.raw === undefined && !!n.textContent;
      if (at.inside) put1(node(at.inside[0])!.firstChild as FText, at.inside[1]);
      else if (!runs.length || (at.i === runs.length && runs[at.i - 1]?.br)) {
        // the editor's own filler (an empty paragraph's, or the line after a trailing break's): typed into it
        const z = div.childNodes.find((c) => (c as FEl).dataset?.zw !== undefined) as FEl;
        const zt = z.firstChild as FText, sel = { anchorNode: zt as any, anchorOffset: 1, isCollapsed: true };
        noteFillers(root as any, sel); put1(zt, 1); settleFillers(root as any, { ...sel, anchorOffset: 2 });
        if (!runs.length) empty++; else if (runs.every((r) => r.br)) breakOnly++;
      } else {
        const prev = at.i ? node(at.i - 1) : undefined, next = node(at.i);
        if (words(prev)) put1(prev!.lastChild as FText, (prev!.lastChild as FText).data.length);
        else if (words(next)) {
          const place = typingPlace(next!.firstChild as any, 0);
          if (!place) put1(next!.firstChild as FText, 0);
          else if ("into" in place) put1(place.into as any, place.at);
          else if ("after" in place) bare((place.after as any).nextSibling); else bare(place.before as any);
        } else bare(next ?? (prev ? prev.nextSibling : div.firstChild));
      }
      const back = readEditor(root as any, orig);
      const typed = back.flatMap((q) => q.runs).find((r) => r.text.includes("Q"));
      const where = `${JSON.stringify(paras)} at paragraph ${at.q}, ${at.inside ? `inside run ${at.inside[0]}` : `place ${at.i}`}`;
      assert.deepEqual(typed?.rPr ?? null, want, `${where}: typed on the slide`);
      // in the notes: the same place in the text
      const lines = orig.map((para) => para.runs.map((r) => (r.br ? "\n" : r.raw ? "" : r.text)));
      const line = lines[at.q], off = at.inside ? line.slice(0, at.inside[0]).join("").length + at.inside[1] : line.slice(0, at.i).join("").length;
      const text = lines.map((l, q) => { const s = l.join(""); return q === at.q ? s.slice(0, off) + "Q" + s.slice(off) : s; }).join("\n");
      const notes = parasFromEdit(orig, text).flatMap((q) => q.runs).find((r: ERun) => r.text.includes("Q"));
      assert.deepEqual(notes?.rPr ?? null, want, `${where}: typed in the notes`);
      checked++;
    }
  }
  assert.ok(checked > 1000 && breakOnly > 20 && empty > 20, `${checked} places, ${breakOnly} after a paragraph of breaks alone, ${empty} in empty paragraphs`);
});

test("R17-4. a paragraph of breaks alone gets the filler after its last break only (never an empty paragraph's too), and words typed there take the break's look", async () => {
  const { buildEditor } = await import("../src/office/deck/pptx/editor-dom.ts");
  const { readEditor } = await import("../src/office/deck/pptx/read-editor.ts");
  let p = basic(), key: string;
  const part = deckInfo(p).slides[2].part;
  [p, key] = E.addShape(p, part, { kind: "text", box: { x: 10, y: 10, w: 400, h: 200 }, text: "x" });
  p = E.setParas(p, part, key, body(`<a:br><a:rPr lang="en-US" b="1"/></a:br><a:endParaRPr lang="en-US" b="0"/>`));
  const shape = slideModel(p, 2, true).shapes.find((s) => s.key === key)! as any, orig = E.shapeParas(p, part, key);
  const root = new FEl("div");
  buildEditor(root as any, shape.body);
  const div = root.children[0], fillers = div.childNodes.filter((c) => (c as FEl).dataset?.zw !== undefined) as FEl[];
  assert.equal(fillers.length, 1, "one filler");
  assert.equal(fillers[0].dataset.k, "0:0", "the break's");
  (fillers[0].firstChild as FText).data = "​B";
  fillers[0].dataset.zw = "start";
  const back = readEditor(root as any, orig);
  assert.equal(back[0].runs.find((r) => r.text === "B")?.rPr?.attrs.b, "1");
});
