// The OOXML plumbing Documents needs to patch a Word file instead of rebuilding it (docx-write.ts): a reader that
// remembers where each element sat in the source text, so an untouched part can be written back character for
// character; a writer for the elements the OS makes; the schema order Word insists on inside pPr / rPr / sectPr…
// (ECMA-376 Part 1 §17.3.1.26, §17.3.2.28, §17.6.17, §17.4.60, §17.4.70, §17.4.82); and the package parts every
// patch touches ([Content_Types].xml, the .rels files, ECMA-376 Part 2 §10, §9.3). No DOM: runs in Node too.
import { decode, kid, parseXml, type X } from "../xml.ts";

/** XML's own white space (§2.3 S: space, tab, carriage return, line feed), never JavaScript's white space class; line
 *  ends read as line feeds (§2.11) and an attribute's value as §3.3.3 normalises it, as the shared reader (../xml.ts)
 *  reads them. */
const lineEnds = (s: string) => (s.includes("\r") ? s.replace(/\r\n?/g, "\n") : s);
export const attrValue = (raw: string) => decode(lineEnds(raw).replace(/[\t\n\r]/g, " "));
const xtrim = (s: string) => s.replace(/^[ \t\r\n]+|[ \t\r\n]+$/g, "");
/** An element with its place in the source text: src.slice(s, e) is the element exactly as it was written. */
export type XS = X & { s: number; e: number };

/** parseXml (src/office/xml.ts) plus source offsets on every element: the same tree, read the same way (white space,
 *  line ends, attribute values), from the text as it is, so the offsets are the file's own. A ">" inside a quoted
 *  attribute value doesn't end a tag here (o:gfxdata and friends may hold one). */
export function parseAt(src: string): XS {
  const root = { tag: "#root", attrs: {}, kids: [], s: 0, e: src.length } as XS;
  const stack: XS[] = [root];
  const close = (el: XS) => { if (el.kids.some((k) => typeof k !== "string")) el.kids = el.kids.filter((k) => typeof k !== "string" || /[^ \t\r\n]/.test(k)); };
  let i = 0;
  const n = src.length;
  while (i < n) {
    const lt = src.indexOf("<", i);
    const top = stack[stack.length - 1];
    if (lt < 0) { if (i < n) top.kids.push(decode(lineEnds(src.slice(i)))); break; }
    if (lt > i) top.kids.push(decode(lineEnds(src.slice(i, lt))));
    if (src.startsWith("<!--", lt)) { const e = src.indexOf("-->", lt + 4); i = e < 0 ? n : e + 3; continue; }
    if (src.startsWith("<![CDATA[", lt)) { const e = src.indexOf("]]>", lt + 9); top.kids.push(lineEnds(src.slice(lt + 9, e < 0 ? n : e))); i = e < 0 ? n : e + 3; continue; }
    if (src[lt + 1] === "?" || src[lt + 1] === "!") { const e = src.indexOf(">", lt); i = e < 0 ? n : e + 1; continue; }
    const gt = tagEnd(src, lt);
    if (gt < 0) break;
    if (src[lt + 1] === "/") { const el = stack.pop()!; el.e = gt + 1; if (stack.length) close(el); else stack.push(el); i = gt + 1; continue; }
    const selfClose = src[gt - 1] === "/";
    const body = src.slice(lt + 1, selfClose ? gt - 1 : gt);
    const sp = body.search(/[ \t\r\n]/);
    const el: XS = { tag: sp < 0 ? body : body.slice(0, sp), attrs: {}, kids: [], s: lt, e: gt + 1 } as XS;
    if (sp >= 0) for (const m of body.slice(sp).matchAll(/([^ \t\r\n=]+)[ \t\r\n]*=[ \t\r\n]*(?:"([^"]*)"|'([^']*)')/g)) el.attrs[m[1]] = attrValue(m[2] ?? m[3] ?? "");
    top.kids.push(el);
    if (!selfClose) stack.push(el);
    i = gt + 1;
  }
  while (stack.length > 1) close(stack.pop()!);
  return (root.kids.find((k) => typeof k !== "string") as XS) ?? root;
}
// the ">" that ends a tag, skipping any inside quoted attribute values (o:gfxdata and friends may hold one)
function tagEnd(src: string, from: number) {
  let q = "";
  for (let i = from + 1; i < src.length; i++) {
    const c = src[i];
    if (q) { if (c === q) q = ""; } else if (c === '"' || c === "'") q = c; else if (c === ">") return i;
  }
  return -1;
}

// ── a part's root element (Guard A): every place a part's root gets children or attributes goes through these, so a
// self-closing root (<w:settings …/>, <w:comments …/>, <Types …/>…) is opened first and nothing lands inside its tag ──
type Root = { name: string; start: number; tagEnd: number; self: boolean; close: number };
/** Where the root element sits: its start tag, whether it closes itself, where its end tag begins. The prolog before
 *  it (the XML declaration, comments, processing instructions, a DOCTYPE) and what may follow it (comments,
 *  processing instructions) are skipped, so a tag written inside a comment is never taken for the root. */
export function rootOf(xml: string): Root | null {
  let i = xml.charCodeAt(0) === 0xfeff ? 1 : 0;
  for (;;) {
    while (i < xml.length && /[ \t\r\n]/.test(xml[i])) i++;
    if (xml.startsWith("<?", i)) { const e = xml.indexOf("?>", i + 2); if (e < 0) return null; i = e + 2; continue; }
    if (xml.startsWith("<!--", i)) { const e = xml.indexOf("-->", i + 4); if (e < 0) return null; i = e + 3; continue; }
    if (xml.startsWith("<!", i)) { const e = doctypeEnd(xml, i); if (e < 0) return null; i = e + 1; continue; }
    break;
  }
  const m = /^<([A-Za-z_:][-\w:.]*)/.exec(xml.slice(i));
  if (!m) return null;
  const gt = tagEnd(xml, i);
  if (gt < 0) return null;
  const self = xml[gt - 1] === "/";
  if (self) return { name: m[1], start: i, tagEnd: gt, self, close: -1 };
  // its end tag: the last one of its name with only comments, instructions and white space after it
  const tail = /^(?:[ \t\r\n]|<!--[\s\S]*?-->|<\?[\s\S]*?\?>)*$/;
  for (let k = xml.lastIndexOf(`</${m[1]}`); k > gt; k = xml.lastIndexOf(`</${m[1]}`, k - 1)) {
    const e = xml.indexOf(">", k);
    if (e > 0 && /^<\/[^ \t\r\n>]+[ \t\r\n]*$/.test(xml.slice(k, e)) && tail.test(xml.slice(e + 1))) return { name: m[1], start: i, tagEnd: gt, self, close: k };
  }
  return { name: m[1], start: i, tagEnd: gt, self, close: -1 };
}
// the ">" that ends a DOCTYPE, past any internal subset in [ … ]
function doctypeEnd(xml: string, from: number) {
  let depth = 0, q = "";
  for (let k = from + 2; k < xml.length; k++) {
    const c = xml[k];
    if (q) { if (c === q) q = ""; } else if (c === '"' || c === "'") q = c; else if (c === "[") depth++; else if (c === "]") depth--; else if (c === ">" && depth <= 0) return k;
  }
  return -1;
}
/** The part with its root opened: `<w:x …/>` becomes `<w:x …></w:x>` (anything else as it was). */
export function openRoot(xml: string): string {
  const r = rootOf(xml);
  if (!r || !r.self) return xml;
  const head = xml.slice(r.start, r.tagEnd - 1).replace(/[ \t\r\n]+$/, "");
  return `${xml.slice(0, r.start)}${head}></${r.name}>${xml.slice(r.tagEnd + 1)}`;
}
/** Children added at the end of the root. */
export function appendToRoot(xml: string, children: string): string {
  const t = openRoot(xml), r = rootOf(t);
  if (!r || r.close < 0) return t;
  return t.slice(0, r.close) + children + t.slice(r.close);
}
/** Children added inside the root before its first child named in `before` (its schema order), else at its end. */
export function insertInRoot(xml: string, children: string, before: string[]): string {
  const t = openRoot(xml), r = rootOf(t);
  if (!r || r.close < 0) return t;
  const inner = t.slice(r.tagEnd + 1, r.close);
  let at = inner.length;
  for (const b of before) { const k = inner.search(new RegExp(`<${b.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}(?=[ \\t\\r\\n/>])`)); if (k >= 0 && k < at) at = k; }
  const pos = r.tagEnd + 1 + at;
  return t.slice(0, pos) + children + t.slice(pos);
}
/** The root's direct children named `tag` taken out, however they're written (self-closing or not, attributes in
 *  either quote, a space before a ">"), then `child`, if given, put in their place in the schema order: before the
 *  root's first direct child named in `before`, else at its end. Where each child sits comes from the parser
 *  (parseAt), never from a pattern, so a comment or a lookalike deeper inside can't move it. */
export function setRootChild(xml: string, tag: string, child: string | null, before: string[]): string {
  let t = openRoot(xml);
  const direct = (src: string) => (parseAt(src).kids.filter((k) => typeof k !== "string") as XS[]);
  for (const k of direct(t).filter((k) => k.tag === tag).reverse()) t = t.slice(0, k.s) + t.slice(k.e);
  if (child === null) return t;
  const r = rootOf(t);
  if (!r || r.close < 0) return t;
  const next = direct(t).find((k) => before.includes(k.tag));
  const at = next ? next.s : r.close;
  return t.slice(0, at) + child + t.slice(at);
}
/** Whether the root has a child (anywhere inside it) of that name. */
export const rootHas = (xml: string, tag: string) => new RegExp(`<${tag.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}(?=[ \\t\\r\\n/>])`).test(xml);
/** The root's start tag with an attribute set (`only`: only when it's missing). */
export function setRootAttr(xml: string, name: string, value: string, only = false): string {
  const r = rootOf(xml);
  if (!r) return xml;
  const tag = xml.slice(r.start, r.tagEnd + 1), has = new RegExp(`[ \\t\\r\\n]${name.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}[ \\t\\r\\n]*=[ \\t\\r\\n]*("[^"]*"|'[^']*')`);
  if (has.test(tag) && only) return xml;
  const next = has.test(tag) ? tag.replace(has, () => ` ${name}="${att(value)}"`) : tag.replace(/[ \t\r\n]*(\/?)>$/, (_: string, sl: string) => ` ${name}="${att(value)}"${sl}>`);
  return xml.slice(0, r.start) + next + xml.slice(r.tagEnd + 1);
}
/** The root's start tag's attribute value (undefined when it has none). */
export function rootAttr(xml: string, name: string): string | undefined {
  const r = rootOf(xml);
  if (!r) return undefined;
  const m = new RegExp(`[ \\t\\r\\n]${name.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}[ \\t\\r\\n]*=[ \\t\\r\\n]*(?:"([^"]*)"|'([^']*)')`).exec(xml.slice(r.start, r.tagEnd + 1));
  return m ? attrValue(m[1] ?? m[2] ?? "") : undefined;
}

/** Every prefix the part uses declared on its root (XML Namespaces 1.0). A run, paragraph or property element rebuilt
 *  from its template keeps its children but not the declarations its ancestors carried, so any prefix it uses that the
 *  root doesn't declare is declared there, with the namespace the part itself gives it elsewhere, else Office's own. */
export function hoistNamespaces(xml: string): string {
  const r = rootOf(xml);
  if (!r) return xml;
  const root = xml.slice(r.start, r.tagEnd + 1), have = new Set([...root.matchAll(/[ \t\r\n]xmlns:([\w.-]+)[ \t\r\n]*=/g)].map((m) => m[1]));
  const declared = new Map<string, string>();
  for (const m of xml.matchAll(/[ \t\r\n]xmlns:([\w.-]+)[ \t\r\n]*=[ \t\r\n]*"([^"]*)"/g)) if (!declared.has(m[1]) && m[2]) declared.set(m[1], m[2]);
  const used = new Set<string>();
  for (const m of xml.matchAll(/<\/?([A-Za-z_][\w.-]*):[A-Za-z_][\w.-]*/g)) used.add(m[1]);
  for (const m of xml.matchAll(/[ \t\r\n]([A-Za-z_][\w.-]*):[A-Za-z_][\w.-]*[ \t\r\n]*=[ \t\r\n]*["']/g)) used.add(m[1]);
  let out = xml;
  for (const p of used) {
    if (p === "xml" || p === "xmlns" || have.has(p)) continue;
    const uri = declared.get(p) ?? (KNOWN as Record<string, string>)[p];
    if (uri) out = setRootAttr(out, `xmlns:${p}`, uri, true);
  }
  return out;
}
/** Office's namespaces by their usual prefix (ECMA-376 Part 1 and [MS-DOCX]): what a prefix means when a part uses it
 *  without saying. */
const KNOWN = {
  w: "http://schemas.openxmlformats.org/wordprocessingml/2006/main",
  r: "http://schemas.openxmlformats.org/officeDocument/2006/relationships",
  m: "http://schemas.openxmlformats.org/officeDocument/2006/math",
  wp: "http://schemas.openxmlformats.org/drawingml/2006/wordprocessingDrawing",
  a: "http://schemas.openxmlformats.org/drawingml/2006/main",
  pic: "http://schemas.openxmlformats.org/drawingml/2006/picture",
  mc: "http://schemas.openxmlformats.org/markup-compatibility/2006",
  v: "urn:schemas-microsoft-com:vml",
  o: "urn:schemas-microsoft-com:office:office",
  w10: "urn:schemas-microsoft-com:office:word",
  wne: "http://schemas.microsoft.com/office/word/2006/wordml",
  w14: "http://schemas.microsoft.com/office/word/2010/wordml",
  wp14: "http://schemas.microsoft.com/office/word/2010/wordprocessingDrawing",
  wps: "http://schemas.microsoft.com/office/word/2010/wordprocessingShape",
  wpg: "http://schemas.microsoft.com/office/word/2010/wordprocessingGroup",
  wpc: "http://schemas.microsoft.com/office/word/2010/wordprocessingCanvas",
  w15: "http://schemas.microsoft.com/office/word/2012/wordml",
  w16se: "http://schemas.microsoft.com/office/word/2015/wordml/symex",
  w16cid: "http://schemas.microsoft.com/office/word/2016/wordml/cid",
  w16: "http://schemas.microsoft.com/office/word/2018/wordml",
  w16cex: "http://schemas.microsoft.com/office/word/2018/wordml/cex",
  w16du: "http://schemas.microsoft.com/office/word/2023/wordml/word16du",
};

// ── writing ──
/** What XML 1.0 can't hold at all (control characters but tab and line ends, U+FFFE / U+FFFF, half an emoji): left
 *  out wherever text goes into a part, so no save can carry one (§2.2 Char). */
const FORBIDDEN = /[\x00-\x08\x0B\x0C\x0E-\x1F\uFFFE\uFFFF]|[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/g;
export const xmlSafe = (s: string) => s.replace(FORBIDDEN, "");
/** Text for between tags, and for an attribute value (line ends and tabs as character references, or a reader folds
 *  them into spaces: XML 1.0 §3.3.3); both without the characters XML forbids. */
export const escText = (s: string) => xmlSafe(s).replace(/[&<>]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;" })[c]!);
export const escAttr = (s: string) => xmlSafe(s).replace(/[&<>"\r\n\t]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "\r": "&#xD;", "\n": "&#xA;", "\t": "&#x9;" })[c]!);
const txt = escText, att = escAttr;
/** Text inside <w:t> keeps its spaces only with xml:space="preserve". */
export const needsPreserve = (s: string) => /^[ \t\r\n]|[ \t\r\n]$|[ \t\r\n][ \t\r\n]|\t|\n/.test(s);
/** An element back to XML: the source slice when it's an untouched source element, else written out. */
export function xmlOf(x: X | string, src?: string): string {
  if (typeof x === "string") return txt(x);
  const xs = x as XS;
  if (src !== undefined && typeof xs.s === "number" && !(xs as any).dirty) return src.slice(xs.s, xs.e);
  const a = Object.entries(x.attrs).map(([k, v]) => ` ${k}="${att(v)}"`).join("");
  return x.kids.length ? `<${x.tag}${a}>${x.kids.map((k) => xmlOf(k, src)).join("")}</${x.tag}>` : `<${x.tag}${a}/>`;
}
/** A new element. Attribute values that are undefined / null are left out. */
export function el(tag: string, attrs: Record<string, string | number | undefined | null> = {}, ...kids: (X | string | null | undefined | false)[]): X {
  const a: Record<string, string> = {};
  for (const [k, v] of Object.entries(attrs)) if (v !== undefined && v !== null) a[k] = String(v);
  return { tag, attrs: a, kids: kids.filter((k): k is X | string => !!k || k === "") };
}
/** A deep copy that writes itself out fresh (no source slice), so it can be changed. */
export function clone(x: X): X {
  return { tag: x.tag, attrs: { ...x.attrs }, kids: x.kids.map((k) => (typeof k === "string" ? k : clone(k))) };
}
/** Mark an element (and its ancestors' copies) as changed: written out fresh instead of sliced from the source. */
export const touch = (x: X) => { (x as any).dirty = true; return x; };

// ── child order (the sequences in the schema; Word refuses a file whose children are out of order) ──
const ORDER: Record<string, string[]> = {
  "w:pPr": ["w:pStyle", "w:keepNext", "w:keepLines", "w:pageBreakBefore", "w:framePr", "w:widowControl", "w:numPr", "w:suppressLineNumbers", "w:pBdr", "w:shd", "w:tabs", "w:suppressAutoHyphens", "w:kinsoku", "w:wordWrap", "w:overflowPunct", "w:topLinePunct", "w:autoSpaceDE", "w:autoSpaceDN", "w:bidi", "w:adjustRightInd", "w:snapToGrid", "w:spacing", "w:ind", "w:contextualSpacing", "w:mirrorIndents", "w:suppressOverlap", "w:jc", "w:textDirection", "w:textAlignment", "w:textboxTightWrap", "w:outlineLvl", "w:divId", "w:cnfStyle", "w:rPr", "w:sectPr", "w:pPrChange"],
  "w:rPr": ["w:ins", "w:del", "w:moveFrom", "w:moveTo", "w:rStyle", "w:rFonts", "w:b", "w:bCs", "w:i", "w:iCs", "w:caps", "w:smallCaps", "w:strike", "w:dstrike", "w:outline", "w:shadow", "w:emboss", "w:imprint", "w:noProof", "w:snapToGrid", "w:vanish", "w:webHidden", "w:color", "w:spacing", "w:w", "w:kern", "w:position", "w:sz", "w:szCs", "w:highlight", "w:u", "w:effect", "w:bdr", "w:shd", "w:fitText", "w:vertAlign", "w:rtl", "w:cs", "w:em", "w:lang", "w:eastAsianLayout", "w:specVanish", "w:oMath", "*", "w:rPrChange"],
  "w:sectPr": ["w:headerReference|w:footerReference", "w:footnotePr", "w:endnotePr", "w:type", "w:pgSz", "w:pgMar", "w:paperSrc", "w:pgBorders", "w:lnNumType", "w:pgNumType", "w:cols", "w:formProt", "w:vAlign", "w:noEndnote", "w:titlePg", "w:textDirection", "w:bidi", "w:rtlGutter", "w:docGrid", "w:printerSettings", "w:sectPrChange"],
  "w:tblPr": ["w:tblStyle", "w:tblpPr", "w:tblOverlap", "w:bidiVisual", "w:tblStyleRowBandSize", "w:tblStyleColBandSize", "w:tblW", "w:jc", "w:tblCellSpacing", "w:tblInd", "w:tblBorders", "w:shd", "w:tblLayout", "w:tblCellMar", "w:tblLook", "w:tblCaption", "w:tblDescription", "w:tblPrChange"],
  "w:tcPr": ["w:cnfStyle", "w:tcW", "w:gridSpan", "w:hMerge", "w:vMerge", "w:tcBorders", "w:shd", "w:noWrap", "w:tcMar", "w:textDirection", "w:tcFitText", "w:vAlign", "w:hideMark", "w:headers", "w:cellIns", "w:cellDel", "w:cellMerge", "w:tcPrChange"],
  "w:style": ["w:name", "w:aliases", "w:basedOn", "w:next", "w:link", "w:autoRedefine", "w:hidden", "w:uiPriority", "w:semiHidden", "w:unhideWhenUsed", "w:qFormat", "w:locked", "w:personal", "w:personalCompose", "w:personalReply", "w:rsid", "w:pPr", "w:rPr", "w:tblPr", "w:trPr", "w:tcPr", "w:tblStylePr"],
};
// w:rPr inside w:pPr (the paragraph mark) shares the run order; "*" is where unknown (w14:…) children sit
const rank = (parent: string, tag: string) => {
  const o = ORDER[parent];
  if (!o) return -1;
  const i = o.findIndex((t) => t === tag || t.split("|").includes(tag));
  return i >= 0 ? i : o.includes("*") ? o.indexOf("*") : o.length;
};
/** Put `child` into `parent` in schema order, replacing any child with the same tag. null removes that tag. */
export function put(parent: X, tag: string, child: X | null) {
  const at = parent.kids.findIndex((k) => typeof k !== "string" && k.tag === tag);
  touch(parent);
  if (!child) { if (at >= 0) parent.kids.splice(at, 1); return; }
  if (at >= 0) { parent.kids[at] = child; return; }
  const r = rank(parent.tag, tag);
  const before = parent.kids.findIndex((k) => typeof k !== "string" && rank(parent.tag, k.tag) > r);
  if (before < 0) parent.kids.push(child); else parent.kids.splice(before, 0, child);
}
/** Set (or with undefined, remove) attributes on the child `tag` of `parent`, making the child when needed. */
export function setOn(parent: X, tag: string, attrs: Record<string, string | number | undefined>) {
  let c = parent.kids.find((k) => typeof k !== "string" && k.tag === tag) as X | undefined;
  const sets = Object.entries(attrs).filter(([, v]) => v !== undefined);
  if (!c) { if (!sets.length) return; c = el(tag); put(parent, tag, c); }
  touch(c); touch(parent);
  for (const [k, v] of Object.entries(attrs)) { if (v === undefined) delete c.attrs[k]; else c.attrs[k] = String(v); }
  if (!Object.keys(c.attrs).length && !c.kids.length) put(parent, tag, null);
}

// ── the package ──
export const NS = {
  w: "http://schemas.openxmlformats.org/wordprocessingml/2006/main",
  r: "http://schemas.openxmlformats.org/officeDocument/2006/relationships",
  wp: "http://schemas.openxmlformats.org/drawingml/2006/wordprocessingDrawing",
  a: "http://schemas.openxmlformats.org/drawingml/2006/main",
  pic: "http://schemas.openxmlformats.org/drawingml/2006/picture",
  mc: "http://schemas.openxmlformats.org/markup-compatibility/2006",
  w14: "http://schemas.microsoft.com/office/word/2010/wordml",
  w15: "http://schemas.microsoft.com/office/word/2012/wordml",
  w16cid: "http://schemas.microsoft.com/office/word/2016/wordml/cid",
  w16cex: "http://schemas.microsoft.com/office/word/2018/wordml/cex",
  w16du: "http://schemas.microsoft.com/office/word/2023/wordml/word16du",
};
// ── namespaces: a part is read by what its names mean (namespace URI + local name), never by the prefix it happens to
// use. Every part is read through canonicalXml (readXml, Pkg.read), which gives each known namespace the prefix the
// standard writes it with, so `<rel:Relationship>` in a .rels part (or a whole document under `xmlns="…/main"`,
// or `ns0:p`) is read as the Relationship / w:p it is; the tags matched everywhere else are then those names. ──
/** The prefix each namespace is read under (ECMA-376's own; "" = the default namespace, as the package parts use). */
const CANON = new Map<string, string>([
  ...Object.entries(NS).map(([p, u]) => [u, p] as [string, string]),
  ["http://schemas.openxmlformats.org/drawingml/2006/chart", "c"],
  ["http://schemas.openxmlformats.org/drawingml/2006/diagram", "dgm"],
  ["http://schemas.openxmlformats.org/officeDocument/2006/math", "m"],
  ["urn:schemas-microsoft-com:vml", "v"],
  ["urn:schemas-microsoft-com:office:office", "o"],
  ["urn:schemas-microsoft-com:office:word", "w10"],
  ["http://schemas.microsoft.com/office/word/2010/wordprocessingShape", "wps"],
  ["http://schemas.microsoft.com/office/word/2010/wordprocessingGroup", "wpg"],
  ["http://schemas.microsoft.com/office/word/2010/wordprocessingCanvas", "wpc"],
  ["http://schemas.microsoft.com/office/word/2010/wordprocessingDrawing", "wp14"],
  ["http://schemas.microsoft.com/office/drawing/2014/chartex", "cx"],
  ["http://schemas.microsoft.com/office/drawing/2016/ink", "aink"],
  ["http://schemas.openxmlformats.org/package/2006/metadata/core-properties", "cp"],
  ["http://purl.org/dc/elements/1.1/", "dc"],
  ["http://purl.org/dc/terms/", "dcterms"],
  ["http://purl.org/dc/dcmitype/", "dcmitype"],
  ["http://www.w3.org/2001/XMLSchema-instance", "xsi"],
  ["http://schemas.openxmlformats.org/officeDocument/2006/docPropsVTypes", "vt"],
  ["http://schemas.openxmlformats.org/package/2006/relationships", ""],
  ["http://schemas.openxmlformats.org/package/2006/content-types", ""],
  ["http://schemas.openxmlformats.org/officeDocument/2006/extended-properties", ""],
]);
const TAKEN = new Set([...CANON.values()].filter(Boolean));
// the prefix a namespace is written with here: its own, or (one we don't know) the file's, unless that's one of ours
const prefixFor = (p: string, uri: string) => CANON.get(uri) ?? (TAKEN.has(p) ? `ns-${p}` : p);
const DECL = /[ \t\r\n]xmlns(?::([^ \t\r\n=:>]+))?[ \t\r\n]*=[ \t\r\n]*(["'])(.*?)\2/g;
// attributes whose values name prefixes (Markup Compatibility, ECMA-376 Part 3 §10)
const PREFIX_LISTS = new Set(["mc:Ignorable", "mc:ProcessContent", "mc:MustUnderstand", "mc:PreserveElements", "mc:PreserveAttributes", "Requires"]);
/** A part's text with every name under the prefix its namespace is read with here (the same text when it already is:
 *  everything Word writes). Text, attribute values and layout are kept as they are; a part that isn't well formed
 *  comes back unchanged. */
export function canonicalXml(text: string): string {
  let needs = false;
  for (const m of text.matchAll(DECL)) {
    const p = m[1] ?? "", c = CANON.get(attrValue(m[3]));
    if (c !== undefined ? c !== p : TAKEN.has(p)) { needs = true; break; }
  }
  if (!needs) return text;
  try { return recanon(text); } catch { return text; }
}
function recanon(text: string): string {
  type Scope = { ns: Map<string, string>; dflt: string }; // the file's prefixes, and the default namespace as written out
  const stack: { raw: string; name: string; scope: Scope }[] = [];
  let scope: Scope = { ns: new Map([["xml", "http://www.w3.org/XML/1998/namespace"]]), dflt: "" };
  let out = "", i = 0;
  const n = text.length;
  while (i < n) {
    const lt = text.indexOf("<", i);
    if (lt < 0) { out += text.slice(i); break; }
    out += text.slice(i, lt);
    const skip = (open: string, close: string) => { const e = text.indexOf(close, lt + open.length); const end = e < 0 ? n : e + close.length; out += text.slice(lt, end); i = end; };
    if (text.startsWith("<!--", lt)) { skip("<!--", "-->"); continue; }
    if (text.startsWith("<![CDATA[", lt)) { skip("<![CDATA[", "]]>"); continue; }
    if (text[lt + 1] === "?" || text[lt + 1] === "!") { skip("<", ">"); continue; }
    const gt = tagEnd(text, lt);
    if (gt < 0) throw new Error("unclosed tag");
    if (text[lt + 1] === "/") {
      const open = stack.pop(), raw = xtrim(text.slice(lt + 2, gt));
      if (!open || open.raw !== raw) throw new Error("mismatched end tag");
      out += `</${open.name}>`;
      scope = stack.length ? stack[stack.length - 1].scope : scope;
      i = gt + 1;
      continue;
    }
    const self = text[gt - 1] === "/";
    const body = text.slice(lt + 1, self ? gt - 1 : gt);
    const sp = body.search(/[ \t\r\n]/);
    const raw = sp < 0 ? body : body.slice(0, sp);
    const attrs = [...(sp < 0 ? "" : body.slice(sp)).matchAll(/([^ \t\r\n=]+)[ \t\r\n]*=[ \t\r\n]*("[^"]*"|'[^']*')/g)].map((a) => ({ name: a[1], q: a[2] }));
    const parent = stack.length ? stack[stack.length - 1].scope : scope;
    const ns = new Map(parent.ns);
    for (const a of attrs) if (a.name === "xmlns") ns.set("", attrValue(a.q.slice(1, -1))); else if (a.name.startsWith("xmlns:")) ns.set(a.name.slice(6), attrValue(a.q.slice(1, -1)));
    // the declarations, under the prefixes the names will use (one namespace declared twice is declared once)
    const written: string[] = [], seen = new Set<string>();
    let dflt = parent.dflt;
    const declare = (p: string, uri: string, q: string) => { const k = p ? `xmlns:${p}` : "xmlns"; if (seen.has(k)) return; seen.add(k); written.push(`${k}=${q}`); if (!p) dflt = uri; };
    for (const a of attrs) {
      if (a.name !== "xmlns" && !a.name.startsWith("xmlns:")) continue;
      const p = a.name === "xmlns" ? "" : a.name.slice(6), uri = attrValue(a.q.slice(1, -1));
      declare(uri === "" && !p ? "" : prefixFor(p, uri), uri, a.q);
    }
    const qname = (q: string, attr: boolean) => {
      const c = q.indexOf(":");
      if (c < 0 && attr) return q;
      const p = c < 0 ? "" : q.slice(0, c), local = c < 0 ? q : q.slice(c + 1), uri = ns.get(p);
      if (p === "xml" || uri === undefined) return q;
      const np = uri === "" ? "" : prefixFor(p, uri);
      return np ? `${np}:${local}` : attr ? q : local;
    };
    const name = qname(raw, false);
    // an unprefixed name is in the default namespace as written out: declared again where that changed under it
    if (!name.includes(":")) { const want = raw.includes(":") ? ns.get(raw.slice(0, raw.indexOf(":"))) ?? "" : ns.get("") ?? ""; if (want !== dflt) declare("", want, `"${want.replace(/&/g, "&amp;").replace(/"/g, "&quot;")}"`); }
    const rest = attrs.filter((a) => a.name !== "xmlns" && !a.name.startsWith("xmlns:")).map((a) => {
      const an = qname(a.name, true);
      if (!PREFIX_LISTS.has(an)) return `${an}=${a.q}`;
      const v = a.q.slice(1, -1).split(/([ \t\r\n]+)/).map((t) => { if (!xtrim(t)) return t; const c = t.indexOf(":"), p = c < 0 ? t : t.slice(0, c), uri = ns.get(p); if (uri === undefined || uri === "") return t; const np = prefixFor(p, uri); return c < 0 ? np : `${np}:${t.slice(c + 1)}`; }).join("");
      return `${an}=${a.q[0]}${v}${a.q[0]}`;
    });
    const tag = `<${[name, ...written, ...rest].join(" ")}${self ? "/" : ""}>`;
    out += tag;
    const sc: Scope = { ns, dflt };
    if (!self) stack.push({ raw, name, scope: sc });
    else if (!stack.length) scope = sc;
    i = gt + 1;
  }
  if (stack.length) throw new Error("unclosed element");
  return out;
}
/** An XML part's text as everything here reads it: decoded (decodeXml), its names under their namespaces' prefixes. */
export const readXml = (b: Uint8Array) => canonicalXml(decodeXml(b));

export const REL = {
  image: "http://schemas.openxmlformats.org/officeDocument/2006/relationships/image",
  hyperlink: "http://schemas.openxmlformats.org/officeDocument/2006/relationships/hyperlink",
  numbering: "http://schemas.openxmlformats.org/officeDocument/2006/relationships/numbering",
  styles: "http://schemas.openxmlformats.org/officeDocument/2006/relationships/styles",
  header: "http://schemas.openxmlformats.org/officeDocument/2006/relationships/header",
  footer: "http://schemas.openxmlformats.org/officeDocument/2006/relationships/footer",
  comments: "http://schemas.openxmlformats.org/officeDocument/2006/relationships/comments",
  commentsExtended: "http://schemas.microsoft.com/office/2011/relationships/commentsExtended",
  commentsIds: "http://schemas.microsoft.com/office/2016/09/relationships/commentsIds",
  commentsExtensible: "http://schemas.microsoft.com/office/2018/08/relationships/commentsExtensible",
  people: "http://schemas.microsoft.com/office/2011/relationships/people",
  footnotes: "http://schemas.openxmlformats.org/officeDocument/2006/relationships/footnotes",
  endnotes: "http://schemas.openxmlformats.org/officeDocument/2006/relationships/endnotes",
  settings: "http://schemas.openxmlformats.org/officeDocument/2006/relationships/settings",
};
export const CT = {
  numbering: "application/vnd.openxmlformats-officedocument.wordprocessingml.numbering+xml",
  styles: "application/vnd.openxmlformats-officedocument.wordprocessingml.styles+xml",
  header: "application/vnd.openxmlformats-officedocument.wordprocessingml.header+xml",
  footer: "application/vnd.openxmlformats-officedocument.wordprocessingml.footer+xml",
  comments: "application/vnd.openxmlformats-officedocument.wordprocessingml.comments+xml",
  commentsExtended: "application/vnd.openxmlformats-officedocument.wordprocessingml.commentsExtended+xml",
  commentsIds: "application/vnd.openxmlformats-officedocument.wordprocessingml.commentsIds+xml",
  commentsExtensible: "application/vnd.openxmlformats-officedocument.wordprocessingml.commentsExtensible+xml",
  people: "application/vnd.openxmlformats-officedocument.wordprocessingml.people+xml",
  footnotes: "application/vnd.openxmlformats-officedocument.wordprocessingml.footnotes+xml",
  endnotes: "application/vnd.openxmlformats-officedocument.wordprocessingml.endnotes+xml",
  settings: "application/vnd.openxmlformats-officedocument.wordprocessingml.settings+xml",
};
export type Rel = { id: string; type: string; target: string; external: boolean };
export const relsPath = (part: string) => { const i = part.lastIndexOf("/"); return `${part.slice(0, i + 1)}_rels/${part.slice(i + 1)}.rels`; };
/** A part's path from a relationship target written relative to `from`. */
export function resolveTarget(from: string, target: string) {
  if (target.startsWith("/")) return target.slice(1);
  const parts = from.slice(0, from.lastIndexOf("/") + 1).split("/").filter(Boolean);
  for (const seg of target.split("/")) { if (seg === "..") parts.pop(); else if (seg !== ".") parts.push(seg); }
  return parts.join("/");
}

// What an XML part's bytes say about their own encoding, and the part's text read that way: one decoder for every
// Office part, shared with Spreadsheets (src/office/xml-text.ts).
export { xmlEncoding, decodeXml, encodingProblem } from "../xml-text.ts";
import { decodeXml } from "../xml-text.ts";
/** An on / off property (ST_OnOff, ECMA-376 Part 1 §17.17.4) as every reader here takes it: there with no w:val, or
 *  with true, 1 or on, it's on; false, 0 or off (or none), off; not there at all: undefined. */
export const onOff = (x: X | undefined): boolean | undefined => (x ? !/^(0|false|off|none)$/i.test(x.attrs["w:val"] ?? "1") : undefined);
/** A yes / no setting in settings.xml (§17.15.1), read with the XML parser: off when the part or the setting isn't
 *  there. `<w:trackRevisions/>`, `<w:trackRevisions></w:trackRevisions>` and `w:val='true'` are all on. */
export function settingOn(settings: string | undefined, tag: string): boolean {
  if (!settings) return false;
  try { return onOff(kid(parseXml(settings), `w:${tag}`)) ?? false; } catch { return false; }
}
/** The unzipped package, edited in place: text parts are decoded on first use (in their own encoding, their names
 *  under their namespaces' prefixes: canonicalXml), and only the parts written since go out as new bytes; every other
 *  part goes back exactly as it came, byte for byte. */
export class Pkg {
  bytes: Record<string, Uint8Array>;
  private text = new Map<string, string>();
  private orig: Record<string, Uint8Array>; // the parts as opened
  constructor(bytes: Record<string, Uint8Array>) { this.bytes = { ...bytes }; this.orig = bytes; }
  has(name: string) { return this.text.has(name) || name in this.bytes; }
  read(name: string): string | undefined {
    if (this.text.has(name)) return this.text.get(name);
    const b = this.bytes[name];
    if (!b) return undefined;
    const s = readXml(b);
    this.text.set(name, s);
    return s;
  }
  /** Every part written since the package was opened, as text or as bytes (Guard B checks each XML one before a save
   *  goes out). */
  touched = new Set<string>();
  /** The parts written as text: they go out as UTF-8 (files). */
  private fresh = new Set<string>();
  write(name: string, data: string | Uint8Array) {
    this.touched.add(name);
    if (typeof data === "string") { this.text.set(name, data); delete this.bytes[name]; this.fresh.add(name); }
    else { this.text.delete(name); this.fresh.delete(name); this.bytes[name] = data; }
  }
  remove(name: string) { this.text.delete(name); delete this.bytes[name]; this.touched.delete(name); this.fresh.delete(name); }
  names() { return [...new Set([...Object.keys(this.bytes), ...this.text.keys()])]; }
  files(): Record<string, Uint8Array> {
    const out: Record<string, Uint8Array> = { ...this.bytes };
    const enc = new TextEncoder();
    // what was written here goes out as UTF-8, and a declaration that named another encoding now says so; written
    // back word for word as it was opened, it's still the part's own bytes
    for (const [k, v] of this.text) if (this.fresh.has(k)) out[k] = this.orig[k] && readXml(this.orig[k]) === v ? this.orig[k] : enc.encode(v.replace(/^\uFEFF/, "").replace(/^(<\?xml\b[^>]*?\bencoding[ \t\r\n]*=[ \t\r\n]*)(["'])[^"']*\2/, "$1$2UTF-8$2"));
    return out;
  }
  /** A part's relationships, read with the XML parser (either quote, spaces around "=", one in a comment isn't one). */
  rels(part: string): Rel[] {
    const s = this.read(relsPath(part));
    if (!s) return [];
    let root: X;
    try { root = parseXml(s); } catch { return []; }
    return root.kids.filter((k): k is X => typeof k !== "string" && k.tag === "Relationship").map((r) => ({ id: r.attrs.Id ?? "", type: r.attrs.Type ?? "", target: r.attrs.Target ?? "", external: r.attrs.TargetMode === "External" }));
  }
  /** Add a relationship from `part` and return its id (an existing one with the same type and target is reused). */
  addRel(part: string, type: string, target: string, external = false): string {
    const have = this.rels(part).find((r) => r.type === type && r.target === target && r.external === external);
    if (have) return have.id;
    const ids = new Set(this.rels(part).map((r) => r.id));
    let n = ids.size + 1;
    while (ids.has(`rId${n}`)) n++;
    const id = `rId${n}`;
    const line = `<Relationship Id="${id}" Type="${att(type)}" Target="${att(target)}"${external ? ' TargetMode="External"' : ""}/>`;
    const p = relsPath(part), cur = this.read(p);
    this.write(p, cur ? appendToRoot(cur, line) : `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">${line}</Relationships>`);
    return id;
  }
  /** Make sure [Content_Types].xml covers a part: an Override for xml parts, a Default for an extension. */
  contentType(part: string, type: string, byExtension = false) {
    const ct = this.read("[Content_Types].xml") ?? '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"></Types>';
    if (byExtension) {
      const ext = part.split(".").pop()!.toLowerCase();
      if (new RegExp(`<Default\\b[^>]*Extension="${ext}"`, "i").test(ct)) return;
      this.write("[Content_Types].xml", appendToRoot(ct, `<Default Extension="${att(ext)}" ContentType="${att(type)}"/>`));
      return;
    }
    if (ct.includes(`PartName="/${part}"`)) return;
    this.write("[Content_Types].xml", appendToRoot(ct, `<Override PartName="/${att(part)}" ContentType="${att(type)}"/>`));
  }
  /** A free part name like word/media/image7.png. */
  freeName(dir: string, stem: string, ext: string) {
    const names = new Set(this.names());
    for (let i = 1; ; i++) if (!names.has(`${dir}${stem}${i}.${ext}`)) return `${dir}${stem}${i}.${ext}`;
  }
}

/** A short hash of a string (FNV-1a, two lanes), for comparing big pieces of content cheaply. */
export function hash(s: string) {
  let a = 0x811c9dc5, b = 0x01000193 ^ s.length;
  for (let i = 0; i < s.length; i++) { const c = s.charCodeAt(i); a = Math.imul(a ^ c, 0x01000193); b = Math.imul(b ^ c, 0x5bd1e995) ^ (b >>> 15); }
  return (a >>> 0).toString(36) + (b >>> 0).toString(36);
}
