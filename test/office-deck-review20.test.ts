// The review's twentieth round (Codex on office-parity 44b8008): one test per finding, each failing before its fix,
// and the classes behind them. Text: an element nobody touched is never dropped, made one with another or rebuilt, and
// one that is touched is patched where it was read, or moved with the bindings it had there (the property test is
// review 19's, extended: test/office-deck-review19.test.ts). The XML check: XML 1.0 and Namespaces in XML 1.0 for
// what it checks, values read as XML reads them, names by the productions, the reserved prefixes, every Office
// fixture's parts passing.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync, readdirSync, statSync } from "node:fs";
import { join } from "node:path";
import { strToU8, unzipSync } from "fflate";
import { openPkg, savePkg, withParts, xmlOf, type Pkg } from "../src/office/deck/pptx/pkg.ts";
import { deckInfo, slideModel } from "../src/office/deck/pptx/model.ts";
import * as E from "../src/office/deck/pptx/edit.ts";
import { saveProblem } from "../src/office/deck/pptx/check.ts";
import * as XC from "../src/office/xml-check.ts";
const { checkXml } = XC;
import { decodeXml } from "../src/office/xml-text.ts";
import { parasFromEdit, readParas, writeParas, type EPara } from "../src/office/deck/pptx/text.ts";
import { deep, el, elsOf, first, parse, parseAsWritten, prefixOf, put, write, writeAlone, writeEl, type X } from "../src/office/deck/pptx/xml.ts";
import { FEl, FText } from "./office-deck-dom.ts";
/** A part as its text reads, declarations and all (what the writer wrote for it): for building a file another program
 *  might write, and for reading what a part's names mean from the text itself. */
const raw = (x: X) => parseAsWritten(write(x));

const FIXTURES = new URL("./fixtures/", import.meta.url).pathname;
const basic = () => openPkg(readFileSync(new URL("./fixtures/office/deck/ppt-basic.pptx", import.meta.url)));
const P = "http://schemas.openxmlformats.org/presentationml/2006/main", A = "http://schemas.openxmlformats.org/drawingml/2006/main";
const MC = "http://schemas.openxmlformats.org/markup-compatibility/2006", XSI = "http://www.w3.org/2001/XMLSchema-instance";
const XML_NS = "http://www.w3.org/XML/1998/namespace";
const ok = (p: Pkg, since?: Pkg) => assert.equal(saveProblem(p, since), null, "the save check lets it through");
const NS = `xmlns:p="${P}" xmlns:a="${A}" xmlns:mc="${MC}" xmlns:xsi="${XSI}"`;
const body = (...ps: string[]) => { const tb = parse(`<p:txBody ${NS}><a:bodyPr/>${ps.join("")}</p:txBody>`); return { tb, paras: readParas(tb) }; };
/** The text body these paragraphs are written into (its declarations those of `body`). */
const writtenBody = (ps: EPara[]) => { const t = parse(`<p:txBody ${NS}><a:bodyPr/></p:txBody>`); writeParas(t, ps); return t; };
const names = (xml: string) => { const out: string[] = []; assert.equal(checkXml(xml, out), null, xml); return out; };
const shown = (ps: EPara[]) => ps.map((q) => q.runs.map((r) => (r.br ? "\n" : r.raw ? "" : r.text)).join("")).join("\n");
/** A tree as its text reads, every prefix it uses declared on it (what the writer gives it), declarations kept. */
const declared = (x: X) => parseAsWritten(writeAlone(x));
/** Every element's name, its attributes' and its xsi:type's, by namespace, in document order (`root` read from text:
 *  declared or raw). */
function meanings(root: X): string[] {
  const out: string[] = [];
  const go = (e: X, outer: Map<string, string>) => {
    const sc = new Map(outer);
    for (const [k, v] of Object.entries(e.attrs)) if (k === "xmlns" || k.startsWith("xmlns:")) sc.set(k === "xmlns" ? "" : k.slice(6), v);
    const nm = (q: string, attr: boolean) => { const i = q.indexOf(":"); return i < 0 ? (attr ? `{}${q}` : `{${sc.get("") ?? ""}}${q}`) : `{${sc.get(q.slice(0, i)) ?? "UNDECLARED"}}${q.slice(i + 1)}`; };
    out.push(nm(e.tag, false));
    for (const [k, v] of Object.entries(e.attrs)) if (k !== "xmlns" && !k.startsWith("xmlns:")) { const n = nm(k, true); out.push(n === `{${XSI}}type` ? `type=${nm(v, false)}` : `@${n}`); }
    for (const k of elsOf(e)) go(k, sc);
  };
  go(root, new Map());
  return out;
}

// ── 1: a paragraph split or joined keeps what its runs' names mean ──
test("R20-1. a paragraph with its own default namespace and prefix (an xsi:type under the default, an e: attribute) split in two and joined to the next: every name keeps its namespace, and the save check passes", () => {
  const p1 = `<a:p xmlns="urn:d" xmlns:e="urn:e1" e:pid="1"><a:r e:keep="1"><a:rPr lang="en-US" xsi:type="Themed"/><a:t>Alpha beta</a:t><mark/></a:r><a:endParaRPr lang="en-US"/></a:p>`;
  const p2 = `<a:p xmlns:e="urn:e2" e:pid="2"><a:r e:keep="2"><a:rPr lang="en-US" b="1"/><a:t>Gamma</a:t></a:r><a:endParaRPr lang="en-US"/></a:p>`;
  const src = `<p:txBody ${NS}><a:bodyPr/>${p1}${p2}</p:txBody>`, { paras } = body(p1, p2);
  // what each name means in the text as written, and in each body the editor writes (read from its text)
  const was = (() => { const out: string[] = []; assert.equal(checkXml(src, undefined, out), null); return out; })();
  const means = (t: X) => { const out: string[] = []; assert.equal(checkXml(writeAlone(t), undefined, out), null, writeAlone(t)); return out; };
  const want = (m: string[]) => m.filter((x) => /urn:|^=/.test(x)).sort();
  // (which paragraph each written one is: its own e:pid, in its own namespace)
  const pids = (t: X) => meanings(declared(t)).filter((m) => m.endsWith("}pid"));
  // split: a line end typed between the two words
  const split = writtenBody(parasFromEdit(paras, "Alpha\nbeta\nGamma"));
  assert.deepEqual(pids(split), ["@{urn:e1}pid", "@{urn:e1}pid", "@{urn:e2}pid"], "each half is the paragraph it was split from");
  assert.ok(want(means(split)).every((m) => want(was).includes(m)) && means(split).includes("={urn:d}Themed") && means(split).includes("<{urn:d}mark") && means(split).includes("@{urn:e1}keep"), means(split).join(" "));
  // join: the first paragraph's end taken out, its run goes into the second's element with what it meant
  const joined = writtenBody(parasFromEdit(paras, "Alpha betaGamma"));
  assert.deepEqual(want(means(joined)).filter((m) => !m.endsWith("}pid")), want(was).filter((m) => !m.endsWith("}pid")), writeAlone(joined));
  // in a deck, typed on a slide: Enter in the middle of the first paragraph
  let p = basic(), key: string;
  const part = deckInfo(p).slides[2].part;
  [p, key] = E.addShape(p, part, { kind: "text", box: { x: 10, y: 10, w: 400, h: 200 }, text: "x" });
  p = E.setParas(p, part, key, paras);
  return (async () => {
    const { buildEditor } = await import("../src/office/deck/pptx/editor-dom.ts");
    const { readEditor } = await import("../src/office/deck/pptx/read-editor.ts");
    const shape = slideModel(p, 2, true).shapes.find((s) => s.key === key)! as any, orig = E.shapeParas(p, part, key);
    const ed = new FEl("div");
    buildEditor(ed as any, shape.body);
    // (the browser's Enter: the paragraph's div cloned, the words after the caret moved into it)
    const d0 = ed.children[0], span = d0.childNodes.find((c) => (c as FEl).dataset?.k === "0:0") as FEl, txt = span.firstChild as FText;
    const d1 = new FEl("div"); d1.dataset.p = "0";
    const s1 = new FEl("span"); s1.dataset.k = "0:0"; s1.appendChild(new FText(txt.data.slice(5))); d1.appendChild(s1);
    txt.deleteData(5, txt.data.length - 5);
    ed.insertBefore(d1, ed.children[1]);
    const q = E.setParas(p, part, key, readEditor(ed as any, orig));
    ok(q, p);
    const sx = raw(xmlOf(q, part)!), m = meanings(sx);
    assert.deepEqual(m.filter((x) => x.endsWith("}pid")), ["@{urn:e1}pid", "@{urn:e1}pid", "@{urn:e2}pid"]);
    assert.ok(m.includes("type={urn:d}Themed"));
  })();
});

// ── 2: an inherited a:defRPr is adopted in the scope its a:lvlNpPr makes ──
test("R20-2. a title pasted where it can't be a placeholder: its layout's level 1 paragraph properties carry a type in no namespace (so they let go of the slide body's default with xmlns=\"\"), and their run properties one in that default: each keeps its namespace", () => {
  let p = basic();
  const s = deckInfo(p).slides[1], lay = s.layout!;
  const isTitle = (sp: X) => ["title", "ctrTitle"].includes(deep(sp, "p:ph")[0]?.attrs.type ?? "");
  const sx = raw(xmlOf(p, s.part)!), lx = raw(xmlOf(p, lay)!);
  const tbOf = (sp: X) => first(sp, "p:txBody") ?? put(sp, el("p:txBody", {}, [el("a:bodyPr"), el("a:lstStyle"), el("a:p")]), ["p:nvSpPr", "p:spPr", "p:style", "p:txBody", "p:extLst"]);
  // the slide's title body has a default namespace of its own
  const stb = tbOf(deep(sx, "p:sp").find(isTitle)!);
  stb.attrs.xmlns = "urn:d";
  // the layout's title: level 1 with a type in no namespace, its run properties with one in urn:d
  const ltb = tbOf(deep(lx, "p:sp").find(isTitle)!), lst = first(ltb, "a:lstStyle") ?? put(ltb, el("a:lstStyle"), ["a:bodyPr", "a:lstStyle", "a:p"]);
  lst.kids = [el("a:lvl1pPr", { "xmlns:xsi": XSI, "xsi:type": "Plain", algn: "ctr" }, [el("a:defRPr", { xmlns: "urn:d", "xmlns:xsi": XSI, "xsi:type": "Themed", sz: "4000" })])];
  p = openPkg(savePkg(withParts(p, { [s.part]: strToU8(writeEl(sx)), [lay]: strToU8(writeEl(lx)) })));
  const x0 = xmlOf(p, s.part)!, key = E.keyOfId(x0, E.shapeId(deep(x0, "p:sp").find(isTitle)!)!)!;
  const dest = deckInfo(p).slides.find((d) => /slideLayout7/.test(d.layout ?? ""))!.part;
  const [r, [k]] = E.pasteShapes(p, dest, E.copyShapes(p, s.part, [key])!);
  ok(r);
  const sh = E.find(xmlOf(r, dest)!, k)!.el;
  assert.equal(deep(sh, "p:ph").length, 0, "pasted as a shape of its own");
  const m = meanings(raw(xmlOf(r, dest)!));
  assert.ok(m.includes("type={}Plain") && m.includes("type={urn:d}Themed"), m.filter((x) => x.startsWith("type=")).join(" "));
  assert.equal(checkXml(write(xmlOf(r, dest)!)), null);
});

// ── 3 and 4: runs of the file's are never made one, nor dropped ──
test("R20-3. two runs with the same look each holding <e:marker/>, a space typed between them: still two runs, two markers", () => {
  const { paras } = body(`<a:p xmlns:e="urn:e"><a:r><a:rPr lang="en-US"/><a:t>One</a:t><e:marker/></a:r><a:r><a:rPr lang="en-US"/><a:t>Two</a:t><e:marker/></a:r><a:endParaRPr lang="en-US"/></a:p>`);
  const w = writtenBody(parasFromEdit(paras, "One Two"));
  const e = prefixOf("urn:e"); // (urn:e's prefix in this program, whatever the file wrote)
  assert.deepEqual(deep(w, "a:r").map((r) => [deep(r, "a:t")[0].kids.join(""), deep(r, `${e}:marker`).length]), [["One ", 1], ["Two", 1]]);
  // and the plain ones of a paragraph written again stay apart too, while words typed join the run they're typed in
  const plain = body(`<a:p><a:r><a:rPr lang="en-US"/><a:t>One </a:t></a:r><a:r><a:rPr lang="en-US"/><a:t>Two</a:t></a:r><a:endParaRPr lang="en-US"/></a:p>`);
  assert.deepEqual(deep(writtenBody(parasFromEdit(plain.paras, "One Two!")), "a:t").map((t) => t.kids.join("")), ["One ", "Two!"]);
});

test("R20-4. an untouched empty run with an attribute of its own stays when the run after it is edited, in the notes and typed on a slide", () => {
  const p0 = `<a:p xmlns:e="urn:e"><a:r><a:rPr lang="en-US"/><a:t>Lead </a:t></a:r><a:r e:keep="1"><a:t/></a:r><a:r><a:rPr lang="en-US" b="1"/><a:t>bold</a:t></a:r><a:endParaRPr lang="en-US"/></a:p>`;
  const { paras } = body(p0);
  const w = writtenBody(parasFromEdit(paras, "Lead bolder")), e = prefixOf("urn:e");
  const want = [`<a:r><a:rPr lang="en-US"/><a:t>Lead </a:t></a:r>`, `<a:r ${e}:keep="1"><a:t/></a:r>`, `<a:r><a:rPr lang="en-US" b="1"/><a:t>bolder</a:t></a:r>`];
  assert.deepEqual(deep(w, "a:r").map((r) => writeEl(r)), want);
  let p = basic(), key: string;
  const part = deckInfo(p).slides[2].part;
  [p, key] = E.addShape(p, part, { kind: "text", box: { x: 10, y: 10, w: 400, h: 200 }, text: "x" });
  p = E.setParas(p, part, key, paras);
  return (async () => {
    const { buildEditor } = await import("../src/office/deck/pptx/editor-dom.ts");
    const { readEditor } = await import("../src/office/deck/pptx/read-editor.ts");
    const shape = slideModel(p, 2, true).shapes.find((s) => s.key === key)! as any, orig = E.shapeParas(p, part, key);
    const ed = new FEl("div");
    buildEditor(ed as any, shape.body);
    const span = ed.children[0].childNodes.find((c) => (c as FEl).dataset?.k === "0:2") as FEl;
    (span.firstChild as FText).insertData(4, "er");
    const q = E.setParas(p, part, key, readEditor(ed as any, orig));
    assert.deepEqual(deep(E.find(xmlOf(q, part)!, key)!.el, "a:r").map((r) => writeEl(r)), want);
  })();
});

// ── 5 to 8: the XML check, to XML 1.0 and Namespaces in XML 1.0 ──
const MCX = `xmlns:mc="${MC}"`, XSIX = `xmlns:xsi="${XSI}"`;
/** [document, null when it's well-formed and namespace-well-formed, else a pattern its refusal matches, why]. */
const TABLE: [string, RegExp | null, string][] = [
  // attribute values read as XML reads them (§3.3.3): references decoded, white space as spaces
  [`<a ${MCX} xmlns:e="urn:e" xmlns:f="urn:f" mc:Ignorable="e&#x20;f"/>`, null, "a space written as a reference between two prefixes"],
  [`<a ${MCX} xmlns:e="urn:e" xmlns:f="urn:f" mc:Ignorable="e&#9;f&#xA;"/>`, null, "a tab and a line feed as references"],
  [`<a ${MCX} xmlns:e="urn:e" mc:Ignorable="&#101;"/>`, null, "the prefix itself as a reference"],
  [`<a ${MCX} mc:Ignorable="&#101;"/>`, /names the prefix e, never declared/, "a reference to a prefix nobody declares"],
  [`<a xmlns:p="urn:v" xmlns:q="urn:&#118;" p:x="1" q:x="2"/>`, /x twice in one namespace/, "two prefixes for one namespace name, one written with a reference"],
  [`<a xmlns:p="urn:v" xmlns:q="urn:&amp;v" p:x="1" q:x="2"/>`, null, "urn:&v isn't urn:v"],
  [`<a xmlns:p="urn:v" xmlns:q="urn:v" p:x="1" q:x="2"/>`, /x twice in one namespace/, "the same namespace under two prefixes"],
  [`<a xmlns:p="urn:v" p:x="1" x="2"/>`, null, "the same local name in a namespace and in none"],
  [`<a ${XSIX} xsi:type="&#x57;idget"/>`, null, "an xsi:type spelled with a reference"],
  // names (XML 1.0 §2.3, fifth edition; Namespaces §3 NCName, §4 QName)
  [`<e:客户 xmlns:e="urn:e"/>`, null, "an element named in Chinese"],
  [`<客户/>`, null, "the same with no prefix"],
  [`<é·x xmlns:é="urn:e"/>`, null, "a prefix with an accent, a middle dot after"],
  [`<a_b.c-d/>`, null, "underscore, full stop and hyphen"],
  [`<a e:ü="1" xmlns:e="urn:e"/>`, null, "an attribute named with an umlaut"],
  [`<a\u{10000}/>`, null, "a character above the BMP in a name"],
  [`<e:1 xmlns:e="urn:e"/>`, /isn't a proper name/, "a local part starting with a digit"],
  [`<1a/>`, /starts no tag/, "a name starting with a digit"],
  [`<-a/>`, /starts no tag/, "a name starting with a hyphen"],
  [`<a·/>`, null, "a name ending with a middle dot (NameChar)"],
  [`<·a/>`, /starts no tag/, "a name starting with a middle dot"],
  [`<a:b:c xmlns:a="urn:a"/>`, /isn't a proper name/, "two colons in an element name"],
  [`<:a/>`, /isn't a proper name/, "an empty prefix"],
  [`<a: xmlns:a="urn:a"/>`, /isn't a proper name/, "an empty local part"],
  [`<r b:c:d="1" xmlns:b="u"/>`, /isn't a proper name/, "two colons in an attribute name"],
  [`<?a:b x?><r/>`, /target with a colon/, "a processing instruction's target with a colon"],
  [`<a×b/>`, /runs into what follows|starts no tag|isn't an attribute/, "the multiplication sign is no NameChar"],
  // the reserved prefixes and namespace names (Namespaces §3)
  [`<a xmlns:xml="${XML_NS}"/>`, null, "xml declared to its own namespace"],
  [`<a xml:lang="en"/>`, null, "xml: used without being declared"],
  [`<a xmlns:xml="urn:wrong"/>`, /binds the prefix xml to another namespace/, "xml bound elsewhere"],
  [`<a xmlns:x="${XML_NS}"/>`, /only the prefix xml may have/, "another prefix bound to the XML namespace"],
  [`<a xmlns="${XML_NS}"/>`, /only the prefix xml may have/, "the XML namespace as the default"],
  [`<a xmlns:xmlns="urn:x"/>`, /declares the prefix xmlns/, "xmlns declared"],
  [`<a xmlns:x="http://www.w3.org/2000/xmlns/"/>`, /namespace of xmlns/, "a prefix bound to the xmlns namespace"],
  [`<a xmlns="http://www.w3.org/2000/xmlns/"/>`, /namespace of xmlns/, "the xmlns namespace as the default"],
  [`<xmlns:a/>`, /no element may have/, "an element with the prefix xmlns"],
  [`<a xmlns:e=""/>`, /undeclares a prefix/, "a prefix undeclared (Namespaces 1.1 only)"],
  [`<a xmlns="urn:d"><b xmlns=""/></a>`, null, "the default undeclared"],
  [`<xml-stuff/>`, null, "a name starting with xml (reserved for the W3C, not an error)"],
  // QName-valued attributes: xsi:type exactly one QName, Markup Compatibility's lists NCNames and QNames
  [`<a ${XSIX} xsi:type="Widget"/>`, null, "a type in no namespace (XML Schema §3.15.3)"],
  [`<a ${XSIX} xsi:type="  Widget  "/>`, null, "white space around it collapses"],
  [`<a ${XSIX} xmlns:e="urn:e" xsi:type="e:Widget"/>`, null, "a prefixed type"],
  [`<a ${XSIX} xsi:type="1Widget"/>`, /isn't a qualified name/, "a type starting with a digit"],
  [`<a ${XSIX} xsi:type="Widget Other"/>`, /isn't one name/, "two names"],
  [`<a ${XSIX} xmlns:e="urn:e" xsi:type="e:Thing:Extra"/>`, /isn't a qualified name/, "two colons"],
  [`<a ${XSIX} xsi:type=""/>`, /isn't one name/, "no name"],
  [`<a ${XSIX} xsi:type="q:Widget"/>`, /names the prefix q, never declared/, "an undeclared prefix"],
  [`<a ${XSIX} xmlns:e="urn:e" xsi:type="e:*"/>`, /isn't a qualified name/, "a wildcard isn't a type"],
  [`<a ${MCX} xmlns:w="urn:w" mc:PreserveAttributes="w:* w:x"/>`, null, "every name of a namespace, and one"],
  [`<a ${MCX} xmlns:w="urn:w" mc:ProcessContent="w:a:b"/>`, /isn't a qualified name/, "two colons in a QName list"],
  [`<a ${MCX} mc:Ignorable="1x"/>`, /isn't a prefix/, "a prefix starting with a digit"],
  [`<a ${MCX} xmlns:w="urn:w" mc:Ignorable="w:x"/>`, /isn't a prefix/, "a QName where a prefix goes"],
  [`<mc:AlternateContent ${MCX}><mc:Choice Requires="a14"/></mc:AlternateContent>`, /names the prefix a14, never declared/, "Requires naming an undeclared prefix"],
  [`<mc:AlternateContent ${MCX} xmlns:a14="urn:a14"><mc:Choice Requires="a14"/></mc:AlternateContent>`, null, "Requires naming a declared one"],
  // what was right before stays right
  [`<a b='1' c="2">x &amp; y &#169; <![CDATA[<z>]]><!-- c --><?pi z?></a>`, null, "references, CDATA, a comment, a PI"],
  [`<a b="1" b="2"/>`, /b twice/, "one attribute twice"],
  [`<a>&nbsp;</a>`, /a bare "&"/, "a named entity XML doesn't have"],
  [`<a b="<"/>`, /"<" in b/, "a < in a value"],
];

test("R20-5..8. the XML check, case by case: values decoded before any namespace logic, names by XML 1.0's and Namespaces' productions, the reserved prefixes and namespace names, attributes unique by expanded name, QName-valued attributes as QNames and prefix lists as NCNames", () => {
  for (const [doc, refused, why] of TABLE) {
    const got = checkXml(doc);
    if (refused) assert.match(got ?? "", refused, `${why}: ${doc}`);
    else assert.equal(got, null, `${why}: ${doc}`);
  }
  // a value as XML reads it
  assert.equal(XC.attrValue("a&#x20;b\tc\r\nd&amp;&lt;&#xA;"), "a b c d&<\n");
  // the names a value holds, by namespace
  assert.deepEqual(names(`<a ${MCX} xmlns:e="urn:e" xmlns:f="urn:f" mc:Ignorable="e&#x20;f"/>`), ["{urn:e}", "{urn:f}"]);
  assert.deepEqual(names(`<a ${XSIX} xmlns="urn:d" xsi:type=" Widget "/>`), ["{urn:d}Widget"]);
});

test("R20-5..8 (class). every XML part of every Office fixture in the repo (Word, Excel, PowerPoint) is well-formed and namespace-well-formed to the check", () => {
  const walk = (d: string): string[] => readdirSync(d).flatMap((f) => { const p = join(d, f); return statSync(p).isDirectory() ? walk(p) : [p]; });
  const files = walk(FIXTURES).filter((p) => /\.(docx|xlsx|pptx|xlsm|dotx|potx)$/i.test(p));
  let parts = 0;
  const kinds = new Set<string>();
  for (const f of files) {
    const z = unzipSync(readFileSync(f));
    for (const [n, b] of Object.entries(z)) {
      if (!/\.(xml|rels|vml)$/i.test(n)) continue;
      assert.equal(checkXml(decodeXml(b)), null, `${f.slice(FIXTURES.length)}: ${n}`);
      parts++;
      kinds.add(f.match(/\.(\w+)$/)![1].toLowerCase());
    }
  }
  assert.ok(files.length >= 30 && parts > 600 && kinds.has("docx") && kinds.has("xlsx") && kinds.has("pptx"), `${files.length} files, ${parts} parts`);
});
