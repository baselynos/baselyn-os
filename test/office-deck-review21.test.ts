// The review's twenty-first round (Codex on office-parity c608225): eleven findings in two classes. Class 1: what a
// name means is held by the tree itself (xml.ts: every element's and attribute's name, and every name a value names,
// under the one prefix its namespace has in this program; the writer declares what each part uses), so moving,
// cloning or copying any subtree can't change it: a test per finding, and the property behind them (any subtree of any
// part cloned anywhere into any part, written, means what it meant). Class 2: XML's white space is exactly
// [ \t\r\n] everywhere, line ends are read as line feeds, attribute values as §3.3.3 has them, and the XML check holds
// the declaration and processing instructions to their grammar and namespace names to what a URI could be.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { strFromU8 } from "fflate";
import { bytesOf, names as partNames, openPkg, savePkg, withParts, xmlOf, type Pkg } from "../src/office/deck/pptx/pkg.ts";
import { deckInfo, slideModel } from "../src/office/deck/pptx/model.ts";
import * as E from "../src/office/deck/pptx/edit.ts";
import { saveProblem } from "../src/office/deck/pptx/check.ts";
import { checkXml } from "../src/office/xml-check.ts";
import { parseXml } from "../src/office/xml.ts";
import { parasFromEdit, readParas, writeParas, type EPara } from "../src/office/deck/pptx/text.ts";
import { clone, deep, el, elsOf, first, isX, parse, parseAsWritten, put, write, writeAlone, writeEl, type X } from "../src/office/deck/pptx/xml.ts";
import { FEl, FText } from "./office-deck-dom.ts";
import { decks } from "./office-deck-fuzz.ts";

const FIX = new URL("./fixtures/office/deck/", import.meta.url);
const open = (f: string) => openPkg(readFileSync(new URL(f, FIX)));
const basic = () => open("ppt-basic.pptx");
const P = "http://schemas.openxmlformats.org/presentationml/2006/main", A = "http://schemas.openxmlformats.org/drawingml/2006/main";
const R = "http://schemas.openxmlformats.org/officeDocument/2006/relationships", MC = "http://schemas.openxmlformats.org/markup-compatibility/2006";
const XSI = "http://www.w3.org/2001/XMLSchema-instance", XML_NS = "http://www.w3.org/XML/1998/namespace";
const RELS = "http://schemas.openxmlformats.org/package/2006/relationships", EXT = "http://schemas.openxmlformats.org/officeDocument/2006/extended-properties";
const P14 = "http://schemas.microsoft.com/office/powerpoint/2010/main", SVG = "http://schemas.microsoft.com/office/drawing/2016/SVG/main";
const NS = `xmlns:p="${P}" xmlns:a="${A}" xmlns:mc="${MC}" xmlns:xsi="${XSI}"`;
const ok = (p: Pkg, since?: Pkg) => assert.equal(saveProblem(p, since), null, "the save check lets it through");
/** A part as its text reads, declarations and all: what the writer wrote for it. */
const raw = (x: X) => parseAsWritten(write(x));
const toks = (v: string) => v.split(/[ \t\r\n]+/).filter(Boolean);

/** What an element read from text means, everything in it with it (its words aside): its name and its attributes' by
 *  namespace, the names its values name (an xsi:type's, Markup Compatibility's QName and prefix lists, an MC element's
 *  Requires), read through the declarations in scope as XML and XML Schema read them. Its own reading, apart from the
 *  program's: a name with no prefix in a value is the default namespace's. */
function sig(e: X, outer: ReadonlyMap<string, string> = new Map()): string {
  const sc = new Map(outer);
  for (const [k, v] of Object.entries(e.attrs)) if (k === "xmlns" || k.startsWith("xmlns:")) sc.set(k === "xmlns" ? "" : k.slice(6), v);
  const nm = (q: string, attr: boolean) => {
    const i = q.indexOf(":");
    if (i < 0) return attr ? `{}${q}` : `{${sc.get("") ?? ""}}${q}`;
    const pf = q.slice(0, i), u = pf === "xml" ? XML_NS : sc.get(pf);
    if (!u) throw new Error(`the prefix ${pf} isn't declared where ${q} is`);
    return `{${u}}${q.slice(i + 1)}`;
  };
  const tag = nm(e.tag, false);
  const val = (n: string, v: string) => {
    if (n === `{${XSI}}type` || /^\{http:\/\/schemas\.openxmlformats\.org\/markup-compatibility\/2006\}(ProcessContent|PreserveElements|PreserveAttributes)$/.test(n))
      return toks(v).map((t) => (t.endsWith(":*") ? `{${sc.get(t.slice(0, -2))}}*` : nm(t, false))).join(" ");
    if (/^\{http:\/\/schemas\.openxmlformats\.org\/markup-compatibility\/2006\}(Ignorable|MustUnderstand)$/.test(n) || (n === "{}Requires" && tag.startsWith(`{${MC}}`)))
      return toks(v).map((t) => `{${sc.get(t)}}`).join(" ");
    return v;
  };
  const attrs = Object.entries(e.attrs).filter(([k]) => k !== "xmlns" && !k.startsWith("xmlns:")).map(([k, v]) => { const n = nm(k, true); return `${n}=${val(n, v)}`; }).sort();
  return `${tag}[${attrs.join(",")}](${elsOf(e).map((k) => sig(k, sc)).join(",")})`;
}
/** Every element of a tree read from text that `want` picks, with the bindings its ancestors declare. */
function scoped(root: X, want: (e: X) => boolean): [X, Map<string, string>][] {
  const out: [X, Map<string, string>][] = [];
  const go = (e: X, outer: Map<string, string>) => {
    if (want(e)) out.push([e, outer]);
    const sc = new Map(outer);
    for (const [k, v] of Object.entries(e.attrs)) if (k === "xmlns" || k.startsWith("xmlns:")) sc.set(k === "xmlns" ? "" : k.slice(6), v);
    for (const k of elsOf(e)) go(k, sc);
  };
  go(root, new Map());
  return out;
}
/** The element at a path of element-child indexes, and the bindings its ancestors declare. */
function at(root: X, path: number[]): { e: X; scope: Map<string, string> } {
  const scope = new Map<string, string>();
  let e = root;
  for (const i of path) {
    for (const [k, v] of Object.entries(e.attrs)) if (k === "xmlns" || k.startsWith("xmlns:")) scope.set(k === "xmlns" ? "" : k.slice(6), v);
    e = elsOf(e)[i];
  }
  return { e, scope };
}
const pathsOf = (x: X, here: number[] = []): number[][] => [here, ...elsOf(x).flatMap((k, i) => pathsOf(k, [...here, i]))];

// ── 1: a join keeps the joined paragraph's runs that have no words ──
test("R21-1. a paragraph joined to the one before (Backspace at its start, on a slide and in the notes) keeps its untouched empty run where it was, between the words it was between", async () => {
  const src = `<p:txBody ${NS}><a:bodyPr/><a:p><a:r><a:rPr lang="en-US"/><a:t>Lead </a:t></a:r><a:endParaRPr lang="en-US"/></a:p><a:p xmlns:e="urn:r21-e"><a:r><a:rPr lang="en-US"/><a:t>one </a:t></a:r><a:r e:keep="1"><a:t/></a:r><a:r><a:rPr lang="en-US" b="1"/><a:t>bold</a:t></a:r><a:endParaRPr lang="en-US"/></a:p></p:txBody>`;
  const paras = readParas(parse(src));
  // what each run means and holds, in order, read from the text written (an empty one by its own attribute)
  const runs = (x: X) => scoped(parseAsWritten(writeAlone(x)), (e) => e.tag === "a:r").map(([r, sc]) => sig(r, sc).replace(/\(.*$/, ""));
  const want = [`{${A}}r[]`, `{${A}}r[]`, `{${A}}r[{urn:r21-e}keep=1]`, `{${A}}r[]`];
  // in the notes: the line end taken out
  const t = parse(`<p:txBody ${NS}><a:bodyPr/></p:txBody>`);
  writeParas(t, parasFromEdit(paras, "Lead one bold"));
  assert.equal(elsOf(t).filter((k) => k.tag === "a:p").length, 1);
  assert.deepEqual(runs(t), want, writeAlone(t));
  // on a slide, as the browser joins two paragraphs: the second's nodes moved into the first's, its div gone
  let p = basic(), key: string;
  const part = deckInfo(p).slides[2].part;
  [p, key] = E.addShape(p, part, { kind: "text", box: { x: 10, y: 10, w: 400, h: 200 }, text: "x" });
  p = E.setParas(p, part, key, paras);
  const { buildEditor } = await import("../src/office/deck/pptx/editor-dom.ts");
  const { readEditor } = await import("../src/office/deck/pptx/read-editor.ts");
  const shape = slideModel(p, 2, true).shapes.find((s) => s.key === key)! as any, orig = E.shapeParas(p, part, key);
  const ed = new FEl("div");
  buildEditor(ed as any, shape.body);
  const [d0, d1] = ed.children;
  for (const c of [...d1.childNodes]) d0.appendChild(c);
  ed.childNodes.splice(ed.childNodes.indexOf(d1), 1);
  const q = E.setParas(p, part, key, readEditor(ed as any, orig));
  ok(q, p);
  const sh = E.find(xmlOf(q, part)!, key)!.el;
  assert.equal(deep(sh, "a:p").length, 1, "one paragraph");
  assert.deepEqual(runs(first(sh, "p:txBody")!), want, writeAlone(sh));
  // and the paragraph's words all gone with it: then, and only then, its empty run goes too
  const ed2 = new FEl("div");
  buildEditor(ed2 as any, shape.body);
  ed2.childNodes.splice(1, 1);
  const r = E.setParas(p, part, key, readEditor(ed2 as any, orig));
  assert.deepEqual(runs(first(E.find(xmlOf(r, part)!, key)!.el, "p:txBody")!), [`{${A}}r[]`]);
});

// ── 2 to 4: a piece copied out of where it was keeps what its names meant there ──
test("R21-2. a field shown again (its cached words read back from the slide) keeps an attribute whose prefix its paragraph declares", async () => {
  const src = `<p:txBody ${NS}><a:bodyPr/><a:p xmlns:f="urn:r21-f"><a:r><a:rPr lang="en-US"/><a:t>Due </a:t></a:r><a:fld id="{00000000-0000-4000-8000-000000000021}" type="datetime1" f:keep="1"><a:rPr lang="en-US"/><a:t>May 1</a:t></a:fld><a:endParaRPr lang="en-US"/></a:p></p:txBody>`;
  let p = basic(), key: string;
  const part = deckInfo(p).slides[2].part;
  [p, key] = E.addShape(p, part, { kind: "text", box: { x: 10, y: 10, w: 400, h: 200 }, text: "x" });
  p = E.setParas(p, part, key, readParas(parse(src)));
  const { buildEditor } = await import("../src/office/deck/pptx/editor-dom.ts");
  const { readEditor } = await import("../src/office/deck/pptx/read-editor.ts");
  const shape = slideModel(p, 2, true).shapes.find((s) => s.key === key)! as any, orig = E.shapeParas(p, part, key);
  const ed = new FEl("div");
  buildEditor(ed as any, shape.body);
  // a word typed before the field, which shows its words again as they are now
  const span = ed.children[0].childNodes.find((c) => (c as FEl).dataset?.k === "0:0") as FEl;
  (span.firstChild as FText).insertData(0, "Now ");
  const q = E.setParas(p, part, key, readEditor(ed as any, orig));
  ok(q, p);
  const d = raw(xmlOf(q, part)!), f = deep(E.find(d, key)!.el, "a:fld")[0];
  assert.ok(sig(f, new Map(Object.entries(d.attrs).filter(([k]) => k.startsWith("xmlns:")).map(([k, v]) => [k.slice(6), v]))).includes("{urn:r21-f}keep=1"), writeEl(f));
});

test("R21-3. words typed after a field or a line break take its look, an attribute in it whose prefix the field or break declares meaning what it meant", () => {
  for (const [what, piece] of [["a field", `<a:fld id="{00000000-0000-4000-8000-000000000031}" type="datetime1" xmlns:g="urn:r21-g"><a:rPr lang="en-US" g:look="1"/><a:t>May 1</a:t></a:fld>`], ["a line break", `<a:br xmlns:g="urn:r21-g"><a:rPr lang="en-US" g:look="1"/></a:br>`]] as const) {
    const paras = readParas(parse(`<p:txBody ${NS}><a:bodyPr/><a:p><a:r><a:rPr lang="en-US"/><a:t>Due </a:t></a:r>${piece}<a:endParaRPr lang="en-US"/></a:p></p:txBody>`));
    const shown = paras[0].runs.map((r) => (r.br ? "\n" : r.text)).join("");
    const t = parse(`<p:txBody ${NS}><a:bodyPr/></p:txBody>`);
    writeParas(t, parasFromEdit(paras, `${shown}later`).flatMap((q) => [q]));
    const d = parseAsWritten(writeAlone(t)), rs = scoped(d, (e) => e.tag === "a:r"), [last, sc] = rs[rs.length - 1];
    assert.equal(deep(last, "a:t")[0].kids.join(""), "later", `${what}: ${writeEl(d)}`);
    assert.ok(sig(last, sc).includes("{urn:r21-g}look=1"), `${what}: the words typed after it in its look, its g:look in urn:r21-g (${writeEl(d)})`);
  }
});

test("R21-4. a title pasted where it can't be a placeholder: its own list style's level and default paragraph properties, an attribute in them whose prefix the list style declares, keep their namespace", () => {
  let p = basic();
  const s = deckInfo(p).slides[1];
  const isTitle = (sp: X) => ["title", "ctrTitle"].includes(deep(sp, "p:ph")[0]?.attrs.type ?? "");
  const sx = raw(xmlOf(p, s.part)!), title = deep(sx, "p:sp").find(isTitle)!;
  const tb = first(title, "p:txBody") ?? put(title, el("p:txBody", {}, [el("a:bodyPr"), el("a:lstStyle"), el("a:p")]), ["p:nvSpPr", "p:spPr", "p:style", "p:txBody", "p:extLst"]);
  put(tb, el("a:lstStyle", { "xmlns:h": "urn:r21-h" }, [el("a:defPPr", { "h:own": "def" }), el("a:lvl1pPr", { "h:own": "one", algn: "ctr" })]), ["a:bodyPr", "a:lstStyle", "a:p"]);
  p = openPkg(savePkg(withParts(p, { [s.part]: new TextEncoder().encode(writeEl(sx)) })));
  const x0 = xmlOf(p, s.part)!, key = E.keyOfId(x0, E.shapeId(deep(x0, "p:sp").find(isTitle)!)!)!;
  const dest = deckInfo(p).slides.find((d) => /slideLayout7/.test(d.layout ?? ""))!.part;
  const [r, [k]] = E.pasteShapes(p, dest, E.copyShapes(p, s.part, [key])!);
  ok(r);
  const d = raw(xmlOf(r, dest)!), sh = E.find(d, k)!.el;
  assert.equal(deep(sh, "p:ph").length, 0, "pasted as a shape of its own");
  const all = sig(d);
  assert.ok(all.includes("{urn:r21-h}own=def") && all.includes("{urn:r21-h}own=one"), writeEl(first(first(sh, "p:txBody")!, "a:lstStyle")!));
});

// ── the class: any subtree of any part, cloned anywhere into any part ──
/** A random part with random bindings: prefixes declared and declared again (the default too, and let go of with
 *  xmlns=""), elements and attributes under them, xsi:types with and without a prefix, Markup Compatibility's prefix and
 *  QName lists, an mc:Choice's Requires. Only well-formed ones are kept. */
function randomPart(rnd: () => number): string | null {
  const pick = <T,>(xs: readonly T[]) => xs[Math.floor(rnd() * xs.length)];
  const URIS = [P, A, R, MC, XSI, P14, SVG, RELS, EXT, "urn:u1", "urn:u2", "urn:u3"];
  const PFX = ["p", "a", "r", "mc", "xsi", "p14", "asvg", "ns-r", "ns-default", "x", "u1", "q", "v", ""];
  const LOCAL = ["sp", "t", "id", "embed", "val", "flag", "Choice", "Relationship", "x"];
  const make = (depth: number, scope: Map<string, string>): string => {
    const attrs: string[] = [], sc = new Map(scope);
    for (let b = Math.floor(rnd() * (depth === 0 ? 4 : 2.4)); b > 0; b--) {
      const pf = pick(PFX), u = pf === "" && rnd() < 0.15 ? "" : pick(URIS);
      if (attrs.some((a) => a.startsWith(pf ? `xmlns:${pf}=` : "xmlns="))) continue;
      attrs.push(`${pf ? `xmlns:${pf}` : "xmlns"}="${u}"`); sc.set(pf, u);
    }
    const bound = [...sc].filter(([pf, u]) => pf && u).map(([pf]) => pf);
    const tag = bound.length && rnd() < 0.7 ? `${pick(bound)}:${pick(LOCAL)}` : pick(LOCAL);
    const seen = new Set<string>(), add = (name: string, v: string) => { const i = name.indexOf(":"), key = i > 0 ? `${sc.get(name.slice(0, i))}|${name.slice(i + 1)}` : name; if (!seen.has(key)) { seen.add(key); attrs.push(`${name}="${v}"`); } };
    for (let k = Math.floor(rnd() * 3); k > 0; k--) { const pf = bound.length && rnd() < 0.6 ? pick(bound) : ""; add(pf ? `${pf}:${pick(LOCAL)}` : pick(LOCAL), String(Math.floor(rnd() * 9))); }
    const by = (u: string) => bound.find((pf) => sc.get(pf) === u);
    const qn = () => (bound.length && rnd() < 0.6 ? `${pick(bound)}:${pick(LOCAL)}` : pick(LOCAL));
    if (by(XSI) && rnd() < 0.5) add(`${by(XSI)}:type`, qn());
    if (by(MC) && rnd() < 0.4) add(`${by(MC)}:Ignorable`, bound.filter(() => rnd() < 0.4).join(" "));
    if (by(MC) && rnd() < 0.3) add(`${by(MC)}:ProcessContent`, Array.from({ length: 1 + Math.floor(rnd() * 2) }, () => (rnd() < 0.2 && bound.length ? `${pick(bound)}:*` : qn())).join(" "));
    if (tag.startsWith(`${by(MC)}:`) && rnd() < 0.6) add("Requires", bound.filter(() => rnd() < 0.5).join(" ") || bound[0]);
    const kids = depth < 3 ? Array.from({ length: Math.floor(rnd() * 3) }, () => make(depth + 1, sc)).join("") : "";
    return `<${tag}${attrs.map((a) => ` ${a}`).join("")}${kids ? `>${kids}</${tag}>` : "/>"}`;
  };
  const text = make(0, new Map());
  return checkXml(text) === null ? text : null;
}

test("R21 (class). any subtree of any part (every Office deck fixture's, the awkward decks' and random ones with random bindings), cloned into any place in any part and the part written: every name in it, and everything already in the part, means what it meant, the part is namespace-well-formed and reads back as the same tree", () => {
  let seed = Number(process.env.DECK_NS_SEED ?? 21);
  const rnd = () => { seed = (seed + 0x6d2b79f5) | 0; let t = Math.imul(seed ^ (seed >>> 15), 1 | seed); t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t; return ((t ^ (t >>> 14)) >>> 0) / 4294967296; };
  // every XML part of the fixture decks and the awkward ones (written with other prefixes too), as text
  const texts: string[] = [];
  const fromPkg = (p: Pkg) => { for (const n of partNames(p)) if (/\.(xml|rels)$/.test(n)) texts.push(strFromU8(bytesOf(p, n)!)); };
  for (const f of ["ppt-basic.pptx", "rich.pptx", "gen.pptx"]) fromPkg(open(f));
  for (const d of decks()) fromPkg(openPkg(savePkg(d.p)));
  const files = texts.length;
  for (let n = 0; texts.length < files + 400 && n < 5000; n++) { const t = randomPart(rnd); if (t) texts.push(t); }
  const runs = Number(process.env.DECK_NS_RUNS ?? 3000);
  let moved = 0, names = 0;
  for (let t = 0; t < runs; t++) {
    // (one in three from the random parts, where the traps are)
    const pickText = () => (rnd() < 0.34 ? texts[files + Math.floor(rnd() * (texts.length - files))] : texts[Math.floor(rnd() * texts.length)]);
    const ta = pickText(), tb = pickText();
    const a = parse(ta), b = parse(tb), ra = parseAsWritten(ta), rb = parseAsWritten(tb);
    const pa = pathsOf(a), pb = pathsOf(b), from = pa[Math.floor(rnd() * pa.length)], into = pb[Math.floor(rnd() * pb.length)];
    const parent = at(b, into).e, idx = Math.floor(rnd() * (elsOf(parent).length + 1));
    // (inserted among the element children at idx, words and all kept where they are)
    const kids = parent.kids, els = kids.map((k, i) => [k, i] as const).filter(([k]) => isX(k)), pos = idx < els.length ? els[idx][1] : kids.length;
    kids.splice(pos, 0, clone(at(a, from).e));
    const out = write(b), why = `run ${t}: ${from.join(".")} of ${ta.slice(0, 160)} into ${into.join(".")} of ${tb.slice(0, 160)}`;
    assert.equal(checkXml(out), null, `${why}: well-formed, every prefix declared\n${out.slice(0, 2000)}`);
    const back = parseAsWritten(out), was = at(ra, from), now = at(back, [...into, idx]);
    assert.equal(sig(now.e, now.scope), sig(was.e, was.scope), `${why}: the clone means what it meant`);
    // the rest of the part as it was (the clone taken out again)
    const host = at(back, into).e;
    host.kids.splice(host.kids.indexOf(now.e), 1);
    assert.equal(sig(back), sig(rb), `${why}: the part around it means what it meant`);
    // read again, it's the same tree
    const again = parse(out);
    assert.equal(writeEl(again), writeEl(b), `${why}: reads back as itself`);
    moved++; names += sig(was.e, was.scope).split("{").length - 1;
  }
  assert.ok(moved === runs && names > runs * 5, `${moved} clones, ${names} names checked`);
});

// ── class 2: XML's own white space, line ends and attribute values ──
test("R21-5. line ends are read as line feeds (CRLF and a lone CR), and an attribute's value as §3.3.3 has it: each literal tab, line feed or carriage return a space, a referenced one kept", () => {
  const x = parse(`<a:p xmlns:a="${A}">\r\n<a:r><a:t>one\r\ntwo\rthree</a:t></a:r><a:x v="a\tb\r\nc" w="a&#9;b&#10;c&#13;d"/></a:p>`);
  assert.equal(deep(x, "a:t")[0].kids.join(""), "one\ntwo\nthree");
  assert.deepEqual([deep(x, "a:x")[0].attrs.v, deep(x, "a:x")[0].attrs.w], ["a b c", "a\tb\nc\rd"]);
  // and written back so it reads the same (a value's tab, line feed and carriage return as references)
  const again = parse(write(x));
  assert.deepEqual([deep(again, "a:x")[0].attrs.v, deep(again, "a:x")[0].attrs.w], ["a b c", "a\tb\nc\rd"]);
  // the shared reader (Documents' and the importers') reads them the same way
  const s = parseXml(`<w:p xmlns:w="urn:w"><w:x v="a\tb\r\nc"/><w:t>one\r\ntwo</w:t></w:p>`);
  assert.equal((s.kids.find((k) => typeof k !== "string" && k.tag === "w:x") as any).attrs.v, "a b c");
  assert.equal(((s.kids.find((k) => typeof k !== "string" && k.tag === "w:t") as any).kids as string[]).join(""), "one\ntwo");
});

test("R21-6. a name holding U+FEFF (a NameChar in XML 1.0's fifth edition, and JavaScript white space) is read whole, never cut there", () => {
  const x = parse(`<a:p xmlns:a="${A}" xmlns:e="urn:e"><e:x﻿y e:k﻿z="1"/></a:p>`);
  const k = elsOf(x)[0];
  assert.equal(k.tag.slice(k.tag.indexOf(":")), ":x﻿y");
  assert.deepEqual(Object.keys(k.attrs).map((n) => n.slice(n.indexOf(":"))), [":k﻿z"]);
  assert.equal(checkXml(`<e:x﻿y xmlns:e="urn:e" e:k﻿z="1"/>`), null);
  // as a separator, it's no white space: a name running into an attribute is refused
  assert.match(checkXml(`<a b="1"/>`)!, /runs into|isn't|has something/);
});

/** [document, null when the check takes it, else a pattern its refusal matches, why]. */
const TABLE: [string, RegExp | null, string][] = [
  // 7 and 8: white space is XML's own, never JavaScript's
  [`<a x="1" y="2"/>`, /runs into|has something/, "a no-break space between attributes"],
  [`<a x="1"/>`, /runs into|has something|isn't/, "an em space after the name"],
  [`<a x ="1"/>`, /has no value|has something/, "a no-break space before ="],
  [`<a x= "1"/>`, /isn't quoted/, "a no-break space after ="],
  [`<a></a >`, /doesn't close/, "a no-break space in an end tag"],
  [`<a x="1"\t\r\ny="2"></a \t\r\n>`, null, "tab, carriage return and line feed between attributes and in an end tag"],
  [` <a/>`, /text outside the root/, "a no-break space before the root"],
  [`<a/> `, /text outside the root/, "a line separator after the root"],
  [` \t\r\n<a/> \t\r\n`, null, "XML white space around the root"],
  [`<a xmlns:mc="${MC}" xmlns:e="urn:e" mc:Ignorable=" e"/>`, /names " e", which isn't a prefix/, "a no-break space in a prefix list is no separator"],
  [`<a xmlns:xsi="${XSI}" xsi:type=" T"/>`, /isn't a qualified name/, "a no-break space before an xsi:type"],
  [`<a xmlns:xsi="${XSI}" xsi:type=" \t\nT \r"/>`, null, "XML white space around an xsi:type"],
  // 9: the XML declaration's grammar
  [`<?xml version="1.0" encoding="UTF-8" standalone="yes"?><a/>`, null, "PowerPoint's declaration"],
  [`<?xml version='1.0'?><a/>`, null, "a version alone, in single quotes"],
  [`<?xml version="1.0" standalone="no" ?><a/>`, null, "standalone no, white space before ?>"],
  [`<?xml version = "1.0"\tencoding = 'utf-16'?><a/>`, null, "white space around =, a tab between"],
  [`<?xml encoding="UTF-8"?><a/>`, /XML declaration that isn't one/, "no version"],
  [`<?xml version="2.0"?><a/>`, /XML declaration that isn't one/, "a version that isn't 1.x"],
  [`<?xml version="1.0" standalone="yes" encoding="UTF-8"?><a/>`, /XML declaration that isn't one/, "standalone before encoding"],
  [`<?xml version="1.0" standalone="maybe"?><a/>`, /XML declaration that isn't one/, "standalone neither yes nor no"],
  [`<?xml version="1.0" encoding="8bit"?><a/>`, /XML declaration that isn't one/, "an encoding name starting with a digit"],
  [`<?xml version="1.0"encoding="UTF-8"?><a/>`, /XML declaration that isn't one/, "no white space before encoding"],
  [`<?xml version="1.0" junk="1"?><a/>`, /XML declaration that isn't one/, "a pseudo-attribute XML doesn't have"],
  [`<?xml version="1.0" ?><a/>`, /XML declaration that isn't one/, "a no-break space before ?>"],
  [`<?xml-stylesheet href="s.css"?><a/>`, null, "a processing instruction whose target starts with xml"],
  [`<a/><?xml version="1.0"?>`, /XML declaration that isn't first/, "a declaration after the root"],
  // 10: a processing instruction's target, then white space or its end
  [`<a><?pi data?></a>`, null, "a target, white space, data"],
  [`<a><?pi?></a>`, null, "a target alone"],
  [`<a><?pi\tdata?></a>`, null, "a tab after the target"],
  [`<a><?pi&data?></a>`, /runs into what follows/, "a target running into an ampersand"],
  [`<a><?pi data?></a>`, /runs into what follows/, "a no-break space after the target"],
  [`<a><?pi/data?></a>`, /runs into what follows/, "a slash after the target"],
  // 11: namespace names: what no URI reference can hold is refused, nothing more
  [`<a xmlns:e="urn:e e"/>`, /namespace name no URI could be/, "a space in a namespace name"],
  [`<a xmlns="urn:\te"/>`, /namespace name no URI could be/, "a tab in a default namespace name"],
  [`<a xmlns:e="urn:e&#10;"/>`, /namespace name no URI could be/, "a referenced line feed"],
  [`<a xmlns:e="urn:\u0001e"/>`, /XML doesn't allow|namespace name no URI could be/, "a control character"],
  [`<a xmlns:e="urn:e\u0085"/>`, /namespace name no URI could be/, "a C1 control character"],
  [`<a xmlns:e="urn:e\u007F"/>`, /namespace name no URI could be/, "DEL"],
  [`<a xmlns:e=" urn:e"/>`, /namespace name no URI could be/, "a leading space"],
  [`<a xmlns:e="relative/path"/>`, null, "a relative reference (deprecated, still a URI reference)"],
  [`<a xmlns:e="http://example.com/ü/%20"/>`, null, "an IRI with an escape"],
  [`<a xmlns:e="urn:e#frag?q=1"/>`, null, "a fragment and a query"],
  [`<a xmlns:e="[odd]{chars}|^"/>`, null, "characters RFC 3986 doesn't allow raw, which a parser of it would refuse: out of the bar"],
  [`<a xmlns=""/>`, null, "the default namespace let go of"],
];

test("R21-7 to R21-11. the XML check's table: XML white space only, the declaration's grammar, a processing instruction's target, namespace names", () => {
  for (const [doc, want, why] of TABLE) {
    const got = checkXml(doc);
    if (want === null) assert.equal(got, null, `${why}: ${JSON.stringify(doc)}`);
    else assert.match(got ?? "(taken)", want, `${why}: ${JSON.stringify(doc)}`);
  }
});

test("R21 (bar). the check never refuses a part Office writes: every XML part of every Office fixture in the repo, Word's, Excel's and PowerPoint's (the round-20 sweep, review20, runs every one; this holds the declarations they open with to the grammar)", () => {
  const seen = new Set<string>();
  for (const f of ["ppt-basic.pptx", "rich.pptx", "gen.pptx"]) {
    const p = open(f);
    for (const n of partNames(p)) if (/\.(xml|rels)$/.test(n)) {
      const t = strFromU8(bytesOf(p, n)!), d = /^﻿?<\?xml[^>]*\?>/.exec(t)?.[0];
      if (d) seen.add(d);
      assert.equal(checkXml(t), null, `${f} ${n}`);
    }
  }
  assert.ok(seen.size >= 1, [...seen].join(" | "));
});
