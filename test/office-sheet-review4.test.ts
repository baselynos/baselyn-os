// The fourth Codex review of Spreadsheets, fixed as classes: one row permutation for Sort and Remove duplicates (D),
// plus each finding as a test that failed before the fix.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync, readdirSync } from "node:fs";
import { strFromU8, strToU8, unzipSync, zipSync } from "fflate";
import { checkXml } from "../src/office/xml-check.ts";
import { asUtf8, decodeXml, encodingProblem, xmlEncoding } from "../src/office/xml-text.ts";
import { fromRows, getCell, newBook, parseA1, rectA1, type Book } from "../src/office/sheet/model.ts";
import { recalc } from "../src/office/sheet/engine.ts";
import * as ops from "../src/office/sheet/ops.ts";
import { readXlsx, writeXlsx } from "../src/office/sheet/io.ts";
import { addCf } from "../src/office/sheet/cf.ts";
import { setDv } from "../src/office/sheet/dv.ts";
import { setLink } from "../src/office/sheet/links.ts";
import { setNote, addComment } from "../src/office/sheet/notes.ts";

const at = (b: Book, a: string, si = 0) => { const p = parseA1(a)!; return getCell(b.sheets[si], p.r, p.c); };
const reread = async (b: Book) => (await readXlsx(await writeXlsx(b))).book;
const all = { r1: 0, c1: 0, r2: 1_048_575, c2: 1 };

// ── D: one row permutation ───────────────────────────────

test("Remove duplicates: a removed row's notes, comments and links go with it, so nothing lands twice on a cell (finding 4)", async () => {
  let b = recalc(fromRows(newBook(["S"]), 0, [["x"], ["x"], ["y"]]));
  b = setNote(b, 0, 1, 0, "the second x");
  b = setLink(b, 0, 1, 0, { url: "https://example.com/x" });
  b = addComment(b, 0, 1, 0, "about the second x", "Ada");
  b = setNote(b, 0, 2, 0, "the y");
  b = setLink(b, 0, 2, 0, { url: "https://example.com/y" });
  b = addComment(b, 0, 2, 0, "about y", "Ada");
  b = await reread(b);
  const { book, removed } = ops.removeDuplicates(b, 0, { r1: 0, c1: 0, r2: 2, c2: 0 }, [0]);
  assert.equal(removed, 1);
  const sh = book.sheets[0];
  assert.deepEqual([at(book, "A1")?.v, at(book, "A2")?.v, at(book, "A3")?.v ?? null], ["x", "y", null]);
  assert.deepEqual(sh.notes?.map((n) => [n.r, n.text]), [[1, "the y"]]);
  assert.deepEqual(sh.links?.map((l) => [rectA1(l.at), l.url]), [["A2", "https://example.com/y"]]);
  assert.deepEqual(sh.threads?.map((t) => [t.r, t.items.map((x) => x.text)]), [[1, ["about y"]]]);
  const back = await reread(book);
  assert.deepEqual([back.sheets[0].notes?.length, back.sheets[0].links?.length, back.sheets[0].threads?.length], [1, 1, 1]);
});

test("Sort: a one-cell rule or validation stays on its cell, reading what it read, as Excel's sort leaves it (finding 5, Excel's answer)", async () => {
  // Codex expected the rule to move to B2 as A2=2; Excel, sorting the same workbook, keeps it on B1 as A1=2
  // (test/fixtures/office/sheet/excel-cf-oracle.xlsx, sheet sort1; test/office-sheet-cut.test.ts compares the whole file)
  let b = recalc(fromRows(newBook(["S"]), 0, [[2, "b"], [1, "a"]]));
  b = addCf(b, 0, [{ r1: 0, c1: 1, r2: 0, c2: 1 }], { type: "expression", f: ["A1=2"], look: { b: 1 } } as never);
  b = setDv(b, 0, [{ r1: 0, c1: 1, r2: 0, c2: 1 }], { type: "custom", f1: "LEN(B1)<A1+5" } as never);
  b = await reread(b);
  const s = ops.sortBy(b, 0, { r1: 0, c1: 0, r2: 1, c2: 1 }, [{ col: 0 }]);
  const sh = s.sheets[0];
  assert.deepEqual([at(s, "A1")?.v, at(s, "B1")?.v, at(s, "A2")?.v, at(s, "B2")?.v], [1, "a", 2, "b"]);
  assert.deepEqual(sh.cf?.map((x) => [x.ranges.map(rectA1).join(" "), x.rules[0].f![0]]), [["B1", "A1=2"]]);
  assert.deepEqual(sh.dv?.map((x) => [x.ranges.map(rectA1).join(" "), x.f1]), [["B1", "LEN(B1)<A1+5"]]);
  const back = await reread(s);
  assert.deepEqual(back.sheets[0].cf?.map((x) => [x.ranges.map(rectA1).join(" "), x.rules[0].f![0]]), [["B1", "A1=2"]]);
});

test("Sort and Remove duplicates leave nothing duplicated or orphaned: every row's own things end on that row once", async () => {
  // twelve rows, each with a value, a note, a link and a comment of its own, and a one-cell rule and validation on each
  // row's cell (which stay where they are, as Excel's sort leaves them)
  const n = 12, keys = [5, 3, 5, 1, 9, 3, 7, 1, 5, 2, 8, 2];
  let b = recalc(fromRows(newBook(["S"]), 0, keys.map((k, i) => [k, `row${i}`])));
  for (let i = 0; i < n; i++) {
    b = setNote(b, 0, i, 1, `note${i}`);
    b = setLink(b, 0, i, 1, { url: `https://example.com/${i}` });
    b = addComment(b, 0, i, 0, `comment${i}`, "Ada");
    b = addCf(b, 0, [{ r1: i, c1: 1, r2: i, c2: 1 }], { type: "expression", f: [`B${i + 1}="row${i}"`], look: { b: 1 } } as never);
    b = setDv(b, 0, [{ r1: i, c1: 1, r2: i, c2: 1 }], { type: "custom", f1: `B${i + 1}="row${i}"` } as never);
  }
  b = await reread(b);
  /** Each row's things, by the row's own label: where they are and how many. */
  const census = (x: Book) => {
    const sh = x.sheets[0], label = (r: number) => String(getCell(sh, r, 1)?.v ?? "");
    const out = new Map<string, string[]>(), add = (k: string, what: string) => out.set(k, [...(out.get(k) ?? []), what]);
    for (const nt of sh.notes ?? []) add(nt.text.replace("note", "row"), `note@${label(nt.r)}`);
    for (const l of sh.links ?? []) add(`row${l.url!.split("/").pop()}`, `link@${label(l.at.r1)}`);
    for (const t of sh.threads ?? []) add(t.items[0].text.replace("comment", "row"), `comment@${label(t.r)}`);
    return out;
  };
  const expectFor = (rowsLeft: string[]) => new Map(rowsLeft.map((k) => [k, [`note@${k}`, `link@${k}`, `comment@${k}`]]));
  /** The rules and validation: one each per row's cell, exactly as they were. */
  const rulesOf = (x: Book) => [x.sheets[0].cf?.map((c) => `${c.ranges.map(rectA1).join(" ")} ${c.rules[0].f![0]}`), x.sheets[0].dv?.map((d) => `${d.ranges.map(rectA1).join(" ")} ${d.f1}`)];
  const rulesBefore = rulesOf(b);
  const sorted = ops.sortBy(b, 0, all, [{ col: 0, desc: true }]);
  assert.deepEqual(census(sorted), expectFor(Array.from({ length: n }, (_, i) => `row${i}`)));
  assert.deepEqual(census(await reread(sorted)), expectFor(Array.from({ length: n }, (_, i) => `row${i}`)));
  assert.deepEqual(rulesOf(await reread(sorted)), rulesBefore);
  const { book: dedup } = ops.removeDuplicates(b, 0, all, [0]);
  const firstOfEach = keys.map((k, i) => (keys.indexOf(k) === i ? `row${i}` : null)).filter((x): x is string => !!x);
  assert.deepEqual(census(dedup), expectFor(firstOfEach));
  assert.deepEqual(census(await reread(dedup)), expectFor(firstOfEach));
  assert.deepEqual(rulesOf(await reread(dedup)), rulesBefore);
  // and again on top of each other: sort what's left, then remove duplicates of the label (none), then sort back
  const twice = ops.sortBy(ops.removeDuplicates(ops.sortBy(dedup, 0, all, [{ col: 0 }]), 0, all, [1]).book, 0, all, [{ col: 1 }]);
  assert.deepEqual(census(await reread(twice)), expectFor(firstOfEach));
});

// ── The Excel-made fixtures, read as variants ────────────
// Every Excel-made workbook in the fixtures (the -in files are this editor's own), each read as written, then as a
// variant: what's read must be the same, and an edit saved from it must keep the same as from the original.
const FIX = new URL("./fixtures/office/sheet/", import.meta.url);
const EXCEL = readdirSync(FIX).filter((f) => /^excel-.*\.xlsx$/.test(f) && !/-in\.xlsx$/.test(f));
const isXmlPart = (p: string) => /\.(xml|rels|vml)$/i.test(p);
/** The editor's model as plain data: everything it read, but not the package it came from or the XML it keeps as
 *  written (a variant's own bytes, prefixes and comments live there by design). */
function snapshot(b: Book): string {
  return JSON.stringify(b, (k, v) => {
    if (k === "pkg" || k === "log" || k === "m") return undefined;
    if (typeof v === "string" && v.includes("<")) return "(xml)";
    if (v instanceof Map) return [...v.entries()].sort((x, y) => String(x[0]).localeCompare(String(y[0]), undefined, { numeric: true }));
    if (v instanceof Set) return [...v].sort();
    return v;
  });
}
const readOf = async (bytes: Uint8Array) => (await readXlsx(bytes)).book;
/** One edit that reaches what's kept as written (a row put in at the top of every sheet moves charts, notes, rules,
 *  tables, pivot tables…) and a value typed: the result once saved and opened again. */
async function edited(b: Book): Promise<string> {
  let x = b;
  for (let si = 0; si < x.sheets.length; si++) { x = ops.shiftCells(x, si, "row", 0, 1); x = ops.setInputs(x, si, [{ r: 0, c: 0, text: "edited" }]); }
  return snapshot(await reread(x));
}
/** The tags of an Excel-made part, as its own simple tokenizer finds them (Excel writes no ">" inside a value). */
const tagsOf = (src: string) => [...src.matchAll(/<\?[\s\S]*?\?>|<!--[\s\S]*?-->|<!\[CDATA\[[\s\S]*?\]\]>|<[^>]*>/g)].map((m) => ({ s: m.index!, e: m.index! + m[0].length, t: m[0] }));
const JUNK = `</sheetData> <c r="A1"><v>9</v></c> r:id="rId1" </worksheet>`;
/** A part with `what` put at every gap after a tag (comment, pi) or after every child element followed by another tag
 *  (cdata, ws: element content only, where no text is a value). */
function junked(src: string, kind: "comment" | "pi" | "cdata" | "ws"): string {
  const tags = tagsOf(src), at: number[] = [];
  tags.forEach((g, i) => {
    if (g.t.startsWith("<?xml")) { if (kind === "comment" || kind === "pi" || kind === "ws") at.push(g.e); return; }
    if (g.t.startsWith("<?") || g.t.startsWith("<!")) return;
    const next = tags[i + 1];
    if (kind === "comment" || kind === "pi") { at.push(g.e); return; }
    const afterChild = g.t.startsWith("</") || g.t.endsWith("/>");
    if (afterChild && next && next.s === g.e && i > 1) at.push(g.e);
  });
  const what = kind === "comment" ? `<!-- ${JUNK} -->` : kind === "pi" ? `<?bwos ${JUNK}?>` : kind === "cdata" ? `<![CDATA[${JUNK}]]>` : "\n  \t";
  let out = src;
  for (const k of at.sort((x, y) => y - x)) out = out.slice(0, k) + what + out.slice(k);
  // white space inside every start tag too: before its end, and around each "="
  if (kind === "ws") out = out.replace(/<([A-Za-z_][\w.:-]*)((?:\s+[\w.:-]+="[^"]*")*)\s*(\/?)>/g, (_m, n: string, attrs: string, slash: string) => `<${n}${attrs.replace(/\s+([\w.:-]+)="/g, "\n $1 = \"")} ${slash}>`);
  return out;
}
const variant = (bytes: Uint8Array, fn: (src: string, part: string) => string | null, only?: string) => {
  const z = unzipSync(bytes);
  for (const p of Object.keys(z)) {
    if (!isXmlPart(p) || (only && p !== only)) continue;
    const next = fn(strFromU8(z[p]), p);
    if (next !== null) z[p] = strToU8(next);
  }
  return zipSync(z);
};

for (const kind of ["comment", "pi", "cdata", "ws"] as const) {
  test(`A. a ${kind} holding tag-like text at every gap of every part of Excel's workbooks reads the same, and an edit keeps everything (finding 1: <!-- </sheetData> --> ended the cells)`, async () => {
    for (const f of EXCEL) {
      const bytes = new Uint8Array(readFileSync(new URL(f, FIX)));
      const want = snapshot(await readOf(bytes)), wantEdit = await edited(await readOf(bytes));
      const v = variant(bytes, (src) => junked(src, kind));
      for (const [p, b] of Object.entries(unzipSync(v))) if (isXmlPart(p)) assert.equal(checkXml(strFromU8(b)), null, `${f} ${p} is still well-formed`);
      const got = snapshot(await readOf(v));
      if (got !== want) {
        // name the part that does it
        const parts = Object.keys(unzipSync(bytes)).filter(isXmlPart);
        for (const p of parts) if (snapshot(await readOf(variant(bytes, (src) => junked(src, kind), p))) !== want) assert.fail(`${f}: a ${kind} in ${p} changes what's read`);
        assert.fail(`${f}: a ${kind} changes what's read`);
      }
      assert.equal(await edited(await readOf(v)), wantEdit, `${f}: an edit saved from the ${kind} variant keeps the same`);
    }
  });
}

// ── B: one decoder for every part ────────────────────────
/** A part's text as bytes in another encoding, its declaration saying so (UTF-16 with its byte-order mark; UTF-8 with a mark). */
function encoded(text: string, enc: "utf-16le" | "utf-16be" | "utf-8-bom"): Uint8Array {
  const said = enc === "utf-8-bom" ? text : text.replace(/^(<\?xml\b[^>]*?\bencoding\s*=\s*)(["'])[^"']*\2/, '$1"UTF-16"');
  if (enc === "utf-8-bom") return new Uint8Array([0xef, 0xbb, 0xbf, ...strToU8(said)]);
  const le = Buffer.from("﻿" + said, "utf16le");
  if (enc === "utf-16le") return new Uint8Array(le);
  const be = new Uint8Array(le.length);
  for (let i = 0; i + 1 < le.length; i += 2) { be[i] = le[i + 1]; be[i + 1] = le[i]; }
  return be;
}
for (const enc of ["utf-16le", "utf-16be", "utf-8-bom"] as const) {
  test(`B. a sheet, shared strings, styles, workbook and relationships in ${enc.toUpperCase()} read as Excel's own (finding 2), and an edit writes them back as UTF-8`, async () => {
    for (const f of ["excel-rules.xlsx", "excel-parts.xlsx", "excel-rich-text.xlsx"]) {
      const bytes = new Uint8Array(readFileSync(new URL(f, FIX))), z = unzipSync(bytes);
      const parts = Object.keys(z).filter((p) => /^xl\/(worksheets\/sheet\d+|sharedStrings|styles|workbook)\.xml$|^xl\/_rels\/workbook\.xml\.rels$|^_rels\/\.rels$|^xl\/worksheets\/_rels\//.test(p));
      assert.ok(parts.some((p) => /sheet1\.xml$/.test(p)) && parts.includes("xl/workbook.xml"), f);
      for (const p of parts) z[p] = encoded(strFromU8(z[p]), enc);
      const v = zipSync(z), book = await readOf(v);
      assert.equal(snapshot(book), snapshot(await readOf(bytes)), `${f} reads the same`);
      assert.ok(book.sheets[0].chunks.size > 0, `${f}: its cells are there`);
      // an edit: what's written again goes out as UTF-8 saying so; what isn't goes back as its own bytes
      const x = ops.setInputs(book, 0, [{ r: 0, c: 0, text: "edited" }]), out = unzipSync(await writeXlsx(x));
      for (const p of parts) {
        if (out[p] === undefined) continue;
        if (out[p].length === z[p].length && out[p].every((b, i) => b === z[p][i])) continue; // untouched: its bytes
        assert.equal(encodingProblem(out[p]), null, `${f} ${p} written cleanly`);
        assert.equal(xmlEncoding(out[p]), "utf-8", `${f} ${p} written as UTF-8`);
        assert.ok(!/encoding="UTF-16"/i.test(strFromU8(out[p]).slice(0, 100)), `${f} ${p}'s declaration says UTF-8`);
      }
      assert.equal(snapshot(await readOf(zipSync(out))), snapshot(await reread(ops.setInputs(await readOf(bytes), 0, [{ r: 0, c: 0, text: "edited" }]))), `${f}: the edit keeps the same`);
    }
  });
}
test("B. the shared decoder: bytes that contradict their declaration or aren't valid are named (the save check refuses such a part); a part written again says UTF-8", () => {
  assert.equal(encodingProblem(new Uint8Array(Buffer.from('\ufeff<?xml version="1.0" encoding="UTF-8"?><a/>', "utf16le"))), "it says it's UTF-8, but its bytes are UTF-16LE");
  assert.equal(encodingProblem(new Uint8Array([0x3c, 0x61, 0xff, 0x2f, 0x3e])), "its bytes aren't valid UTF-8");
  assert.equal(encodingProblem(strToU8('<?xml version="1.0" encoding="UTF-16"?><a/>')), "it says it's UTF-16, but its bytes are UTF-8");
  assert.equal(asUtf8('﻿<?xml version="1.0" encoding=\'UTF-16\' standalone="yes"?><a/>'), '<?xml version="1.0" encoding=\'UTF-8\' standalone="yes"?><a/>');
  assert.equal(decodeXml(encoded('<?xml version="1.0"?><a>é</a>', "utf-16be")), '<?xml version="1.0"?><a>é</a>');
});

// ── C: every attribute and element by namespace ──────────
/** A part's start and empty tags rewritten by `fn` (name, attributes as [name, raw value] pairs, the scope of default
 *  namespaces above it); end tags renamed to match. Excel's own parts only (simple tags, values with no ">"). */
function retagged(src: string, fn: (name: string, attrs: [string, string][], dflt: string | undefined) => { name: string; attrs: [string, string][] }): string {
  const stack: { name: string; dflt: string | undefined }[] = [];
  return src.replace(/<(\/?)([A-Za-z_][\w.:-]*)((?:\s+[\w.:-]+\s*=\s*(?:"[^"]*"|'[^']*'))*)\s*(\/?)>/g, (_m, close: string, name: string, rest: string, self: string) => {
    if (close) { const top = stack.pop(); return `</${top?.name ?? name}>`; }
    const attrs = [...rest.matchAll(/([\w.:-]+)\s*=\s*("[^"]*"|'[^']*')/g)].map((a) => [a[1], a[2]] as [string, string]);
    const outer = stack.length ? stack[stack.length - 1].dflt : undefined, own = attrs.find(([k]) => k === "xmlns");
    const dflt = own ? own[1].slice(1, -1) || undefined : outer;
    const r = fn(name, attrs, dflt);
    if (!self) stack.push({ name: r.name, dflt });
    return `<${r.name}${r.attrs.map(([k, v]) => ` ${k}=${v}`).join("")}${self ? "/" : ""}>`;
  });
}
const R_URI = "http://schemas.openxmlformats.org/officeDocument/2006/relationships";
const VARIANTS: Record<string, (src: string) => string | null> = {
  // the relationships namespace under another prefix: r:id is q:id
  "r as q": (src) => (!src.includes(`xmlns:r="${R_URI}"`) || /<\/?q:|\sq:|xmlns:q=/.test(src) ? null : retagged(src, (name, attrs) => ({ name, attrs: attrs.map(([k, v]) => [k === "xmlns:r" ? "xmlns:q" : k.startsWith("r:") ? `q:${k.slice(2)}` : k, v]) }))),
  // a part whose elements are all prefixed (a drawing, a chart) written with that namespace as its default instead
  "a default namespace": (src) => {
    const root = /<([A-Za-z_][\w.-]*):([\w.-]+)[\s>]/.exec(src.replace(/^<\?[\s\S]*?\?>\s*/, ""));
    if (!root || /<[A-Za-z_][\w.-]*[\s/>]/.test(src.replace(/^<\?[\s\S]*?\?>/, "").replace(/<[A-Za-z_][\w.-]*:[^>]*>/g, "")) || /\sxmlns=/.test(src)) return null;
    const p = root[1], uri = new RegExp(`xmlns:${p}="([^"]*)"`).exec(src)?.[1];
    if (!uri) return null;
    let first = true;
    return retagged(src, (name, attrs) => {
      const out = { name: name.startsWith(`${p}:`) ? name.slice(p.length + 1) : name, attrs: first ? [...attrs, ["xmlns", `"${uri}"`] as [string, string]] : attrs };
      first = false;
      return out;
    });
  },
  // the default namespace (SpreadsheetML's, a package part's) written with a prefix: <s:worksheet><s:row><s:c>
  "s:": (src) => (!/\sxmlns="/.test(src) || /<\/?s:|\ss:|xmlns:s=/.test(src) ? null : retagged(src, (name, attrs, dflt) => ({ name: dflt && !name.includes(":") ? `s:${name}` : name, attrs: attrs.map(([k, v]) => [k === "xmlns" ? "xmlns:s" : k, v]) }))),
};
/** Each edit operation, by name: what it does to a workbook (the first sheet unless it says). */
const OPS: Record<string, (b: Book) => Book> = {
  type: (b) => ops.setInputs(b, 0, [{ r: 0, c: 0, text: "typed" }, { r: 30, c: 5, text: "=1+1" }]),
  "insert rows": (b) => ops.shiftCells(b, 0, "row", 1, 2),
  "delete a column": (b) => ops.shiftCells(b, 0, "col", 2, -1),
  "rename a sheet": (b) => ops.renameSheet(b, 0, "Renamed here"),
  sort: (b) => ops.sortBy(b, 0, { r1: 0, c1: 0, r2: 6, c2: 1 }, [{ col: 0, desc: true }]),
  "cut and paste": (b) => ops.paste(b, 0, 40, 8, ops.copy(b, 0, { r1: 0, c1: 0, r2: 1, c2: 1 }, true)),
  "add a rule": (b) => addCf(b, 0, [{ r1: 50, c1: 0, r2: 55, c2: 0 }], { type: "expression", f: ["A51>1"], look: { b: 1 } } as never),
  "add a note": (b) => setNote(b, 0, 60, 0, "a note"),
  "add a link": (b) => setLink(b, 0, 61, 0, { url: "https://example.com/" }),
  "add a sheet": (b) => ops.addSheet(b, "Added"),
};
const tryOp = async (b: Book, op: (b: Book) => Book): Promise<string> => { try { return snapshot(await reread(op(b))); } catch (e) { return `refused: ${(e as Error).message}`; } };
for (const [vname, rewrite] of Object.entries(VARIANTS)) {
  test(`C. Excel's workbooks with ${vname} read the same (finding 3: a drawing's q:id), and every edit gives what it gives the file as Excel wrote it`, async () => {
    let touched = 0;
    for (const f of EXCEL) {
      const bytes = new Uint8Array(readFileSync(new URL(f, FIX)));
      const v = variant(bytes, (src) => { const out = rewrite(src); if (out !== null) touched++; return out; });
      for (const [p, b] of Object.entries(unzipSync(v))) if (isXmlPart(p)) assert.equal(checkXml(strFromU8(b)), null, `${f} ${p} is still well-formed`);
      const base = await readOf(bytes), other = await readOf(v);
      assert.equal(snapshot(other), snapshot(base), `${f} with ${vname} reads the same`);
      const all = (b: Book) => Object.values(OPS).reduce((x, op) => { try { return op(x); } catch { return x; } }, b);
      if (await tryOp(other, all) === await tryOp(base, all)) continue;
      for (const [name, op] of Object.entries(OPS)) assert.equal(await tryOp(other, op), await tryOp(base, op), `${f} with ${vname}: ${name}`);
      assert.fail(`${f} with ${vname}: the edits together give something else`);
    }
    assert.ok(touched > 10, `the variant reached parts (${touched})`);
  });
}

test("C. a drawing pointed at as <drawing q:id> keeps its charts and pictures (finding 3)", async () => {
  const bytes = new Uint8Array(readFileSync(new URL("excel-parts.xlsx", FIX)));
  const base = await readOf(bytes), v = await readOf(variant(bytes, VARIANTS["r as q"]));
  const items = (b: Book) => b.sheets.map((s) => s.drawing?.items.map((x) => x.k).join(",") ?? "");
  assert.ok(items(base).some((x) => /chart|pic/.test(x)), "the fixture has charts or pictures");
  assert.deepEqual(items(v), items(base));
});

// ── E: Excel as the formula referee (the whole oracle: test/office-sheet-fn-oracle.test.ts) ──
test("E. GCD and LCM of a block are one number, as Excel gives them (finding 6: they spilled)", () => {
  let b = recalc(fromRows(newBook(["S"]), 0, [[6], [9]]));
  b = ops.setInputs(b, 0, [{ r: 0, c: 2, text: "=GCD(A1:A2)" }, { r: 0, c: 3, text: "=LCM(A1:A2)" }]);
  assert.deepEqual([at(b, "C1")?.v, at(b, "C2"), at(b, "D1")?.v, at(b, "D2")], [3, undefined, 18, undefined]);
});
test("E. SORTBY sorts columns by a row of keys, rows by a column (finding 7: a row was #VALUE!)", () => {
  let b = recalc(newBook(["S"]));
  b = ops.setInputs(b, 0, [{ r: 0, c: 0, text: "=SORTBY({10,20,30},{3,1,2})" }, { r: 2, c: 0, text: "=SORTBY({10;20;30},{3;1;2},-1)" }]);
  assert.deepEqual(["A1", "B1", "C1"].map((a) => at(b, a)?.v), [20, 30, 10]);
  assert.deepEqual(["A3", "A4", "A5"].map((a) => at(b, a)?.v), [10, 30, 20]);
});
test("E. a function given the same block as another works it out from its own copy (INTERCEPT left D!A1:A3 empty for a LEN after it)", () => {
  let b = recalc(fromRows(newBook(["S"]), 0, [[1], [4], [7]]));
  b = ops.setInputs(b, 0, [{ r: 0, c: 2, text: "=INTERCEPT(2,A1:A3)" }, { r: 0, c: 3, text: "=LEN(A1:A3)" }]);
  assert.deepEqual(["D1", "D2", "D3"].map((a) => at(b, a)?.v), [1, 1, 1]);
});
