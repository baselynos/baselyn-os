// XML for PowerPoint parts, read and written back without loss. The shared reader (src/office/xml.ts) is built for
// reading only: it drops whitespace and stops at a ">" inside an attribute. A deck we save over has to come back the
// way PowerPoint wrote it, so this one keeps every text node, reads quoted attributes properly, and writes the same
// tree out again. Same tree shape ({ tag, attrs, kids }), so the shared helpers (kid, kids, all, path…) work on it.
// No DOM: runs in Node too.
//
// Every name means what it says wherever its element goes. As a part is read, each element's and attribute's name is
// put under the one prefix its namespace has in this program (`prefixOf`: PowerPoint's own table first, a namespace
// it doesn't know its file's own prefix while that's free, else ns-<prefix>, ns-<prefix>2…), and so is every name a
// value holds (Markup Compatibility's lists, mc:Choice's Requires, an xsi:type; one with no prefix in the default
// namespace written with that namespace's prefix, one in no namespace with none). The declarations are not kept:
// a prefix stands for one namespace everywhere, so a subtree moved, cloned or copied into any part, any place, keeps
// every expanded name, and nothing has to carry bindings by hand. An element whose name has no prefix (the package's
// own parts, whose namespaces PowerPoint writes as the default, and anything in no namespace) says which it is on
// itself, xmlns="…" or xmlns="". The writer declares, on the root of what it writes, every prefix that's used there,
// and a default only where it changes. A part nobody edits is saved as its own bytes (pkg.ts).
//
// XML white space is exactly space, tab, carriage return and line feed (§2.3 S), never JavaScript's own class; line ends
// are read as line feeds (§2.11), and an attribute's value as §3.3.3 normalises it (a white space character a space,
// references then replaced).
import type { X } from "../../xml.ts";
export type { X } from "../../xml.ts";

const ENT: Record<string, string> = { amp: "&", lt: "<", gt: ">", quot: '"', apos: "'" };
const ref = (m: string, e: string) => (e[0] === "#" ? String.fromCodePoint(e[1] === "x" ? parseInt(e.slice(2), 16) : parseInt(e.slice(1), 10)) : ENT[e] ?? m);
const decode = (s: string) => (s.includes("&") ? s.replace(/&(#x[0-9a-fA-F]+|#[0-9]+|[A-Za-z]+);/g, ref) : s);
/** An attribute's value as XML 1.0 §3.3.3 reads it (every attribute CDATA): each white space character a space, then
 *  references replaced (a referenced line feed stays one). Line ends are already line feeds. */
const attrValue = (s: string) => decode(s.replace(/[\t\n\r]/g, " "));
// attribute values also escape line breaks and tabs: a raw one would be read back as a space (alt text keeps its lines)
const encAttr = (s: string) => s.replace(/[&<>"\n\r\t]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "\n": "&#10;", "\r": "&#13;", "\t": "&#9;" })[c]!);
const encText = (s: string) => s.replace(/[&<>\r]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", "\r": "&#13;" })[c]!);
/** XML's white space (§2.3 S): space, tab, carriage return, line feed. */
export const isS = (c: string | undefined) => c === " " || c === "\t" || c === "\n" || c === "\r";
/** A value's names (a list of prefixes or of QNames), split on XML white space. */
export const tokens = (v: string) => v.split(/[ \t\r\n]+/).filter(Boolean);
/** A value with XML white space taken off its ends (a token's or a GUID's, as XML Schema collapses it). */
export const trimS = (v: string) => v.replace(/^[ \t\r\n]+|[ \t\r\n]+$/g, "");

// ── Names: one prefix per namespace ──────────────────────
const NS_P = "http://schemas.openxmlformats.org/presentationml/2006/main", NS_A = "http://schemas.openxmlformats.org/drawingml/2006/main";
const NS_R = "http://schemas.openxmlformats.org/officeDocument/2006/relationships";
export const MC = "http://schemas.openxmlformats.org/markup-compatibility/2006", XSI = "http://www.w3.org/2001/XMLSchema-instance", XML_NS = "http://www.w3.org/XML/1998/namespace";
/** PowerPoint's prefixes, by namespace ("" for the package's own parts and the extended properties, which their parts
 *  have as the default). */
export const CANON: Record<string, string> = {
  [NS_P]: "p", [NS_A]: "a", [NS_R]: "r", "http://schemas.openxmlformats.org/package/2006/relationships": "", "http://schemas.openxmlformats.org/package/2006/content-types": "",
  "http://schemas.microsoft.com/office/powerpoint/2010/main": "p14", "http://schemas.microsoft.com/office/powerpoint/2012/main": "p15",
  "http://schemas.microsoft.com/office/powerpoint/2018/8/main": "p188", "http://schemas.microsoft.com/office/drawing/2010/main": "a14",
  "http://schemas.microsoft.com/office/drawing/2014/main": "a16", [MC]: "mc",
  "http://schemas.openxmlformats.org/drawingml/2006/chart": "c", "http://schemas.microsoft.com/office/drawing/2014/chartex": "cx",
  "http://schemas.openxmlformats.org/drawingml/2006/diagram": "dgm", "http://schemas.microsoft.com/office/drawing/2008/diagram": "dsp",
  "http://schemas.openxmlformats.org/drawingml/2006/picture": "pic", "http://schemas.openxmlformats.org/officeDocument/2006/math": "m",
  "urn:schemas-microsoft-com:office:office": "o", "urn:schemas-microsoft-com:vml": "v",
  "http://schemas.microsoft.com/office/powerpoint/2013/main/command": "pc", "http://schemas.microsoft.com/office/drawing/2013/main/command": "ac",
  "http://schemas.openxmlformats.org/package/2006/metadata/core-properties": "cp", "http://purl.org/dc/elements/1.1/": "dc",
  "http://purl.org/dc/terms/": "dcterms", [XSI]: "xsi",
  "http://schemas.openxmlformats.org/officeDocument/2006/extended-properties": "", "http://schemas.openxmlformats.org/officeDocument/2006/docPropsVTypes": "vt",
  "http://schemas.microsoft.com/office/drawing/2012/main": "a15", "http://schemas.microsoft.com/office/drawing/2016/SVG/main": "asvg",
  "http://schemas.microsoft.com/office/drawing/2016/ink": "aink", "http://schemas.microsoft.com/office/drawing/2017/decorative": "adec",
  "http://schemas.microsoft.com/office/thememl/2012/main": "thm15", "http://www.w3.org/2003/InkML": "inkml",
  "http://schemas.microsoft.com/office/drawing/2012/chartStyle": "cs",
  "http://schemas.microsoft.com/office/drawing/2012/chart": "c15",
};
const toPrefix = new Map(Object.entries(CANON)), toUri = new Map(Object.entries(CANON).filter(([, pf]) => pf).map(([u, pf]) => [pf, u]));
// (a namespace whose names have no prefix still needs one on an attribute, or as a prefix in a value)
const attrPrefix = new Map<string, string>();
// a prefix of its own for a namespace this program doesn't know: the one its file gave it while that's free (never one
// starting xml, which XML keeps), else ns-<that>, ns-<that>2… (ns-default… for one written as a default)
const take = (uri: string, want: string) => {
  const own = want && !/^xml/i.test(want) ? want : "", stem = `ns-${own || "default"}`;
  for (let n = 0; ; n++) {
    const pf = n === 0 ? own : n === 1 ? stem : `${stem}${n}`;
    if (pf && !toUri.has(pf)) { toUri.set(pf, uri); return pf; }
  }
};
/** The prefix a namespace's names have (its own: PowerPoint's, else the first one it was written with while that's
 *  free, else ns-<that>…); "" for the package's own namespaces. */
export function prefixOf(uri: string, want = ""): string {
  let pf = toPrefix.get(uri);
  if (pf === undefined) { pf = take(uri, want); toPrefix.set(uri, pf); }
  return pf;
}
/** The prefix a namespace has on an attribute or in a value: its own, or one of its own when its names have none. */
export function attrPrefixOf(uri: string, want = ""): string {
  const pf = prefixOf(uri, want);
  if (pf) return pf;
  let a = attrPrefix.get(uri);
  if (!a) { a = take(uri, want || "ns-default"); attrPrefix.set(uri, a); }
  return a;
}
/** The namespace a prefix stands for (xml's, PowerPoint's, or one given out since), or undefined. */
export const uriOf = (pf: string): string | undefined => (pf === "xml" ? XML_NS : pf ? toUri.get(pf) : undefined);
const pfOf = (q: string) => (q.includes(":") ? q.slice(0, q.indexOf(":")) : "");
const localOf = (q: string) => q.slice(q.indexOf(":") + 1);
/** What attribute `k` (in namespace `uri`, on an element in `tagUri`) names in its value: prefixes (Markup
 *  Compatibility's Ignorable and MustUnderstand, mc:Choice's Requires), QNames (ProcessContent, PreserveElements,
 *  PreserveAttributes, an xsi:type: one with no prefix is in the default namespace where it stands, as XML Schema reads
 *  a QName), or neither. */
export const namesIn = (k: string, uri: string | undefined, tagUri: string | undefined): "prefixes" | "qnames" | null => {
  const local = localOf(k);
  if ((uri === MC && /^(Ignorable|MustUnderstand)$/.test(local)) || (k === "Requires" && tagUri === MC)) return "prefixes";
  return (uri === MC && /^(ProcessContent|PreserveElements|PreserveAttributes)$/.test(local)) || (uri === XSI && local === "type") ? "qnames" : null;
};

/** Parse a part, its names put under their namespaces' prefixes (above). Comments, the declaration and DOCTYPEs are
 *  dropped (OOXML parts have none that matter). */
export function parse(src: string): X {
  return resolve(read(src.replace(/\r\n?/g, "\n")));
}
/** A part's text read exactly as it's written: every name under the prefix the text gives it, the declarations kept as
 *  attributes, nothing resolved. For tools and tests that look at the text itself; the editor reads parts with parse. */
export const parseAsWritten = (src: string): X => read(src.replace(/\r\n?/g, "\n"));
function read(src: string): X {
  const root: X = { tag: "#root", attrs: {}, kids: [] };
  const stack: X[] = [root];
  const n = src.length;
  let i = src.charCodeAt(0) === 0xfeff ? 1 : 0;
  while (i < n) {
    const lt = src.indexOf("<", i);
    const top = stack[stack.length - 1];
    if (lt < 0) { if (stack.length > 1) top.kids.push(decode(src.slice(i))); break; }
    if (lt > i && stack.length > 1) top.kids.push(decode(src.slice(i, lt)));
    const c = src[lt + 1];
    if (c === "!") {
      if (src.startsWith("<!--", lt)) { const e = src.indexOf("-->", lt + 4); i = e < 0 ? n : e + 3; continue; }
      if (src.startsWith("<![CDATA[", lt)) { const e = src.indexOf("]]>", lt + 9); top.kids.push(src.slice(lt + 9, e < 0 ? n : e)); i = e < 0 ? n : e + 3; continue; }
      const e = src.indexOf(">", lt); i = e < 0 ? n : e + 1; continue;
    }
    if (c === "?") { const e = src.indexOf("?>", lt); i = e < 0 ? n : e + 2; continue; }
    if (c === "/") { const e = src.indexOf(">", lt); if (stack.length > 1) stack.pop(); i = e < 0 ? n : e + 1; continue; }
    // a start tag: the name, then name="value" pairs (a value may hold ">" or "/"), then > or />
    let j = lt + 1;
    while (j < n && !isS(src[j]) && src[j] !== "/" && src[j] !== ">") j++;
    const el: X = { tag: src.slice(lt + 1, j), attrs: {}, kids: [] };
    let self = false;
    for (;;) {
      while (j < n && isS(src[j])) j++;
      if (j >= n) break;
      if (src[j] === ">") { j++; break; }
      if (src[j] === "/") { self = true; j = src.indexOf(">", j) + 1 || n; break; }
      const eq = src.indexOf("=", j);
      if (eq < 0) { j = n; break; }
      let e = eq;
      while (e > j && isS(src[e - 1])) e--;
      const name = src.slice(j, e);
      let q = eq + 1;
      while (q < n && isS(src[q])) q++;
      const quote = src[q];
      const end = src.indexOf(quote, q + 1);
      if ((quote !== '"' && quote !== "'") || end < 0) { j = n; break; }
      el.attrs[name] = attrValue(src.slice(q + 1, end));
      j = end + 1;
    }
    top.kids.push(el);
    if (!self) stack.push(el);
    i = j;
  }
  return (root.kids.find((k) => typeof k !== "string") as X) ?? root;
}
/** A tree as read, its names put under their namespaces' prefixes and its declarations let go of. A name that has no
 *  prefix (the package's own parts' namespaces, and no namespace) says which it is on its own element, xmlns="…" or
 *  xmlns="", so it means the same wherever the element goes; an element built without one takes its parent's. A prefix
 *  nothing binds and this program doesn't know stays as it is. */
function resolve(x: X): X {
  const go = (e: X, outer: ReadonlyMap<string, string>): X => {
    let sc = outer;
    for (const [k, v] of Object.entries(e.attrs)) if (k === "xmlns" || k.startsWith("xmlns:")) { if (sc === outer) sc = new Map(outer); (sc as Map<string, string>).set(k === "xmlns" ? "" : k.slice(6), v); }
    const uri = (pf: string) => (pf === "xml" ? XML_NS : (sc.get(pf) ?? uriOf(pf)) || undefined);
    const epf = pfOf(e.tag), eu = epf ? uri(epf) : sc.get("") || undefined;
    const npf = epf && eu === undefined ? epf : eu === undefined ? "" : prefixOf(eu, epf);
    const tag = npf ? `${npf}:${localOf(e.tag)}` : localOf(e.tag);
    const attrs: Record<string, string> = {};
    if (!npf && !(epf && eu === undefined)) attrs.xmlns = eu ?? "";
    for (const [k, v] of Object.entries(e.attrs)) {
      if (k === "xmlns" || k.startsWith("xmlns:")) continue;
      const ap = pfOf(k), au = ap ? uri(ap) : undefined;
      const key = !ap || ap === "xml" || au === undefined ? k : `${attrPrefixOf(au, ap)}:${localOf(k)}`;
      const kind = namesIn(k, au, eu);
      // a name a value holds, under its namespace's prefix (one with no prefix in a QName: the default's, or none)
      const one = (t: string) => {
        if (kind === "prefixes") { const u = uri(t); return u === undefined || t === "xml" ? t : attrPrefixOf(u, t); }
        const p = pfOf(t);
        if (!p) { const d = sc.get(""); return d ? `${attrPrefixOf(d)}:${t}` : t; }
        const u = uri(p);
        return u === undefined || p === "xml" ? t : `${attrPrefixOf(u, p)}:${localOf(t)}`;
      };
      attrs[key] = kind ? tokens(v).map(one).join(" ") : v;
    }
    return { tag, attrs, kids: e.kids.map((k) => (typeof k === "string" ? k : go(k, sc))) };
  };
  return go(x, new Map());
}

/** Every prefix a subtree uses that nothing in it declares, with its namespace: what's declared on its root when it's
 *  written. */
function undeclared(x: X): Map<string, string> {
  const need = new Map<string, string>();
  const go = (e: X, outer: ReadonlySet<string>, ns: (pf: string) => string | undefined) => {
    let mine = outer, look = ns;
    for (const k of Object.keys(e.attrs)) if (k.startsWith("xmlns:")) {
      if (mine === outer) mine = new Set(outer);
      (mine as Set<string>).add(k.slice(6));
    }
    if (mine !== outer) { const here = e.attrs; look = (pf) => here[`xmlns:${pf}`] ?? ns(pf); }
    const use = (pf: string) => { if (!pf || pf === "xml" || mine.has(pf) || need.has(pf)) return; const u = uriOf(pf); if (u) need.set(pf, u); };
    use(pfOf(e.tag));
    for (const [k, v] of Object.entries(e.attrs)) {
      if (k === "xmlns" || k.startsWith("xmlns:")) continue;
      const ap = pfOf(k);
      use(ap);
      const kind = namesIn(k, ap ? look(ap) : undefined, look(pfOf(e.tag)));
      if (kind) for (const t of tokens(v)) use(kind === "prefixes" ? t : pfOf(t));
    }
    for (const k of e.kids) if (typeof k !== "string") go(k, mine, look);
  };
  go(x, new Set(), (pf) => uriOf(pf));
  return need;
}
const DECL = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\r\n';
// (declared in PowerPoint's order: a, r, p on a slide, then the rest of its table)
const ORDER = [...new Set(["a", "r", "p", ...Object.values(CANON).filter(Boolean)])];
/** Whether an element holds a name in a value with no prefix: a name in no namespace (parse gave one in the default
 *  namespace that namespace's prefix). */
const bareName = (x: X) => {
  for (const k in x.attrs) if (namesIn(k, uriOf(pfOf(k)), uriOf(pfOf(x.tag))) === "qnames" && tokens(x.attrs[k]).some((t) => !t.includes(":"))) return true;
  return false;
};
/** An element as text. `mem`: the namespace an unprefixed name has here in the tree (the package's own parts keep
 *  theirs as the default, xmlns); `wd`: the default the text written so far declares, null to write the tree's xmlns
 *  as it stands (writeEl). An unprefixed name in a value is in no namespace, so where it would read as the default's,
 *  the element lets go of the default, and takes a prefix when it's in that namespace itself. */
function out(x: X, buf: string[], declare?: Map<string, string>, mem = "", wd: string | null = null, had: ReadonlySet<string> = new Set()) {
  let tag = x.tag, here = wd, have = declare?.size ? new Set([...had, ...declare.keys()]) : had;
  const own = x.attrs.xmlns ?? mem, head: string[] = [];
  if (wd === null) { if (x.attrs.xmlns !== undefined) head.push(' xmlns="', encAttr(x.attrs.xmlns), '"'); }
  else {
    const bare = !tag.includes(":"), none = bareName(x) && (bare ? own : wd) !== "";
    here = none ? "" : bare ? own : wd;
    if (here !== wd) head.push(' xmlns="', encAttr(here), '"');
    if (none && bare) {
      const pf = attrPrefixOf(own);
      tag = `${pf}:${tag}`;
      if (!have.has(pf)) { head.push(" xmlns:", pf, '="', encAttr(own), '"'); have = new Set([...have, pf]); }
    }
  }
  buf.push("<", tag, ...head);
  if (declare) for (const [pf, u] of [...declare].sort(([a], [b]) => (ORDER.indexOf(a) + 1 || 999) - (ORDER.indexOf(b) + 1 || 999) || (a < b ? -1 : 1))) buf.push(" xmlns:", pf, '="', encAttr(u), '"');
  for (const k in x.attrs) if (k !== "xmlns") buf.push(" ", k, '="', encAttr(x.attrs[k]), '"');
  if (!x.kids.length) { buf.push("/>"); return; }
  buf.push(">");
  for (const k of x.kids) typeof k === "string" ? buf.push(encText(k)) : out(k, buf, undefined, own, here, have);
  buf.push("</", tag, ">");
}
/** The part as text, with the declaration PowerPoint writes, and on its root every prefix it uses. */
export function write(x: X): string {
  const buf: string[] = [DECL];
  out(x, buf, undeclared(x), "", "");
  return buf.join("");
}
/** One element (and what's in it) as text, its tree's own xmlns as it stands and no declarations added: for comparing
 *  two, and for tests. */
export function writeEl(x: X): string { const buf: string[] = []; out(x, buf); return buf.join(""); }
/** One element as text that stands on its own: every prefix it uses declared on it. */
export function writeAlone(x: X): string { const buf: string[] = []; out(x, buf, undeclared(x), "", ""); return buf.join(""); }

// ── Building and changing trees ──────────────────────────
/** el("a:off", { x: 0, y: 0 }) — numbers become strings, undefined attributes are left out. */
export function el(tag: string, attrs: Record<string, string | number | boolean | undefined> = {}, kids: (X | string | null | undefined | false)[] = []): X {
  const a: Record<string, string> = {};
  for (const k in attrs) if (attrs[k] !== undefined) a[k] = typeof attrs[k] === "boolean" ? (attrs[k] ? "1" : "0") : String(attrs[k]);
  return { tag, attrs: a, kids: kids.filter((k): k is X | string => !!k || k === "") };
}
export const clone = (x: X): X => ({ tag: x.tag, attrs: { ...x.attrs }, kids: x.kids.map((k) => (typeof k === "string" ? k : clone(k))) });
export const isX = (k: X | string | undefined): k is X => !!k && typeof k !== "string";
export const elsOf = (x: X | undefined | null): X[] => (x ? (x.kids.filter(isX) as X[]) : []);
export const first = (x: X | undefined | null, tag: string): X | undefined => (x ? (x.kids.find((k) => isX(k) && k.tag === tag) as X | undefined) : undefined);
export const every = (x: X | undefined | null, tag: string): X[] => (x ? (x.kids.filter((k) => isX(k) && k.tag === tag) as X[]) : []);
export const at = (x: X | undefined | null, ...tags: string[]) => tags.reduce<X | undefined>((e, t) => first(e, t), x ?? undefined);
/** Every descendant with that tag, in document order. */
export function deep(x: X | undefined | null, tag: string, acc: X[] = []): X[] {
  if (!x) return acc;
  for (const k of x.kids) if (isX(k)) { if (k.tag === tag) acc.push(k); deep(k, tag, acc); }
  return acc;
}
export const textIn = (x: X | undefined | null): string => (x ? x.kids.map((k) => (typeof k === "string" ? k : textIn(k))).join("") : "");

/** Remove the first child with `tag` (or every one with `all`). */
export function drop(x: X, tag: string, all = false) {
  if (all) { x.kids = x.kids.filter((k) => !(isX(k) && k.tag === tag)); return; }
  const i = x.kids.findIndex((k) => isX(k) && k.tag === tag);
  if (i >= 0) x.kids.splice(i, 1);
}
/** Put `child` in `x` in schema order: `order` lists the child tags in the order the schema wants them. A child with the
 *  same tag is replaced in place. Unknown tags already there keep their place. */
export function put(x: X, child: X, order: readonly string[]): X {
  const at = x.kids.findIndex((k) => isX(k) && k.tag === child.tag);
  if (at >= 0) { x.kids[at] = child; return child; }
  const rank = order.indexOf(child.tag);
  let i = x.kids.length;
  if (rank >= 0) for (let j = 0; j < x.kids.length; j++) { const k = x.kids[j]; if (isX(k) && order.indexOf(k.tag) > rank) { i = j; break; } }
  x.kids.splice(i, 0, child);
  return child;
}
/** The child with `tag`, made (in schema order) if it isn't there. */
export const ensure = (x: X, tag: string, order: readonly string[]): X => first(x, tag) ?? put(x, el(tag), order);
