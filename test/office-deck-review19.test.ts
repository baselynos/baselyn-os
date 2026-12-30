// The review's nineteenth round (Codex on office-parity 987a135): one test per finding, each failing before its fix,
// and the classes behind them: what's the same at either end of a text edit is cut only at a token's edge, a field one
// token, so a field with words typed before or after it is found there; a QName with no prefix is the default
// namespace's, or in none where none is declared, which the XML check lets through and every move keeps; and a
// paragraph, a run or a line break written again is its own element patched, every attribute and child nothing here
// models kept.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { strToU8 } from "fflate";
import { openPkg, savePkg, withParts, xmlOf, type Pkg } from "../src/office/deck/pptx/pkg.ts";
import { deckInfo, notesText, slideModel } from "../src/office/deck/pptx/model.ts";
import * as E from "../src/office/deck/pptx/edit.ts";
import { saveProblem } from "../src/office/deck/pptx/check.ts";
import { checkXml } from "../src/office/xml-check.ts";
import { parasFromEdit, readParas, writeParas, type EPara } from "../src/office/deck/pptx/text.ts";
import { clone, deep, el, elsOf, first, parse, parseAsWritten, prefixOf, put, write, writeAlone, writeEl, type X } from "../src/office/deck/pptx/xml.ts";
import { FEl, FText } from "./office-deck-dom.ts";
/** A part as its text reads, declarations and all (what the writer wrote for it): for building a file another program
 *  might write, and for reading what a part's names mean from the text itself. */
const raw = (x: X) => parseAsWritten(write(x));
/** A tree (or a piece of one) as its text reads, every prefix it uses declared on it: what its names mean, read back. */
const declared = (x: X) => parseAsWritten(writeAlone(x));

const FIX = new URL("./fixtures/office/deck/", import.meta.url);
const basic = () => openPkg(readFileSync(new URL("ppt-basic.pptx", FIX)));
const P = "http://schemas.openxmlformats.org/presentationml/2006/main", A = "http://schemas.openxmlformats.org/drawingml/2006/main";
const MC = "http://schemas.openxmlformats.org/markup-compatibility/2006", XSI = "http://www.w3.org/2001/XMLSchema-instance", V = "urn:vendor-v";
const RELS = "http://schemas.openxmlformats.org/package/2006/relationships";
const ok = (p: Pkg, since?: Pkg) => assert.equal(saveProblem(p, since), null, "the save check lets it through");
const NS = `xmlns:p="${P}" xmlns:a="${A}" xmlns:mc="${MC}" xmlns:v="${V}"`;
/** A text body of these paragraphs (each a whole a:p), read. */
const body = (...ps: string[]) => readParas(parse(`<p:txBody ${NS}><a:bodyPr/>${ps.join("")}</p:txBody>`));
/** Paragraphs as written into a text body, each a:p as an element. */
const written = (ps: EPara[]) => { const t = parse(`<p:txBody ${NS}><a:bodyPr/></p:txBody>`); writeParas(t, ps); return elsOf(t).filter((k) => k.tag === "a:p"); };
const shown = (ps: EPara[]) => ps.map((q) => q.runs.map((r) => (r.br ? "\n" : r.raw ? "" : r.text)).join("")).join("\n");
const p_ = (inner: string, attrs = "") => `<a:p${attrs}>${inner}</a:p>`;
const r_ = (t: string, attrs = "") => `<a:r><a:rPr lang="en-US"${attrs}/><a:t>${t}</a:t></a:r>`;
const f_ = (t: string, id: string, attrs = "") => `<a:fld id="{00000000-0000-4000-8000-${id.padStart(12, "0")}}" type="datetime1"><a:rPr lang="en-US"${attrs}/><a:t>${t}</a:t></a:fld>`;
// (runs as written: words side by side in one look and one element are one run)
const runsOf = (ps: EPara[]) => ps.map((q) => q.runs.reduce<[string, boolean][]>((out, r) => { const l = out[out.length - 1]; if (l && !l[1] && !r.fld && !r.br && !r.raw) l[0] += r.text; else out.push([r.text, !!r.fld]); return out; }, []));
const names = (xml: string) => { const out: string[] = []; assert.equal(checkXml(xml, out), null, xml); return out; };
const rnd = (seed: number) => (n: number) => { seed = (seed + 0x6d2b79f5) >>> 0; let z = seed; z = Math.imul(z ^ (z >>> 15), z | 1); z ^= z + Math.imul(z ^ (z >>> 7), z | 61); return Math.floor((((z ^ (z >>> 14)) >>> 0) / 4294967296) * n); };

// ── 1: the ends that are the same stop at a token's edge ──
test("R19-1. a paragraph that's only a date field, rewritten as \"Meeting: May 1\" or \"On October 12, 2026\": the field is found in what's the same at the end, never cut by an \"M\" or an \"O\" in common at the start", () => {
  assert.deepEqual(runsOf(parasFromEdit(body(p_(f_("May 1", "1", ` b="1"`))), "Meeting: May 1")), [[["Meeting: ", false], ["May 1", true]]]);
  assert.deepEqual(runsOf(parasFromEdit(body(p_(f_("October 12, 2026", "1"))), "On October 12, 2026")), [[["On ", false], ["October 12, 2026", true]]]);
  assert.deepEqual(runsOf(parasFromEdit(body(p_(r_("Due ") + f_("May 1", "1"))), "Due Meeting: May 1")), [[["Due Meeting: ", false], ["May 1", true]]]);
  // in the notes, through the editor's own edit: saved with its field
  let p = basic();
  const part = deckInfo(p).slides[0].part;
  p = E.setNotes(p, part, "Placeholder");
  const np = deep(xmlOf(p, deckInfo(p).slides[0].notes!)!, "a:p").find((q) => deep(q, "a:t").some((t) => t.kids.join("") === "Placeholder"))!;
  np.kids = parse(`<a:p xmlns:a="${A}">${f_("May 1", "7", ` b="1"`)}</a:p>`).kids;
  p = openPkg(savePkg(p));
  const q = E.setNotes(p, part, "Meeting: May 1"), x = xmlOf(q, deckInfo(q).slides[0].notes!)!;
  assert.equal(notesText(q, part), "Meeting: May 1");
  assert.deepEqual(deep(x, "a:fld").map((f) => [f.attrs.id, deep(f, "a:t")[0].kids.join("")]), [["{00000000-0000-4000-8000-000000000007}", "May 1"]]);
  ok(q);
});

test("R19-1 (class). a field with words typed only before it or only after it, from its own letters, spaces and marks, the rest of its paragraph as it was: it stays one, whole, with its id", () => {
  const r = rnd(19), FIELDS = ["May 1", "October 12, 2026", "7", "Q3", "Mon", "1/2/26", "a b"];
  let n = 0;
  for (let t = 0; t < 2000; t++) {
    const F = FIELDS[r(FIELDS.length)], pool = [...new Set([...F, " ", ":", "-", "M", "a"])];
    const typed = Array.from({ length: 1 + r(6) }, () => pool[r(pool.length)]).join("");
    const before = r(3) ? ["", "Due ", "Mon "][r(3)] : "", after = r(3) ? ["", " ok", ", then"][r(3)] : "";
    const old = body(p_((before ? r_(before) : "") + f_(F, "9", ` b="1"`) + (after ? r_(after) : "")));
    const text = r(2) ? `${before}${typed}${F}${after}` : `${before}${F}${typed}${after}`;
    const out = parasFromEdit(old, text), what = `${JSON.stringify(before + "[" + F + "]" + after)} → ${JSON.stringify(text)}`;
    assert.equal(shown(out), text, `${what}: the text`);
    const fl = out.flatMap((q) => q.runs.filter((x) => x.fld));
    assert.deepEqual(fl.map((x) => [x.text, x.fld!.attrs.id]), [[F, "{00000000-0000-4000-8000-000000000009}"]], `${what}: the field stays, whole`);
    n++;
  }
  assert.equal(n, 2000);
});

// ── 2: a QName with no prefix and no default namespace is in none ──
test("R19-2. <item xsi:type=\"Widget\"/> with no default namespace is well-formed (a type with no namespace), so moving another shape on its slide saves; only a prefix nothing declares is refused", () => {
  assert.deepEqual(names(`<item xmlns:xsi="${XSI}" xsi:type="Widget"/>`), ["{}Widget"]);
  assert.deepEqual(names(`<r xmlns="urn:d"><item xmlns="" xmlns:xsi="${XSI}" xsi:type="Widget"/></r>`), ["{}Widget"]);
  assert.deepEqual(names(`<item xmlns="urn:d" xmlns:xsi="${XSI}" xsi:type="Widget"/>`), ["{urn:d}Widget"]);
  assert.match(checkXml(`<item xmlns:xsi="${XSI}" xsi:type="q:Widget"/>`)!, /xsi:type on <item> names the prefix q, never declared/);
  // a slide carrying one in its extension list: another shape moved, saved
  let p = basic();
  const part = deckInfo(p).slides[1].part, sx = raw(xmlOf(p, part)!);
  const ext = el("p:ext", { uri: "{6E1C0D27-3C1E-4A0B-9C61-0F7B2D4E5A19}" }, [parse(`<item xmlns:xsi="${XSI}" xsi:type="Widget"/>`)]);
  const lst = first(sx, "p:extLst") ?? put(sx, el("p:extLst"), ["p:cSld", "p:clrMapOvr", "p:transition", "p:timing", "p:extLst"]);
  lst.kids.push(ext);
  p = openPkg(savePkg(withParts(p, { [part]: strToU8(writeEl(sx)) })));
  assert.ok(names(write(xmlOf(p, part)!)).includes("{}Widget"), "read in: still a type with no namespace");
  const sh = slideModel(p, 1, true).shapes.find((s) => s.layer === 2)!;
  const q = E.setBox(p, part, sh.key, { ...sh.xfrm, x: sh.xfrm.x + 12 });
  assert.notEqual(q, p);
  ok(q, p);
  const back = openPkg(savePkg(q));
  assert.ok(names(write(xmlOf(back, part)!)).includes("{}Widget"), "saved and opened again: the same");
});

test("R19-2 (class). a QName with no prefix keeps its meaning both ways, in no namespace or in the default one: read into the editor's prefixes, and put anywhere in any part", () => {
  // read in: the relationships namespace written with a prefix is the default of the part as it's written, so the
  // element holding a type in none lets go of it (and takes a prefix of its own)
  const rels = `<r2:Relationships xmlns:r2="${RELS}" xmlns:xsi="${XSI}"><r2:Relationship Id="rId1" Type="t" Target="x" xsi:type="Widget"/></r2:Relationships>`;
  const c = write(parse(rels));
  assert.deepEqual(names(c), ["{}Widget"], c);
  // ...and one in the default namespace takes the prefix its namespace gets
  const dflt = `<Relationships xmlns="${RELS}" xmlns:xsi="${XSI}"><Relationship Id="rId1" Type="t" Target="x" xsi:type="Widget"/></Relationships>`;
  assert.deepEqual(names(write(parse(dflt))), [`{${RELS}}Widget`]);
  // a piece read where there was no default, put under one (into a relationships part): still a type with none
  const none = parse(`<a:bodyPr xmlns:a="${A}" xmlns:xsi="${XSI}" xsi:type="Widget"><item n="1"/></a:bodyPr>`);
  const host = parse(dflt);
  (host.kids.find((k) => typeof k !== "string") as X).kids.push(clone(none));
  const w = write(host);
  assert.deepEqual(names(w), [`{${RELS}}Widget`, "{}Widget"], w);
  assert.equal(checkXml(w), null);
  // ...its item in no namespace too, as it was
  const all: string[] = [];
  checkXml(w, undefined, all);
  assert.ok(all.includes("<{}item") && !all.includes(`<{${RELS}}item`), all.join(" "));
  // a piece read under a default (urn:src), put anywhere: its type in urn:src, under whatever prefix it has now
  const src = elsOf(parse(`<w xmlns="urn:src" xmlns:a="${A}" xmlns:xsi="${XSI}"><a:bodyPr xsi:type="Widget"/></w>`))[0];
  const into = parse(`<p:sld xmlns:p="${P}"><p:cSld/></p:sld>`);
  first(into, "p:cSld")!.kids.push(clone(src));
  assert.deepEqual(names(write(into)), ["{urn:src}Widget"]);
});

// ── 3: a paragraph, a run or a break written again is its own element patched ──
const PARA = (inner: string, n: number) => p_(inner, ` mc:Ignorable="v" mc:PreserveElements="v:mark" v:pid="P${n}"`);
const RUN = (t: string, n: number, attrs = "") => `<a:r v:rid="R${n}" mc:Ignorable="v"><a:rPr lang="en-US"${attrs}/><a:t>${t}</a:t><v:note n="${n}"/></a:r>`;
const BR = (n: number) => `<a:br v:rid="B${n}"><a:rPr lang="en-US" sz="${1500 + n}"/><v:note n="b${n}"/></a:br>`;
const END = (n: number) => `<a:endParaRPr lang="en-US" sz="${9000 + n}" v:eid="E${n}"><v:note n="e${n}"/></a:endParaRPr>`;
const MARK = (n: number) => `<v:mark n="${n}"/>`;

test("R19-3. a paragraph rewritten keeps mc:Ignorable, mc:PreserveElements and its own attribute beside its v:mark; its runs, line break and end keep theirs and their children", () => {
  const old = body(PARA(MARK(1) + RUN("Hello world", 1) + BR(2) + RUN("again", 3, ` b="1"`) + END(1), 1));
  const [x] = written(parasFromEdit(old, "Hello there world\nagain!")), v = prefixOf(V); // (V's prefix in this program)
  assert.deepEqual(x.attrs, { "mc:Ignorable": v, "mc:PreserveElements": `${v}:mark`, [`${v}:pid`]: "P1" });
  assert.deepEqual(deep(x, `${v}:mark`).map((m) => m.attrs.n), ["1"]);
  const rs = deep(x, "a:r");
  assert.ok(rs.length >= 2 && rs.every((r) => r.attrs[`${v}:rid`] && deep(r, `${v}:note`).length === 1 && r.attrs["mc:Ignorable"] === v), writeEl(x));
  assert.deepEqual(rs.map((r) => [r.attrs[`${v}:rid`], deep(r, "a:t")[0].kids.join("")]), [["R1", "Hello there world"], ["R3", "again!"]]);
  assert.equal(writeEl(deep(x, "a:br")[0]), `<a:br ${v}:rid="B2"><a:rPr lang="en-US" sz="1502"/><${v}:note n="b2"/></a:br>`);
  assert.equal(writeEl(deep(x, "a:endParaRPr")[0]), `<a:endParaRPr lang="en-US" sz="9001" ${v}:eid="E1"><${v}:note n="e1"/></a:endParaRPr>`);
  // typed on a slide: the editor built and read back, a word typed into the first run
  let p = basic(), key: string;
  const part = deckInfo(p).slides[2].part;
  [p, key] = E.addShape(p, part, { kind: "text", box: { x: 10, y: 10, w: 400, h: 200 }, text: "x" });
  p = E.setParas(p, part, key, old.concat(body(PARA(RUN("Untouched", 9) + END(9), 9))));
  const sx = xmlOf(p, part)!, before = deep(E.find(sx, key)!.el, "a:p").map((q) => writeEl(q));
  return (async () => {
    const { buildEditor } = await import("../src/office/deck/pptx/editor-dom.ts");
    const { readEditor } = await import("../src/office/deck/pptx/read-editor.ts");
    const shape = slideModel(p, 2, true).shapes.find((s) => s.key === key)! as any, orig = E.shapeParas(p, part, key);
    const ed = new FEl("div");
    buildEditor(ed as any, shape.body);
    const t = ed.children[0].childNodes.find((c) => (c as FEl).dataset?.k === "0:1") as FEl;
    (t.firstChild as FText).insertData(5, " there");
    const q = E.setParas(p, part, key, readEditor(ed as any, orig)), after = deep(E.find(xmlOf(q, part)!, key)!.el, "a:p");
    assert.equal(writeEl(after[1]), before[1], "the paragraph not typed in goes back exactly as it was");
    assert.deepEqual(after[0].attrs, { "mc:Ignorable": v, "mc:PreserveElements": `${v}:mark`, [`${v}:pid`]: "P1" });
    assert.deepEqual(deep(after[0], "a:r").map((r) => [r.attrs[`${v}:rid`], deep(r, `${v}:note`).length, deep(r, "a:t")[0].kids.join("")]), [["R1", 1, "Hello there world"], ["R3", 1, "again"]]);
    assert.equal(writeEl(deep(after[0], "a:br")[0]), `<a:br ${v}:rid="B2"><a:rPr lang="en-US" sz="1502"/><${v}:note n="b2"/></a:br>`);
    ok(q, p);
  })();
});

test("R19-3, R20-1..4 (class). random bodies whose paragraphs, runs, line breaks, fields and ends carry attributes and children of their own (Markup Compatibility's, namespace declarations on paragraphs and runs, default and prefixed, an xsi:type under a default, empty runs, the same extension child on runs side by side), edited a word at a time, split and joined: a paragraph nothing changed in goes back byte for byte, every element keeps every attribute and child nothing here models and what every name in it means, none is dropped or made one with another", () => {
  const r = rnd(Number(process.env.DECK_PROP_SEED ?? 19));
  const seen = { untouched: 0, patched: 0, meant: 0, kept: 0, empties: 0, marks: 0, splits: 0, joins: 0 };
  const U = "urn:uid", NSX = `xmlns:p="${P}" xmlns:a="${A}" xmlns:mc="${MC}" xmlns:v="${V}" xmlns:u="${U}" xmlns:xsi="${XSI}"`;
  // what an element means, name by namespace (its own attributes, QNames in xsi:type and Markup Compatibility's lists
  // read through the bindings in scope; a paragraph by itself, anything else with all it holds but its words)
  const meaning = (root: X) => {
    const out = new Map<string, string[]>();
    const go = (e: X, outer: Map<string, string>): string => {
      const sc = new Map(outer);
      for (const [k, v] of Object.entries(e.attrs)) if (k === "xmlns" || k.startsWith("xmlns:")) sc.set(k === "xmlns" ? "" : k.slice(6), v);
      const nm = (q: string, attr: boolean) => { const i = q.indexOf(":"); return i < 0 ? (attr ? `{}${q}` : `{${sc.get("") ?? ""}}${q}`) : `{${sc.get(q.slice(0, i)) ?? "UNDECLARED"}}${q.slice(i + 1)}`; };
      const val = (k: string, v: string) => { const n = nm(k, true); if (n === `{${XSI}}type`) return v.includes(":") ? nm(v, false) : `{${sc.get("") ?? ""}}${v}`; if (n.startsWith(`{${MC}}`)) return v.split(/\s+/).map((t) => (n.endsWith("Ignorable") ? sc.get(t) ?? "UNDECLARED" : nm(t, false))).join(" "); return v; };
      const attrs = Object.entries(e.attrs).filter(([k]) => k !== "xmlns" && !k.startsWith("xmlns:") && nm(k, true) !== `{${U}}uid`).map(([k, v]) => `${nm(k, true)}=${val(k, v)}`).sort();
      const kids = e.kids.filter((k): k is X => typeof k !== "string").map((k) => go(k, sc));
      const sig = `${nm(e.tag, false)}[${attrs.join(",")}]` + (e.tag === "a:p" ? "" : `(${e.tag === "a:t" ? "" : kids.join(",")})`);
      const id = Object.entries(e.attrs).find(([k]) => nm(k, true) === `{${U}}uid`)?.[1];
      if (id) out.set(id, [...(out.get(id) ?? []), sig]);
      return sig;
    };
    go(root, new Map());
    return out;
  };
  for (let t = 0; t < Number(process.env.DECK_PROP_RUNS ?? 1500); t++) {
    // every word's characters its own; every element named by its own u:uid, so where its words went says whose they are
    let cp = 0x4e00, ncp = 0xac00, rid = 0;
    type At = { c: string; run: number; para: number; kind: "w" | "s" | "br" | "end" | "fld" | "new" };
    const np = 1 + r(4), xml: string[] = [], atoms: At[] = [], empties = new Map<number, number>();
    for (let q = 0; q < np; q++) {
      const dflt = r(2) ? ` xmlns="urn:d${q}"` : "", pe = r(2) ? ` xmlns:e="urn:e${q % 3}"` : "";
      let inner = r(2) ? MARK(q) : "", sz = 0, twin = "";
      for (let k = r(5); k > 0; k--) {
        const n = ++rid, kind = r(10);
        if (kind < 6) {
          const ws = Array.from({ length: 1 + r(3) }, () => Array.from({ length: 1 + r(3) }, () => String.fromCodePoint(cp++)).join("")), txt = ws.join(" ") + " ";
          // (now and then the run before's twin: the same look, the same children of its own)
          if (!twin || r(3)) { sz = 1000 + n; const own = !pe || r(3) === 0 ? ` xmlns:e="urn:er${n}"` : ""; twin = `${own} e:keep="1"|${r(2) ? "<e:marker/>" : ""}${r(2) ? "<mark/>" : ""}|${r(2) ? ` xsi:type="T${n}"` : ""}`; }
          const [ra, rk, rt] = twin.split("|");
          inner += `<a:r u:uid="R${n}"${ra}><a:rPr lang="en-US" sz="${sz}"${rt}/><a:t>${txt}</a:t>${rk}</a:r>`;
          for (const c of txt) atoms.push({ c, run: n, para: q, kind: c === " " ? "s" : "w" });
        } else if (kind < 7) { inner += `<a:r u:uid="R${n}" v:keep="1"${pe ? ` e:keep="1"` : ""}><a:rPr lang="en-US"/><a:t/></a:r>`; empties.set(n, q); twin = ""; }
        else if (kind < 8) { inner += `<a:br u:uid="B${n}"><a:rPr lang="en-US" sz="${1500 + n}"/></a:br>`; atoms.push({ c: "\n", run: n, para: q, kind: "br" }); twin = ""; }
        else { const w = String.fromCodePoint(cp++) + String.fromCodePoint(cp++); inner += f_(w, String(n), ` sz="${1000 + n}"`).replace("<a:fld ", `<a:fld u:uid="F${n}" `); for (const c of w) atoms.push({ c, run: n, para: q, kind: "fld" }); twin = ""; }
        if (r(5) === 0) inner += MARK(100 * (q + 1) + n);
      }
      xml.push(`<a:p u:uid="P${q}"${dflt}${pe} mc:Ignorable="v" mc:PreserveElements="v:mark">${inner}<a:endParaRPr lang="en-US" sz="${9000 + q}"/></a:p>`);
      if (q < np - 1) atoms.push({ c: "\n", run: -1, para: q, kind: "end" });
    }
    const tb = parse(`<p:txBody ${NSX}><a:bodyPr/>${xml.join("")}</p:txBody>`), old = readParas(tb), was = meaning(declared(tb));
    // edits: a word or a space taken out, a new word put in, a word typed over, a paragraph split or two joined
    let now = [...atoms];
    for (let e = 1 + r(2); e > 0; e--) {
      const at = r(now.length + 1), how = r(5), word = (): At[] => Array.from({ length: 1 + r(3) }, () => ({ c: String.fromCodePoint(ncp++), run: -1, para: -1, kind: "new" as const }));
      if (how === 0 && at < now.length && now[at].kind !== "end" && now[at].kind !== "fld") now.splice(at, 1);
      else if (how === 1) now.splice(at, 0, { c: " ", run: -1, para: -1, kind: "new" }, ...word());
      else if (how === 2 && at < now.length && now[at].kind === "w") now.splice(at, 1, ...word());
      else if (how === 3 && (at === now.length || now[at].kind !== "fld")) { now.splice(at, 0, { c: "\n", run: -1, para: -1, kind: "new" }); seen.splits++; }
      else if (how === 4) { const ends = now.map((x, k) => (x.kind === "end" ? k : -1)).filter((k) => k >= 0); if (ends.length) { now.splice(ends[r(ends.length)], 1); seen.joins++; } }
    }
    const text = now.map((x) => x.c).join(""), out = parasFromEdit(old, text), what = `${JSON.stringify(shown(old))} → ${JSON.stringify(text)} [${xml.join(" ¶ ")}]`;
    const wt = parse(`<p:txBody ${NSX}><a:bodyPr/></p:txBody>`);
    writeParas(wt, out);
    const xs = elsOf(wt).filter((k) => k.tag === "a:p");
    assert.equal(shown(out), text, `${what}: the text`);
    assert.equal(checkXml(writeAlone(wt)), null, `${what}: well-formed, every prefix declared`);
    // every element of the file's still there means what it meant, every name in it by its namespace (read from the
    // text the writer gives each, declarations and all)
    for (const [id, sigs] of meaning(declared(wt))) for (const sig of sigs) { assert.equal(sig, was.get(id)?.[0], `${what}: ${id} means what it meant`); seen.meant++; }
    const oldP = old.map((q) => q.src!), changed = new Set<number>();
    // (a paragraph is changed when anything between the words either side of it, its own and its line ends included,
    // is taken out or has something typed beside it: which of two line ends side by side went is the diff's to say)
    const kept = new Set(now.filter((x) => x.kind !== "new")), touched = atoms.map((x) => { const j = now.indexOf(x); return !kept.has(x) || now[j - 1]?.kind === "new" || now[j + 1]?.kind === "new"; });
    if (now[0]?.kind === "new") touched[0] = true;
    if (now[now.length - 1]?.kind === "new") touched[atoms.length - 1] = true;
    for (let q = 0; q < np; q++) {
      let s = atoms.findIndex((x) => x.para === q), e = atoms.length - 1 - [...atoms].reverse().findIndex((x) => x.para === q);
      if (s < 0) continue;
      while (s > 0 && atoms[s - 1].kind !== "w") s--;
      while (e < atoms.length - 1 && atoms[e + 1].kind !== "w") e++;
      if (s > 0) s--;
      if (e < atoms.length - 1) e++;
      if (touched.slice(s, e + 1).some(Boolean) || (s === 0 && now[0]?.kind === "new") || (e === atoms.length - 1 && now[now.length - 1]?.kind === "new")) changed.add(q);
    }
    for (let q = 0; q < np; q++) {
      const o = out.findIndex((y) => y.src === oldP[q]);
      if (!changed.has(q) && atoms.some((x) => x.para === q && x.kind === "w")) { assert.ok(o >= 0 && writeEl(xs[o]) === writeEl(oldP[q]), `${what}: paragraph ${q} goes back exactly as it was`); seen.untouched++; }
    }
    // every paragraph written is one of the file's elements, patched: its own attributes (a new one, the one it was
    // split from's)
    out.forEach((y, o) => { assert.ok(y.src, `${what}: paragraph ${o} is one of the file's`); assert.deepEqual(xs[o].attrs, y.src!.attrs, `${what}: paragraph ${o}'s own attributes`); if (writeEl(xs[o]) !== writeEl(y.src!)) seen.patched++; });
    // an empty run is never dropped while its paragraph has words, and never doubled
    const ids = xs.flatMap((x) => deep(x, "a:r").map((k) => Object.entries(k.attrs).find(([a]) => a.endsWith(":uid"))?.[1] ?? ""));
    for (const [n, q] of empties) if (now.some((x) => x.para === q && x.kind === "w")) { assert.equal(ids.filter((i) => i === `R${n}`).length, 1, `${what}: the empty run R${n} is there, once`); seen.empties++; }
    // a word kept with nothing typed into it or against it, in a stretch longer than all that was typed: in its own
    // run's element (never made one with its twin beside it)
    const put = now.filter((x) => x.kind === "new" && x.c !== "\n").length;
    const owner = new Map<string, string>();
    for (const x of xs) for (const run of deep(x, "a:r")) for (const c of deep(run, "a:t")[0].kids.join("")) owner.set(c, Object.entries(run.attrs).find(([a]) => a.endsWith(":uid"))?.[1] ?? "");
    const wordCh = (y: At | undefined) => !!y && (y.kind === "w" || y.kind === "fld" || (y.kind === "new" && y.c !== " " && y.c !== "\n"));
    const wordAt = (xs: At[], j: number) => { let s = j, e = j; while (wordCh(xs[s - 1])) s--; while (wordCh(xs[e + 1])) e++; return xs.slice(s, e + 1); };
    for (let j = 0; j < now.length; j++) {
      const x = now[j];
      if (x.kind !== "w") continue;
      const nw = wordAt(now, j), ow = wordAt(atoms, atoms.indexOf(x));
      if (nw.length !== ow.length || nw.some((y, k) => y !== ow[k])) continue;
      let s = j, e = j;
      while (s > 0 && now[s - 1].kind !== "new" && now[s - 1].kind !== "end" && atoms.indexOf(now[s - 1]) === atoms.indexOf(now[s]) - 1) s--;
      while (e + 1 < now.length && now[e + 1].kind !== "new" && now[e + 1].kind !== "end" && atoms.indexOf(now[e + 1]) === atoms.indexOf(now[e]) + 1) e++;
      if (e - s + 1 <= put || now[j - 1]?.kind === "new" || now[j + 1]?.kind === "new") continue;
      assert.equal(owner.get(x.c), `R${x.run}`, `${what}: ${x.c}, kept, in its own run's element`);
      seen.kept++;
    }
    // what a paragraph holds that nothing models (v:mark) is there once, while any of its paragraph's words are
    const marks = xs.flatMap((x) => deep(x, `${prefixOf(V)}:mark`).map((m) => m.attrs.n));
    assert.equal(new Set(marks).size, marks.length, `${what}: no mark twice`);
    for (const [q, m] of xml.map((s, q) => [q, /<v:mark n="(\d+)"\/>/.exec(s)?.[1]] as const)) if (m !== undefined && now.some((x) => x.para === q && x.kind === "w")) { assert.ok(marks.includes(m), `${what}: paragraph ${q}'s mark kept`); seen.marks++; }
  }
  for (const [k, v] of Object.entries(seen)) assert.ok(v > 100, `enough of each checked (${JSON.stringify(seen)})`);
});
