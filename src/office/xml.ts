// A small XML reader for Office files (document.xml, slide1.xml…): well-formed input in, a plain tree out. No DOM, so
// the same code runs in the browser and in the tests. Names keep their prefix ("w:p", "a:t") — every producer uses the
// conventional ones. Whitespace-only text between elements is dropped; text inside a leaf (<w:t> </w:t>) is kept.
// White space is XML's (§2.3 S: space, tab, carriage return, line feed), never JavaScript's white space class; line
// ends are read as line feeds (§2.11), and an attribute's value as §3.3.3 normalises it.
export type X = { tag: string; attrs: Record<string, string>; kids: (X | string)[] };

const ENT: Record<string, string> = { amp: "&", lt: "<", gt: ">", quot: '"', apos: "'" };
export const decode = (s: string) => (s.includes("&") ? s.replace(/&(#x[0-9a-fA-F]+|#\d+|\w+);/g, (m, e: string) =>
  e[0] === "#" ? String.fromCodePoint(e[1] === "x" || e[1] === "X" ? parseInt(e.slice(2), 16) : parseInt(e.slice(1), 10)) : ENT[e] ?? m) : s);
export const encode = (s: string) => s.replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" })[c]!);

/** Where the tag starting at `lt` ends: the first ">" outside a quoted attribute value (a ">" is legal inside one). */
function tagEnd(src: string, lt: number): number {
  let q = "";
  for (let i = lt + 1; i < src.length; i++) {
    const c = src[i];
    if (q) { if (c === q) q = ""; }
    else if (c === '"' || c === "'") q = c;
    else if (c === ">") return i;
  }
  return -1;
}

export function parseXml(src: string): X {
  src = src.replace(/\r\n?/g, "\n");
  const root: X = { tag: "#root", attrs: {}, kids: [] };
  const stack: X[] = [root];
  let i = 0;
  const n = src.length;
  const close = (el: X) => { if (el.kids.some((k) => typeof k !== "string")) el.kids = el.kids.filter((k) => typeof k !== "string" || /[^ \t\r\n]/.test(k)); };
  while (i < n) {
    const lt = src.indexOf("<", i);
    const top = stack[stack.length - 1];
    if (lt < 0) { if (i < n) top.kids.push(decode(src.slice(i))); break; }
    if (lt > i) top.kids.push(decode(src.slice(i, lt)));
    if (src.startsWith("<!--", lt)) { const e = src.indexOf("-->", lt + 4); i = e < 0 ? n : e + 3; continue; }
    if (src.startsWith("<![CDATA[", lt)) { const e = src.indexOf("]]>", lt + 9); top.kids.push(src.slice(lt + 9, e < 0 ? n : e)); i = e < 0 ? n : e + 3; continue; }
    if (src[lt + 1] === "?" || src[lt + 1] === "!") { const e = src.indexOf(">", lt); i = e < 0 ? n : e + 1; continue; }
    const gt = tagEnd(src, lt);
    if (gt < 0) break;
    if (src[lt + 1] === "/") { const el = stack.pop(); if (el && stack.length) close(el); else if (el) stack.push(el); i = gt + 1; continue; }
    const selfClose = src[gt - 1] === "/";
    const body = src.slice(lt + 1, selfClose ? gt - 1 : gt);
    const sp = body.search(/[ \t\r\n]/);
    const el: X = { tag: sp < 0 ? body : body.slice(0, sp), attrs: {}, kids: [] };
    if (sp >= 0) for (const m of body.slice(sp).matchAll(/([^ \t\r\n=]+)[ \t\r\n]*=[ \t\r\n]*(?:"([^"]*)"|'([^']*)')/g)) el.attrs[m[1]] = decode((m[2] ?? m[3] ?? "").replace(/[\t\n\r]/g, " "));
    top.kids.push(el);
    if (!selfClose) stack.push(el);
    i = gt + 1;
  }
  while (stack.length > 1) close(stack.pop()!);
  return (root.kids.find((k) => typeof k !== "string") as X) ?? root;
}

export const isEl = (k: X | string): k is X => typeof k !== "string";
export const els = (x: X | undefined | null) => (x ? (x.kids.filter(isEl) as X[]) : []);
export const kid = (x: X | undefined | null, tag: string) => (x ? (x.kids.find((k) => isEl(k) && k.tag === tag) as X | undefined) : undefined);
export const kids = (x: X | undefined | null, tag: string) => (x ? (x.kids.filter((k) => isEl(k) && k.tag === tag) as X[]) : []);
/** kid(kid(x, a), b)… */
export const path = (x: X | undefined | null, ...tags: string[]) => tags.reduce<X | undefined>((el, t) => kid(el, t), x ?? undefined);
export const textOf = (x: X | undefined | null): string => (x ? x.kids.map((k) => (typeof k === "string" ? k : textOf(k))).join("") : "");
/** Every descendant with that tag, in document order. */
export function all(x: X | undefined | null, tag: string, out: X[] = []): X[] {
  if (!x) return out;
  for (const k of x.kids) if (isEl(k)) { if (k.tag === tag) out.push(k); all(k, tag, out); }
  return out;
}
export const has = (x: X | undefined | null, tag: string): boolean => !!x && x.kids.some((k) => isEl(k) && (k.tag === tag || has(k, tag)));
