// The XML reader for the parts of a workbook: one streaming scanner (`scan`, written for this from XML 1.0 and
// Namespaces in XML 1.0), and a tree of elements built on it (`parse`) that keeps where each sits in the source, so
// whatever the editor doesn't change is written back exactly as it came (`raw`). No DOM; runs in Node.
// The scanner reads start tags with their attributes (double- or single-quoted, white space around "="), end tags,
// empty-element tags, character data with entity and character references, CDATA sections, comments, processing
// instructions and a document type declaration, and resolves every element's namespace from the declarations in scope
// at that element (any element may declare them, a row as well as the root). Elements are matched by namespace and
// local name, never by the prefix a file happens to use. Names keep their prefix as written ("x14:cfRule").
// `skip` names elements whose inside isn't parsed into the tree (sheetData has its own streaming reader in xlsx-read.ts).

/** Namespaces in scope: prefix → URI ("" is the default namespace). */
export type Scope = ReadonlyMap<string, string>;
export const XML_URI = "http://www.w3.org/XML/1998/namespace";
const BASE_SCOPE: Scope = new Map([["xml", XML_URI]]);
export type El = {
  n: string; a: Record<string, string>; k: El[];
  t: string;            // the element's own text (decoded), kids' text not included
  s: number; e: number; // where the element starts ("<") and ends (after its ">")
  i: number; j: number; // where its content starts and ends (i === j for <x/>)
  u: string;            // its namespace URI ("" for none)
  m: Scope;             // the namespaces in scope at it
};

const ENT: Record<string, string> = { amp: "&", lt: "<", gt: ">", quot: '"', apos: "'" };
/** Text with its entity and character references read (&amp; &#38; &#x26;). */
export const decode = (s: string) => (s.includes("&") ? s.replace(/&(#x[0-9a-fA-F]+|#\d+|\w+);/g, (m, e: string) =>
  e[0] === "#" ? String.fromCodePoint(e[1] === "x" || e[1] === "X" ? parseInt(e.slice(2), 16) : parseInt(e.slice(1), 10)) : ENT[e] ?? m) : s);
/** Text made safe for XML. Characters XML can't hold at all go as Office's _xHHHH_ escapes; a carriage return as a
 *  character reference, since a reader turns a literal one into a line feed (XML 1.0 §2.11). */
export const esc = (s: string) => s.replace(/[&<>"\r\u0000-\u0008\u000B\u000C\u000E-\u001F￾￿]/g, (c) =>
  c === "&" ? "&amp;" : c === "<" ? "&lt;" : c === ">" ? "&gt;" : c === '"' ? "&quot;" : c === "\r" ? "&#13;" : `_x${c.charCodeAt(0).toString(16).toUpperCase().padStart(4, "0")}_`);
/** An attribute value made safe for XML: as esc, and a tab or line feed as a character reference too, since a reader
 *  turns each literal one in a value into a space (§3.3.3); &#9; and &#10; stay what they are. */
export const escAttr = (s: string) => esc(s).replace(/[\t\n]/g, (c) => (c === "\t" ? "&#9;" : "&#10;"));
// XML's white space is exactly space, tab, carriage return and line feed (§2.3 S), never JavaScript's \s (which takes
// in a no-break space and two dozen more): every reader and writer of the sheet's parts uses these.
/** White space as XML has it, one run or more (to split a list attribute: a sqref's ranges). */
export const XML_WS = /[ \t\r\n]+/;
/** Text with XML's white space taken off both ends (what a schema's "collapse" or "replace" leaves at the edges). */
export const xmlTrim = (s: string) => s.replace(/^[ \t\r\n]+|[ \t\r\n]+$/g, "");
/** Whether text holds anything but XML's white space. */
export const xmlBlank = (s: string) => !/[^ \t\r\n]/.test(s);
/** Line ends as XML reads them (§2.11): a carriage return and line feed, or a carriage return alone, is one line feed. */
export const lineEnds = (s: string) => (s.includes("\r") ? s.replace(/\r\n?/g, "\n") : s);
/** Character data as XML reads it: its line ends made line feeds, then its references read (&#13; stays a carriage return). */
export const charData = (raw: string) => decode(lineEnds(raw));
/** An attribute's value as XML reads it (§3.3.3: with no DTD every attribute is CDATA): line ends made line feeds, every
 *  literal tab and line feed then a space, and its references read after (so &#10; stays a line feed). */
const attrValue = (raw: string) => decode(/[\t\n\r]/.test(raw) ? lineEnds(raw).replace(/[\t\n]/g, " ") : raw);
/** Office's own escapes in a string (ECMA-376 Part 1, 22.9.2.19 ST_Xstring): _x000D_ is a carriage return, _x005F_ an underscore. */
export const unX = (s: string) => (s.includes("_x") ? s.replace(/_x([0-9A-Fa-f]{4})_/g, (_m, h: string) => String.fromCharCode(parseInt(h, 16))) : s);
/** The reverse for text going into a string part: a literal "_x0041_" in the text must not read back as "A". */
export const toX = (s: string) => esc(s.replace(/_(?=x[0-9A-Fa-f]{4}_)/g, "_x005F_"));

// ── The scanner ──────────────────────────────────────────
/** A start tag as the scanner reads it: its name as written, its namespace and local name, its attributes (names as
 *  written, values with their references read), where it starts and ends, whether it's empty (<x/>), and the
 *  namespaces in scope inside it. */
export type Open = { qn: string; ns: string; local: string; a: Record<string, string>; s: number; e: number; self: boolean; scope: Scope };
export type Events = {
  /** A start tag. Returning false skips the element's inside (its end comes to `close` all the same). */
  open?: (t: Open) => void | boolean;
  close?: (qn: string, ns: string, local: string, s: number, e: number) => void;
  /** Character data between s and e (a CDATA section's inside when `cdata`, with no references to read). */
  text?: (s: number, e: number, cdata: boolean) => void;
};
const isSpace = (c: number) => c === 32 || c === 9 || c === 10 || c === 13;
/** Where the name starting at `at` ends. */
function nameEnd(src: string, at: number, to: number): number {
  let k = at;
  while (k < to) { const c = src.charCodeAt(k); if (isSpace(c) || c === 62 || c === 47 || c === 61) break; k++; }
  return k;
}
/** Read a start tag's attributes from `at` (just after its name): [attributes, index of its ">", empty-element tag]. */
function readAttrs(src: string, at: number, to: number): [Record<string, string>, number, boolean] {
  const a: Record<string, string> = {};
  let i = at;
  for (;;) {
    while (i < to && isSpace(src.charCodeAt(i))) i++;
    if (i >= to) return [a, to, false];
    const c = src.charCodeAt(i);
    if (c === 62) return [a, i, false];
    if (c === 47 && src.charCodeAt(i + 1) === 62) return [a, i + 1, true];
    const ne = nameEnd(src, i, to);
    if (ne === i) { i++; continue; } // a stray character: step over it
    const name = src.slice(i, ne);
    i = ne;
    while (i < to && isSpace(src.charCodeAt(i))) i++;
    if (src.charCodeAt(i) !== 61) { a[name] = ""; continue; } // a name with no value (not XML; read as empty)
    i++;
    while (i < to && isSpace(src.charCodeAt(i))) i++;
    const q = src.charCodeAt(i);
    if (q === 34 || q === 39) {
      const end = src.indexOf(q === 34 ? '"' : "'", i + 1);
      a[name] = attrValue(src.slice(i + 1, end < 0 ? to : end));
      i = end < 0 ? to : end + 1;
    } else { const ve = nameEnd(src, i, to); a[name] = attrValue(src.slice(i, ve)); i = ve; }
  }
}
/** The namespaces in scope inside an element whose attributes are `a` (a new scope only when it declares one). */
function scopeOf(a: Record<string, string>, outer: Scope): Scope {
  let m: Map<string, string> | null = null;
  for (const k in a) {
    if (k === "xmlns") (m ??= new Map(outer)).set("", a[k]);
    else if (k.charCodeAt(0) === 120 && k.startsWith("xmlns:")) (m ??= new Map(outer)).set(k.slice(6), a[k]);
  }
  return m ?? outer;
}
/** Where the start tag whose name ends at `at` ends: [index of its ">", empty-element tag]. Quoted attribute values are
 *  stepped over whole, so a ">" inside one doesn't end the tag. */
function tagEnd(src: string, at: number, to: number): [number, boolean] {
  let k = at;
  for (;;) {
    const gt = src.indexOf(">", k);
    if (gt < 0 || gt >= to) return [to, false];
    // a quote before that ">" opens a value the ">" may be inside: step over the value and look again (only the tag's
    // own characters are looked at, never the rest of the part)
    let q = -1;
    for (let j = k; j < gt; j++) { const c = src.charCodeAt(j); if (c === 34 || c === 39) { q = j; break; } }
    if (q < 0) return [gt, src.charCodeAt(gt - 1) === 47];
    const close = src.indexOf(src[q], q + 1);
    if (close < 0 || close >= to) return [to, false];
    k = close + 1;
  }
}
/** Read XML from `from` to `to`, calling `ev` for each start tag, end tag and piece of text, in order. `scope`: the
 *  namespaces in scope where reading starts (a part's, or an element's inside). An element whose `open` answers false
 *  is still read token by token to its own end tag, only without events, so a comment, CDATA section or processing
 *  instruction inside it holding "</sheetData>" ends nothing: the text of a part is never searched for a tag. */
export function scan(src: string, ev: Events, from = 0, to = src.length, scope: Scope = BASE_SCOPE): void {
  const stack: { qn: string; ns: string; local: string; scope: Scope }[] = [];
  let cur = scope, i = from;
  // inside an element being skipped: how deep, and the element (its end tag ends the skip)
  let skip = 0, skipped: { qn: string; ns: string; local: string } | null = null;
  while (i < to) {
    const lt = src.indexOf("<", i);
    const end = lt < 0 || lt >= to ? to : lt;
    if (end > i && ev.text && !skip) ev.text(i, end, false);
    if (end >= to) break;
    const c1 = src.charCodeAt(lt + 1);
    if (c1 === 33 /* ! */) {
      if (src.startsWith("<!--", lt)) { const e = src.indexOf("-->", lt + 4); i = e < 0 ? to : e + 3; continue; }
      if (src.startsWith("<![CDATA[", lt)) { const e = src.indexOf("]]>", lt + 9); if (ev.text && !skip) ev.text(lt + 9, e < 0 ? to : e, true); i = e < 0 ? to : e + 3; continue; }
      // a document type declaration, with an internal subset in brackets
      let k = lt + 2, depth = 0;
      for (; k < to; k++) { const c = src.charCodeAt(k); if (c === 91) depth++; else if (c === 93) depth--; else if (c === 62 && depth <= 0) break; else if ((c === 34 || c === 39)) { const q = src.indexOf(c === 34 ? '"' : "'", k + 1); k = q < 0 ? to : q; } }
      i = k + 1;
      continue;
    }
    if (c1 === 63 /* ? */) { const e = src.indexOf("?>", lt + 2); i = e < 0 ? to : e + 2; continue; }
    if (c1 === 47 /* / */) {
      if (skip) { // an end tag holds no quotes: its ">" ends it
        const gt0 = src.indexOf(">", lt + 2), e0 = gt0 < 0 || gt0 >= to ? to : gt0 + 1;
        if (--skip === 0) { ev.close?.(skipped!.qn, skipped!.ns, skipped!.local, lt, e0); skipped = null; }
        i = e0;
        continue;
      }
      const ne = nameEnd(src, lt + 2, to), gt = src.indexOf(">", ne), e = gt < 0 || gt >= to ? to : gt + 1;
      const qn = src.slice(lt + 2, ne);
      // the element it ends (one left open inside is ended with it, as a lenient reader must)
      let top = stack.pop();
      while (top && top.qn !== qn && stack.some((x) => x.qn === qn)) { ev.close?.(top.qn, top.ns, top.local, lt, lt); top = stack.pop(); }
      if (top) { ev.close?.(top.qn, top.ns, top.local, lt, e); cur = stack.length ? stack[stack.length - 1].scope : scope; }
      i = e;
      continue;
    }
    if (skip) { const [gt, self] = tagEnd(src, lt + 1, to); if (!self) skip++; i = gt + 1; continue; }
    const ne = nameEnd(src, lt + 1, to);
    const qn = src.slice(lt + 1, ne);
    const [a, gt, self] = readAttrs(src, ne, to);
    const inner = scopeOf(a, cur), ci = qn.indexOf(":");
    const pre = ci < 0 ? "" : qn.slice(0, ci), loc = ci < 0 ? qn : qn.slice(ci + 1);
    const ns = inner.get(pre) ?? "";
    const t: Open = { qn, ns, local: loc, a, s: lt, e: gt + 1, self, scope: inner };
    const go = ev.open ? ev.open(t) : undefined;
    i = gt + 1;
    if (self) { ev.close?.(qn, ns, loc, gt + 1, gt + 1); continue; }
    if (go === false) { skip = 1; skipped = { qn, ns, local: loc }; continue; }
    stack.push({ qn, ns, local: loc, scope: inner });
    cur = inner;
  }
  // an element being skipped, and those still open, are ended at the end
  if (skipped) ev.close?.(skipped.qn, skipped.ns, skipped.local, to, to);
  while (stack.length) { const top = stack.pop()!; ev.close?.(top.qn, top.ns, top.local, to, to); }
}

/** The document element of a part, as a tree. `scope`: the namespaces in scope where it starts (for a piece cut out of
 *  a part, such as one drawing anchor, the part's own). */
export function parse(src: string, skip?: (t: Open) => boolean, scope: Scope = BASE_SCOPE): El {
  const root: El = { n: "#root", a: {}, k: [], t: "", s: 0, e: src.length, i: 0, j: src.length, u: "", m: scope };
  const stack: El[] = [root];
  scan(src, {
    open(t) {
      const el: El = { n: t.qn, a: t.a, k: [], t: "", s: t.s, e: t.e, i: t.e, j: t.e, u: t.ns, m: t.scope };
      stack[stack.length - 1].k.push(el);
      stack.push(el); // an empty element too: its end comes straight after
      if (!t.self && skip?.(t)) return false;
    },
    // an element with elements inside holds element content: text between them (white space, a CDATA section) isn't
    // its text (SpreadsheetML and DrawingML have no mixed content)
    close(_qn, _ns, _l, s, e) { const el = stack.pop(); if (el && el !== root) { el.j = s; el.e = e; if (el.k.length) el.t = ""; } if (!stack.length) stack.push(root); },
    text(s, e, cdata) {
      const top = stack[stack.length - 1];
      if (top === root) return;
      const txt = src.slice(s, e);
      if (cdata) top.t += lineEnds(txt);
      else if (top.k.length === 0 || !xmlBlank(txt)) top.t += charData(txt);
    },
  }, 0, src.length, scope);
  return root.k[0] ?? root;
}

// ── Finding elements: by namespace and local name ─────────
/** The namespaces a prefix in a lookup ("xm:f") stands for, whatever prefix the file itself uses: the conventional
 *  OOXML prefixes, each with its transitional and strict URI. */
export const NS: Record<string, readonly string[]> = {
  x: ["http://schemas.openxmlformats.org/spreadsheetml/2006/main", "http://purl.oclc.org/ooxml/spreadsheetml/main"],
  r: ["http://schemas.openxmlformats.org/officeDocument/2006/relationships", "http://purl.oclc.org/ooxml/officeDocument/relationships"],
  a: ["http://schemas.openxmlformats.org/drawingml/2006/main", "http://purl.oclc.org/ooxml/drawingml/main"],
  c: ["http://schemas.openxmlformats.org/drawingml/2006/chart", "http://purl.oclc.org/ooxml/drawingml/chart"],
  xdr: ["http://schemas.openxmlformats.org/drawingml/2006/spreadsheetDrawing", "http://purl.oclc.org/ooxml/drawingml/spreadsheetDrawing"],
  mc: ["http://schemas.openxmlformats.org/markup-compatibility/2006"],
  x14: ["http://schemas.microsoft.com/office/spreadsheetml/2009/9/main"],
  x15: ["http://schemas.microsoft.com/office/spreadsheetml/2010/11/main"],
  xm: ["http://schemas.microsoft.com/office/excel/2006/main"],
  c14: ["http://schemas.microsoft.com/office/drawing/2007/8/2/chart"],
  c15: ["http://schemas.microsoft.com/office/drawing/2012/chart"],
  c16: ["http://schemas.microsoft.com/office/drawing/2014/chart"],
  a14: ["http://schemas.microsoft.com/office/drawing/2010/main"],
  a16: ["http://schemas.microsoft.com/office/drawing/2014/main"],
  tc: ["http://schemas.microsoft.com/office/spreadsheetml/2018/threadedcomments"],
  xda: ["http://schemas.microsoft.com/office/spreadsheetml/2017/dynamicarray"],
  xlrd: ["http://schemas.microsoft.com/office/spreadsheetml/2017/richdata"],
  ct: ["http://schemas.openxmlformats.org/package/2006/content-types"],
  pr: ["http://schemas.openxmlformats.org/package/2006/relationships"],
  xr: ["http://schemas.microsoft.com/office/spreadsheetml/2014/revision"],
  x14ac: ["http://schemas.microsoft.com/office/spreadsheetml/2009/9/ac"],
  // the legacy drawing (VML) a sheet's note boxes live in: VML itself, its Office extensions, its Excel client data
  vml: ["urn:schemas-microsoft-com:vml"],
  vo: ["urn:schemas-microsoft-com:office:office"],
  vx: ["urn:schemas-microsoft-com:office:excel"],
  // document properties
  cp: ["http://schemas.openxmlformats.org/package/2006/metadata/core-properties"],
  dc: ["http://purl.org/dc/elements/1.1/"],
  dcterms: ["http://purl.org/dc/terms/"],
  xsi: ["http://www.w3.org/2001/XMLSchema-instance"],
  ep: ["http://schemas.openxmlformats.org/officeDocument/2006/extended-properties", "http://purl.oclc.org/ooxml/officeDocument/extendedProperties"],
};
/** The key in `el.a` of the attribute `name` (see attrOf), as the file wrote it. */
export function attrKey(el: El | undefined, name: string): string | undefined {
  if (!el) return undefined;
  const ci = name.indexOf(":");
  if (ci < 0) return name in el.a ? name : undefined;
  const pre = name.slice(0, ci), ln = name.slice(ci + 1), uris = NS[pre];
  for (const k in el.a) {
    const ki = k.indexOf(":");
    if (ki < 0 || k.slice(ki + 1) !== ln || k.startsWith("xmlns:")) continue;
    if (pre === "*") return k;
    const uri = el.m.get(k.slice(0, ki));
    if (uri !== undefined && uris?.includes(uri)) return k;
  }
  return undefined;
}
/** An attribute by its namespace, never by the prefix a file happens to use: "ref" is the attribute with no prefix (an
 *  attribute's own namespace is never the default one); "r:id" is `id` in the namespace the conventional prefix r names
 *  (the relationships namespace), however the file spells its prefix; "*:id" is `id` with any prefix. */
export const attrOf = (el: El | undefined, name: string): string | undefined => { const k = attrKey(el, name); return k === undefined ? undefined : el!.a[k]; };
/** The worksheet's cells, read by their own streaming reader rather than as a tree (parse's `skip`): sheetData in the
 *  SpreadsheetML namespace, by whatever prefix. */
export const isSheetData = (t: Open) => t.local === "sheetData" && NS.x.includes(t.ns);
/** A scope with the conventional prefixes bound (a piece of a part read on its own when the part's own isn't known). */
export const conventional = (prefixes: string[]): Scope => new Map([...BASE_SCOPE, ...prefixes.map((p) => [p, NS[p][0]] as [string, string])]);
/** Does element x (a child of `parent`) answer to `name`? "f": that local name in the parent's own namespace; "xm:f":
 *  in the namespace the conventional prefix names (NS); "*:f": that local name in any namespace. */
export function named(x: El, parent: El, name: string): boolean {
  const ci = name.indexOf(":");
  if (ci < 0) return local(x.n) === name && x.u === parent.u;
  const pre = name.slice(0, ci), ln = name.slice(ci + 1);
  if (local(x.n) !== ln) return false;
  if (pre === "*") return true;
  const uris = NS[pre];
  return uris ? uris.includes(x.u) : false;
}
export const raw = (src: string, el: El) => src.slice(el.s, el.e);
export const inner = (src: string, el: El) => src.slice(el.i, el.j);
/** The name without its prefix ("x14:cfRule" → "cfRule"). */
export const local = (name: string) => { const i = name.indexOf(":"); return i < 0 ? name : name.slice(i + 1); };
/** The first child answering to `name` (see named). */
export const kid = (el: El | undefined, name: string) => el?.k.find((x) => named(x, el, name));
/** Every child answering to `name` (see named). */
export const kids = (el: El | undefined, name: string) => (el ? el.k.filter((x) => named(x, el, name)) : []);
export const path = (el: El | undefined, ...names: string[]) => names.reduce<El | undefined>((x, nm) => kid(x, nm), el);
/** All text inside an element, kids included (rich text runs, a comment's paragraphs). */
export const textOf = (el: El | undefined): string => (el ? el.t + el.k.map(textOf).join("") : "");
/** Every element answering to `name` inside, in document order (a plain name: in `el`'s own namespace). */
export function all(el: El | undefined, name: string, out: El[] = [], top: El | undefined = el): El[] {
  if (!el || !top) return out;
  for (const x of el.k) { if (named(x, top, name)) out.push(x); all(x, name, out, top); }
  return out;
}
/** `<name a="1"…>inner</name>`, or `<name …/>` when there's nothing inside. Undefined / false attributes are left out. */
export function tag(name: string, a: Record<string, string | number | boolean | undefined | null> = {}, body = ""): string {
  let s = `<${name}`;
  for (const [k, v] of Object.entries(a)) if (v !== undefined && v !== null && v !== false) s += ` ${k}="${escAttr(v === true ? "1" : String(v))}"`;
  return body ? `${s}>${body}</${name}>` : `${s}/>`;
}
/** An element the file had, made again from itself (review round 9: a rebuilt element is the original patched, never
 *  reconstructed). `el` is parsed from `src`. Its attributes stay as written and in their order, with `set` applied (a
 *  value changes one or adds it at the end, undefined takes one out); its children stay as written, white space and
 *  comments between them too, but for the ones the writer models (`kids.mine`), which give way to `kids.body`, put
 *  where the first of them stood, else before the first child `kids.before` names, else last. Without `kids`, the
 *  children as they were. Every writer that writes again an element the file had goes through here. */
export function patchEl(src: string, el: El, set: Record<string, string | number | undefined>, kids?: { mine: (k: El) => boolean; body: string; before?: (k: El) => boolean }): string {
  const a: Record<string, string | number | undefined> = {};
  for (const k of Object.keys(el.a)) a[k] = Object.hasOwn(set, k) ? set[k] : el.a[k];
  for (const [k, v] of Object.entries(set)) if (!Object.hasOwn(el.a, k)) a[k] = v;
  const head = tag(el.n, a), empty = el.i === el.j && src[el.e - 2] === "/";
  if (!kids) return empty ? head : `${head.slice(0, -2)}>${src.slice(el.i, el.e)}`;
  let body = "", at = el.i, placed = false;
  if (!empty) {
    for (const k of el.k) {
      body += src.slice(at, k.s);
      if (kids.mine(k)) { if (!placed) { body += kids.body; placed = true; } }
      else { if (!placed && kids.before?.(k)) { body += kids.body; placed = true; } body += src.slice(k.s, k.e); }
      at = k.e;
    }
    body += src.slice(at, el.j);
  }
  if (!placed) body += kids.body;
  return body ? `${head.slice(0, -2)}>${body}</${el.n}>` : head;
}
/** An element kept standing on its own (`standalone` with no destination: every namespace it uses declared on it), fitted
 *  to where it's written: the declarations on its start tag that `dest` already makes the same taken off, and parsed
 *  in that scope, ready for patchEl. So a kept element is right wherever it goes (a rule cut to another sheet), and
 *  written back where it came from, it's as it was. */
export function fitTo(xml: string, dest: Scope): { xml: string; el: El } {
  const el0 = parse(xml), drop: Record<string, undefined> = {};
  for (const [k, v] of Object.entries(el0.a)) if ((k === "xmlns" || k.startsWith("xmlns:")) && dest.get(k === "xmlns" ? "" : k.slice(6)) === v) drop[k] = undefined;
  const out = Object.keys(drop).length ? retag(xml, el0, drop) : xml;
  return { xml: out, el: parse(out, undefined, dest) };
}
/** The prefix to write a name in `uri` with inside `el` (what the writer adds to an element the file had): `want` when
 *  the element's scope binds it so, else another prefix that does, else `want` (or `want2`… when that's bound to
 *  something else there) with the declaration (`decl`) to put on the first element written with it. */
export function prefixIn(el: El, uri: string, want: string): { p: string; decl: string } {
  if (el.m.get(want) === uri) return { p: want, decl: "" };
  for (const [p, u] of el.m) if (u === uri && p) return { p, decl: "" };
  let p = want;
  for (let i = 2; el.m.has(p); i++) p = `${want}${i}`;
  return { p, decl: ` xmlns:${p}="${esc(uri)}"` };
}
/** A start tag's attributes changed in place: the element as written, with `set` applied (undefined removes one). */
export function retag(src: string, el: El, set: Record<string, string | number | undefined>): string {
  return patchEl(src, el, set); // (an element's attributes changed, the rest as written: patchEl without children of its own)
}
/** A part's children again: the ones in `made` replaced (null = left out, a missing one put in its place in `order`), the rest through `keep`. */
/** XML the writer made (plain element names) put into a part whose root is written with a prefix (<s:worksheet
 *  xmlns:s="…main">, no default namespace): each made element gets the root's namespace declared on itself, so its plain
 *  names mean what the root's prefix means. A part whose default namespace is its root's needs nothing. */
export function nsWrap(root: El): (xml: string) => string {
  const uri = root.u;
  if (!uri || (root.m.get("") ?? "") === uri) return (x) => x;
  // every element at the top of the fragment (each conditional formatting block, not only the first) gets it, unless
  // it declares its own default namespace already
  return (x) => {
    const at: number[] = [];
    let depth = 0;
    scan(x, { open(t) { if (depth === 0 && t.a.xmlns === undefined) at.push(t.s + 1 + t.qn.length); depth++; }, close() { depth--; } });
    let out = x;
    for (let k = at.length - 1; k >= 0; k--) out = `${out.slice(0, at[k])} xmlns="${esc(uri)}"${out.slice(at[k])}`;
    return out;
  };
}
/** The prefixes the writer uses in the parts it assembles, and what they mean. */
const MADE_NS: Record<string, string> = Object.fromEntries((["r", "x14", "xm", "mc", "x14ac", "xr"] as const).map((p) => [p, NS[p][0]]));
export function assemble(src: string, root: El, order: string[], made0: Record<string, string | null>, keep: (el: El) => string = (el) => raw(src, el)): string {
  // each made element in the root's namespace, and declaring any of the writer's prefixes (r: for a relationship id…)
  // the file binds to something else or not at all
  // (the cells, written by the cell writer with no prefixes of its own, aren't walked again: a kept row attribute
  // brings its own declaration, keepAttrs)
  const wrap = nsWrap(root), made = Object.fromEntries(Object.entries(made0).map(([k, v]) => [k, v ? wrap(k === "sheetData" ? v : declareUsed(v, root.m, MADE_NS)) : v]));
  const out: string[] = [], present = new Set(root.k.map((k) => local(k.n)));
  const pending = Object.keys(made).filter((n) => !present.has(n) && made[n]).sort((a, b) => order.indexOf(a) - order.indexOf(b));
  const used = new Set<string>();
  for (const k of root.k) {
    const ln = local(k.n), idx = order.indexOf(ln);
    if (idx >= 0) while (pending.length && order.indexOf(pending[0]) < idx) out.push(made[pending.shift()!]!);
    if (ln in made) { if (!used.has(ln) && made[ln]) out.push(made[ln]!); used.add(ln); }
    else out.push(keep(k));
  }
  for (const n of pending) out.push(made[n]!);
  return `${src.slice(root.s, root.i)}${out.join("")}</${root.n}>`;
}
/** An edit at an element of a tree: drop it, change attributes of its start tag (by the name as written; undefined
 *  removes one), replace its text (a leaf's), put XML just before its end tag (or make an empty one open and close
 *  around it), or replace it whole. */
export type Edit = { drop?: true; set?: Record<string, string | number | undefined>; text?: string; append?: string; whole?: string };
export type Fix = Edit | undefined;
/** The element `root` as written in `src`, with `fn`'s edits made at the elements it walks to: every place comes from
 *  the scanner, so nothing is found by searching the text. Kids of an element dropped or replaced aren't walked. */
export function edit(src: string, root: El, fn: (el: El) => Fix): string {
  const edits: [number, number, string][] = [];
  const startTag = (el: El, set: Edit["set"], open: boolean) => {
    const a: Record<string, string | number | undefined> = { ...el.a };
    for (const [k, v] of Object.entries(set ?? {})) { if (v === undefined) delete a[k]; else a[k] = v; }
    const t = tag(el.n, a);
    return open ? `${t.slice(0, -2)}>` : t;
  };
  const walk = (el: El) => {
    const r = fn(el);
    if (r?.drop) { edits.push([el.s, el.e, ""]); return; }
    if (r?.whole !== undefined) { edits.push([el.s, el.e, r.whole]); return; }
    const self = el.i === el.e;
    if (self && r?.append) { edits.push([el.s, el.e, `${startTag(el, r.set, true)}${r.append}</${el.n}>`]); return; }
    if (r?.set) edits.push([el.s, self ? el.e : el.i, startTag(el, r.set, !self)]);
    if (r?.text !== undefined && !self) { edits.push([el.i, el.j, esc(r.text)]); return; }
    if (r?.append) edits.push([el.j, el.j, r.append]);
    for (const k of el.k) walk(k);
  };
  walk(root);
  let out = src.slice(root.s, root.e);
  for (const [s, e, t] of edits.sort((x, y) => y[0] - x[0] || y[1] - x[1])) out = out.slice(0, s - root.s) + t + out.slice(e - root.s);
  return out;
}
/** A whole part with its document element edited (see edit): what's before and after it kept. */
export const editPart = (src: string, root: El, fn: (el: El) => Fix) => src.slice(0, root.s) + edit(src, root, fn) + src.slice(root.e);
/** An element cut out of its part to stand on its own: as written, with a declaration put on its start tag for each
 *  prefix (and the default namespace) used inside it whose binding came from outside it, so its names mean the same
 *  wherever it goes. `dest`: the namespaces in scope where it's going to be written, whose bindings it needn't repeat. */
export function standalone(src: string, el: El, dest: Scope = BASE_SCOPE): string {
  const add: Record<string, string> = {};
  const need = (pre: string) => {
    const k = pre ? `xmlns:${pre}` : "xmlns", uri = el.m.get(pre);
    if (pre === "xml" || k in el.a || k in add || uri === undefined || dest.get(pre) === uri) return;
    add[k] = uri;
  };
  const walk = (x: El) => {
    const ci = x.n.indexOf(":");
    if (ci > 0) need(x.n.slice(0, ci)); else if (x.u) need("");
    for (const k in x.a) { const ai = k.indexOf(":"); if (ai > 0 && !k.startsWith("xmlns:")) need(k.slice(0, ai)); }
    for (const c of x.k) walk(c);
  };
  walk(el);
  if (!Object.keys(add).length) return raw(src, el);
  const self = el.i === el.e, t = tag(el.n, { ...el.a, ...add });
  return self ? t : `${t.slice(0, -2)}>${src.slice(el.i, el.e)}`;
}
/** An xsd:boolean attribute (or text), as ECMA-376 types its true-or-false settings: "true" and "1" are true, "false" and
 *  "0" false, white space around them aside (the schema collapses it); absent, or anything else, is the attribute's
 *  default, given. Every such attribute the sheet code reads goes through here, so none takes only one of the forms. */
export function xbool(v: string | null | undefined, dflt = false): boolean {
  const t = v === null || v === undefined ? v : xmlTrim(v);
  return t === "1" || t === "true" ? true : t === "0" || t === "false" ? false : dflt;
}
/** A scope of prefixes bound as given (the place a writer puts something: "" for its default namespace). */
export const scopeOfMap = (m: Record<string, string>): Scope => new Map([...BASE_SCOPE, ...Object.entries(m)]);
/** An element's attributes kept to be written again somewhere the editor makes (a row, a column, a link…): all but
 *  the namespace declarations and the ones `drop` names, with a declaration put back for each prefix a kept attribute
 *  uses that the part's root (`base`, the namespaces in scope inside it) doesn't bind the same way, so the prefix still
 *  means what it meant once the element is written without its old ancestors. */
export function keepAttrs(a: Readonly<Record<string, string>>, scope: Scope, base: Scope, drop: (k: string) => boolean = () => false): Record<string, string> {
  const out: Record<string, string> = {};
  for (const k in a) {
    if (k === "xmlns" || k.startsWith("xmlns:") || drop(k)) continue;
    out[k] = a[k];
    const ci = k.indexOf(":");
    if (ci > 0) { const p = k.slice(0, ci), uri = scope.get(p); if (p !== "xml" && uri !== undefined && base.get(p) !== uri) out[`xmlns:${p}`] = uri; }
  }
  return out;
}
/** Every value an attribute in the relationships namespace holds anywhere in a tree (r:id, r:embed, r:link…, by
 *  whatever prefix the file binds to that namespace). */
export function relIds(el: El, out = new Set<string>()): Set<string> {
  for (const k in el.a) {
    const ci = k.indexOf(":");
    if (ci > 0 && !k.startsWith("xmlns:") && NS.r.includes(el.m.get(k.slice(0, ci)) ?? "")) out.add(el.a[k]);
  }
  for (const x of el.k) relIds(x, out);
  return out;
}
/** An element read on its own (one cut out with standalone, or kept as written), as a tree. */
export const parseOne = (xml: string, scope?: Scope) => parse(xml, undefined, scope);
/** XML the writer made, with a declaration put on each top-level element for every prefix it uses that `scope` (where
 *  it's going) doesn't bind to the namespace meant: `want` is what the writer's prefixes mean (r → relationships…). */
export function declareUsed(xml: string, scope: Scope, want: Record<string, string>): string {
  // each top element gets a declaration for every prefix used in it that nothing between the use and it declares: a
  // declaration on one element covers that element and what's inside it, never its siblings (two kept <dataValidation>s,
  // the first carrying its own xmlns:xr, the second only xr:uid, need it declared above both)
  const at: { pos: number; pres: Set<string> }[] = [];
  const open: Set<string>[] = [];
  let top: { pos: number; pres: Set<string> } | null = null;
  scan(xml, {
    open(t) {
      if (!open.length) { top = { pos: t.s + 1 + t.qn.length, pres: new Set() }; at.push(top); }
      const here = new Set(open[open.length - 1]);
      for (const k of Object.keys(t.a)) if (k.startsWith("xmlns:")) here.add(k.slice(6));
      open.push(here);
      const names = [t.qn, ...Object.keys(t.a).filter((k) => !k.startsWith("xmlns"))];
      for (const n of names) { const ci = n.indexOf(":"); if (ci > 0 && !here.has(n.slice(0, ci))) top!.pres.add(n.slice(0, ci)); }
    },
    close() { open.pop(); },
  });
  let out = xml;
  for (let k = at.length - 1; k >= 0; k--) {
    const decl = [...at[k].pres].filter((p) => p !== "xml" && want[p] && scope.get(p) !== want[p]).map((p) => ` xmlns:${p}="${esc(want[p])}"`).join("");
    if (decl) out = `${out.slice(0, at[k].pos)}${decl}${out.slice(at[k].pos)}`;
  }
  return out;
}
export const XML_HEAD = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n';
